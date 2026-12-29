---
name: trip-video-transcript
description: Read a TikTok, Instagram reel or YouTube video for a trip idea - download with frames and transcript, else the published captions through ScrapeCreators, a direct download through ScrapeCreators, or an AI transcript through Supadata for short videos - and mark it "needs local" when none of that works. Use inside /trip-triage and /trip-process-videos, or whenever someone asks what a video says.
---

# Read a video

A run never edits this skill or any other (`.claude/skills/trip-README.md`).

Commands run from `app/`. One folder per video, the same for every step, so the paid details are fetched once: `DIR="$SCRATCH/video-<idea id>"`.

| Step | Command | Gets | Cost |
|---|---|---|---|
| 1 | `scripts/video-extract.sh <url> "$DIR" --idea <idea id>` | frames (`sheet-NN.jpg`), the platform's subtitles or a Whisper transcript, caption | free |
| 1b | inside step 1, by itself, when the site blocks the download of a TikTok or Instagram video | the same, from a direct download (`"download": "direct"` in `info.json`) | 1 ScrapeCreators credit |
| 2 | `npx tsx scripts/transcript.ts <url> "$DIR" --idea <idea id> --only scrapecreators` | caption, **length**, published captions | free after 1b (it reuses the saved details), else 1 credit, at most 2 |
| 3 | `npx tsx scripts/transcript.ts <url> "$DIR" --idea <idea id> --only supadata` | AI transcript, only for videos of 3 minutes or less | Supadata credits per minute |

Keys: `SCRAPECREATORS_API_KEY` and `SUPADATA_API_KEY`, from the routine's environment (or `app/.triage.env` on a computer). A missing key skips its step. Never print, log or commit them. Credits are shared by every trip: spend them only on an idea that is about this trip. On a claimed run both scripts record each spend in the trip (`POST /api/triage/video-credits`, with the `--idea` id; `GET` shows the totals); a failed record never fails the transcript (one line on stderr, and the run carries on). Each record names the service and its credits: 1 per ScrapeCreators call, 2 per started minute for Supadata. The record is skipped when no run is claimed.

## Order

1. **Free signals first.** If the idea's title, text or link already show it is not about this trip, decline it before running anything (step 1 can spend a credit when blocked).
2. **Step 1.** Exit 0: read `info.json` and `transcript.txt`, and **open every `sheet-NN.jpg`** (a photo slideshow gives `slide-NN.jpg`: open each). Signs and on-screen captions give the real names; the transcript can mishear them. Done.
3. **Exit 3** (blocked, and the direct download failed): `info.json` may already have the caption and length. Decide relevance from them, or run step 2. Not about this trip: decline; Supadata is never called.
4. **Relevant, no transcript yet**: step 3 in the same folder (it reads the length from step 2; pass `--duration <s>` when step 1 knows it). It refuses a video over 3 minutes or of unknown length (exit 5): do not raise the limit or work around it.
5. **Still nothing usable** (exit 4: no captions or speech; exit 5; a transcript under about 200 characters, only music, or names shown on screen and not spoken; a service out of credits or failing): ack the idea `needs-local` with a plain note ("This video is waiting to be watched."). The app shows it; the trip owner runs `/trip-process-videos` on a computer. If step 1 gave frames, never mark it `needs-local`: a computer would see no more. Ask the group instead.

Exit codes of `transcript.ts`: 0 ok, 1 a service failed (bad key, no credits, outage), 2 no keys, 4 no transcript anywhere, 5 too long or length unknown for Supadata.

## Reading the result

- **Words, not pictures.** Transcripts mishear place names: check each against the caption and a web search before adding a row. A dish without where to eat it: say so, do not guess.
- **Lyrics are not speech.** A transcript about nothing on the trip is the background song: treat it as no speech.
- Record where each fact came from (frames, captions, AI transcript, caption text) in the row's `notes`, so a later read knows what to double-check.
- A roundup becomes several rows, each with the same `source` (the idea id), `source_type` (`tiktok`, `instagram`, `youtube`) and `source_url`.
- A step out of credits: say so in the run summary so the owner can top up.
