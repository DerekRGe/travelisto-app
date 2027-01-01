/**
 * The trip journal: travelers post from the road, each post linked to the plan where it can be; family read, react
 * and reply. The page is the feed: Latest (newest added first, the family's default) or By day, with what's new since
 * the reader's last visit marked. "+ Entry" opens the app's one composer (components/journal/JournalComposerHost).
 */
import clsx from "clsx";
import { Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { JournalPostCard, useMoveToComment } from "@/components/family/JournalPostCard";
import { reopenJournalDraft } from "@/components/journal/JournalComposerHost";
import { EmptyState } from "@/components/EmptyState";
import { RoleEmptyState } from "@/components/RoleEmptyState";
import { NotifyPrompt } from "@/components/NotifyPrompt";
import { PageHeader, SectionTitle } from "@/components/PageHeader";
import { SkeletonList } from "@/components/Skeleton";
import { Segmented } from "@/components/ui/Segmented";
import { t } from "@/i18n";
import { fmtDay } from "@/lib/dates";
import { type QueuedPost, useJournal } from "@/lib/journal";
import { openJournalComposer, useJournalComposer } from "@/lib/journal-composer";
import { type JournalOrder, lastSeen, markJournalSeen, newestIn, useJournalOrder } from "@/lib/journal-social";
import { usePeople } from "@/lib/people";
import { toast } from "@/lib/toast";
import { viewingAsFamily } from "@/lib/view-as";
import type { JournalPost } from "@/shared/api";
import { tripReadOnly } from "@/shared/api";

type JournalApi = ReturnType<typeof useJournal>;

/** Why a post was refused, in words that say what to do. */
function refusalReason(status: number | undefined): string {
  const j = t.family.journal;
  if (status === 413) return j.refusedTooLarge;
  if (status === 415) return j.refusedType;
  if (status === 409) return j.refusedConflict;
  if (status === 404) return j.refusedGone;
  if (status === 400 || status === 422) return j.refusedInvalid;
  return j.refusedOther;
}

/** One waiting post: what's really happening with it, and what can be done. Discard never reads as removing what's already online. */
function WaitingPost({ post, journal, connection, onEdit }: { post: QueuedPost; journal: JournalApi; connection: string; onEdit: (id: string) => void }) {
  const j = t.family.journal;
  const sending = journal.delivery.sending === post.id;
  const stuck = !post.refused && journal.delivery.state !== "sending" && journal.delivery.state !== "idle";
  // Sends only start for a confirmed account: until then the connection is what it's waiting for.
  const state = journal.delivery.state === "idle" && connection !== "online" ? (connection === "signed-out" ? "signin" : "offline") : journal.delivery.state;
  const left = post.photos.length;
  const title = post.target
    ? post.refused
      ? j.partialRefused(left)
      : t.journal.addingTo(post.target_author ?? "")
    : post.refused
      ? post.published
        ? j.partialRefused(left)
        : j.refused
      : post.published
        ? j.partialWaiting(left)
        : j.status[sending ? "sending" : state];
  const detail = post.refused ? `${refusalReason(post.refused_status)}${post.published ? ` ${j.alreadyOnline}` : ""}` : post.published ? `${j.status[state]} ${j.alreadyOnline}` : null;
  return (
    <div className="card flex flex-wrap items-center justify-between gap-3 p-4 text-sm">
      <div className="min-w-0 basis-52 grow">
        <div className="font-semibold">{title}</div>
        {detail && <div className="text-ink-2">{detail}</div>}
        <div className="truncate text-ink-2">{[fmtDay(post.trip_date), post.body].filter(Boolean).join(" · ")}</div>
      </div>
      <div className="flex flex-wrap gap-2">
        {post.refused && (
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => void journal.retry(post.id)}>
            {j.retry}
          </button>
        )}
        {!post.refused && stuck && (
          <button type="button" className="btn btn-secondary btn-sm" onClick={journal.retryNow}>
            {j.tryNow}
          </button>
        )}
        {post.refused && !post.published && (
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => onEdit(post.id)}>
            {j.edit}
          </button>
        )}
        {!sending && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void journal.discard(post.id)}>
            {post.published ? j.leaveOutPhotos : j.discard}
          </button>
        )}
      </div>
    </div>
  );
}

/** Newest first, under the trip day each post is filed on. */
export function byDay(posts: JournalPost[]) {
  const days = new Map<string, JournalPost[]>();
  for (const p of [...posts].sort((a, b) => b.trip_date.localeCompare(a.trip_date) || b.created_at.localeCompare(a.created_at))) days.set(p.trip_date, [...(days.get(p.trip_date) ?? []), p]);
  return [...days];
}
/** Newest added first. */
export const latestFirst = (posts: JournalPost[]) => [...posts].sort((a, b) => b.created_at.localeCompare(a.created_at));

/** Posts by others added after the reader's marker. Someone who has never looked has nothing "new". */
export const isNewSince = (since: string | null | undefined) => (p: JournalPost) => !!since && !p.mine && p.created_at > since;

/**
 * The reader's "last seen", as it was when the page opened (so the divider stays put while they read), and moving
 * it forward to what's on screen. A preview and "View as family" leave the marker alone.
 */
function useSince(posts: JournalPost[] | undefined, server: ReturnType<typeof useJournal>["seen"]) {
  const { viewer } = usePeople();
  const [since, setSince] = useState<string | null | undefined>(undefined);
  const marked = useRef<string | null>(null);
  useEffect(() => {
    if (!posts) return;
    if (since === undefined) setSince(lastSeen(viewer?.email, server).feed);
    const newest = newestIn(posts).feed;
    if (!viewer?.email || tripReadOnly(viewer) || viewingAsFamily() || (newest && newest === marked.current)) return;
    marked.current = newest ?? "";
    void markJournalSeen(viewer.email, { ...(newest ? { feed: newest } : {}), activity: new Date().toISOString() });
  }, [posts, server, since, viewer]);
  return since;
}

