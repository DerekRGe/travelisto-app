/**
 * Forwarded booking emails (H1): the identity that DMARC authenticated (the header From) is the one
 * that's authorized, it must be unambiguous, the envelope sender must be the same traveler, and only
 * the receiving server's own Authentication-Results header is trusted.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import PostalMime from "postal-mime";
import { ATTACHMENT_MAX_BYTES } from "../src/shared/api";
import { putAttachmentOnce } from "./attachments";
import { MAX_RAW_EMAIL_BYTES } from "./email";
import { asPersonId } from "./people";
import { tripPrefix } from "./files";
import { acquireLock, releaseLock, waitingWork } from "./triage";
import { createHarness, FIXTURE_TRIP, type Harness } from "./test-harness";
import { type LogLine, setLogSink } from "../src/shared/log-core";

let h: Harness;
let workerFiles: R2Bucket;
beforeAll(async () => {
  h = await createHarness();
  workerFiles = h.env.FILES!;
}, 60_000);
afterAll(async () => {
  await h?.dispose();
});
beforeEach(async () => {
  await h.reset();
  await h.tripDb.prepare("DELETE FROM inbound_email_ingests").run();
});

const CF = "mx.cloudflare.net";
const pass = (domain = "example.com") => `${CF}; dkim=pass header.d=${domain}; dmarc=pass header.from=${domain} policy.dir=none; spf=pass smtp.mailfrom=x@${domain}`;

/** Cloudflare's own hop: prepended by the receiving server, so a sender can't put anything above it. */
const CF_RECEIVED = "Received: from mail-sor-f41.google.com (mail-sor-f41.google.com [209.85.220.41]) by mx.cloudflare.net (Postfix) with ESMTPS id 4ab; Mon, 12 Oct 2026 01:02:03 +0000";
/** A hop the sender's side added (below Cloudflare's). */
const SENDER_RECEIVED = "Received: by 2002:a05:6000:1f8c:b0:3a1 with SMTP id x; Mon, 12 Oct 2026 01:02:00 -0700 (PDT)";

/** A raw email; Cloudflare's Received hop goes on top unless `received: false` (then the headers are taken exactly as given). */
function mail(headers: string[], body = "Your booking ref ABC123", opts: { received?: boolean } = {}) {
  const top = opts.received === false ? [] : [CF_RECEIVED];
  return [...top, ...headers, "Subject: Booking confirmed", "Content-Type: text/plain; charset=utf-8", "", body, ""].join("\r\n");
}
/** Who the stored emails are attributed to, by name (they are stored by account id). */
const stored = async () => (await h.tripDb.prepare("SELECT user_id FROM inbound_emails").all<{ user_id: string }>()).results.map((r) => h.name(r.user_id));

