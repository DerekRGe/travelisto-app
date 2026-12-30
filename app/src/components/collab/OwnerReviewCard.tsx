import clsx from "clsx";
import { ArrowRight, Check, Clock, ImageOff, MessageCircle, Palette, X } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { Link } from "react-router";
import { t } from "@/i18n";
import type { ContentBundle, Changeset } from "@/shared/schema";
import { resolveRoles, type Theme } from "@/shared/theme";
import { BackdropSample, BrandMark } from "@/components/Motif";
import { CommentThread } from "@/components/CommentThread";
import { Disclosure } from "@/components/Disclosure";
import { DocContent } from "@/components/DocContent";
import { useContent } from "@/lib/content";
import { useNow } from "@/lib/clock";
import { fmtDate } from "@/lib/dates";
import { useItemIndex, type IndexedItem } from "@/lib/items";
import { noAssistant } from "@/lib/assistant";
import { usePeople } from "@/lib/people";
import { ApiError, api } from "@/lib/people-api";
import type { TripLookState } from "@/shared/portal";
import { toast } from "@/lib/toast";
import { setPageIcon } from "@/lib/trip-theme";
import { iconImageUrl } from "@/shared/trip-icon";
import { changeFieldLabel } from "@/lib/plan-field-label";
import { changesetState } from "@/lib/trip";
import { proposalOutcome, proposalSummary, routeLabel } from "./ApprovalCard";
import { closeWhen } from "./closeWhen";
import { ProposedBy } from "./ProposedBy";

/** A plan value as text for the card: lists joined, objects left out (the full proposal says them). */
const asText = (v: unknown): string | undefined =>
  typeof v === "string" ? v || undefined : typeof v === "number" || typeof v === "boolean" ? String(v) : Array.isArray(v) && v.every((x) => typeof x === "string" || typeof x === "number") ? v.join(", ") || undefined : undefined;

/**
 * What a target's field says now: an item's column (by id), or an itinerary day's front matter (`/itinerary/<date>`).
 *   currentValue(data, idx, "h-1", "nights")  // "2"
 */
export function currentValue(data: ContentBundle | undefined, idx: Map<string, IndexedItem>, target: string, field: string): string | undefined {
  const it = idx.get(target);
  if (it) return asText((it.item as unknown as Record<string, unknown>)[field]);
  const day = target.match(/^\/itinerary\/(?:days\/)?(\d{4}-\d{2}-\d{2})$/)?.[1];
  if (day) return asText((data?.days.find((d) => d.date === day) as unknown as Record<string, unknown> | undefined)?.[field]);
  return undefined;
}

const targetLabel = (idx: Map<string, IndexedItem>, target: string) => idx.get(target)?.name_en ?? (target.startsWith("/") ? routeLabel(target) : t.collab.approval.anItem);

/** Three swatches of a suggested look (paper, ink, accent; light then dark), so the card shows it at a glance. */
function LookSwatches({ theme }: { theme: Theme }) {
  const cells = [theme.light.paper, theme.light.ink, theme.light.accent, theme.dark.paper, theme.dark.ink, theme.dark.accent];
  return (
    <span className="inline-flex overflow-hidden rounded-md border border-line" aria-hidden data-look-swatches>
      {cells.map((c, i) => (
        <span key={i} className="size-5" style={{ background: c }} />
      ))}
    </span>
  );
}

/**
 * A suggested look's own artwork (roadmap 5.17), beside its swatches: the emblem on a tile in the look's own colours, and a small sample
 * of its backdrop in the look's text colour on its page colour. Nothing when the look has none.
 */
function LookArt({ theme }: { theme: Theme }) {
  const o = t.collab.ownerReview;
  const light = resolveRoles(theme, "light");
  const hero = theme.hero === "own" ? theme.art?.hero : undefined;
  const backdrop = theme.backdrop === "own" ? theme.art?.backdrop : undefined;
  if (!hero && !backdrop) return null;
  return (
    <span className="inline-flex items-center gap-2" data-look-art>
      {hero && (
        <span role="img" aria-label={o.lookOwnEmblem} title={o.lookOwnEmblem} data-look-emblem>
          <BrandMark size={28} look={{ hero: "own", art: hero }} colors={{ tile: light["accent-fill"], glyph: light["on-accent"] }} />
        </span>
      )}
      {backdrop && (
        <span role="img" aria-label={o.lookOwnBackdrop} title={o.lookOwnBackdrop} className="block h-7 w-20 overflow-hidden rounded-md border border-line" style={{ background: light.paper, color: light.ink }} data-look-backdrop>
          <BackdropSample backdrop={backdrop} className="size-full opacity-40" />
        </span>
      )}
    </span>
  );
}

