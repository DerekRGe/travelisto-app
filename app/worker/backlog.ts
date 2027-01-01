/**
 * Ideas (backlog), votes, comments and group approvals. The writes the app's queue sends with an idempotency key are operations
 * (worker/idempotency.ts): each stores its change and its receipt in one batch, and a row it adds takes `entityId`.
 */
import { z } from "zod";
import { type Approval, BACKLOG_STATUSES, BACKLOG_TYPES, type BacklogItem, CHANGED_MEANWHILE, type Comment } from "../src/shared/api";
import { isAdmin } from "./auth";
import { loadTargetCatalog, requireKnownTarget } from "./catalog";
import { all, markDirty, now } from "./db";
import { changeEventStmt, recordChange } from "./events";
import type { App } from "./env";
import { commit, commitIfChanged, entityId, operation } from "./idempotency";
import { questionAudience } from "../src/shared/idea-questions";
import { onBacklogChange } from "./notify-triggers";
import { closedRecord, proposalClosed } from "./proposals";
import { fetchPreview, isOwnPreviewImage, isPreviewImagePath } from "./link-preview";
import { detectType } from "../src/shared/idea-link";
import { actionTime, err, httpUrl, isoDate, optText, parse, targetId } from "./http";
import { log } from "./log";
import { named, namedRows } from "./people";
import { tripData } from "./trip-context";

/** A backlog row as the app reads it: the creator by name. */
const backlogOut = (row: Record<string, unknown>) => named(row, { created_by_id: "created_by" }) as unknown as BacklogItem;

const newBacklog = z.object({
  type: z.enum(BACKLOG_TYPES),
  title: z.string().trim().min(1).max(200),
  url: httpUrl.optional(),
  body: optText(5000),
  city: optText(100),
  date: isoDate.optional(),
  target_id: targetId.optional(),
  preview_title: optText(200),
  preview_description: optText(300),
  // Only a picture this server stored (worker/link-preview.ts): never a site's own address.
  preview_image: z.string().refine(isPreviewImagePath).optional().catch(undefined),
  preview_site: optText(80),
  // The title is a placeholder the app made, not words a person typed: the Worker may replace it with the page's own title (O.10d).
  title_derived: z.boolean().optional(),
});

const patchBacklog = z.object({
  status: z.enum(BACKLOG_STATUSES).optional(),
  resolution_note: optText(5000),
  // "Ask everyone" (roadmap 5.20): send a question that is for its author on to the whole group. Never the other way.
  question_for: z.literal("group").optional(),
  // It names the question as the person saw it (the item's `updated_at`), so a question that has since changed is not sent on by an old tap.
  question_at: z.string().min(1).max(40).optional(),
  // A close by hand and its undo (roadmap G.10; BacklogPatch in src/shared/api.ts).
  seen: z.object({ status: z.enum(BACKLOG_STATUSES), resolution_note: z.string().max(5000) }).strict().optional(),
  reopen: z.literal(true).optional(),
});

/** `change_events.entity` of what an idea was before a close by hand: its undo restores from it, so no client names an author. */
const IDEA_CLOSE = "idea_close";
const CLOSING = new Set<string>(["done", "declined"]);
/** The idea is still as this person saw it. A comment or a reaction changes neither. */
const AS_SEEN = "id=? AND status=? AND COALESCE(resolution_note,'')=?";

const voteBody = z.object({ value: z.union([z.literal(2), z.literal(1), z.literal(-1), z.literal(0)]) });

const commentBody = z.object({
  target_id: targetId,
  body: z.string().trim().min(1).max(5000),
});

const approvalBody = z.object({
  decision: z.enum(["approve", "changes", "choose"]),
  choice: z.string().trim().regex(/^[a-z0-9][a-z0-9-]{0,47}$/).optional(),
  note: optText(5000),
});

/** Every comment, oldest first, with the author by name. */
export const commentRows = async (db: D1Database): Promise<Comment[]> => namedRows(await all<Record<string, unknown>>(db, "SELECT * FROM comments ORDER BY created_at ASC"), { user_id: "user" }) as unknown as Comment[];