describe("forwarded booking emails", () => {
  it("accepts a traveler's own mail whose DMARC pass is aligned with the header From", async () => {
    const r = await h.email("alex@example.com", mail([`Authentication-Results: ${pass()}`, "From: Alex <Alex@Example.com>"]));
    expect(r.rejected).toBeNull();
    expect(await stored()).toEqual(["Alex"]);
  });

  it("reads a folded, Gmail-style result with comments", async () => {
    const r = await h.email(
      "casey@example.com",
      mail([
        `Authentication-Results: ${CF};\r\n\tdkim=pass header.d=example.com header.s=20230601 header.b=AbC;\r\n\tdmarc=pass header.from=example.com policy.dir=none;\r\n\tspf=pass (${CF}: domain of casey@example.com designates 1.2.3.4 as permitted sender) smtp.mailfrom=casey@example.com;\r\n\tarc=none smtp.remote-ip=1.2.3.4`,
        "Authentication-Results: attacker.example; dmarc=pass header.from=example.com",
        'From: "Casey (personal)" <casey@example.com>',
      ]),
    );
    expect(r.rejected).toBeNull();
    expect(await stored()).toEqual(["Casey"]);
  });

  it("rejects a header From the DMARC result authenticated when it isn't the trusted envelope sender (review repro)", async () => {
    const r = await h.email("alex@example.com", mail([`Authentication-Results: ${pass("attacker.example")}`, "From: Attacker <outsider@attacker.example>"]));
    expect(r.rejected).not.toBeNull();
    expect(await stored()).toEqual([]);
  });

  it("rejects a DMARC pass for a different domain than the header From", async () => {
    const r = await h.email("alex@example.com", mail([`Authentication-Results: ${pass("attacker.example")}`, "From: Alex <alex@example.com>"]));
    expect(r.rejected).not.toBeNull();
    expect(await stored()).toEqual([]);
  });

  it("rejects when the envelope and header From are different travelers", async () => {
    const r = await h.email("blair@example.com", mail([`Authentication-Results: ${pass()}`, "From: Alex <alex@example.com>"]));
    expect(r.rejected).not.toBeNull();
    expect(await stored()).toEqual([]);
  });

  it("rejects an unknown envelope sender even with a traveler's header From", async () => {
    const r = await h.email("bounce@relay.example", mail([`Authentication-Results: ${pass()}`, "From: Alex <alex@example.com>"]));
    expect(r.rejected).not.toBeNull();
  });

  it("rejects a family member (only travelers forward bookings)", async () => {
    const r = await h.email("mum@example.com", mail([`Authentication-Results: ${pass()}`, "From: Mum <mum@example.com>"]));
    expect(r.rejected).not.toBeNull();
  });

  it.each([
    ["two From headers", ["From: Alex <alex@example.com>", "From: Blair <blair@example.com>"]],
    ["two mailboxes in From", ["From: Alex <alex@example.com>, Blair <blair@example.com>"]],
    ["a group in From", ["From: Trip: alex@example.com;"]],
    ["no From", []],
    ["a Sender that isn't the From", ["From: Alex <alex@example.com>", "Sender: outsider@attacker.example"]],
    ["two Sender headers", ["From: Alex <alex@example.com>", "Sender: alex@example.com", "Sender: alex@example.com"]],
  ])("rejects an ambiguous sender: %s", async (_, from) => {
    const r = await h.email("alex@example.com", mail([`Authentication-Results: ${pass()}`, ...from]));
    expect(r.rejected).not.toBeNull();
    expect(await stored()).toEqual([]);
  });

  it("only trusts the receiving server's topmost result, not a forged pass further down", async () => {
    const r = await h.email(
      "alex@example.com",
      mail([`Authentication-Results: ${CF}; dmarc=fail header.from=example.com`, `Authentication-Results: ${pass()}`, "From: Alex <alex@example.com>"]),
    );
    expect(r.rejected).not.toBeNull();
  });

  it("rejects a result added by some other server (no Cloudflare verdict on top)", async () => {
    const r = await h.email("alex@example.com", mail(["Authentication-Results: attacker.example; dmarc=pass header.from=example.com", "From: Alex <alex@example.com>"]));
    expect(r.rejected).not.toBeNull();
  });

  it("rejects several results all claiming to be Cloudflare's (can't tell which is real)", async () => {
    const r = await h.email("alex@example.com", mail([`Authentication-Results: ${pass()}`, `Authentication-Results: ${pass()}`, "From: Alex <alex@example.com>"]));
    expect(r.rejected).not.toBeNull();
  });

  it("ignores a dmarc=pass hidden in a comment or another method's property", async () => {
    const inComment = await h.email("alex@example.com", mail([`Authentication-Results: ${CF}; dmarc=fail (was dmarc=pass header.from=example.com) header.from=example.com`, "From: alex@example.com"]));
    expect(inComment.rejected).not.toBeNull();
    const noMethod = await h.email("alex@example.com", mail([`Authentication-Results: ${CF}; dkim=pass header.i=dmarc=pass; spf=pass`, "From: alex@example.com"]));
    expect(noMethod.rejected).not.toBeNull();
    expect(await stored()).toEqual([]);
  });
});

