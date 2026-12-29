/**
 * "Show the Add button": whether the round + in the phone's header appears (Settings, Display & language). One setting per person on this device
 * (like the display currency), on by default; changing it applies at once. The laptop sidebar's Add is not affected.
 *
 *   const show = useShowAddButton();     // read
 *   setShowAddButton(false);             // write
 */
import { useSyncExternalStore } from "react";
import { tripSettings } from "@/shared/trip-settings";

export const ADD_BUTTON_KEY = `${tripSettings().storagePrefix}:add-button`;
const listeners = new Set<() => void>();

export function readShowAddButton(): boolean {
  try {
    return localStorage.getItem(ADD_BUTTON_KEY) !== "0";
  } catch {
    return true;
  }
}

export function setShowAddButton(on: boolean) {
  try {
    if (on) localStorage.removeItem(ADD_BUTTON_KEY);
    else localStorage.setItem(ADD_BUTTON_KEY, "0");
  } catch {
    /* storage blocked: the button stays on */
  }
  for (const l of listeners) l();
}

const subscribe = (cb: () => void) => {
  listeners.add(cb);
  window.addEventListener("storage", cb);
  return () => {
    listeners.delete(cb);
    window.removeEventListener("storage", cb);
  };
};

export const useShowAddButton = () => useSyncExternalStore(subscribe, readShowAddButton, () => true);