export function registerBacklogRoutes(app: App) {
  app.post("/backlog", operation(), async (c) => {
    const [d, bad] = await parse(c, newBacklog);
    if (bad) return bad;
    if (d.target_id) {
      const unknown = await requireKnownTarget(c, d.target_id, "discussions");
      if (unknown) return unknown;
    }
    const ts = now();
    // A link with a placeholder title and no preview (added offline, or the preview failed): read the page once, under the preview's own
    // safeguards. A page that can't be read, a private address or a switched-off preview leaves the placeholder. A title a person typed
    // is never sent as derived, so it is never replaced.
    if (d.title_derived && d.url && !d.preview_title) {
      const page = await fetchPreview(d.url, new URL(c.req.url).hostname);
      if (page.ok && page.title) {
        d.title = page.title;
        d.preview_title = page.title;
        d.preview_description ??= page.description;
        d.preview_site ??= page.site;
        if (d.type === "idea") d.type = detectType(d.url) ?? d.type;
      }
    }
    // A picture this trip did not look up is left out, as an outside address is.
    if (d.preview_image && !(await isOwnPreviewImage(c.env, d.preview_image))) d.preview_image = undefined;
    // The row as stored, every column in the table's order (what `SELECT *` gives): the answer, and the receipt's.
    const row = {
      id: entityId(c, "bl"), type: d.type, title: d.title, url: d.url ?? null, body: d.body ?? null, city: d.city ?? null, date: d.date ?? null, target_id: d.target_id ?? null,
      created_by_id: c.get("userId"), created_at: ts, status: "new", changeset_id: null, resolution_note: null, updated_at: ts,
      preview_title: d.preview_title ?? null, preview_description: d.preview_description ?? null, preview_image: d.preview_image ?? null, preview_site: d.preview_site ?? null, resolution_note_by_id: null, question_for: null,
    };
    const insert = tripData()
      .prepare(
        `INSERT INTO backlog (id,type,title,url,body,city,date,target_id,created_by_id,created_at,status,updated_at,preview_title,preview_description,preview_image,preview_site)
         VALUES (?,?,?,?,?,?,?,?,?,?,'new',?,?,?,?,?)`,
      )
      .bind(row.id, row.type, row.title, row.url, row.body, row.city, row.date, row.target_id, row.created_by_id, ts, ts, row.preview_title, row.preview_description, row.preview_image, row.preview_site);
    const done = await commit(c, [insert], { status: 201, body: backlogOut(row) });
    if (done.kind === "stored") await markDirty(tripData());
    return done.response;
  });

  app.patch("/backlog/:id", operation(), async (c) => {
    const id = c.req.param("id");
    const stored = await tripData().prepare("SELECT * FROM backlog WHERE id=?").bind(id).first<Record<string, unknown>>();
    if (!stored) return err(c, 404, "Not found");
    const item = backlogOut(stored);
    const user = c.get("user");
    if (stored.created_by_id !== c.get("userId") && !isAdmin(c)) return err(c, 403, "Only the creator or trip administrator can update this item");
    const [d, bad] = await parse(c, patchBacklog);
    if (bad) return bad;
    // Whoever writes the note is its author (roadmap 5.16); a change of status alone leaves the note's author as it was.
    if (d.question_for) {
      // "Ask everyone" changes the audience and nothing else: never the status or the note, which may have moved since the person looked.
      if (d.status !== undefined || d.resolution_note !== undefined) return err(c, 400, "question_for cannot be sent with status or resolution_note");
      if (!d.question_at) return err(c, 400, "question_for needs question_at, the question's updated_at as you saw it");
      if (questionAudience(item) === "group" && item.status === "question") return c.json(item); // already everyone's: nothing to do
      const guarded = tripData().prepare("UPDATE backlog SET question_for='group' WHERE id=? AND status='question' AND question_for='sharer' AND updated_at=?").bind(id, d.question_at);
      const sent = await commitIfChanged(c, [guarded], { status: 200, body: { ...item, question_for: "group" } as BacklogItem });
      if (sent.kind === "unchanged") return err(c, 409, "This question changed since you looked. Open it again to see where it stands.");
      if (sent.kind === "stored") c.executionCtx.waitUntil(onBacklogChange(c.env, { item: { ...item, question_for: "group" }, actor: user, actorId: c.get("userId") }));
      return sent.response;
    }
    const movedOn = () => c.json({ error: "This idea changed since you looked. Open it again to see where it stands.", code: CHANGED_MEANWHILE }, 409);
    const asSeen = d.seen ? [id, d.seen.status, d.seen.resolution_note] : [];
    if (d.reopen) {
      if (!d.seen || !CLOSING.has(d.seen.status) || d.status !== undefined || d.resolution_note !== undefined) return err(c, 400, "reopen takes seen (the closed idea as you saw it) and nothing else");
      const record = await tripData().prepare("SELECT before FROM change_events WHERE entity=? AND entity_id=? AND user_id=? ORDER BY id DESC LIMIT 1").bind(IDEA_CLOSE, id, c.get("userId")).first<{ before: string }>();
      if (!record) return movedOn();
      const was = JSON.parse(record.before) as { status: BacklogItem["status"]; note: string | null; by: string | null; at: string };
      // Its time goes back too, so answers given to a question before the close still count.
      const back = { status: was.status, resolution_note: was.note, resolution_note_by_id: was.by, updated_at: was.at };
      const row = backlogOut({ ...stored, ...back });
      const restore = tripData().prepare(`UPDATE backlog SET status=?, resolution_note=?, resolution_note_by_id=?, updated_at=? WHERE ${AS_SEEN}`).bind(back.status, back.resolution_note, back.resolution_note_by_id, back.updated_at, ...asSeen);
      const undone = await commitIfChanged(c, [restore], { status: 200, body: row });
      if (undone.kind === "unchanged") return movedOn();
      if (undone.kind === "stored" && row.status !== item.status) c.executionCtx.waitUntil(onBacklogChange(c.env, { item: row, actor: user, actorId: c.get("userId") }));
      return undone.response;
    }
    const noteBy = d.resolution_note !== undefined ? c.get("userId") : ((stored.resolution_note_by_id as string | null | undefined) ?? null);
    const next = { ...stored, status: d.status ?? item.status, resolution_note: d.resolution_note ?? item.resolution_note ?? null, resolution_note_by_id: noteBy, updated_at: now() };
    const row = backlogOut(next);
    const update = tripData()
      .prepare(`UPDATE backlog SET status=?, resolution_note=?, resolution_note_by_id=?, updated_at=? WHERE ${d.seen ? AS_SEEN : "id=?"}`)
      .bind(next.status, next.resolution_note, next.resolution_note_by_id, next.updated_at, ...(d.seen ? asSeen : [id]));
    // What it was, kept in the same batch and only if the close goes through (same condition, read before the update).
    const keep =
      d.seen && d.status && CLOSING.has(d.status)
        ? [tripData().prepare(`INSERT INTO change_events (at,user_id,entity,entity_id,action,before) SELECT ?,?,?,id,'change',json_object('status',status,'note',resolution_note,'by',resolution_note_by_id,'at',updated_at) FROM backlog WHERE ${AS_SEEN}`).bind(next.updated_at, c.get("userId"), IDEA_CLOSE, ...asSeen)]
        : [];
    // The update is last: with `seen`, the receipt is stored only if it changed the row.
    const done = d.seen ? await commitIfChanged(c, [...keep, update], { status: 200, body: row }) : await commit(c, [update], { status: 200, body: row });
    if (done.kind === "unchanged") return movedOn();
    if (done.kind === "stored" && row.status !== item.status) c.executionCtx.waitUntil(onBacklogChange(c.env, { item: row, actor: user, actorId: c.get("userId") }));
    return done.response;
  });

  app.delete("/backlog/:id", operation(), async (c) => {
    const id = c.req.param("id");
    const refusal = async () => {
      const item = await tripData().prepare("SELECT created_by_id, status FROM backlog WHERE id=?").bind(id).first<{ created_by_id: string; status: string }>();
      if (!item) return err(c, 404, "Not found");
      if (item.created_by_id !== c.get("userId")) return err(c, 403, "Only the creator can delete this item");
      return item.status !== "new" ? err(c, 409, "Only items with status 'new' can be deleted") : null;
    };
    const early = await refusal();
    if (early) return early;
    // The allowed state is part of the DELETE: an item that became protected after the check above is not deleted. The receipt is stored
    // only when a row was deleted (Q.14, audit R10); a retry of a delete that stored it is answered from it.
    const done = await commitIfChanged(c, [tripData().prepare("DELETE FROM backlog WHERE id=? AND created_by_id=? AND status='new'").bind(id, c.get("userId"))], { status: 200, body: { ok: true } });
    if (done.kind !== "unchanged") return done.response;
    // Nothing was deleted: say why from the row as it is now.
    return (await refusal()) ?? err(c, 409, "This item changed while you were deleting it");
  });

  app.put("/votes/:targetId", async (c) => {
    const parsedTarget = targetId.safeParse(c.req.param("targetId"));
    if (!parsedTarget.success) return err(c, 400, "Invalid target id");
    const target = parsedTarget.data;
    const [d, bad] = await parse(c, voteBody);
    if (bad) return bad;
    const unknown = await requireKnownTarget(c, target, "items");
    if (unknown) return unknown;
    const prev = await tripData().prepare("SELECT value,updated_at FROM votes WHERE target_id=? AND user_id=?").bind(target, c.get("userId")).first<{ value: number }>();
    if (prev && prev.value !== d.value) await recordChange(c, "vote", target, d.value === 0 ? "delete" : "change", prev);
    if (d.value === 0) {
      await tripData().prepare("DELETE FROM votes WHERE target_id=? AND user_id=?").bind(target, c.get("userId")).run();
    } else {
      await tripData().prepare(
        `INSERT INTO votes (target_id,user_id,value,updated_at) VALUES (?,?,?,?)
         ON CONFLICT(target_id,user_id) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`,
      )
        .bind(target, c.get("userId"), d.value, now())
        .run();
    }
    return c.json({ ok: true });
  });

  app.post("/comments", operation(), async (c) => {
    const [d, bad] = await parse(c, commentBody);
    if (bad) return bad;
    const unknown = await requireKnownTarget(c, d.target_id, "discussions");
    if (unknown) return unknown;
    const comment: Comment = { id: entityId(c, "c"), target_id: d.target_id, user: c.get("user"), user_id: c.get("userId"), body: d.body, created_at: now() };
    const insert = tripData().prepare("INSERT INTO comments (id,target_id,user_id,body,created_at) VALUES (?,?,?,?,?)").bind(comment.id, comment.target_id, c.get("userId"), comment.body, comment.created_at);
    const done = await commit(c, [insert], { status: 201, body: comment });
    if (done.kind !== "stored") return done.response;
    // A reply on an idea that's still open (often the answer to triage's question) wakes triage up.
    if (d.target_id.startsWith("bl-")) {
      const open = await tripData().prepare("SELECT 1 FROM backlog WHERE id=? AND status IN ('new','triaging','question','needs-owner')").bind(d.target_id).first();
      if (open) await markDirty(tripData());
    } else if ((await loadTargetCatalog(c.env, c.req.url)).items.has(d.target_id)) {
      // So does a comment on a plan item: it may carry a fact or a change request (triage step 3e).
      await markDirty(tripData());
    }
    return done.response;
  });

  app.delete("/comments/:id", operation(), async (c) => {
    const id = c.req.param("id");
    const row = await tripData().prepare("SELECT user_id,target_id,body,created_at FROM comments WHERE id=?").bind(id).first<{ user_id: string }>();
    if (!row) return err(c, 404, "Not found");
    if (row.user_id !== c.get("userId")) return err(c, 403, "Only the author can delete this comment");
    // The record of what was deleted, and the delete, together.
    return (await commit(c, [changeEventStmt(c, "comment", id, "delete", row), tripData().prepare("DELETE FROM comments WHERE id=?").bind(id)], { status: 200, body: { ok: true } })).response;
  });

  app.put("/approvals/:changesetId", async (c) => {
    const parsedChangeset = targetId.safeParse(c.req.param("changesetId"));
    if (!parsedChangeset.success) return err(c, 400, "Invalid changeset id");
    const cs = parsedChangeset.data;
    const [d, bad] = await parse(c, approvalBody);
    if (bad) return bad;
    const unknown = await requireKnownTarget(c, cs, "changesets");
    if (unknown) return unknown;
    const closed = await closedRecord(tripData(), cs);
    if (closed) {
      // R5: "Ask for changes" tapped before it passed by time but sent late (offline) still counts, as long as triage
      // hasn't applied it yet: the recorded pass is cleared (kept in change_events) and the objection blocks it.
      const act = actionTime(c);
      const reopen = d.decision === "changes" && act.claimed && closed.outcome === "passed-by-time" && !closed.applied_at && !!closed.closed_at && act.at < Date.parse(closed.closed_at);
      if (!reopen) {
        log.reject("too_late");
        return c.json({ error: "This proposal has closed", code: "proposal_closed" }, 409);
      }
      const at = now();
      const [, cleared] = await tripData().batch([
        tripData().prepare("INSERT INTO change_events (at,user_id,entity,entity_id,action,before) VALUES (?,?,?,?,?,?)").bind(at, c.get("userId"), "proposal", cs, "change", JSON.stringify({ ...closed, reopened_by_late_objection: new Date(act.at).toISOString() })),
        tripData().prepare("UPDATE proposal_outcomes SET outcome=NULL, choice=NULL, closed_at=NULL, recorded_at=NULL, answers=NULL WHERE changeset_id=? AND outcome='passed-by-time' AND applied_at IS NULL").bind(cs),
      ]);
      if (!cleared.meta.changes) return c.json({ error: "This proposal has closed", code: "proposal_closed" }, 409);
    }
    // A group decision takes a pick from its options; a plain proposal takes approve / changes.
    let optionIds: Set<string> | undefined;
    let ownerDecides = false;
    try {
      const catalog = await loadTargetCatalog(c.env, c.req.url);
      optionIds = catalog.options.get(cs);
      ownerDecides = catalog.ownerDecides.has(cs);
    } catch {
      return err(c, 503, "Content catalogue is temporarily unavailable");
    }
    // The owner's decision (roadmap 5.8): only a trip owner approves or declines it; travelers see it read-only.
    if (ownerDecides && c.get("tripRole") !== "owner") return c.json({ error: "Only a trip owner decides this proposal", code: "owner_decides" }, 403);
    if (optionIds) {
      if (d.decision !== "choose" || !d.choice) return err(c, 400, "This is a group decision: send decision \"choose\" with a choice");
      if (!optionIds.has(d.choice)) return err(c, 400, "Unknown choice for this decision");
    } else if (d.decision === "choose") return err(c, 400, "This proposal takes approve or changes");
    const a: Approval = {
      changeset_id: cs,
      user: c.get("user"),
      user_id: c.get("userId"),
      decision: d.decision,
      choice: optionIds ? d.choice : null,
      note: d.note ?? null,
      created_at: now(),
    };
    await tripData().prepare(
      `INSERT INTO approvals (changeset_id,user_id,decision,choice,note,created_at) VALUES (?,?,?,?,?,?)
       ON CONFLICT(changeset_id,user_id) DO UPDATE SET decision=excluded.decision, choice=excluded.choice, note=excluded.note, created_at=excluded.created_at`,
    )
      .bind(a.changeset_id, c.get("userId"), a.decision, a.choice, a.note, a.created_at)
      .run();
    await markDirty(tripData());
    return c.json(a);
  });

  // Undo of my first answer on a proposal or group decision (the app's Undo): take my answer back.
  app.delete("/approvals/:changesetId", operation(), async (c) => {
    const parsedChangeset = targetId.safeParse(c.req.param("changesetId"));
    if (!parsedChangeset.success) return err(c, 400, "Invalid changeset id");
    if (await proposalClosed(tripData(), parsedChangeset.data)) return c.json({ error: "This proposal has closed", code: "proposal_closed" }, 409);
    const done = await commit(c, [tripData().prepare("DELETE FROM approvals WHERE changeset_id=? AND user_id=?").bind(parsedChangeset.data, c.get("userId"))], { status: 200, body: { ok: true } });
    if (done.kind === "stored") await markDirty(tripData());
    return done.response;
  });
}
