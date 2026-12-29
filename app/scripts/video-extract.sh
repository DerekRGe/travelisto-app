#!/usr/bin/env bash
# Read a TikTok (or Instagram / YouTube) video for triage: caption, transcript and frame sheets.
# Usage: scripts/video-extract.sh <url> <out-dir> [--no-whisper] [--idea <backlog id>] (a claimed run records any credit spent)
# When the site blocks the download (common for TikTok from cloud servers), a TikTok or Instagram video is
# fetched directly instead: links from ScrapeCreators (1 credit, needs SCRAPECREATORS_API_KEY), file from the
# platform's media servers. The details are saved in <out-dir>, and scripts/transcript.ts reuses them for free.
# Exit 3 = blocked and the direct download failed too: try scripts/transcript.ts, then /process-videos locally.
# TikTok photo slideshows come back as slide-NN.jpg (via ScrapeCreators, needs SCRAPECREATORS_API_KEY).
# Sets up a private Python venv on first use (yt-dlp, a bundled ffmpeg, faster-whisper).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
venv="${VIDEO_VENV:-${XDG_CACHE_HOME:-$HOME/.cache}/trip-engine-video}"
if [ ! -x "$venv/bin/python" ]; then
  python3 -m venv "$venv"
fi
"$venv/bin/python" -m pip install -q --disable-pip-version-check --upgrade yt-dlp curl_cffi imageio-ffmpeg >&2
if [[ " $* " != *" --no-whisper "* ]]; then
  "$venv/bin/python" -c "import faster_whisper" 2>/dev/null || "$venv/bin/python" -m pip install -q --disable-pip-version-check faster-whisper >&2
fi
exec "$venv/bin/python" "$here/video_extract.py" "$@"
