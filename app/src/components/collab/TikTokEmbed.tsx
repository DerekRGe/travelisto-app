import { ExternalLink, Play, X } from "lucide-react";
import { useState } from "react";
import { t } from "@/i18n";
import { hostOf, tiktokVideoId } from "./meta";

/**
 * TikTok link -> a compact "▶ TikTok · tap to play" row that expands to the
 * official embed. Nothing loads until tapped, to save data (tiktok.com is often
 * slow or blocked abroad). Short links (vm.tiktok.com, /t/…) have no video id,
 * so they open on TikTok instead.
 */
export function TikTokEmbed({ url, title }: { url: string; title?: string }) {
  const id = tiktokVideoId(url);
  const [loaded, setLoaded] = useState(false);
  const tt = t.collab.tiktok;
  const row = "press group flex min-h-11 w-full items-center gap-2.5 rounded-xl border border-line bg-sunken px-3 py-2 text-left";
  const icon = (
    <span className="grid size-7 shrink-0 place-items-center rounded-full bg-ink text-paper" aria-hidden>
      <Play size={12} fill="currentColor" />
    </span>
  );

  if (!id) {
    return (
      <a href={url} target="_blank" rel="noreferrer" className={row}>
        {icon}
        <span className="min-w-0 flex-1 truncate text-sm">
          <span className="font-semibold text-ink">TikTok</span>
          <span className="text-ink-3">{tt.openOnTikTok}</span>
        </span>
        <span className="sr-only">{tt.newTab(hostOf(url))}</span>
        <ExternalLink size={14} className="shrink-0 text-ink-3 group-hover:text-ink" aria-hidden />
      </a>
    );
  }

  if (!loaded) {
    return (
      <button type="button" onClick={() => setLoaded(true)} className={row} aria-label={tt.play(title)}>
        {icon}
        <span className="min-w-0 flex-1 truncate text-sm">
          <span className="font-semibold text-ink">TikTok</span>
          <span className="text-ink-3">{tt.tapToPlay}</span>
        </span>
        <span className="shrink-0 text-xs text-ink-3">{tt.usesData}</span>
      </button>
    );
  }

  return (
    <div className="flex flex-col gap-1.5">
      <div className="mx-auto w-full max-w-[325px] overflow-hidden rounded-xl border border-line bg-sunken">
        <iframe
          src={`https://www.tiktok.com/embed/v2/${id}`}
          title={tt.frameTitle(title)}
          loading="lazy"
          allow="encrypted-media; fullscreen"
          allowFullScreen
          referrerPolicy="strict-origin-when-cross-origin"
          className="block h-[560px] w-full border-0"
        />
      </div>
      <div className="flex items-center justify-between gap-2">
        <a href={url} target="_blank" rel="noreferrer" className="hit inline-flex items-center gap-1 text-xs text-ink-3 underline decoration-line-strong underline-offset-2 hover:text-ink">
          {tt.open} <ExternalLink size={12} aria-hidden />
        </a>
        <button type="button" onClick={() => setLoaded(false)} className="btn btn-ghost btn-sm">
          <X size={14} aria-hidden /> {tt.close}
        </button>
      </div>
    </div>
  );
}