describe("forwarded booking emails: header From is read literally (encoded-words can't smuggle an address)", () => {
  it.each([
    ["a Q-encoded <address>", "From: =?UTF-8?Q?=3Calex=40example.com=3E?="],
    ["a B-encoded display name and address", "From: =?UTF-8?B?RGVyZWsgPGRlcmVrQGV4YW1wbGUuY29tPiw=?="],
    ["a B-encoded quoted name and address", "From: =?UTF-8?B?IkRlcmVrIDxkZXJla0BleGFtcGxlLmNvbT4sIg==?="],
    ["an encoded-word before a stranger's address", "From: =?UTF-8?B?RGVyZWsgPGRlcmVrQGV4YW1wbGUuY29tPiw=?= <stranger@example.com>"],
    ["an encoded-word inside the address", "From: <=?UTF-8?Q?alex?=@example.com>"],
    ["an encoded-word after the address", "From: <alex@example.com> =?UTF-8?Q?x?="],
    ["a comment", "From: alex@example.com (Alex)"],
    ["a quoted local part", 'From: "alex"@example.com'],
  ])("rejects %s", async (_, from) => {
    const r = await h.email("alex@example.com", mail([`Authentication-Results: ${pass()}`, from]));
    expect(r.rejected).not.toBeNull();
    expect(await stored()).toEqual([]);
  });

  it.each([
    ["a bare address", "From: alex@example.com"],
    ["an encoded display name", "From: =?UTF-8?Q?D=C3=A9rek?= <alex@example.com>"],
    ["a quoted display name with an escaped quote", 'From: "Alex \\"D\\" Gould" <alex@example.com>'],
  ])("accepts %s", async (_, from) => {
    const r = await h.email("alex@example.com", mail([`Authentication-Results: ${pass()}`, from]));
    expect(r.rejected).toBeNull();
    expect(await stored()).toEqual(["Alex"]);
  });
});

