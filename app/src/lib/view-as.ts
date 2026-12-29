/**
 * "Preview family view" (Settings, This trip): a traveler sees the app as family do, on this device. The app reloads when it
 * changes, so everything loads as one role: the family plan file, family screens, read-only.
 * It's a preview only. The server still treats this person as a traveler.
 */
import { tripSettings } from "@/shared/trip-settings";

const key = () => `${tripSettings().storagePrefix}:view-as-family`;

export function viewingAsFamily(): boolean {
  try {
    return localStorage.getItem(key()) === "1";
  } catch {
    return false;
  }
}

export function setViewingAsFamily(on: boolean) {
  try {
    if (on) localStorage.setItem(key(), "1");
    else localStorage.removeItem(key());
  } catch {
    // Storage blocked: the reload just comes back in the normal view.
  }
  window.location.assign("/");
}
