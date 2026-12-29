/**
 * The name of a plan field in the current language (catalogue area `planFields`, roadmap 3.13): one label per field name, for the change log
 * ("name changed from ..."). A key the catalogue does not know (scripts/plan-fields.test.ts is there to stop that) reads as its own name
 * with the underscores taken out.
 */
import { locale, t } from "@/i18n";

export function fieldLabel(field: string): string {
  const labels = t.planFields as Record<string, string | undefined>;
  return labels[field] ?? field.replace(/_/g, " ");
}

/**
 * The name of a field a proposal changes (`changes[].field`), or undefined when the catalogue has none: a person is never shown a column key,
 * so the card leaves the field out rather than print `overnight` or `ballot_closes` as if it were a word.
 */
export const changeFieldLabel = (field: string): string | undefined => (t.planFields as Record<string, string | undefined>)[field];

/** The same name started with a capital for a form's label (the catalogue's labels are lower case, for use inside a sentence). */
export function formFieldLabel(field: string): string {
  const label = fieldLabel(field);
  return label.charAt(0).toLocaleUpperCase(locale()) + label.slice(1);
}