describe("forwarded booking emails: Authentication-Results parsing", () => {
  it("doesn't split on a ; inside a quoted property value", async () => {
    const r = await h.email(
      "alex@example.com",
      mail([`Authentication-Results: ${CF}; dkim=fail header.b="x; dmarc=pass header.from=example.com"; dmarc=fail header.from=example.com`, "From: alex@example.com"]),
    );
    expect(r.rejected).not.toBeNull();
    const only = await h.email("alex@example.com", mail([`Authentication-Results: ${CF}; dkim=pass header.b="x; dmarc=pass header.from=example.com"`, "From: alex@example.com"]));
    expect(only.rejected).not.toBeNull();
    expect(await stored()).toEqual([]);
  });

  it.each([
    ["different case", "EXAMPLE.com", true],
    ["a trailing dot (same domain)", "example.com.", true],
    ["a subdomain", "mail.example.com", false],
    ["a parent domain", "com", false],
  ])("header.from with %s", async (_, domain, ok) => {
    const r = await h.email("alex@example.com", mail([`Authentication-Results: ${CF}; dmarc=pass header.from=${domain}`, "From: alex@example.com"]));
    expect(r.rejected === null).toBe(ok);
  });

  it("accepts a realistic Cloudflare header block (SYNTHETIC: Cloudflare's Received hop on top, modelled on the public ARC sample, not captured from live mail)", async () => {
    const block = [
      "Received: from mail-sor-f41.google.com (mail-sor-f41.google.com [209.85.220.41]) by mx.cloudflare.net (Postfix) with ESMTPS id 4abc for <bookings@trip.test>; Mon, 12 Oct 2026 01:02:03 +0000",
      "ARC-Seal: i=1; a=rsa-sha256; s=2022; d=email.cloudflare.net; cv=none; b=SYNTHETIC",
      "ARC-Message-Signature: i=1; a=rsa-sha256; s=2022; d=email.cloudflare.net; c=relaxed/relaxed; h=From:To:Subject; bh=SYNTHETIC; b=SYNTHETIC",
      `ARC-Authentication-Results: i=1; ${CF};\r\n\tdkim=pass header.d=example.com header.s=20230601 header.b=SyNtH;\r\n\tdmarc=pass header.from=example.com policy.dir=none;\r\n\tspf=pass (${CF}: domain of alex@example.com designates 209.85.220.41 as permitted sender) smtp.mailfrom=alex@example.com;\r\n\tarc=none smtp.remote-ip=209.85.220.41`,
      `Authentication-Results: ${CF};\r\n\tdkim=pass header.d=example.com header.s=20230601 header.b=SyNtH;\r\n\tdmarc=pass header.from=example.com policy.dir=none;\r\n\tspf=pass (${CF}: domain of alex@example.com designates 209.85.220.41 as permitted sender) smtp.mailfrom=alex@example.com;\r\n\tarc=none smtp.remote-ip=209.85.220.41`,
      "Received-SPF: pass (mx.cloudflare.net: domain of alex@example.com designates 209.85.220.41 as permitted sender) receiver=mx.cloudflare.net; client-ip=209.85.220.41; envelope-from=\"alex@example.com\"; helo=mail-sor-f41.google.com;",
      "DKIM-Signature: v=1; a=rsa-sha256; c=relaxed/relaxed; d=example.com; s=20230601; h=from:to:subject; bh=SYNTHETIC; b=SYNTHETIC",
      "Received: by 2002:a05:6000:1f8c:b0:3a1 with SMTP id x; Mon, 12 Oct 2026 01:02:00 -0700 (PDT)",
      "X-Received: by 2002:a05:6000:1f8c with SMTP id y; Mon, 12 Oct 2026 01:02:00 -0700 (PDT)",
      "MIME-Version: 1.0",
      "From: Alex Gould <alex@example.com>",
      "Date: Mon, 12 Oct 2026 09:02:00 +0800",
      "Message-ID: <synthetic@mail.example.com>",
      "To: bookings@trip.test",
    ];
    const r = await h.email("alex@example.com", mail(block, undefined, { received: false }));
    expect(r.rejected).toBeNull();
    expect(await stored()).toEqual(["Alex"]);
  });

  it("accepts the header block live Email Routing mail has (captured 2026-10-18, Gmail sender, addresses swapped)", async () => {
    const block = [
      "Received: from mail-lj1-x22f.google.com (2a00:1450:4864:20::22f)        by cloudflare-email.net (cloudflare) id rFeGVvIJGo7I        for <bookings@trip.test>; Sun, 18 Oct 2026 01:07:26 +0000",
      `ARC-Authentication-Results: i=2; ${CF};\tdkim=pass header.d=example.com header.s=20251104 header.b=C0oF1gRw;\tdmarc=pass header.from=example.com policy.dmarc=none;\tspf=none (${CF}: no SPF records found for postmaster@mail-lj1-x22f.google.com) smtp.helo=mail-lj1-x22f.google.com;\tspf=pass (${CF}: domain of alex@example.com designates 2a00:1450:4864:20::22f as permitted sender) smtp.mailfrom=alex@example.com;\tarc=pass smtp.remote-ip="2a00:1450:4864:20::22f"`,
      `Authentication-Results: ${CF};\tdkim=pass header.d=example.com header.s=20251104 header.b=C0oF1gRw;\tdmarc=pass header.from=example.com policy.dmarc=none;\tspf=none (${CF}: no SPF records found for postmaster@mail-lj1-x22f.google.com) smtp.helo=mail-lj1-x22f.google.com;\tspf=pass (${CF}: domain of alex@example.com designates 2a00:1450:4864:20::22f as permitted sender) smtp.mailfrom=alex@example.com;\tarc=pass smtp.remote-ip="2a00:1450:4864:20::22f"`,
      "Received: by mail-lj1-x22f.google.com with SMTP id 38308e7fff4ca-3a98f260f85so7417521fa.0        for <bookings@trip.test>; Sat, 17 Oct 2026 18:07:26 -0700 (PDT)",
      "ARC-Authentication-Results: i=1; mx.google.com; arc=none",
      "From: Alex Gould <alex@example.com>",
      "To: bookings@trip.test",
    ];
    const r = await h.email("alex@example.com", mail(block, undefined, { received: false }));
    expect(r.rejected).toBeNull();
    expect(await stored()).toEqual(["Alex"]);
  });

  it("logs the refusal's reason code and every authserv-id it saw (Authentication-Results and ARC), never the address or body", async () => {
    const lines: LogLine[] = [];
    setLogSink((l) => lines.push(l));
    try {
      await h.email(
        "alex@example.com",
        mail([`ARC-Authentication-Results: i=1; ${CF}; dmarc=fail header.from=example.com`, "Authentication-Results: other.example; dmarc=pass header.from=example.com", "From: alex@example.com"], "SECRET BODY"),
      );
    } finally {
      setLogSink(() => {});
    }
    const line = lines.find((l) => l.event === "email.received");
    expect(line).toMatchObject({ service: "email", outcome: "rejected", fields: { decision: "no_trusted_results" } });
    const logged = JSON.stringify(lines);
    expect(String(line?.fields?.authserv)).toContain(CF);
    expect(String(line?.fields?.authserv)).toContain("other.example");
    expect(logged).not.toContain("SECRET BODY");
    expect(logged).not.toContain("alex@example.com");
  });
});

