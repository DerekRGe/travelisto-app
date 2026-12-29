import { useEffect, useState } from "react";

/**
 * Whether this device has a network at all (the browser's view, live from its `online` and `offline` events). Offline vs. "can't
 * reach the server": a page that must not offer what needs signal reads this as well as its own last request (the shell's
 * connection line; the Documents page and form, F.8).
 */
export function useDeviceOnline(): boolean {
  const [online, setOnline] = useState(() => (typeof navigator === "undefined" ? true : navigator.onLine !== false));
  useEffect(() => {
    const update = () => setOnline(navigator.onLine !== false);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);
  return online;
}
