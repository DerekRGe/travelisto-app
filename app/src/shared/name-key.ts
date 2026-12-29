/**
 * How the app compares display names: trimmed, NFC-normalised and lower-cased with Unicode rules (so "Élodie" and "élodie" are one
 * name, and so are a composed "É" and an "E" followed by a combining accent). Two names with one key are one name wherever the app
 * keeps names apart: the uniqueness checks (worker/accounts.ts) and the lookups of a name (worker/people.ts). SQLite's NOCASE folds
 * only A-Z, so the database alone cannot tell them apart.
 */
export const nameKey = (name: string): string => name.normalize("NFC").trim().toLowerCase();

/**
 * A display name has no "@": it could be taken for an address, and a name is never an address (the notification code addresses
 * people by account id, but a name that reads as another person's address still invites mistakes by people). The message is in both of
 * the app's languages because the Worker's field errors are shown as given.
 */
export const NAME_WITHOUT_AT = /^[^@]*$/;
export const NAME_AT_MESSAGE = "name: a name cannot contain @, it could be mistaken for an email address. / un nombre no puede llevar @, podría confundirse con un correo.";