describe("forwarded booking emails: only results added inside Cloudflare's boundary count (RFC 8601 §5)", () => {
  it("rejects a forged Cloudflare result sitting below a hop the sender's side added", async () => {
    const r = await h.email("alex@example.com", mail([SENDER_RECEIVED, `Authentication-Results: ${pass()}`, "From: alex@example.com"]));
    expect(r.rejected).not.toBeNull();
    expect(await stored()).toEqual([]);
  });

  it("accepts Cloudflare's result above the sender's hops", async () => {
    const r = await h.email("alex@example.com", mail([`Authentication-Results: ${pass()}`, SENDER_RECEIVED, "From: alex@example.com"]));
    expect(r.rejected).toBeNull();
  });

  it("accepts Cloudflare's result above its own Received line", async () => {
    const r = await h.email("alex@example.com", mail([`Authentication-Results: ${pass()}`, CF_RECEIVED, SENDER_RECEIVED, "From: alex@example.com"], undefined, { received: false }));
    expect(r.rejected).toBeNull();
  });

  it.each([
    ["no Received header at all", [`Authentication-Results: ${pass()}`]],
    ["only the sender's hops", [SENDER_RECEIVED, `Authentication-Results: ${pass()}`]],
    ["a sender hop on top of everything", [SENDER_RECEIVED, CF_RECEIVED, `Authentication-Results: ${pass()}`]],
    ["a Received line that names no server", ["Received: from somewhere", `Authentication-Results: ${pass()}`]],
  ])("fails closed with %s", async (_, top) => {
    const r = await h.email("alex@example.com", mail([...top, "From: alex@example.com"], undefined, { received: false }));
    expect(r.rejected).not.toBeNull();
  });

  it("matches Cloudflare's hop by the configured server names", async () => {
    const custom = "Received: from x (x [1.2.3.4]) by inbound.example.org with ESMTPS; Mon, 12 Oct 2026 01:02:03 +0000";
    const raw = mail([custom, `Authentication-Results: ${pass()}`, "From: alex@example.com"], undefined, { received: false });
    expect((await h.email("alex@example.com", raw)).rejected).not.toBeNull();
    h.env.EMAIL_RECEIVED_BY = "example.org";
    try {
      expect((await h.email("alex@example.com", raw)).rejected).toBeNull();
    } finally {
      h.env.EMAIL_RECEIVED_BY = undefined;
    }
  });
});

describe("forwarded booking emails: until the live headers are confirmed", () => {
  const body = async () => (await h.tripDb.prepare("SELECT body FROM inbound_emails").first<{ body: string }>())?.body ?? "";

  it("stores a passing email flagged for Alex's confirmation while EMAIL_AUTH_LIVE_VERIFIED is off", async () => {
    const r = await h.email("alex@example.com", mail([`Authentication-Results: ${pass()}`, "From: alex@example.com"]));
    expect(r.rejected).toBeNull();
    expect(await body()).toMatch(/^\[sender-check: unconfirmed\]/);
    expect(await body()).toContain("Your booking ref ABC123");
  });

  it("wakes one run when it arrives; once that run is done it no longer keeps the trip in the queue, and stays readable", async () => {
    await h.email("alex@example.com", mail([`Authentication-Results: ${pass()}`, "From: alex@example.com"]));
    const soon = Date.now() + 3 * 60_000;
    expect(await h.inTrip(() => waitingWork(soon))).toMatchObject({ due: true, counts: { emails: 0 } });
    await h.inTrip(() => acquireLock("run-1"));
    expect(await h.inTrip(() => releaseLock("run-1", false))).toBe("done");
    expect(await h.inTrip(() => waitingWork(soon))).toMatchObject({ due: false, quiet: false, counts: { emails: 0 }, oldest_at: null });
    expect((await h.call("GET", "/api/triage/pending", undefined, { triage: true })).json.emails).toHaveLength(1);
  });

  it("stores it unflagged once EMAIL_AUTH_LIVE_VERIFIED is on", async () => {
    h.env.EMAIL_AUTH_LIVE_VERIFIED = "true";
    try {
      await h.email("alex@example.com", mail([`Authentication-Results: ${pass()}`, "From: alex@example.com"]));
      expect(await body()).not.toContain("[sender-check");
      expect(await body()).toBe("Your booking ref ABC123");
    } finally {
      h.env.EMAIL_AUTH_LIVE_VERIFIED = undefined;
    }
  });
});

