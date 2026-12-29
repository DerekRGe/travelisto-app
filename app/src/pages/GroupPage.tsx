/** Generic index for doc-only groups (/culture, /sources): header + the group's docs. */
import { useLocation } from "react-router";
import { FeatureScaffold } from "@/components/FeatureScaffold";
import { t } from "@/i18n";

export default function GroupPage() {
  const group = useLocation().pathname.split("/")[1];
  return <FeatureScaffold group={group} showDocs docsTitle={t.explore.docs.pages} />;
}
