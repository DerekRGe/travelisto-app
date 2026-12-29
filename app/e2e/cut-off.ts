/**
 * Page errors that are not faults of the page: a journey that moves on (reload, goto) while the page it leaves still has requests
 * in flight. WebKit reports each load it cuts off as a page error, in one of these three wordings. On a built app the next step is
 * ready before those requests end, so it happens on some runs; waiting for the page's requests to end first did not stop it
 * (docs/evidence/T.9: 2 runs of 10 still failed). A journey that counts page errors leaves these out.
 */
const CUT_OFF_BY_LEAVING = [/due to access control checks\.$/, /Importing a module script failed\.$/, /^Context is stopped$/];

export const cutOffByLeaving = (message: string): boolean => CUT_OFF_BY_LEAVING.some((wording) => wording.test(message));
