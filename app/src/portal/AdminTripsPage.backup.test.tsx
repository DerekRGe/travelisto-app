// @vitest-environment jsdom
/**
 * A.2 (OBS-06): the admin trips page marks a trip whose backup is late, in words. Over two days since the last one; or none and the trip
 * is over a day old. English and Spanish.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { auth as authEn } from "@/i18n/en/auth";
import { auth as authEs } from "@/i18n/es-MX/auth";
import { BackupDd, backupOverdue } from "./AdminTripsPage";

afterEach(() => {
  cleanup();
  document.documentElement.lang = "";
});

const NOW = Date.parse("2027-01-10T12:00:00Z");
const ago = (h: number) => new Date(NOW - h * 3_600_000).toISOString();

describe("backupOverdue", () => {
  it("a last backup is overdue past two days, not before", () => {
    expect(backupOverdue({ last_backup_at: ago(47), created_at: ago(900) }, NOW)).toBe(false);
    expect(backupOverdue({ last_backup_at: ago(49), created_at: ago(900) }, NOW)).toBe(true);
  });
  it("no backup is overdue once the trip is over a day old", () => {
    expect(backupOverdue({ last_backup_at: null, created_at: ago(23) }, NOW)).toBe(false);
    expect(backupOverdue({ last_backup_at: null, created_at: ago(25) }, NOW)).toBe(true);
  });
});

describe("the backup row", () => {
  it("says 'overdue' in words, and in Spanish", () => {
    const late = { last_backup_at: null, created_at: ago(72) };
    const { unmount } = render(
      <dl>
        <BackupDd trip={late} now={NOW} />
      </dl>,
    );
    expect(screen.getByText(new RegExp(authEn.admin.backupOverdue))).toBeTruthy();
    unmount();
    document.documentElement.lang = "es-MX";
    render(
      <dl>
        <BackupDd trip={late} now={NOW} />
      </dl>,
    );
    expect(screen.getByText(new RegExp(authEs.admin.backupOverdue))).toBeTruthy();
  });
  it("shows nothing extra for a recent backup", () => {
    render(
      <dl>
        <BackupDd trip={{ last_backup_at: ago(5), created_at: ago(900) }} now={NOW} />
      </dl>,
    );
    expect(screen.queryByText(new RegExp(authEn.admin.backupOverdue))).toBeNull();
  });
});
