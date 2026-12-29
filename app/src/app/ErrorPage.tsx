import { useMemo } from "react";
import { isRouteErrorResponse, Link, useRouteError } from "react-router";
import { EmptyState } from "@/components/EmptyState";
import NotFoundPage from "@/pages/NotFoundPage";
import { t } from "@/i18n";
import { clientLog } from "@/lib/log";
import { ApiError, shortRef } from "@/lib/people-api";

/** Route error boundary. `inline` renders inside the shell; otherwise full-page. */
export function ErrorPage({ inline }: { inline?: boolean }) {
  const err = useRouteError();
  const notFound = isRouteErrorResponse(err) && err.status === 404;
  const chunkFailed = err instanceof Error && /dynamically imported module|Importing a module script failed|Failed to fetch/i.test(err.message);
  // Reported once per error (docs/logging.md); the ref is what the person can quote: the server's request id when
  // an API call failed, else the id this report was sent under.
  const ref = useMemo(
    () =>
      err && !notFound
        ? clientLog.error("client.route_error", err, { chunk: chunkFailed, status: isRouteErrorResponse(err) || err instanceof ApiError ? err.status : undefined }, { ref: err instanceof ApiError ? err.requestId : undefined })
        : undefined,
    [err, notFound, chunkFailed],
  );
  if (notFound) return inline ? <NotFoundPage /> : <Frame><NotFoundPage /></Frame>;
  const body = (
    <EmptyState
      title={chunkFailed ? t.shell.error.offlineTitle : t.shell.error.title}
      body={
        <>
          {chunkFailed ? t.shell.error.offlineBody : t.shell.error.body}
          {ref && !chunkFailed && <span className="mt-2 block text-xs text-ink-3 select-all">{t.shell.error.ref(shortRef(ref))}</span>}
        </>
      }
      action={
        <div className="flex justify-center gap-2">
          <button className="btn btn-primary" onClick={() => location.reload()}>
            {t.shell.error.reload}
          </button>
          <Link className="btn btn-secondary" to="/">
            {t.shell.nav.home.label}
          </Link>
        </div>
      }
    />
  );
  return inline ? <div className="pt-6">{body}</div> : <Frame>{body}</Frame>;
}

function Frame({ children }: { children: React.ReactNode }) {
  return <div className="mx-auto max-w-lg px-4 pt-20">{children}</div>;
}
