import clsx from "clsx";
import { Bot } from "lucide-react";
import { ASSISTANT_DISPLAY_NAME, isAssistant } from "@/lib/assistant";
import { initials, travelerFill } from "@/lib/people";

/**
 * Traveler initial in a small tinted circle. <Avatar name="Blair" size={20} />
 * Screen readers hear the name; pass `decorative` when the name is written right beside it.
 * The assistant (`id` or `name` "triage", src/lib/assistant.ts) is a robot drawing, never a letter: an "R" would read as a person.
 */
export function Avatar({ name, id, size = 22, ring, className, decorative }: { name: string; id?: string | null; size?: number; ring?: boolean; className?: string; decorative?: boolean }) {
  const robot = isAssistant(id ?? name);
  const label = robot ? ASSISTANT_DISPLAY_NAME : name;
  const fill = robot ? undefined : travelerFill(name);
  // A role's fill carries on-accent words in every look; the two fixed person fills carry white in light and dark.
  const fixed = fill?.startsWith("var(--person-");
  return (
    <span
      title={label}
      data-assistant={robot || undefined}
      {...(decorative ? { "aria-hidden": true } : { role: "img", "aria-label": label })}
      className={clsx(
        "inline-grid shrink-0 place-items-center rounded-full font-semibold",
        robot ? "border border-line-strong bg-sunken text-ink" : fixed ? "text-white" : "text-on-accent",
        ring && "ring-2 ring-card",
        className,
      )}
      style={{ width: size, height: size, fontSize: Math.max(12, Math.round(size * 0.48)), ...(fill ? { background: fill } : {}) }}
    >
      {robot ? <Bot size={Math.round(size * 0.66)} aria-hidden /> : initials(name)}
    </span>
  );
}

/** Overlapping avatars: <AvatarStack names={["Alex","Casey"]} /> */
export function AvatarStack({ names, size = 20 }: { names: string[]; size?: number }) {
  if (!names.length) return null;
  return (
    <span className="inline-flex -space-x-1.5">
      {names.map((n) => (
        <Avatar key={n} name={n} size={size} ring />
      ))}
    </span>
  );
}