describe("message size limits (F05)", () => {
  const headers = [`Authentication-Results: ${pass()}`, "From: Alex <alex@example.com>"];
  const attachments = async () => (await h.tripDb.prepare("SELECT filename,size FROM attachments WHERE filename LIKE 'ticket-%'").all<{ filename: string; size: number }>()).results;

  it("bounces mail whose reported size is over the limit, without parsing or storing it", async () => {
    const parse = vi.spyOn(PostalMime, "parse");
    const r = await h.email("alex@example.com", mail(headers), { rawSize: MAX_RAW_EMAIL_BYTES + 1 });
    expect(r.rejected).toMatch(/too large/i);
    expect(parse).not.toHaveBeenCalled();
    expect(await stored()).toEqual([]);
  });

  it("does not trust rawSize: a stream that runs past the limit is cut off before parsing", async () => {
    const parse = vi.spyOn(PostalMime, "parse");
    const r = await h.email("alex@example.com", new Uint8Array(MAX_RAW_EMAIL_BYTES + 1), { rawSize: 1000 });
    expect(r.rejected).toMatch(/too large/i);
    expect(parse).not.toHaveBeenCalled();
    expect(await stored()).toEqual([]);
  });

  it("bounces a message with too many MIME parts, and stores nothing", async () => {
    const parts = Array.from({ length: 250 }, (_, i) => `--b\r\nContent-Type: text/plain\r\n\r\npart ${i}\r\n`).join("");
    const raw = [CF_RECEIVED, ...headers, "Subject: Many parts", 'Content-Type: multipart/mixed; boundary="b"', "", parts + "--b--", ""].join("\r\n");
    const r = await h.email("alex@example.com", raw);
    expect(r.rejected).toMatch(/too complicated/i);
    expect(await stored()).toEqual([]);
  });

  it("still takes a confirmation carrying a ticket of the largest allowed size", async () => {
    const pdf = Buffer.alloc(ATTACHMENT_MAX_BYTES, 0x25);
    const base64 = pdf.toString("base64").replace(/(.{76})/g, "$1\r\n");
    const raw = [
      CF_RECEIVED,
      ...headers,
      "Subject: Train ticket",
      'Content-Type: multipart/mixed; boundary="b"',
      "",
      "--b",
      "Content-Type: text/plain; charset=utf-8",
      "",
      "Your booking ref ABC123",
      "--b",
      'Content-Type: application/pdf; name="ticket-big.pdf"',
      'Content-Disposition: attachment; filename="ticket-big.pdf"',
      "Content-Transfer-Encoding: base64",
      "",
      base64,
      "--b--",
      "",
    ].join("\r\n");
    expect(raw.length).toBeLessThanOrEqual(MAX_RAW_EMAIL_BYTES);
    const r = await h.email("alex@example.com", raw);
    expect(r.rejected).toBeNull();
    expect(await stored()).toEqual(["Alex"]);
    expect(await attachments()).toEqual([{ filename: "ticket-big.pdf", size: ATTACHMENT_MAX_BYTES }]);
  });
});

