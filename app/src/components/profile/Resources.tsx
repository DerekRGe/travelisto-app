/**
 * A trip's resources in the interface (roadmap 5.6): the link form shared by the setup form's "Links and files" step and the Trip profile
 * page, a file picker that checks type and size before anything is sent, and the profile page's list (`ResourcesPanel`). Words come in
 * as `text` (the portal cannot load the trip app's catalogue).
 */
import { Download, ExternalLink, Paperclip, Plus, X } from "lucide-react";
import { useCallback, useEffect, useId, useState } from "react";
import { isWebUrl, RESOURCE_ACCEPT, RESOURCE_FILE_TYPES, RESOURCE_MAX_BYTES, type TripResource } from "@/shared/trip-resources";
import type { ProfileText } from "./ProfileFields";
import { iconOnly } from "@/components/ui/iconOnly";

type Words = ProfileText;
export interface LinkDraft {
  url: string;
  title: string | null;
  note: string | null;
}

/** An address and what it is, added with a button; an address that is not http or https is refused beside the field. */
export function LinkAdder({ text, onAdd, disabled, busy }: { text: Words; onAdd: (l: LinkDraft) => void | Promise<boolean | undefined>; disabled?: boolean; busy?: boolean }) {
  const r = text.resources;
  const id = useId();
  const [url, setUrl] = useState("");
  const [note, setNote] = useState("");
  const [bad, setBad] = useState(false);
  const add = async () => {
    const u = url.trim();
    if (!isWebUrl(u)) {
      setBad(true);
      return;
    }
    setBad(false);
    const ok = await onAdd({ url: u, title: null, note: note.trim() || null });
    if (ok !== false) {
      setUrl("");
      setNote("");
    }
  };
  const enter = (e: React.KeyboardEvent) => {
    // Enter adds the link; it must not also submit the form around it.
    if (e.key === "Enter") {
      e.preventDefault();
      void add();
    }
  };
  return (
    <div className="grid gap-3">
      <div className="grid gap-1">
        <label className="label" htmlFor={`${id}-url`}>
          {r.link}
        </label>
        <p id={`${id}-url-help`} className="text-meta text-ink-3">
          {r.linkHelp}
        </p>
        <input id={`${id}-url`} className="field" type="url" inputMode="url" autoComplete="off" maxLength={2000} value={url} disabled={disabled} onChange={(e) => setUrl(e.target.value)} onKeyDown={enter} aria-invalid={bad} aria-describedby={`${id}-url-help${bad ? ` ${id}-url-err` : ""}`} />
        {bad && (
          <p id={`${id}-url-err`} role="alert" className="text-sm problem">
            {r.badLink}
          </p>
        )}
      </div>
      <div className="grid gap-1">
        <label className="label" htmlFor={`${id}-note`}>
          {r.linkNote} <span className="font-normal text-ink-3">({text.optional})</span>
        </label>
        <input id={`${id}-note`} className="field" autoComplete="off" maxLength={500} value={note} disabled={disabled} onChange={(e) => setNote(e.target.value)} onKeyDown={enter} />
      </div>
      <div>
        <button type="button" className="btn btn-secondary" disabled={disabled || busy} onClick={() => void add()}>
          <Plus size={16} aria-hidden /> {r.addLink}
        </button>
      </div>
    </div>
  );
}

/** The problem with a picked file, in words, or null when it can be sent. */
export function fileProblem(f: File, text: Words): string | null {
  if (f.size > RESOURCE_MAX_BYTES) return text.resources.tooBig(f.name);
  if (!(RESOURCE_FILE_TYPES as readonly string[]).includes(f.type)) return text.resources.wrongType(f.name);
  return null;
}

/**
 * A file picker for resources: several at once; each one that cannot be sent is named and left out. Drawn as the app's own secondary
 * button, not the browser's "Choose files" box (roadmap D.13, P-F20, O-F19): the input itself is visually hidden inside the button's
 * label, so it keeps its name, its keyboard focus (the label shows the ring) and the system's file chooser. The caller lists what was picked.
 */
export function FilePicker({ text, onPick, disabled }: { text: Words; onPick: (files: File[]) => void; disabled?: boolean }) {
  const id = useId();
  const [problems, setProblems] = useState<string[]>([]);
  return (
    <div className="grid justify-items-start gap-2">
      <p id={`${id}-files-help`} className="text-meta text-ink-3">
        {text.resources.filesHelp}
      </p>
      <label className={`btn btn-secondary has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent ${disabled ? "pointer-events-none opacity-50" : "cursor-pointer"}`}>
        <Paperclip size={16} aria-hidden /> {text.resources.addFiles}
        <input
        id={`${id}-files`}
        type="file"
        multiple
        accept={RESOURCE_ACCEPT}
        disabled={disabled}
        aria-describedby={`${id}-files-help`}
        className="sr-only"
        onChange={(e) => {
          const all = [...(e.target.files ?? [])];
          setProblems(all.map((f) => fileProblem(f, text)).filter((p): p is string => Boolean(p)));
          onPick(all.filter((f) => !fileProblem(f, text)));
          e.target.value = "";
        }}
        />
      </label>
      {problems.map((p) => (
        <p key={p} role="alert" className="text-sm problem">
          {p}
        </p>
      ))}
    </div>
  );
}