/**
 * The owner's review card (roadmap 5.8): a change set marked `decider: owner`. Only a trip owner approves or declines it
 * (the worker refuses anyone else); travelers see it read-only, "Waiting for the owner". It shows what changes: each
 * structured edit (`changes`) as now → becomes, the rest of `affects` as links, and a suggested look with "Open in the
 * picker" (the trip's Look page, pre-filled; only the owner's own Save there applies it), and a suggested icon (roadmap 5.13) as its image:
 * the owner's Approve makes it the trip's icon first (PUT /api/trip/icon), then records the approval. A declined icon's words are what
 * the routine reads for its next try.
 *   <OwnerReviewCard cs={changeset} />
 */
export function OwnerReviewCard({ cs }: { cs: Changeset }) {
  const people = usePeople();
  const { data } = useContent();
  const idx = useItemIndex();
  const uid = useId();
  const now = useNow(60_000);
  const st = changesetState(cs, people, now);
  const r = st.rule;
  const o = t.collab.ownerReview;
  const byHand = noAssistant(people.state?.triage) ? t.byHand.approvals : undefined;
  // A look or an icon is saved as it is approved, and an applied change is in the plan already: no edit is left for the owner.
  const nothingLeft = st.rule.applied || (!!(cs.look || cs.icon) && !cs.changes?.length);
  const said = !byHand ? o : nothingLeft ? { approvedToast: byHand.doneToast, approvedBy: byHand.doneBy, approvedByOwner: byHand.doneByOwner } : byHand;
  const owner = !!people.me?.admin;
  const open = !r.closed;
  const [declining, setDeclining] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState<false | "approve" | "changes">(false);
  const [showComments, setShowComments] = useState(false);
  // The suggested icon's image could not be read: it is no longer stored (or never was), so it cannot be used.
  const [iconGone, setIconGone] = useState(false);
  const summary = useMemo(() => proposalSummary(cs.html), [cs.html]);
  const outcome = proposalOutcome(cs, st, people.travelers.length);
  const changed = new Set((cs.changes ?? []).map((c) => c.target));
  const others = cs.affects.filter((a) => !changed.has(a));
  const decider = st.approvals.at(-1)?.user;

  const decide = async (decision: "approve" | "changes") => {
    setBusy(decision);
    // A suggested icon becomes the trip's icon before the approval is recorded: an approval never stands for an icon that was not set.
    if (decision === "approve" && cs.icon) {
      try {
        await api("PUT", "/api/trip/icon", { id: cs.icon });
        setPageIcon(cs.icon);
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) setIconGone(true);
        toast.error(e instanceof ApiError && e.status === 404 ? o.iconGone : o.iconFailed);
        setBusy(false);
        return;
      }
    }
    // The same for a suggested look (routine report, issue 53): approving saves it as the trip's look first. A gallery look is named by
    // its id, so its theme is read from the gallery; one that is no longer there cannot be approved.
    if (decision === "approve" && cs.look) {
      try {
        const theme = typeof cs.look === "string" ? (await api<TripLookState>("GET", "/api/trip/theme")).looks.find((l) => l.id === cs.look)?.theme : cs.look;
        if (!theme) throw new Error("no such gallery look");
        await api("PUT", "/api/trip/theme", { theme });
      } catch {
        toast.error(o.lookFailed);
        setBusy(false);
        return;
      }
    }
    try {
      await people.approve(cs.id, decision, decision === "changes" ? note.trim() || undefined : undefined, undefined, { toast: decision === "approve" ? said.approvedToast : o.declinedToast });
      setDeclining(false);
      setNote("");
    } catch {
      /* friendly toast from usePeople */
    } finally {
      setBusy(false);
    }
  };

  let status: string;
  if (r.applied || r.why === "owner-approved") status = decider ? said.approvedBy(decider) : said.approvedByOwner;
  else if (r.why === "owner-declined") status = decider ? o.declinedBy(decider) : o.declinedByOwner;
  else if (r.closed) status = o.dayPassed;
  else status = owner ? o.yours : o.theirs;
  const words = open ? closeWhen(r.closesAt, now) : undefined;

  return (
    <article id={cs.id} data-owner-review className="card flex scroll-mt-24 flex-col gap-4 p-4 shadow-card sm:p-5">
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="font-display text-xl leading-snug font-medium text-ink">{cs.title}</h3>
          <div className="mt-1 text-sm text-ink-3" title={cs.id}>
            <ProposedBy by={cs.proposed_by} date={fmtDate(cs.date, true)} fallback={t.collab.approval.proposal(fmtDate(cs.date, true))} />
          </div>
        </div>
        {outcome && (
          <span className="shrink-0 rounded-full px-2.5 py-1 text-xs font-semibold whitespace-nowrap" style={{ color: outcome.tone, background: outcome.soft }}>
            {outcome.label}
          </span>
        )}
      </header>

      <p
        className={clsx("flex items-start gap-2 text-copy leading-snug", r.passed ? "rounded-lg bg-positive-soft px-3 py-2 text-positive" : r.closed ? "rounded-lg bg-sunken px-3 py-2 text-ink-2" : "font-medium text-ink")}
        data-rule={r.state}
      >
        {r.passed ? <Check size={16} className="mt-0.5 shrink-0" aria-hidden /> : !r.closed && <Clock size={16} className="mt-0.5 shrink-0 text-ink-3" aria-hidden />}
        <span>
          {status}
          {words && <> {o.closesBy(words.by)}</>}
        </span>
      </p>
      {summary && <p className="-mt-1 text-copy leading-relaxed text-ink-2">{summary}</p>}

      {(cs.changes?.length || others.length > 0 || cs.look || cs.icon) && (
        <section aria-labelledby={`${uid}-what`} className="grid gap-2.5">
          <h4 id={`${uid}-what`} className="text-sm font-semibold text-ink">
            {o.whatChanges}
          </h4>
          {!!cs.changes?.length && (
            <ul className="grid gap-2" data-changes>
              {cs.changes.map((c) => {
                const before = c.from ?? currentValue(data, idx, c.target, c.field);
                const href = c.target.startsWith("/") ? c.target : idx.get(c.target)?.href;
                return (
                  <li key={`${c.target}:${c.field}`} className="rounded-xl border border-line p-3">
                    <div className="text-meta text-ink-3">
                      {href ? (
                        <Link to={href} className="hit font-medium text-ink-2 hover:text-ink">
                          {targetLabel(idx, c.target)}
                        </Link>
                      ) : (
                        <span className="font-medium text-ink-2">{targetLabel(idx, c.target)}</span>
                      )}
                      {changeFieldLabel(c.field) && <> · {changeFieldLabel(c.field)}</>}
                    </div>
                    <div className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-1 text-sm [overflow-wrap:anywhere]">
                      <span className="text-ink-3 line-through decoration-ink-3/50" data-before>
                        <span className="sr-only">{o.now}: </span>
                        {before ?? o.nothingYet}
                      </span>
                      <ArrowRight size={14} className="shrink-0 self-center text-ink-3" aria-hidden />
                      <span className="font-semibold text-ink" data-after>
                        <span className="sr-only">{o.becomes}: </span>
                        {c.to}
                      </span>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          {others.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              {!!cs.changes?.length && <span className="text-meta text-ink-3">{o.alsoTouches}</span>}
              {others.map((a) => {
                const to = a.startsWith("/") ? a : idx.get(a)?.href;
                const chip = "inline-flex min-h-9 max-w-full items-center rounded-full bg-sunken px-3 py-1 text-sm text-ink-2";
                return to ? (
                  <Link key={a} to={to} title={a} className={clsx(chip, "press hit hover:text-ink")}>
                    <span className="truncate">{targetLabel(idx, a)}</span>
                  </Link>
                ) : (
                  <span key={a} className={chip} title={a}>
                    <span className="truncate">{targetLabel(idx, a)}</span>
                  </span>
                );
              })}
            </div>
          )}
          {cs.look && (
            <div className="flex flex-wrap items-center gap-3 rounded-xl border border-line p-3" data-look>
              <Palette size={18} className="shrink-0 text-ink-3" aria-hidden />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2 text-sm font-medium text-ink">
                  {typeof cs.look === "string" ? o.lookGallery(cs.look) : o.look}
                  {typeof cs.look !== "string" && <LookSwatches theme={cs.look} />}
                  {typeof cs.look !== "string" && <LookArt theme={cs.look} />}
                </div>
                <p className="mt-0.5 text-meta text-ink-3">{!owner ? o.lookTheirs : open ? o.lookHelp : o.lookAgain}</p>
              </div>
              {owner && (open || r.passed) && (
                <Link to={`/look?suggestion=${encodeURIComponent(cs.id)}`} className="btn btn-secondary btn-sm">
                  {o.openInPicker}
                </Link>
              )}
            </div>
          )}
          {cs.icon && (
            <div className="flex flex-wrap items-center gap-3 rounded-xl border border-line p-3" data-icon={iconGone ? "gone" : cs.icon}>
              {iconGone ? (
                <span className="grid size-16 shrink-0 place-items-center rounded-xl bg-sunken text-ink-3">
                  <ImageOff size={20} aria-hidden />
                </span>
              ) : (
                <img src={iconImageUrl(cs.icon, 192)} alt={o.iconAlt} width={64} height={64} className="size-16 shrink-0 rounded-xl border border-line object-cover" onError={() => setIconGone(true)} />
              )}
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium text-ink">{o.icon}</div>
                <p className="mt-0.5 text-meta text-ink-3">{iconGone ? o.iconGone : owner ? o.iconHelp : o.iconTheirs}</p>
              </div>
            </div>
          )}
        </section>
      )}

      {owner &&
        open &&
        !people.readOnly &&
        (declining ? (
          <div className="grid gap-2 border-t border-line pt-3">
            <label className="label" htmlFor={`${uid}-why`}>
              {o.declineWhy}
            </label>
            <textarea id={`${uid}-why`} rows={2} autoFocus className="field py-2" value={note} onChange={(e) => setNote(e.target.value)} placeholder={o.declinePlaceholder} />
            <div className="flex justify-end gap-2">
              <button type="button" className="btn btn-ghost" onClick={() => setDeclining(false)}>
                {t.common.cancel}
              </button>
              <button type="button" className="btn btn-primary" disabled={!!busy} onClick={() => void decide("changes")}>
                {busy === "changes" ? o.declining : o.confirmDecline}
              </button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
            <button type="button" className="btn btn-primary" disabled={!!busy || (!!cs.icon && iconGone)} onClick={() => void decide("approve")}>
              <Check size={16} aria-hidden /> {busy === "approve" ? o.approving : cs.icon ? o.approveIcon : cs.look ? o.approveLook : o.approve}
            </button>
            <button type="button" className="btn btn-secondary" disabled={!!busy} onClick={() => setDeclining(true)}>
              <X size={16} aria-hidden /> {o.decline}
            </button>
          </div>
        ))}
      {owner && open && people.readOnly && <p className="text-xs text-ink-3">{t.collab.approval.offline}</p>}

      {cs.html && (
        <div className="-my-1 border-y border-line">
          <Disclosure title={t.collab.approval.readFull}>
            <DocContent html={cs.html} tasks={false} className="prose-sm pb-3" />
          </Disclosure>
        </div>
      )}

      <div className="flex items-center">
        <button
          type="button"
          onClick={() => setShowComments((v) => !v)}
          aria-expanded={showComments}
          className={clsx("press hit inline-flex h-9 items-center gap-1.5 rounded-full border px-3 text-meta", showComments ? "border-ink-3 text-ink" : "border-line text-ink-3 hover:text-ink-2")}
        >
          <MessageCircle size={14} aria-hidden />
          <span>{t.collab.approval.discuss}</span>
        </button>
      </div>
      {showComments && <CommentThread targetId={cs.id} alsoShow={cs.backlog_ids} />}
    </article>
  );
}
