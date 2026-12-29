import { Link } from "react-router";
import { EmptyState } from "@/components/EmptyState";
import { openSearch } from "@/components/SearchPalette";
import { t } from "@/i18n";
import { useMarkNotFound } from "@/lib/not-found";

/** 404: unknown route and no matching doc slug. The page's one heading says so, and no tab is lit while it shows (it is in no section). */
export default function NotFoundPage() {
  useMarkNotFound();
  return (
    <div className="pt-6">
      <EmptyState
        heading="h1"
        title={t.shell.notFound.title}
        body={t.shell.notFound.body}
        action={
          <div className="flex flex-wrap justify-center gap-2">
            <Link to="/" className="btn btn-primary">
              {t.shell.notFound.goHome}
            </Link>
            <button onClick={openSearch} className="btn btn-secondary">
              {t.common.search}
            </button>
          </div>
        }
      />
    </div>
  );
}
