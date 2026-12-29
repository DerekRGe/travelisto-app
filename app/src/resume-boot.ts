/** Imported first in main.tsx: the router reads the address when its module loads, so the address is put back before that (lib/resume.ts). */
import { installResume } from "./lib/resume";

installResume();
