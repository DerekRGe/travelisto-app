---
name: trip-process-videos
description: On a computer, read the trip videos the cloud run could not (ideas marked "needs local"), add what they show to the trip's plan through the Trip API, and close their ideas. Use when the trip owner runs /trip-process-videos, is told videos are waiting to be watched, or passes a video link or idea id.
argument-hint: "[trip id] [idea ids or video links]"
---

# Process videos on a computer

The last resort, and it should be rare: the cloud run tries a download, a direct download and the transcript services first (`/trip-video-transcript`). This does the video part where downloads work, then finishes each idea as `/trip-triage` would. Like every trip skill, it never edits a skill (`.claude/skills/trip-README.md`).

Arguments (optional): idea ids (`bl-…`) or video links. With none, every `local_videos` item of the trip.

1. **Setup**, from `app/`. With the agent token: `npm run -s agent -- claim <trip id>` (it saves the run for the later commands). Without it: `TRIP_API_URL` and `TRIAGE_TOKEN` in `app/.triage.env`, and take the lock with `npx tsx scripts/triage-client.ts lock owner-<UTC timestamp>` (a 409 means a run is busy: wait, or stop). **Always release at the end**, even on failure (`npm run -s agent -- release`, or `triage-client.ts unlock <run>`; add `--failed` if the work was not finished).
2. **Read the trip**: `npm run -s agent -- context` (profile: food rules, mobility, hard no's) and `npx tsx scripts/triage-client.ts pending --json > "$SCRATCH/pending.json"`. The work list is `local_videos`, or the ids and links given (a given id can be in any status, to re-read a video the cloud only skimmed). Read each item's title, text, city and `replies`.
3. **Read each video**: `scripts/video-extract.sh <url> "$SCRATCH/video-<id>" --idea <id>`, then `info.json`, `transcript.txt` and **every** `sheet-NN.jpg` (or `slide-NN.jpg`) with Read. Still blocked: `npx tsx scripts/transcript.ts <url> "$SCRATCH/video-<id>" --idea <id>` (on a claimed run both record the credits they spend in the trip). Nothing at all (deleted or private): ack the idea `question`, asking the group for the place names.
4. **Add it to the plan** by `/trip-triage` step 6: dedupe with `npm run -s plan -- find`, respect the profile and any replies, give each new row `source=<idea id>`, `source_type`, `source_url`, `suggested_by`, `added_on`, research addresses and hours with sources and dates. A getting-ready tip becomes a prep tip row. Changes to the itinerary follow "Big or small" in `.claude/skills/trip-triage/references/proposals.md`.
5. **Show the owner** a short summary per video: what it showed, the rows added (ids), what was skipped and why.
6. **Publish**: `npm run -s plan -- check`, then `npm run -s plan -- publish --summary "Videos: …"` (not if `plan status` showed someone else's unpublished changes before you started).
7. **Ack** each idea (`done` with a one-sentence note for the group, or `in-changeset`, `question`, `declined`): `npx tsx scripts/triage-client.ts ack "$SCRATCH/ack.json"` with the keys in the triage reference ("Ack"); check the counts. Then release (step 1).