const sizeOf = (n: number | null) => (n === null ? "" : n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / (1024 * 1024)).toFixed(1)} MB`);

/** A saved resource in a list: a link opens in a new tab, a file downloads; its note beneath. */
export function ResourceRow({ r, text, onRemove, disabled }: { r: TripResource; text: Words; onRemove?: () => void; disabled?: boolean }) {
  const name = r.kind === "link" ? (r.title ?? r.url ?? "") : (r.title ?? "file");
  return (
    <li className="card flex items-start gap-3 p-3">
      <div className="min-w-0 flex-1">
        {r.kind === "link" ? (
          <a href={r.url ?? undefined} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-semibold [overflow-wrap:anywhere]">
            {name} <ExternalLink size={14} aria-hidden className="shrink-0" />
          </a>
        ) : (
          <a href={`/api/trip/resources/${encodeURIComponent(r.id)}/file`} download={name} className="inline-flex items-center gap-1 font-semibold [overflow-wrap:anywhere]">
            {name} <Download size={14} aria-hidden className="shrink-0" />
            <span className="sr-only">{text.resources.download}</span>
          </a>
        )}
        {r.kind === "file" && <span className="ml-2 text-meta text-ink-3">{sizeOf(r.size)}</span>}
        {r.note && <p className="text-meta text-ink-2 [overflow-wrap:anywhere]">{r.note}</p>}
      </div>
      {onRemove && (
        <button type="button" className="btn btn-ghost btn-sm" disabled={disabled} aria-label={text.resources.remove(name)} title={text.resources.remove(name)} {...iconOnly("remove")} onClick={onRemove}>
          <X size={16} aria-hidden />
        </button>
      )}
    </li>
  );
}

interface PanelProps {
  text: Words;
  /** GET/POST/DELETE through the app's own API helper. */
  call: <T>(method: string, url: string, body?: unknown, raw?: { body: Blob; type: string }) => Promise<T>;
  canAdd: boolean;
  canRemove: boolean;
  notify: (ok: boolean, words: string) => void;
}

/** The Trip profile page's "Links and files": the list, a link to add, files to add (travelers and owners), and Remove (owners). */
export function ResourcesPanel({ text, call, canAdd, canRemove, notify }: PanelProps) {
  const r = text.resources;
  const [list, setList] = useState<TripResource[] | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try {
      setList((await call<{ resources: TripResource[] }>("GET", "/api/trip/resources")).resources);
    } catch {
      setList([]);
    }
  }, [call]);
  useEffect(() => {
    void load();
  }, [load]);

  const addLink = async (l: LinkDraft) => {
    setBusy(true);
    try {
      const made = await call<TripResource>("POST", "/api/trip/resources", l);
      setList((x) => [made, ...(x ?? [])]);
      notify(true, r.added);
      return true;
    } catch {
      notify(false, r.addFailed);
      return false;
    } finally {
      setBusy(false);
    }
  };
  const addFiles = async (files: File[]) => {
    setBusy(true);
    let failed = 0;
    for (const f of files) {
      try {
        const made = await call<TripResource>("POST", `/api/trip/resources?filename=${encodeURIComponent(f.name)}`, undefined, { body: f, type: f.type });
        setList((x) => [made, ...(x ?? [])]);
      } catch {
        failed++;
      }
    }
    setBusy(false);
    if (failed) notify(false, r.addFailed);
    else if (files.length) notify(true, r.added);
  };
  const remove = async (id: string) => {
    setBusy(true);
    try {
      await call("DELETE", `/api/trip/resources/${encodeURIComponent(id)}`);
      setList((x) => (x ?? []).filter((y) => y.id !== id));
      notify(true, r.removed);
    } catch {
      notify(false, r.removeFailed);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="grid gap-4" aria-labelledby="resources-heading">
      <h2 id="resources-heading" className="font-display text-xl font-medium text-ink">
        {r.title}
      </h2>
      <p className="text-copy text-ink-2">{r.panelLede}</p>
      {list && list.length === 0 && <p className="text-ink-2">{r.none}</p>}
      {list && list.length > 0 && (
        <ul className="grid gap-2" aria-label={r.title}>
          {list.map((x) => (
            <ResourceRow key={x.id} r={x} text={text} disabled={busy} onRemove={canRemove ? () => void remove(x.id) : undefined} />
          ))}
        </ul>
      )}
      {canAdd && (
        <>
          <LinkAdder text={text} onAdd={addLink} busy={busy} />
          <FilePicker text={text} onPick={(f) => void addFiles(f)} disabled={busy} />
          {!canRemove && <p className="text-meta text-ink-3">{r.ownerRemoves}</p>}
        </>
      )}
    </section>
  );
}