describe("ingestion survives failures (F11)", () => {
  const AS = "alex@example.com";
  const auth = [`Authentication-Results: ${pass()}`, "From: Alex <alex@example.com>"];
  const b64 = (s: string) => btoa(s);
  const pdf = (name: string) => [`--B`, `Content-Type: application/pdf; name="${name}"`, `Content-Disposition: attachment; filename="${name}"`, "Content-Transfer-Encoding: base64", "", b64(`%PDF ${name}`), ""];
  const withFiles = (messageId = "<abc@mail.example.com>") =>
    [CF_RECEIVED, ...auth, `Message-ID: ${messageId}`, "Subject: Tickets", 'Content-Type: multipart/mixed; boundary="B"', "", "--B", "Content-Type: text/plain", "", "Booked", "", ...pdf("one.pdf"), ...pdf("two.pdf"), "--B--", ""].join("\r\n");
  const emails = async () => (await h.tripDb.prepare("SELECT id,body FROM inbound_emails").all<{ id: string; body: string }>()).results;
  const files = async () => (await h.tripDb.prepare("SELECT filename,r2_key FROM attachments WHERE email_id IS NOT NULL ORDER BY filename").all<{ filename: string; r2_key: string }>()).results;
  const objects = async () => (await h.files.list({ prefix: `${tripPrefix(FIXTURE_TRIP.id)}emails/` })).objects.map((o) => o.key.slice(tripPrefix(FIXTURE_TRIP.id).length)).sort();
  const dirty = async () => (await h.tripDb.prepare("SELECT value FROM meta WHERE key='triage_dirty_at'").first<{ value: string }>())?.value ?? null;
  /** Long enough ago that the cron stops waiting for a retry. */
  const abandon = async () => {
    await h.tripDb.prepare("UPDATE inbound_email_ingests SET started_at='2026-01-01T00:00:00.000Z' WHERE status='ingesting'").run();
    await h.tripDb.prepare("UPDATE pending_r2_deletions SET not_before='2026-01-01T00:00:00.000Z' WHERE not_before IS NOT NULL").run();
  };
  const failPuts = (shouldFail: (n: number) => boolean) => {
    let n = 0;
    h.env.FILES = new Proxy(workerFiles, { get: (t, p) => (p === "put" ? (...a: Parameters<R2Bucket["put"]>) => (shouldFail(++n) ? Promise.reject(new Error("r2 down")) : t.put(...a)) : typeof Reflect.get(t, p) === "function" ? Reflect.get(t, p).bind(t) : Reflect.get(t, p)) });
  };
  const healed = () => {
    h.env.FILES = workerFiles;
  };

  beforeEach(async () => {
    healed();
    await h.tripDb.prepare("DELETE FROM attachments").run();
    await h.tripDb.prepare("DELETE FROM pending_r2_deletions").run();
    await h.tripDb.prepare("DELETE FROM inbound_email_ingests").run().catch(() => {});
    await h.tripDb.prepare("DELETE FROM meta WHERE key='triage_dirty_at'").run();
    for (const o of (await h.files.list({ prefix: `${tripPrefix(FIXTURE_TRIP.id)}emails/` })).objects) await h.files.delete(o.key);
  });

  const expectOneComplete = async () => {
    expect(await emails()).toHaveLength(1);
    expect((await files()).map((f) => f.filename)).toEqual(["one.pdf", "two.pdf"]);
    expect(await objects()).toEqual((await files()).map((f) => f.r2_key).sort());
    expect(await dirty()).not.toBeNull();
  };

  it("the same message delivered twice is one email with one set of files", async () => {
    await h.email(AS, withFiles());
    await h.email(AS, withFiles());
    await expectOneComplete();
  });

  it("a different forward of the same text is a new email", async () => {
    await h.email(AS, withFiles("<first@mail.example.com>"));
    await h.email(AS, withFiles("<second@mail.example.com>"));
    expect(await emails()).toHaveLength(2);
  });

  it("the same message id with different content is a new email", async () => {
    await h.email(AS, mail([...auth, "Message-ID: <same@mail.example.com>"], "first"));
    await h.email(AS, mail([...auth, "Message-ID: <same@mail.example.com>"], "second"));
    expect(await emails()).toHaveLength(2);
  });

  it("hides the email from triage until its files are stored; the retry resumes", async () => {
    failPuts((n) => n === 2);
    await expect(h.email(AS, withFiles())).rejects.toThrow();
    expect(await emails()).toEqual([]);
    expect(await dirty()).toBeNull();
    expect(await files()).toHaveLength(1);
    healed();
    await h.email(AS, withFiles());
    await expectOneComplete();
    await h.scheduled();
    await abandon();
    await h.scheduled();
    expect(await objects()).toHaveLength(2);
  });

  for (const boundary of [/INSERT INTO inbound_email_ingests/, /SELECT .* FROM inbound_email_ingests WHERE dedupe_key/, /INSERT INTO pending_r2_deletions/, /INSERT OR IGNORE INTO attachments/, /DELETE FROM pending_r2_deletions/, /INSERT OR IGNORE INTO inbound_emails/, /UPDATE inbound_email_ingests SET status/, /INSERT INTO meta/])
    it(`a D1 failure at ${boundary.source} is retried into one complete email`, async () => {
      h.failD1(boundary);
      await expect(h.email(AS, withFiles())).rejects.toThrow();
      await h.email(AS, withFiles());
      expect(await emails()).toHaveLength(1);
      expect(await files()).toHaveLength(2);
      // Whatever the failed attempt stored is cleaned up, and only that.
      await abandon();
      await h.scheduled();
      await h.scheduled();
      await expectOneComplete();
    });

  it("an object stored by an attempt that then died is removed, and only after the wait", async () => {
    h.failD1(/INSERT OR IGNORE INTO attachments/);
    await expect(h.email(AS, withFiles())).rejects.toThrow();
    expect(await objects()).toHaveLength(1);
    await h.scheduled();
    expect(await objects()).toHaveLength(1); // could still be mid-upload
    await abandon();
    await h.scheduled();
    expect(await objects()).toEqual([]);
  });

  it("only the attempt whose row landed takes its deletion back", async () => {
    await h.tripDb.prepare("INSERT INTO inbound_email_ingests (dedupe_key,email_id,user_id,subject,status,started_at) VALUES ('k','em-race','seed-alex','s','ingesting','2026-01-01')").run();
    h.beforeNextBatch(async () => {
      await h.tripDb.prepare("INSERT INTO attachments (id,email_id,user_id,filename,content_type,size,r2_key,created_at) VALUES ('at-race','em-race','seed-alex','winner.pdf','application/pdf',1,'emails/em-race/winner','2026-01-01')").run();
    });
    await h.inTrip(() => putAttachmentOnce(h.env, { id: "at-race", body: new ArrayBuffer(1), size: 1, filename: "loser.pdf", contentType: "application/pdf", user: asPersonId(h.id("Alex")), emailId: "em-race", notBefore: "2026-01-01T00:00:00.000Z" }));
    const queued = (await h.tripDb.prepare("SELECT r2_key FROM pending_r2_deletions").all<{ r2_key: string }>()).results;
    expect(queued).toHaveLength(1);
    expect(queued[0].r2_key).toContain("loser.pdf");
    expect((await h.tripDb.prepare("SELECT r2_key FROM attachments WHERE id='at-race'").first<{ r2_key: string }>())?.r2_key).toBe("emails/em-race/winner");
  });

  it("an abandoned ingestion still reaches triage, saying which files are missing", async () => {
    failPuts((n) => n === 2);
    await expect(h.email(AS, withFiles())).rejects.toThrow();
    healed();
    await abandon();
    await h.scheduled();
    const [row] = await emails();
    expect(row.body).toContain("[ingest-incomplete]");
    expect(row.body).toContain("two.pdf");
    expect(row.body).toContain("Booked");
    expect(await dirty()).not.toBeNull();
    // A late redelivery changes nothing.
    await h.email(AS, withFiles());
    expect(await emails()).toHaveLength(1);
  });

  it("an abandoned ingestion whose finish fails is tried again on the next tick", async () => {
    failPuts((n) => n === 1);
    await expect(h.email(AS, withFiles())).rejects.toThrow();
    healed();
    await abandon();
    h.failD1(/INSERT OR IGNORE INTO inbound_emails/);
    await h.scheduled();
    expect(await emails()).toEqual([]);
    await h.scheduled();
    expect(await emails()).toHaveLength(1);
    expect(await dirty()).not.toBeNull();
  });
});