export default function JournalPage() {
  const { isFamily, viewer, accountGeneration, connection, refresh } = usePeople();
  const journal = useJournal({ owner: viewer?.email, role: viewer?.role, generation: accountGeneration, canPost: !isFamily && !tripReadOnly(viewer), confirmed: connection === "online", onOwnerMismatch: refresh });
  const composer = useJournalComposer();
  const [order, setOrder] = useJournalOrder(isFamily);
  const since = useSince(journal.posts, journal.seen);
  const j = t.family.journal;
  const moveFor = useMoveToComment();
  const remove = async (id: string) => {
    try {
      await journal.remove(id);
    } catch {
      toast.error(j.deleteFailed);
    }
  };
  const removePhoto = async (postId: string, photoId: string) => {
    try {
      await journal.removePhoto(postId, photoId);
    } catch {
      toast.error(t.journal.removePhotoFailed);
    }
  };
  const canCompose = journal.canCompose && composer.available;
  const edit = async (id: string) => {
    if (composer.composing) {
      toast.error(j.finishDraftFirst);
      openJournalComposer();
      return;
    }
    if (await journal.editRefused(id)) reopenJournalDraft();
  };
  // Phones post through the Add button (its Photo opens this same composer), so the page's own "+ Post" is for laptops only.
  const newEntry = (
    <button type="button" className="btn btn-primary hidden lg:inline-flex" aria-label={j.newEntryLabel} aria-haspopup="dialog" onClick={() => openJournalComposer()}>
      <Plus size={18} aria-hidden /> {j.newEntry}
    </button>
  );
  const empty = journal.posts?.length === 0 && journal.waiting.length === 0;
  const fresh = isNewSince(since);
  const newCount = journal.posts?.filter(fresh).length ?? 0;
  const card = (p: JournalPost, showDay: boolean) => (
    <JournalPostCard
      key={p.id}
      post={p}
      showDay={showDay}
      isNew={fresh(p)}
      onDelete={p.mine && !isFamily ? () => void remove(p.id) : undefined}
      onMoveToComment={moveFor(p)}
      onRemovePhoto={isFamily ? undefined : (photo) => void removePhoto(p.id, photo)}
    />
  );
  const latest = journal.posts ? latestFirst(journal.posts) : [];
  const newOnes = latest.filter(fresh);
  const rest = latest.filter((p) => !fresh(p));
  return (
    <>
      <PageHeader word="journal" title={t.shell.nav.journal.label} about={isFamily ? j.ledeFamily : j.ledeTravelers} phoneLede="line" actions={canCompose && journal.posts && !empty ? newEntry : undefined} />
      <div className={clsx("space-y-4", !empty && "max-w-2xl")}>
        {isFamily && <NotifyPrompt />}
        {canCompose && composer.composing && !composer.open && (
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-y border-line py-2.5 text-sm">
            <span className="text-ink-2">{j.draftWaiting}</span>
            <button type="button" className="btn btn-ghost btn-sm -mr-2 font-semibold text-accent" onClick={() => openJournalComposer()}>
              {j.continueEntry}
            </button>
          </div>
        )}
        {journal.waiting.map((p) => (
          <WaitingPost key={p.id} post={p} journal={journal} connection={connection} onEdit={(id) => void edit(id)} />
        ))}
        {!journal.posts && !journal.failed && <SkeletonList />}
        {journal.failed && !journal.posts && <EmptyState compact title={j.loadFailed} />}
        {/* One step: the page's own "Post" button waits until there is a post, so the empty page never offers the same thing twice (S-F24). */}
        {empty && (
          <RoleEmptyState
            words={t.empty.journal}
            step={(label) =>
              canCompose &&
              !composer.composing && (
                <button type="button" className="btn btn-secondary" onClick={() => openJournalComposer()}>
                  <Plus size={16} aria-hidden /> {label}
                </button>
              )
            }
          />
        )}
        {!!journal.posts?.length && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Segmented<JournalOrder>
              label={t.journal.order}
              value={order}
              onChange={setOrder}
              options={[
                { id: "latest", label: t.journal.latest },
                { id: "by-day", label: t.journal.byDay },
              ]}
            />
            {order === "by-day" && newCount > 0 && (
              <p className="text-sm font-medium text-accent" role="status">
                {t.journal.newSince(newCount)}
              </p>
            )}
          </div>
        )}
        {journal.posts && order === "latest" && (
          <>
            {newOnes.length > 0 && (
              <section aria-label={t.journal.newSince(newOnes.length)} className="space-y-3">
                <SectionTitle>{t.journal.newSince(newOnes.length)}</SectionTitle>
                {newOnes.map((p) => card(p, true))}
              </section>
            )}
            {rest.length > 0 && (
              <section aria-label={newOnes.length ? t.journal.earlier : undefined} className="space-y-3">
                {newOnes.length > 0 && <SectionTitle>{t.journal.earlier}</SectionTitle>}
                {rest.map((p) => card(p, true))}
              </section>
            )}
          </>
        )}
        {journal.posts &&
          order === "by-day" &&
          byDay(journal.posts).map(([date, posts]) => (
            <section key={date} className="space-y-3 pt-2 first:pt-0">
              <SectionTitle
                aside={
                  <Link to={`/itinerary/${date}`} className="hit underline">
                    {t.family.now.openDay}
                  </Link>
                }
              >
                {fmtDay(date)}
              </SectionTitle>
              {posts.map((p) => card(p, false))}
            </section>
          ))}
      </div>
    </>
  );
}
