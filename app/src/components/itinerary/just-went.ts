/**
 * Which stop was marked Went a moment ago, on this screen: its stamp lands (Timeline's StopCard). A stop that was marked earlier, or by
 * someone else, shows its stamp already there.
 */
const FRESH_MS = 1200;
let last: { key: string; at: number } | null = null;

export const noteWent = (key: string) => {
  last = { key, at: Date.now() };
};
export const justWent = (key?: string) => !!key && last?.key === key && Date.now() - last.at < FRESH_MS;
