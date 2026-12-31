import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "react-router";
import { FeatureScaffold } from "@/components/FeatureScaffold";
import { LoadError } from "@/components/LoadError";
import { SkeletonList } from "@/components/Skeleton";
import { isReadable, LookPicker, type GallerySave, type LookStart } from "@/components/look/LookPicker";
import { TripIconSection } from "@/components/look/TripIconSection";
import { t } from "@/i18n";
import { ApiError, api } from "@/lib/people-api";
import { usePeople } from "@/lib/people";
import { toast } from "@/lib/toast";
import { useContent } from "@/lib/content";
import type { GalleryLook, TripLookState } from "@/shared/portal";
import type { Theme } from "@/shared/theme";
import { NEUTRAL_THEME } from "@/shared/theme-presets";

const CURRENT = "current";
const PLAIN = "plain";
const SUGGESTED = "suggested";

const startOf = (l: GalleryLook): LookStart => ({ key: l.id, name: l.name, theme: l.theme, tag: l.mine ? "mine" : l.builtIn ? "builtIn" : undefined });

/**
 * The look a proposal suggests (roadmap 5.8), as a start: `/look?suggestion=<change set id>` opens the picker on it. A whole theme
 * starts as itself; a gallery look's id starts as that gallery look. Undefined when there is none, or the gallery has no such look.
 */
export function suggestedStart(look: Theme | string | undefined, looks: GalleryLook[], name: string): LookStart | undefined {
  if (!look) return undefined;
  if (typeof look !== "string") return { key: SUGGESTED, name, theme: look };
  const l = looks.find((g) => g.id === look);
  return l ? { ...startOf(l), key: SUGGESTED, name: `${name}: ${l.name}` } : undefined;
}

/**
 * Look (roadmap 4.2): the trip owner's theme picker, the same one the new-trip form uses. Starts from the trip's own look; Save writes the
 * whole look through `PUT /api/trip/theme`, which checks it with the shared theme schema. Every page, the manifest and the icons are
 * served the new look from the next request: this page does not repaint the app under the person, they see it on the next load.
 * A phone holding an offline copy of the page keeps the old look until it next reaches the network (the page is network-first).
 * From the owner's review card, `?suggestion=<change set id>` starts the picker on the look that proposal suggests: nothing is saved
 * until the owner presses Save here. Below the look, the trip's icon (roadmap 5.13, TripIconSection): the owner's own image, or the seal.
 */
