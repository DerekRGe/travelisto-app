/** PR previews (M9): read-only against the live database and files. */
import type { MiddlewareHandler } from "hono";
import { PREVIEW_READ_ONLY_ERROR } from "../src/shared/api";
import type { AppEnv, Env } from "./env";
import { log } from "./log";

/** A PR preview runs against the live database and files, so it may read but never change anything (M9). */
export const isPreview = (env: Pick<Env, "PREVIEW">) => ["1", "true"].includes(String(env.PREVIEW ?? "").toLowerCase());
const SAFE_METHODS = ["GET", "HEAD", "OPTIONS"];
// First of all, ahead of both token and Access checks: nothing, not even triage, may change data from a preview.
export const previewGuard: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (isPreview(c.env) && !SAFE_METHODS.includes(c.req.method)) {
    log.reject("preview_read_only");
    return c.json({ error: PREVIEW_READ_ONLY_ERROR, code: "preview_read_only" }, 403);
  }
  await next();
};
