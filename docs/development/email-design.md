# Email design

_Written 2026-12-05 (roadmap U.1) as a best guess from what other organisations do (`decisions.md`). Mock-ups: `docs/development/emails/sign-in-code.html` and `docs/development/emails/invitation.html`; open them in a browser. They show the look; the app builds its emails from one layout and the interface catalogues, not from these files._

## What others do, and what we take from it

Sign-in code and invitation emails from Slack, Linear, Notion, GitHub and Microsoft share one shape: a small logo, one heading, one sentence saying why the email came, the code (or one button) large and on its own, how long it lasts, and a line for "if you didn't ask for this". No marketing, no footer menu, no images beyond the logo. A sender name people recognise helps both trust and spam filters.

Sources (read 2026-12-05): [Zoho ZeptoMail, OTP email practices](https://www.zoho.com/zeptomail/articles/otp-emails-best-practices.html); [React Email examples](https://react.email/examples) (Slack, Linear, Notion sign-in emails); [SaaSFrame, Slack verification email](https://www.saasframe.io/examples/slack-account-verification-email); [Litmus, dark mode in email](https://www.litmus.com/blog/the-ultimate-guide-to-dark-mode-for-email-marketers); [Email client rendering differences, 2026](https://dev.to/mailpeek/the-complete-guide-to-email-client-rendering-differences-in-2026-243f); [Apple, one-time codes](https://developer.apple.com/documentation/security/one-time-codes); [IETF draft, origin-bound one-time codes](https://www.ietf.org/archive/id/draft-wells-origin-bound-one-time-codes-00.html).

## The rules

1. **One layout for every email.** Logo row, heading, one or two sentences, the main thing (a code or a button), a short note, a footer line. Code email, invitation and any `notify()` email use it.
2. **The code.** Six digits in a monospace stack, about 32 px, letter-spaced, on its own line in a sunken box, with no spaces or dashes inside it, so a double-tap selects all of it. The subject keeps the code first: `123456 is your Travelisto code`. Phones and Gmail then offer it from the notification. The build sends this subject.
3. **Say how long and what if.** "It works for 5 minutes, once." and "If you didn't ask for it, ignore this email: nobody can sign in without the code."
4. **No images at all.** Gmail strips inline SVG and blocks `data:` images, and remote images bring loading delays and tracking. The logo is a 40 px table cell, ink with rounded corners, with "Tr" in bold paper-coloured text, beside the word Travelisto in the heading face. It looks like the portal's tile and needs no file.
5. **Fonts with fallbacks.** Heading: `Fraunces, Georgia, 'Times New Roman', serif` (Gmail and Outlook show Georgia). Body: `Inter, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif`. Nothing depends on the web font loading.
6. **Colours from `PORTAL_THEME`.** Page `#f6f5f2`, card `#ffffff`, ink `#15191c`, muted `#5b6168`, line `#e4e2dd`, button ink with paper text. Dark mode: `prefers-color-scheme` gives the theme's dark palette where the client supports it (Apple Mail); elsewhere ink on paper survives a client's own inversion because it has no colour.
7. **Built for every client.** Tables for layout, inline styles (one `<style>` block only for dark mode and the phone width), at most 600 px wide, under 100 KB (Gmail clips above about 102 KB). A hidden preheader repeats the first sentence so the inbox preview reads well.
8. **Plain text beside it.** Every email is sent as both; the text says the same in the same order.
9. **Words from the catalogues.** All text comes from `src/i18n/<lang>/` in the recipient's language; a trip's name, the inviter's name and a role arrive as values. No trip, place or person in the layout (`npm run trip-neutral`).
10. **Footer.** One line: "Travelisto, trip planning for friends and family. You got this because someone invited you, or you asked to sign in." No unsubscribe link: these emails are sent because the person asked or was invited. When `notify()` emails are added, theirs links to the person's notification settings.

## The two emails

| | Sign-in code | Invitation |
|---|---|---|
| Subject | `123456 is your Travelisto code` | `{inviter} invited you to {trip} on Travelisto` |
| Heading | Your sign-in code | You're invited to {trip} |
| Lead | Enter this code where you asked to sign in. | {inviter} added you as {role}. Open the invitation to join; you'll sign in with a code sent to this address. |
| Main | The code box | Button "Open the invitation" (ink, paper text, 44 px tall), and the link written out below it for clients that break buttons |
| Note | It works for 5 minutes, once. If you didn't ask for it, ignore this email. | The invitation works until {date}. If you weren't expecting it, you can ignore it. |

A code request never says whether the address has an account ([architecture.md](architecture.md) §5); the email is the same either way.

## Where the build differs from the mock-ups

Built 2026-12-05 (`app/worker/email-layout.ts`). The differences, and why:

- The code is 32 px as the rules say (the mock-up used 34 px); it drops to 30 px with 6 px letter-spacing at phone width.
- The invitation's note reads "The invitation works until {date}": the date is the invitation's real expiry (`expires_at`), written in the recipient's language, not a count of days.
- A `notify()` email (the fallback when a device cannot be pushed to) now uses the same layout. It has the title as heading, the sentence as lead, an "Open it" button when the app's address is known, and no note. Its footer is its own (notifications can be turned off in Settings), not the sign-in footer; a link to the settings page is not added yet. Its subject and heading are the notification's title and its lead is the notification's body, word for word, so the email reads like the push: the title says what happened and in which part of the app ("New document added"), the body names the thing and what to do ("\"Packing list\" has been added. Open it once with signal to keep it on your phone."). Those words, in every language, are in `app/worker/notify-words.ts` (2026-12-09), not in the interface catalogues; the button and the footer stay in `src/i18n/<lang>/auth.ts`.
- The preheader repeats the lead sentence, not the lead plus the note.
- Plain text: heading, lead, the code (or `label: link`), the note, then `--` and the footer, each separated by a blank line.

## Left for later

The `OTP-Token` header (an IETF draft that lets supporting mail clients and password managers fill the code on the right site only) is not standard yet and nothing confirms Apple or Gmail read it. Revisit when one of them does.
