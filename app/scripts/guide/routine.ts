/**
 * The routine lane of the field guide (roadmap O.5). The triage routine is a Claude Code run in the cloud, so it does not run on this machine.
 * To show what it would do, the guide makes the same writes it makes, through the same Trip API and the same command-line tools it uses
 * (`npm run plan` is scripts/plan.ts, called here in the same process), with the preview's local `TRIAGE_TOKEN`. Nothing here calls an outside
 * service or holds a real key.
 */
import sharp from "sharp";
import { plan } from "../plan";
import type { RoutineApi } from "./flow";

export interface Routine extends RoutineApi {
  /** `npm run plan -- <argv…>` against the preview; the lines it printed. Throws with its words when it refuses (exit code other than 0). */
  plan: (argv: string[]) => Promise<string[]>;
  /** Stores a flat-colour sample photo under a 12-hex name, in the three sizes the app asks for (`PUT /api/triage/images/<name>-<size>.webp`). */
  samplePhoto: (file: string, rgb: [number, number, number]) => Promise<void>;
}

/** The routine for a preview at `base` with its local triage token; `call` is the plain Trip API call (runtime.ts routineApi). */
export function makeRoutine(base: string, token: string, call: RoutineApi["call"], fetchFn: typeof fetch = fetch): Routine {
  const root = base.replace(/\/+$/, "");
  return {
    call,
    async plan(argv) {
      const lines: string[] = [];
      const code = await plan(argv, { base: root, env: { TRIAGE_TOKEN: token }, fetch: fetchFn }, { out: (l) => lines.push(l) });
      if (code !== 0) throw new Error(`plan ${argv[0]} was refused: ${lines.join(" ")}`);
      return lines;
    },
    async samplePhoto(file, [r, g, b]) {
      const sizes = { t: [32, 32], m: [320, 240], f: [640, 480] } as const;
      for (const [size, [width, height]] of Object.entries(sizes)) {
        const bytes = await sharp({ create: { width, height, channels: 3, background: { r, g, b } } }).webp({ quality: 60 }).toBuffer();
        const res = await fetchFn(`${root}/api/triage/images/${file}-${size}.webp`, { method: "PUT", headers: { authorization: `Bearer ${token}`, "content-type": "image/webp" }, body: new Uint8Array(bytes) });
        if (!res.ok) throw new Error(`the sample photo was refused (${res.status})`);
      }
    },
  };
}
