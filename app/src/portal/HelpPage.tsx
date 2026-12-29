import { Ellipsis, EllipsisVertical, Share, SquarePlus } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { Fragment, useEffect } from "react";
import { followerHome, GROUP_KEYS, groupName, helpFor, TAB_KEYS, tabIcon, tabName } from "./help-guide";
import { text, portalLang } from "./text";

/** The buttons a Home Screen step can show with {name}: iPhone Share, ⋯ and Add to Home Screen, Android's ⋮ (the same as the static help page). */
export const STEP_ICONS: Record<string, LucideIcon> = { share: Share, more: Ellipsis, add: SquarePlus, menu: EllipsisVertical };

/** A step's words, with each {icon} drawn as a small key like the button the reader is looking for. */
function Step({ text: step }: { text: string }) {
  return (
    <>
      {step.split(/(\{\w+\})/).map((part, i) => {
        const name = /^\{(\w+)\}$/.exec(part)?.[1];
        const Icon = name ? STEP_ICONS[name] : undefined;
        if (!Icon) return <Fragment key={i}>{part}</Fragment>;
        return (
          <span key={i} className="mx-0.5 inline-flex size-6 translate-y-1 items-center justify-center rounded-md border border-line bg-sunken text-ink">
            <Icon size={16} aria-hidden />
          </span>
        );
      })}
    </>
  );
}

const H2 = "font-display text-2xl font-medium tracking-[-0.01em] text-ink";
const H3 = "text-base font-semibold text-ink";

function Steps({ steps }: { steps: readonly string[] }) {
  return (
    <ol className="grid list-decimal gap-2 pl-5 text-ink-2 marker:font-semibold marker:text-ink">
      {steps.map((s) => (
        <li key={s} className="leading-relaxed">
          <Step text={s} />
        </li>
      ))}
    </ol>
  );
}

/**
 * The help page (/help, roadmap U.6): the portal's and every trip's, readable signed out. Its text is i18n/*\/portalHelp.ts, written
 * for no trip in particular; tab and group names are the app's own (help-guide.ts). Sections are in the order a new person needs them.
 * `feedback` is the Send feedback entry (roadmap U.7), given by the portal's layout.
 */
export function HelpPage({ feedback }: { feedback?: React.ReactNode }) {
  const h = helpFor(portalLang());
  const t = text();
  useEffect(() => {
    document.title = `${h.title} · ${t.product}`;
  }, [h.title, t.product]);
  const sections = [
    ["signIn", h.sections.signIn],
    ["install", h.sections.install],
    ["portal", h.sections.portal],
    ["around", h.sections.around],
    ["feedback", h.sections.feedback],
  ] as const;
  return (
    <article className="mx-auto max-w-2xl space-y-10 pt-2 pb-10 sm:pt-4 [&_p]:max-w-lg">
      <header className="space-y-3">
        <h1 className="font-display text-4xl leading-[1.05] font-medium tracking-[-0.02em] text-ink sm:text-5xl">{h.heading}</h1>
        <p className="text-lead text-ink-2">{h.lede}</p>
        <nav aria-label={h.contents}>
          <ul className="flex flex-wrap gap-x-4">
            {sections.map(([id, title]) => (
              <li key={id}>
                <a href={`#help-${id}`} className="inline-flex min-h-11 items-center text-sm font-medium text-ink underline underline-offset-4">
                  {title}
                </a>
              </li>
            ))}
          </ul>
        </nav>
      </header>

      <section id="help-signIn" aria-labelledby="help-signIn-h" className="scroll-mt-4 space-y-3">
        <h2 id="help-signIn-h" className={H2}>
          {h.sections.signIn}
        </h2>
        <Steps steps={h.signIn.steps} />
        <p className="text-ink-2">{h.signIn.noCode}</p>
        <p className="text-ink-2">{h.signIn.again}</p>
      </section>

      <section id="help-install" aria-labelledby="help-install-h" className="scroll-mt-4 space-y-4">
        <h2 id="help-install-h" className={H2}>
          {h.sections.install}
        </h2>
        <p className="text-ink-2">{h.homeScreen.why}</p>
        {(["iphone", "android"] as const).map((phone) => (
          <div key={phone} className="card space-y-3 p-4">
            <h3 className={H3}>{h.homeScreen[phone].title}</h3>
            <Steps steps={h.homeScreen[phone].steps} />
            {phone === "iphone" && <p className="text-meta text-ink-3">{h.homeScreen.iphone.note}</p>}
          </div>
        ))}
      </section>

      <section id="help-portal" aria-labelledby="help-portal-h" className="scroll-mt-4 space-y-3">
        <h2 id="help-portal-h" className={H2}>
          {h.sections.portal}
        </h2>
        <p className="text-ink-2">{h.portal.intro}</p>
        <ul className="grid list-disc gap-2 pl-5 text-ink-2">
          {h.portal.items.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ul>
      </section>

      <section id="help-around" aria-labelledby="help-around-h" className="scroll-mt-4 space-y-5">
        <h2 id="help-around-h" className={H2}>
          {h.sections.around}
        </h2>
        <p className="text-ink-2">{h.around.lede}</p>
        <div className="space-y-3">
          <h3 className={H3}>{h.around.roles.title}</h3>
          <dl className="grid gap-3">
            {(["traveler", "follower", "owner"] as const).map((role) => (
              <div key={role} className="card p-4">
                <dt className="font-semibold text-ink">{h.around.roles[role].title}</dt>
                <dd className="mt-1 text-ink-2">{h.around.roles[role].body}</dd>
              </div>
            ))}
          </dl>
        </div>
        <div className="space-y-3">
          <h3 className={H3}>{h.around.tabsTitle}</h3>
          <ul className="border-y border-line">
            {TAB_KEYS.map((key) => {
              const Icon = tabIcon(key);
              return (
                <li key={key} className="flex items-start gap-3.5 border-b border-line py-3.5 last:border-b-0">
                  <span className="grid size-11 flex-none place-items-center rounded-xl bg-sunken text-ink">
                    <Icon size={22} strokeWidth={1.75} aria-hidden />
                  </span>
                  <div>
                    <p className="font-semibold text-ink">
                      {tabName(key)}
                      {key === "home" && <span className="font-normal text-ink-3"> · {followerHome()}</span>}
                    </p>
                    <p className="text-ink-2">{h.around.tabs[key]}</p>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
        <div className="space-y-3">
          <h3 className={H3}>{h.around.groupsTitle}</h3>
          <ul className="grid gap-3">
            {GROUP_KEYS.map((key) => {
              const name = groupName(key);
              return (
                <li key={key} className="card p-4">
                  {name && <p className="font-semibold text-ink">{name}</p>}
                  <p className="text-ink-2">{h.around.groups[key]}</p>
                </li>
              );
            })}
          </ul>
        </div>
        <p className="text-ink-2">{h.around.settings}</p>
        <p className="text-ink-2">{h.around.documents}</p>
      </section>

      <section id="help-feedback" aria-labelledby="help-feedback-h" className="scroll-mt-4 space-y-3">
        <h2 id="help-feedback-h" className={H2}>
          {h.sections.feedback}
        </h2>
        <p className="text-ink-2">{h.feedback.body}</p>
        <p className="text-ink-2">{h.feedback.notForTrip}</p>
        {feedback}
      </section>

      <p className="text-ink-2">{h.questions}</p>
    </article>
  );
}
