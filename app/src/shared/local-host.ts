/** `localhost`, loopback addresses, `*.localhost` and the reserved `.test` top-level domain: the names that only ever mean this machine (worker/dev.ts uses this as one of its three conditions; the page uses it to skip asking a public host about the developer panel). */
export const isLocalHostname = (hostname: string): boolean => {
  const h = hostname.toLowerCase().replace(/\.$/, "");
  return h === "localhost" || h === "127.0.0.1" || h === "[::1]" || h === "::1" || h.endsWith(".localhost") || h.endsWith(".test");
};
