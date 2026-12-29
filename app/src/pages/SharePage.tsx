import { Camera, ImageOff } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { BacklogComposer } from "@/components/collab/BacklogComposer";
import { openJournalComposer } from "@/components/journal/PhotoButton";
import { t } from "@/i18n";
import { usePhase } from "@/lib/phase";
import { track } from "@/lib/track";

const SHARE_CACHE = "share-target";

/** The pictures public/sw-share.js kept for this share, read once and then deleted. */
async function takeSharedFiles(n: number): Promise<File[]> {
  if (!n || typeof caches === "undefined") return [];
  try {
    const cache = await caches.open(SHARE_CACHE);
    const files: File[] = [];
    for (let i = 0; i < n; i++) {
      const res = await cache.match(`/share-files/${i}`);
      if (!res) continue;
      const blob = await res.blob();
      files.push(new File([blob], decodeURIComponent(res.headers.get("x-file-name") ?? "photo"), { type: blob.type }));
    }
    for (const k of await cache.keys()) await cache.delete(k);
    return files;
  } catch {
    return [];
  }
}

/**
 * What the person shared into the app: a link or text becomes an idea in one tap; pictures go to the journal.
 * After the trip Ideas is archived, so a link is kept only on purpose, as an idea for next time, or dismissed.
 */
export default function SharePage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const c = t.capture.share;
  const wanted = Math.min(Number(params.get("files")) || 0, 10);
  const text = [params.get("title"), params.get("text"), params.get("url")]
    .filter((x): x is string => !!x)
    .filter((x, i, all) => all.findIndex((y) => y === x || y.includes(x)) === i)
    .join("\n")
    .trim();
  const [files, setFiles] = useState<File[] | null>(wanted ? null : []);
  const [added, setAdded] = useState(false);
  const after = usePhase().mode === "after";
  const [keep, setKeep] = useState(false);

  useEffect(() => {
    let live = true;
    if (wanted) takeSharedFiles(wanted).then((f) => live && setFiles(f));
    return () => {
      live = false;
    };
  }, [wanted]);

  const received = useMemo(() => (files?.length ? "image" : text ? "link" : null), [files, text]);
  useEffect(() => {
    if (received) track("share.receive", { detail: received });
  }, [received]);

  const urls = useMemo(() => (files ?? []).map((f) => URL.createObjectURL(f)), [files]);
  useEffect(() => () => urls.forEach((u) => URL.revokeObjectURL(u)), [urls]);

  const empty = files !== null && !files.length && !text;
  return (
    <div className="mx-auto max-w-xl">
      <h1 className="font-display text-display font-medium text-ink">{c.title}</h1>

      {empty && !wanted && <p className="mt-4 text-sm text-ink-2">{params.get("error") ? c.lost : c.nothing}</p>}

      {text && !added && after && !keep && (
        <section className="mt-5 grid gap-3" aria-label={c.afterTitle}>
          <p className="text-sm text-ink-2">{c.afterBody}</p>
          <p className="rounded-xl bg-sunken px-3 py-2 text-sm break-words text-ink">{text}</p>
          <div>
            <button type="button" className="btn btn-secondary min-h-11" onClick={() => setKeep(true)}>
              {c.keepForNextTime}
            </button>
          </div>
        </section>
      )}
      {text && !added && (!after || keep) && (
        <section className="mt-5" aria-label={after ? c.keepForNextTime : c.addIdea}>
          <h2 className="subhead mb-2">{after ? c.keepForNextTime : c.addIdea}</h2>
          <BacklogComposer bare initialText={text} heading={after ? c.keepForNextTime : c.addIdea} onAdded={() => setAdded(true)} />
        </section>
      )}
      {added && (
        <p className="mt-5 text-sm text-positive" role="status">
          {after ? c.keptForNextTime : c.done}{" "}
          <Link to="/backlog" className="hit underline underline-offset-2">
            {c.seeIdeas}
          </Link>
        </p>
      )}

      {!!files?.length && (
        <section className="mt-6" aria-label={c.photos(files.length)}>
          <h2 className="subhead mb-2">{c.photos(files.length)}</h2>
          <ul className="grid grid-cols-3 gap-2">
            {urls.map((u) => (
              <li key={u} className="aspect-square overflow-hidden rounded-lg bg-sunken">
                <img src={u} alt="" className="size-full object-cover" />
              </li>
            ))}
          </ul>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" className="btn btn-primary h-11" onClick={() => openJournalComposer({ files })}>
              <Camera size={16} aria-hidden /> {c.addJournal}
            </button>
          </div>
        </section>
      )}

      {files === null && <p className="mt-4 text-sm text-ink-3">{c.sending}</p>}
      {files && !files.length && wanted > 0 && (
        <p className="mt-4 flex items-center gap-1.5 text-sm text-ink-3">
          <ImageOff size={16} aria-hidden /> {c.lost}
        </p>
      )}
      <button type="button" className="btn btn-ghost mt-6 h-11" onClick={() => navigate("/", { replace: true })}>
        {c.discard}
      </button>
    </div>
  );
}
