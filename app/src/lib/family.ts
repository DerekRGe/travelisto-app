/**
 * The family list (travelers only): who can follow the trip read-only.
 *
 *   const fam = useFamily();
 *   fam.state?.members                 // FamilyMember[] (pending and active)
 *   await fam.add({ email, name })     // pending until another traveler approves
 *   await fam.approve(id) / fam.update(id, { name, email }) / fam.remove(id)
 *
 * Each change reloads the list. Errors throw with the server's sentence ("You can add up to 8 people…"),
 * ready to show as is.
 */
import { useCallback, useEffect, useState } from "react";
import { t } from "@/i18n";
import type { FamilyInvite, FamilyMember, FamilyState, NewFamilyMember, NewFamilyResult } from "@/shared/api";
import { PREVIEW_READ_ONLY_ERROR } from "@/shared/api";
import { isMe } from "./identity";
import { usePeople } from "./people";

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      credentials: "same-origin",
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new Error(t.home.family.unreachable);
  }
  const json = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    if (json.error === PREVIEW_READ_ONLY_ERROR) throw new Error(t.people.errors.preview);
    const msg = json.error?.replace(/^(email|name|body): /, "") ?? "";
    throw new Error(msg ? msg.charAt(0).toUpperCase() + msg.slice(1) : t.home.family.failed(res.status));
  }
  return json;
}

/** Remember on the server that this person has seen the welcome (best effort: the device's own copy still covers a failure). */
export async function markWelcomeSeen(): Promise<void> {
  try {
    await call("PUT", "/api/me/prefs", { welcome_seen: true });
  } catch {
    // Offline or signed out: it shows again next time.
  }
}

/** Members a traveler can approve: pending, added by someone else. */
export const awaitingMyApproval = (members: FamilyMember[], me: { id?: string | null; name?: string | null }) =>
  members.filter((m) => m.status === "pending" && !!(me.id || me.name) && !isMe(me, m.added_by_id, m.added_by));

export function useFamily() {
  const people = usePeople();
  const enabled = people.isTraveler && people.connection === "online";
  const [state, setState] = useState<FamilyState | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    if (!enabled) return;
    try {
      setState(await call<FamilyState>("GET", "/api/family"));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [enabled]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const after = useCallback(
    async <T,>(p: Promise<T>) => {
      try {
        return await p;
      } finally {
        await reload();
      }
    },
    [reload],
  );

  const invite = useCallback((id: string) => call<FamilyInvite>("POST", `/api/family/${encodeURIComponent(id)}/invite`), []);

  return {
    state,
    error,
    enabled,
    reload,
    add: (m: NewFamilyMember) => after(call<NewFamilyResult>("POST", "/api/family", m)),
    invite,
    update: (id: string, patch: Partial<NewFamilyMember>) => after(call<FamilyMember>("PATCH", `/api/family/${encodeURIComponent(id)}`, patch)),
    approve: (id: string) => after(call<FamilyMember>("POST", `/api/family/${encodeURIComponent(id)}/approve`)),
    remove: (id: string) => after(call<{ ok: true }>("DELETE", `/api/family/${encodeURIComponent(id)}`)),
  };
}
