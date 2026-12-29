/**
 * The local preview's device list and the choice of one (roadmap O.3). The sizes are CSS viewport sizes (width, height in portrait)
 * taken from Playwright's device descriptors (`devices` in @playwright/test, version 1.63). Playwright is not imported here: this is a
 * static copy. To refresh it, run in app/:
 *
 *   node -e 'const {devices}=require("@playwright/test");process.stdout.write(JSON.stringify(devices["iPhone 17"].viewport))'
 *
 * (one device name at a time; list `Object.keys(devices)` to see them all) and pick the newest model of each line. "Surface Duo" is not in Playwright's descriptors (only Lumia phones are): its size is Microsoft's
 * published single-screen CSS size, 540 by 720.
 *
 * A device is shown as a same-origin frame of exactly that size (components/DevBar.tsx). The choice is kept on this device only.
 */
import { useSyncExternalStore } from "react";
import { tripSettings } from "@/shared/trip-settings";

export interface DeviceSize {
  id: string;
  name: string;
  width: number;
  height: number;
}

export const DEVICES: readonly DeviceSize[] = [
  { id: "laptop", name: "Laptop", width: 1280, height: 800 },
  { id: "iphone-se", name: "iPhone SE (3rd gen)", width: 375, height: 667 },
  { id: "iphone-17", name: "iPhone 17", width: 402, height: 681 },
  { id: "iphone-17-pro", name: "iPhone 17 Pro", width: 402, height: 681 },
  { id: "iphone-17-pro-max", name: "iPhone 17 Pro Max", width: 440, height: 763 },
  { id: "pixel-10", name: "Pixel 10", width: 360, height: 732 },
  { id: "galaxy-s24", name: "Galaxy S24", width: 360, height: 780 },
  { id: "galaxy-tab-s9", name: "Galaxy Tab S9", width: 640, height: 1024 },
  { id: "galaxy-z-fold-7", name: "Galaxy Z Fold 7", width: 984, height: 1016 },
  { id: "surface-duo", name: "Surface Duo", width: 540, height: 720 },
];

/** A chosen device and which way up it is held. null (no choice) is "This window": no frame. */
export interface DeviceChoice {
  id: string;
  landscape: boolean;
}

/** The size on screen: width and height swapped when held sideways. */
export function frameSize(d: DeviceSize, landscape: boolean): { width: number; height: number } {
  return landscape ? { width: d.height, height: d.width } : { width: d.width, height: d.height };
}

/** "402×681" */
export const sizeText = (s: { width: number; height: number }) => `${s.width}×${s.height}`;

export const deviceById = (id: string) => DEVICES.find((d) => d.id === id);

const key = () => `${tripSettings().storagePrefix}:dev-device`;

/** The saved choice, or null. Anything unknown (a device since removed, damaged text) is no choice. */
export function parseChoice(raw: string | null): DeviceChoice | null {
  if (!raw) return null;
  const [id, way] = raw.split(":");
  return id && deviceById(id) ? { id, landscape: way === "landscape" } : null;
}

const listeners = new Set<() => void>();
let cache: { raw: string | null; choice: DeviceChoice | null } | null = null;

function readRaw(): string | null {
  try {
    return localStorage.getItem(key());
  } catch {
    return cache?.raw ?? null;
  }
}

/** The device chosen on this device, or null for this window. A stable object while nothing changes. */
export function deviceChoice(): DeviceChoice | null {
  const raw = readRaw();
  if (!cache || cache.raw !== raw) cache = { raw, choice: parseChoice(raw) };
  return cache.choice;
}

export function chooseDevice(choice: DeviceChoice | null) {
  const raw = choice ? `${choice.id}:${choice.landscape ? "landscape" : "portrait"}` : null;
  try {
    if (raw) localStorage.setItem(key(), raw);
    else localStorage.removeItem(key());
  } catch {
    // storage blocked: the choice holds until the page is closed
  }
  cache = { raw, choice: parseChoice(raw) };
  for (const f of [...listeners]) f();
}

/** Runs `f` when the chosen device changes. Returns the cleanup. */
export const onDeviceChoice = (f: () => void) => {
  listeners.add(f);
  return () => {
    listeners.delete(f);
  };
};

export const useDeviceChoice = () => useSyncExternalStore(onDeviceChoice, deviceChoice, () => null);

/** True inside the preview's own frame (and any other frame): the bar is drawn only by the top page. */
export function inPreviewFrame(): boolean {
  try {
    return window.top !== window.self;
  } catch {
    return true; // a cross-origin parent: certainly framed
  }
}