export default function LookPage() {
  const people = usePeople();
  const owner = !!people.me?.admin;
  const tx = t.look;
  const [state, setState] = useState<TripLookState | null>(null);
  const [failed, setFailed] = useState(false);
  const [theme, setTheme] = useState<Theme | null>(null);
  const [startKey, setStartKey] = useState(CURRENT);
  const [added, setAdded] = useState<GalleryLook[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [params] = useSearchParams();
  const { data: content } = useContent();
  const suggestionId = params.get("suggestion");
  const suggestion = suggestionId ? content?.changesets.find((c) => c.id === suggestionId)?.look : undefined;
  const suggested = state ? suggestedStart(suggestion, [...state.looks, ...added], tx.suggested) : undefined;

  // Counts the loads of the trip's look: each one resets the picker to it, so the suggestion is applied again after each.
  const [loads, setLoads] = useState(0);
  const load = useCallback(async () => {
    try {
      const s = await api<TripLookState>("GET", "/api/trip/theme");
      setState(s);
      setTheme(s.theme);
      setStartKey(CURRENT);
      setFailed(false);
      setLoads((n) => n + 1);
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => {
    if (owner) void load();
  }, [owner, load]);
  // Opened from a proposal: start on its suggested look once the trip's look has loaded. Applied once per load, never after a
  // save or the owner's own choice: a late second load (React runs effects twice in development) must not undo it.
  const [appliedAt, setAppliedAt] = useState(0);
  useEffect(() => {
    if (!suggested || loads === 0 || appliedAt === loads) return;
    setAppliedAt(loads);
    setTheme(suggested.theme);
    setStartKey(SUGGESTED);
  }, [suggested, loads, appliedAt]);

  const starts: LookStart[] = state
    ? [...(suggested ? [suggested] : []), { key: CURRENT, name: tx.current, theme: state.theme }, { key: PLAIN, name: tx.plain, theme: NEUTRAL_THEME, tag: "builtIn" }, ...[...state.looks, ...added].map(startOf)]
    : [];

  const save = async () => {
    if (!theme) return;
    setBusy(true);
    setMessage(null);
    try {
      const r = await api<{ theme: Theme }>("PUT", "/api/trip/theme", { theme });
      setState((s) => (s ? { ...s, theme: r.theme } : s));
      setMessage({ ok: true, text: tx.saved });
      toast.success(tx.saved);
    } catch (e) {
      setMessage({ ok: false, text: e instanceof ApiError && e.fromWorker && e.code === "contrast" ? tx.needsReadable : tx.saveFailed });
    } finally {
      setBusy(false);
    }
  };

  const saveToGallery: GallerySave = async (name, th) => {
    try {
      const l = await api<GalleryLook>("POST", "/api/portal/themes", { name, theme: th });
      setAdded((a) => [...a, l]);
      return { ok: true, started: startOf(l) };
    } catch (e) {
      const code = e instanceof ApiError ? e.code : undefined;
      const field = e instanceof ApiError ? ((e.body as { fields?: Record<string, string> } | undefined)?.fields?.name ?? "") : "";
      return { ok: false, message: code === "too_many" ? tx.galleryLimit : code === "rate_limited" ? tx.galleryBusy : code === "name" ? (tx.nameErrors[field] ?? tx.galleryFailed) : e instanceof ApiError && e.status === 403 ? tx.galleryNotAllowed : tx.galleryFailed };
    }
  };

  const changed = !!theme && !!state && JSON.stringify(theme) !== JSON.stringify(state.theme);
  const readable = !!theme && isReadable(theme);

  return (
    <FeatureScaffold group="look" about={tx.lede}>
      {!owner ? (
        <p className="text-ink-2">{tx.ownersOnly}</p>
      ) : !state || !theme ? (
        failed ? (
          <LoadError message={tx.loadFailed} onRetry={() => void load()} />
        ) : (
          <SkeletonList rows={3} rowClassName="h-24" />
        )
      ) : (
        <div className="grid max-w-5xl gap-5">
          <LookPicker
            text={tx}
            starts={starts}
            theme={theme}
            startKey={startKey}
            onChange={(next, key) => (setTheme(next), setStartKey(key), setMessage(null))}
            saveToGallery={state.canSave ? saveToGallery : undefined}
            wide
            stickyClassName="top-[calc(var(--header-row,3.5rem)+env(safe-area-inset-top)+var(--dev-bar-h,0px))] lg:top-[calc(1rem+var(--dev-bar-h,0px))]"
          />
          {/* Save stays in view, above the phone's tab bar, and says whether there is anything to save (O-F14). */}
          <div className="sticky bottom-[calc(var(--tabbar-h)+env(safe-area-inset-bottom))] z-20 flex flex-wrap items-center justify-between gap-3 border-t border-line bg-paper/95 py-3 backdrop-blur lg:bottom-0" data-testid="look-save-bar">
            {message ? (
              <p role={message.ok ? "status" : "alert"} className={message.ok ? "min-w-0 text-sm text-positive" : "min-w-0 text-sm problem"}>
                {message.text}
              </p>
            ) : (
              <p className="min-w-0 text-meta text-ink-3">{!changed ? tx.unchanged : !readable ? tx.needsReadable : tx.unsaved}</p>
            )}
            <button type="button" className="btn btn-primary ml-auto" disabled={busy || !changed || !readable || !people.online || people.readOnly} onClick={() => void save()}>
              {busy ? tx.saving : tx.save}
            </button>
          </div>
          <TripIconSection icon={state.icon} theme={state.theme} disabled={!people.online || people.readOnly} onChange={(icon) => setState((s) => (s ? { ...s, icon } : s))} />
        </div>
      )}
    </FeatureScaffold>
  );
}
