/**
 * The evening wrap-up card on Home (post-trip D2): "Wrap up today · 3 stops to mark, costs to add, add photos",
 * one tap to /wrap-up. On a trip day once the day's last timed stop has started, or from 21:00 trip time, only when
 * something is left to do and this traveler hasn't finished or put it off. It counts only stops whose time has come
 * (wrap-up-stops.ts). The morning after (before 18:00), a day that wasn't wrapped up is offered once as "Finish yesterday". Renders nothing otherwise, and nothing for family or a preview.
 *
 *   <WrapUpCard date={today} />
 */
import { ChevronRight, MoonStar } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { t } from "@/i18n";
import { useNow } from "@/lib/clock";
import { addDays } from "@/lib/dates";
import { usePeople } from "@/lib/people";
import { tripMinutes } from "@/lib/now-next";
import { useStopMinutes } from "@/lib/stop-clock";
import { isTripDay, useWrapUpDays, useWrapUpNeeds } from "@/lib/wrap-up";
import { dayIsOver, passedStops } from "./wrap-up-stops";
import { tripSettings } from "@/shared/trip-settings";

const seenKey = (date: string) => `${tripSettings().storagePrefix}:wrap-up-offered:${date}`;
const wasOffered = (date: string) => {
  try {
    return localStorage.getItem(seenKey(date)) === "1";
  } catch {
    return false;
  }
};
const markOffered = (date: string) => {
  try {
    localStorage.setItem(seenKey(date), "1");
  } catch {
    /* ignore */
  }
};

export function WrapUpCard({ date }: { date: string }) {
  const people = usePeople();
  const now = useNow(60_000);
  const { stateOf } = useWrapUpDays();
  const yesterday = addDays(date, -1);
  const today = useWrapUpNeeds(date);
  const before = useWrapUpNeeds(yesterday);
  // "Once": decided when the card first appears, so it stays while Home is open and is gone after a reload.
  const [offerYesterday] = useState(() => !wasOffered(yesterday));
  const w = t.notify.wrap;
  const hour = Math.floor(tripMinutes(now) / 60);
  const mayShow = people.isTraveler && people.canWrite;
  const minutes = tripMinutes(now);
  const minutesOf = useStopMinutes(date);
  const toMark = passedStops(today.markable, { date, today: date, minutes, minutesOf }).filter((v) => !v.outcome).length;
  const todayTodo = toMark > 0 || today.paid > 0 || today.photos === 0;
  const dayDone = hour >= 21 || dayIsOver(today.markable, minutes, minutesOf);
  const showToday = mayShow && dayDone && isTripDay(date) && !stateOf(date) && todayTodo;
  const showYesterday = mayShow && !showToday && hour < 18 && offerYesterday && isTripDay(yesterday) && !stateOf(yesterday) && before.todo;
  useEffect(() => {
    if (showYesterday) markOffered(yesterday);
  }, [showYesterday, yesterday]);

  if (showToday) return <Card title={w.title} body={w.summary(toMark, today.paid > 0, today.photos === 0)} to="/wrap-up" />;
  if (showYesterday) return <Card title={w.yesterdayTitle} body={w.summary(before.unmarked.length, before.paid > 0, before.photos === 0) || w.yesterdayBody} to={`/wrap-up?date=${yesterday}`} />;
  return null;
}

function Card({ title, body, to }: { title: string; body: string; to: string }) {
  return (
    <Link to={to} className="card press group flex min-h-14 items-center gap-3 px-4 py-3 transition-colors duration-(--motion-fast) hover:border-line-strong">
      <MoonStar size={20} className="shrink-0 text-ink-2" aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="block text-copy font-semibold text-ink">{title}</span>
        <span className="block text-meta text-ink-3">{body}</span>
      </span>
      <ChevronRight size={16} className="shrink-0 text-ink-3 transition-transform duration-(--motion-fast) group-hover:translate-x-0.5" aria-hidden />
    </Link>
  );
}
