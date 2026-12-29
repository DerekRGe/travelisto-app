"""Turn a TikTok / Instagram / YouTube link into things the triage agent can read.

The agent can't watch video, so this writes, into <out-dir>:
  info.json      title, caption (description), creator, duration, hashtags
  transcript.txt the platform's own subtitles, else a Whisper transcript of the audio
  sheet-NN.jpg   contact sheets of frames (4x2 per sheet), for on-screen text, shop signs and dishes
  slide-NN.jpg   instead of sheets for a TikTok photo slideshow (yt-dlp can't read those): one image per
                 slide, links from ScrapeCreators (1 credit, SCRAPECREATORS_API_KEY), images from TikTok's CDN
Run through scripts/video-extract.sh, which sets up the Python tools.
Usage: video_extract.py <url> <out-dir> [--no-whisper] [--idea <backlog id>]

When the site blocks yt-dlp (TikTok does, from cloud servers), a TikTok or Instagram video is fetched another
way: ScrapeCreators gives the video's details (1 credit, SCRAPECREATORS_API_KEY), which include direct links
to the video file, and the file is downloaded from the platform's own media servers. The rest (subtitles or
Whisper, frame sheets) is the same. The details response is saved as <out-dir>/scrapecreators-details.json,
and scripts/transcript.ts reads that file instead of paying for the same call again (and the other way round).
On a claimed run (TRIP_API_URL and TRIP_RUN_TOKEN, or the run `agent claim` saved), each paid ScrapeCreators call is recorded in the trip as
transcript.ts records its own (POST /api/triage/video-credits, with --idea when given); a failed record never fails this.

Exit codes: 0 ok, 1 other error, 3 the site blocked the download and the direct download didn't work either
(or there's no key): the caller falls back to scripts/transcript.ts, then /process-videos on the trip owner's computer.
"""
import glob
import json
import os
import re
import subprocess
import sys
import time

# Shared with scripts/transcript.ts: one paid details call per video per run, whichever script makes it.
DETAILS_FILE = "scrapecreators-details.json"
DETAILS_MAX_AGE_S = 6 * 3600  # the signed media links inside expire, so an old file is not reused
MAX_VIDEO_BYTES = 300 * 1024 * 1024
DOWNLOAD_DEADLINE_S = 600  # per link
MAX_LINKS_TRIED = 6
BROWSER_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"


def clean_vtt(path: str) -> str:
    lines, last = [], None
    for raw in open(path, encoding="utf-8", errors="replace"):
        s = raw.strip()
        if not s or s == "WEBVTT" or "-->" in s or s.isdigit() or s.startswith(("NOTE", "Kind:", "Language:")):
            continue
        s = re.sub(r"<[^>]+>", "", s)
        if s != last:
            lines.append(s)
            last = s
    return " ".join(lines)


def whisper(video: str) -> str:
    import imageio_ffmpeg
    import numpy as np
    from faster_whisper import WhisperModel  # installed on demand by video-extract.sh

    # Decode with the bundled ffmpeg (16 kHz mono float), so PyAV version quirks don't matter.
    pcm = subprocess.run(
        [imageio_ffmpeg.get_ffmpeg_exe(), "-loglevel", "error", "-i", video, "-f", "s16le", "-ac", "1", "-ar", "16000", "-"],
        capture_output=True, check=True,
    ).stdout
    audio = np.frombuffer(pcm, np.int16).astype(np.float32) / 32768.0
    model = WhisperModel(os.environ.get("WHISPER_MODEL", "base"), device="cpu", compute_type="int8")
    segments, info = model.transcribe(audio, vad_filter=True)
    text = " ".join(s.text.strip() for s in segments)
    return f"[whisper {info.language}] {text}" if text else ""


def env(key: str) -> str:
    """A key from the environment, else app/.triage.env (same lookup as transcript.ts)."""
    if os.environ.get(key):
        return os.environ[key]
    # TRIAGE_ENV_FILE points elsewhere (the tests point it at a missing file, as in transcript.ts).
    path = os.environ.get("TRIAGE_ENV_FILE") or os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".triage.env")
    if os.path.exists(path):
        for line in open(path, encoding="utf-8"):
            m = re.match(r"^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*?)\s*$", line)
            if m and m.group(1) == key:
                return re.sub(r"^(['\"])(.*)\1$", r"\2", m.group(2))
    return ""


def saved_claim() -> dict:
    """The run `agent claim` saved for later shells (scripts/run-claim.ts, same file and same rules), else {}.

    Used only when the environment has no run token: never for another trip (TRIP_API_URL) or another run (TRIP_RUN_ID),
    never once expired.
    """
    path = os.environ.get("TRIP_CLAIM_FILE") or os.path.join(os.path.expanduser("~"), ".trip-engine", "run-claim.json")
    try:
        with open(path, encoding="utf-8") as f:
            c = json.load(f)
        if not all(isinstance(c.get(k), str) for k in ("api_url", "run", "token", "expires_at")):
            return {}
        import datetime

        if datetime.datetime.fromisoformat(c["expires_at"].replace("Z", "+00:00")) <= datetime.datetime.now(datetime.timezone.utc):
            return {}
        url = env("TRIP_API_URL").rstrip("/")
        if url and url != c["api_url"].rstrip("/"):
            return {}
        if env("TRIP_RUN_ID") and env("TRIP_RUN_ID") != c["run"]:
            return {}
        return c
    except Exception:  # noqa: BLE001 - no file, damaged, or a bad date: no claim
        return {}


# The idea the video came from (--idea <backlog id>), named in the credit record.
IDEA = ""


def report_credits(credits: int) -> bool:
    """Record ScrapeCreators credits spent in the claimed trip (POST /api/triage/video-credits), as transcript.ts does.

    Best effort: without a run (TRIP_API_URL and TRIP_RUN_TOKEN) nothing is sent, and a refused or failed call is one
    line on stderr, never an error. Never prints the token.
    """
    import urllib.error
    import urllib.request

    base = env("TRIP_API_URL").rstrip("/")
    token = env("TRIP_RUN_TOKEN")
    if not token:
        claim = saved_claim()
        base, token = (claim.get("api_url", "").rstrip("/"), claim.get("token", "")) if claim else (base, token)
    if not credits or not base or not token:
        return False
    headers = {"authorization": f"Bearer {token}", "content-type": "application/json"}
    if env("CF_ACCESS_CLIENT_ID") and env("CF_ACCESS_CLIENT_SECRET"):
        headers["CF-Access-Client-Id"] = env("CF_ACCESS_CLIENT_ID")
        headers["CF-Access-Client-Secret"] = env("CF_ACCESS_CLIENT_SECRET")
    body = {"service": "scrapecreators", "credits": credits}
    if IDEA:
        body["backlog_id"] = IDEA
    try:
        req = urllib.request.Request(base + "/api/triage/video-credits", data=json.dumps(body).encode(), headers=headers, method="POST")
        urllib.request.urlopen(req, timeout=30).read()
        return True
    except urllib.error.HTTPError as e:
        print(f"credits: not recorded for scrapecreators (HTTP {e.code}).", file=sys.stderr)
    except Exception as e:  # noqa: BLE001 - the video matters more than the tally
        print(f"credits: not recorded for scrapecreators ({type(e).__name__}).", file=sys.stderr)
    return False


def platform_of(url: str) -> str:
    if re.search(r"tiktok\.com", url, re.I):
        return "tiktok"
    if re.search(r"instagram\.com", url, re.I):
        return "instagram"
    return "other"


def cached_details(url: str, out: str, platform: str):
    """The details response an earlier step saved in this folder: (True, body) or (False, None).

    body is None when the earlier call said "no such video" (404), so that isn't asked, or paid for, twice.
    """
    path = os.path.join(out, DETAILS_FILE)
    try:
        c = json.load(open(path, encoding="utf-8"))
    except Exception:  # noqa: BLE001 - missing or unreadable: no cache
        return False, None
    if not isinstance(c, dict) or c.get("url") != url or c.get("platform") != platform:
        return False, None
    if time.time() - float(c.get("fetched_at") or 0) > DETAILS_MAX_AGE_S:
        return False, None
    body = c.get("body")
    return True, body if isinstance(body, dict) else None


def details(url: str, out: str, platform: str):
    """The video's details from ScrapeCreators: the saved copy if there is one, else one call (1 credit).

    Returns the response body, or None (no key, not found, or the API failed). Never prints the key.
    """
    import urllib.error
    import urllib.parse
    import urllib.request

    hit, body = cached_details(url, out, platform)
    if hit:
        print("scrapecreators: reused the details saved in this folder (no credit).", file=sys.stderr)
        return body
    key = env("SCRAPECREATORS_API_KEY")
    if not key:
        print("no SCRAPECREATORS_API_KEY: skipped the direct download.", file=sys.stderr)
        return None
    api = os.environ.get("SCRAPECREATORS_API_BASE") or "https://api.scrapecreators.com"
    # The same calls transcript.ts makes, so either script can reuse the other's saved response.
    if platform == "tiktok":
        endpoint = "/v2/tiktok/video?" + urllib.parse.urlencode({"url": url, "get_transcript": "true"})
    elif platform == "instagram":
        endpoint = "/v1/instagram/post?" + urllib.parse.urlencode({"url": url})
    else:
        return None
    status, body = 200, None
    try:
        body = json.load(urllib.request.urlopen(urllib.request.Request(api + endpoint, headers={"x-api-key": key}), timeout=90))
    except urllib.error.HTTPError as e:
        if e.code != 404:
            print(f"scrapecreators: details call failed (HTTP {e.code}).", file=sys.stderr)
            return None
        status = 404
    except Exception as e:  # noqa: BLE001
        print(f"scrapecreators: details call failed ({type(e).__name__}).", file=sys.stderr)
        return None
    # An answer (a 404 for a missing video too) costs the credit, as transcript.ts counts it.
    report_credits(1)
    if not isinstance(body, dict):
        body = None
    json.dump({"url": url, "platform": platform, "status": status, "fetched_at": int(time.time()), "body": body},
              open(os.path.join(out, DETAILS_FILE), "w", encoding="utf-8"), ensure_ascii=False)
    return body


def media_urls(body: dict, platform: str) -> list:
    """Direct links to the video file in a details response, best first, as (url, size in bytes or None).

    TikTok: the plain H.264 "play" file first (no watermark), then the other renditions, the watermarked
    download last. Each rendition lists the same file on two or three servers. Instagram: the reel's video_url.
    Field names seen in real responses on 2026-12-02; unknown shapes just give fewer links.
    """
    found, seen = [], set()

    def add(u, size=None):
        if isinstance(u, str) and u.startswith("http") and u not in seen:
            seen.add(u)
            found.append((u, size if isinstance(size, (int, float)) and size > 0 else None))

    def add_addr(a):
        if isinstance(a, str):
            add(a)
        elif isinstance(a, dict):
            for u in a.get("url_list") or []:
                add(u, a.get("data_size"))
            add(a.get("url"), a.get("data_size"))

    if platform == "tiktok":
        d = body.get("aweme_detail") or body.get("aweme_details") or body
        if isinstance(d, list):
            d = d[0] if d else {}
        v = (d or {}).get("video") or {}
        for k in ("play_addr_h264", "play_addr", "download_no_watermark_addr", "play_addr_bytevc1"):
            add_addr(v.get(k))
        for br in v.get("bit_rate") or []:
            if isinstance(br, dict):
                add_addr(br.get("play_addr"))
        add_addr(v.get("download_addr"))
    elif platform == "instagram":
        data = body.get("data") if isinstance(body.get("data"), dict) else body
        m = data.get("xdt_shortcode_media") or data.get("shortcode_media") or data
        nodes = [m] + [e.get("node") or {} for e in ((m.get("edge_sidecar_to_children") or {}).get("edges") or []) if isinstance(e, dict)]
        for n in nodes:
            add(n.get("video_url"))
            for ver in n.get("video_versions") or []:
                if isinstance(ver, dict):
                    add(ver.get("url"))
    return found


def fetch_media(urls: list, dest: str, referer: str, max_bytes: int = MAX_VIDEO_BYTES) -> bool:
    """Download the first link that gives a real video file to dest. False when every link is refused."""
    import urllib.request

    tried = 0
    for u, size in urls:
        if not re.match(r"^(https://|http://127\.0\.0\.1[:/])", str(u)):
            continue  # only https web links (and the tests' own local server): never file: from an API answer
        if size and size > max_bytes:
            continue  # a smaller rendition may follow
        if tried >= MAX_LINKS_TRIED:
            break
        tried += 1
        host = re.sub(r"^https?://([^/]+).*$", r"\1", u)
        try:
            req = urllib.request.Request(u, headers={"User-Agent": BROWSER_UA, "Referer": referer, "Accept": "*/*"})
            start, got, head = time.time(), 0, b""
            with urllib.request.urlopen(req, timeout=60) as r, open(dest, "wb") as f:
                if int(r.headers.get("Content-Length") or 0) > max_bytes:
                    raise ValueError("file too big")
                while True:
                    chunk = r.read(1 << 16)
                    if not chunk:
                        break
                    if not head:
                        head = chunk[:64]
                    got += len(chunk)
                    if got > max_bytes:
                        raise ValueError("file too big")
                    if time.time() - start > DOWNLOAD_DEADLINE_S:
                        raise TimeoutError("download took too long")
                    f.write(chunk)
            # A refusal often arrives as a small HTML or JSON page with status 200.
            if got < 10_000 or head.lstrip()[:1] in (b"<", b"{"):
                raise ValueError("not a video file")
            return True
        except Exception as e:  # noqa: BLE001 - try the next link
            print(f"direct download: {host} refused ({type(e).__name__}: {str(e)[:80]}).", file=sys.stderr)
            if os.path.exists(dest):
                os.remove(dest)
    return False


def tiktok_captions(body: dict, out: str) -> None:
    """Save the captions TikTok already published as video.<lang>.vtt, where the normal pipeline looks for them."""
    import urllib.request

    d = body.get("aweme_detail") or {}
    tracks = [t for t in (((d.get("video") or {}).get("cla_info") or {}).get("caption_infos") or []) if isinstance(t, dict)]
    lang_of = lambda t: str(t.get("language_code") or t.get("lang") or "und").split("-")[0]  # noqa: E731
    tracks.sort(key=lambda t: 0 if lang_of(t).startswith("en") else 1)
    vtt = body.get("transcript") if isinstance(body.get("transcript"), str) else ""
    lang = lang_of(tracks[0]) if tracks else "en"
    if "-->" not in vtt:
        vtt = ""
        for t in tracks[:2]:  # the caption file is on TikTok's CDN: free
            try:
                req = urllib.request.Request(str(t.get("url")), headers={"User-Agent": BROWSER_UA, "Referer": "https://www.tiktok.com/"})
                text = urllib.request.urlopen(req, timeout=30).read(2_000_000).decode("utf-8", "replace")
            except Exception:  # noqa: BLE001
                continue
            if "-->" in text:
                vtt, lang = text, lang_of(t)
                break
    if vtt:
        open(os.path.join(out, f"video.{lang}.vtt"), "w", encoding="utf-8").write(vtt)


def direct(url: str, out: str):
    """yt-dlp was blocked: get the video file through the links in ScrapeCreators' details (at most 1 credit).

    On success video.mp4 (and any published captions) are in out, and this returns the same fields main()
    reads from yt-dlp's info file. Returns None when there is no key, no link, or every link was refused.
    Even then info.json has the caption and length if the details call worked, for the relevance check.
    """
    platform = platform_of(url)
    if platform not in ("tiktok", "instagram"):
        return None
    body = details(url, out, platform)
    if not body:
        return None
    if platform == "tiktok":
        d = body.get("aweme_detail") or {}
        author = d.get("author") or {}
        ms = (d.get("video") or {}).get("duration")
        meta = {
            "description": d.get("desc") or "",
            "uploader": author.get("unique_id") or author.get("nickname"),
            "duration": ms / 1000 if isinstance(ms, (int, float)) and ms > 0 else None,
        }
        referer = "https://www.tiktok.com/"
    else:
        data = body.get("data") if isinstance(body.get("data"), dict) else body
        m = data.get("xdt_shortcode_media") or data.get("shortcode_media") or {}
        edges = (m.get("edge_media_to_caption") or {}).get("edges") or []
        dur = m.get("video_duration")
        meta = {
            "description": ((edges[0].get("node") or {}).get("text") if edges else "") or "",
            "uploader": (m.get("owner") or {}).get("username"),
            "duration": dur if isinstance(dur, (int, float)) and dur > 0 else None,
        }
        referer = "https://www.instagram.com/"
    meta["webpage_url"] = url
    meta["title"] = meta["description"].split("\n")[0][:120]
    json.dump(build_info(url, meta), open(os.path.join(out, "info.json"), "w"), ensure_ascii=False, indent=2)
    urls = media_urls(body, platform)
    if not urls:
        print("direct download: the details have no link to the video file.", file=sys.stderr)
        return None
    if not fetch_media(urls, os.path.join(out, "video.mp4"), referer):
        return None
    if platform == "tiktok":
        tiktok_captions(body, out)
    meta["download"] = "direct"
    return meta


def build_info(url: str, meta: dict) -> dict:
    desc = meta.get("description") or ""
    return {
        "url": url,
        "webpage_url": meta.get("webpage_url"),
        "title": meta.get("title"),
        "caption": desc,
        "creator": meta.get("uploader") or meta.get("channel"),
        "duration_s": meta.get("duration"),
        "hashtags": re.findall(r"#(\w+)", desc),
    }


def probe_duration(video: str):
    """Length in seconds read from the file, for when the details didn't give one."""
    import imageio_ffmpeg

    err = subprocess.run([imageio_ffmpeg.get_ffmpeg_exe(), "-i", video], capture_output=True, text=True).stderr
    m = re.search(r"Duration: (\d+):(\d+):(\d+(?:\.\d+)?)", err)
    return int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3)) if m else None


def ytdlp(url: str, out: str, meta_path: str) -> list:
    """Download with yt-dlp. Returns the error texts; on success meta_path exists."""
    base = [sys.executable, "-m", "yt_dlp", "-q", "--no-warnings", "--no-playlist", "--write-info-json",
            "--write-subs", "--write-auto-subs", "--sub-langs", "en.*,eng.*,zh.*,chi.*,cmn.*",
            "-f", "mp4/best[height<=720]/best", "-o", os.path.join(out, "video.%(ext)s")]
    errors = []
    # Plain first, then pretending to be a real browser, which gets past some bot checks.
    for extra in ([], ["--impersonate", "chrome"], ["--impersonate", "safari"]):
        dl = subprocess.run(base + extra + [url], capture_output=True, text=True)
        if os.path.exists(meta_path):
            break
        errors.append(dl.stderr.strip()[-300:])
    return errors


def slideshow(url: str, photo_url: str, out: str) -> int:
    """A TikTok photo slideshow: caption and slide links from ScrapeCreators (1 credit), images from TikTok's CDN.

    Writes info.json, transcript.txt (slideshows have music, not speech) and slide-NN.jpg, one per photo at
    full size, because the on-screen captions on each slide are usually the whole point.
    """
    import urllib.parse
    import urllib.request

    import imageio_ffmpeg

    key = env("SCRAPECREATORS_API_KEY")
    if not key:
        print("photo slideshow, and no SCRAPECREATORS_API_KEY to fetch its slides: run /process-videos locally.", file=sys.stderr)
        return 3
    api = "https://api.scrapecreators.com/v2/tiktok/video?" + urllib.parse.urlencode({"url": photo_url})
    try:
        body = json.load(urllib.request.urlopen(urllib.request.Request(api, headers={"x-api-key": key}), timeout=60))
    except Exception as e:  # noqa: BLE001
        print(f"photo slideshow: ScrapeCreators failed ({type(e).__name__}).", file=sys.stderr)
        return 3
    report_credits(1)
    d = body.get("aweme_detail") or {}
    images = (d.get("image_post_info") or {}).get("images") or []
    if not images:
        print("photo slideshow: ScrapeCreators returned no slides (private or deleted?).", file=sys.stderr)
        return 1
    desc = d.get("desc") or ""
    author = d.get("author") or {}
    info = {
        "url": url,
        "webpage_url": photo_url,
        "title": desc.split("\n")[0][:120],
        "caption": desc,
        "creator": author.get("unique_id") or author.get("nickname"),
        "duration_s": None,
        "hashtags": re.findall(r"#(\w+)", desc),
        "slideshow": True,
    }
    json.dump(info, open(os.path.join(out, "info.json"), "w"), ensure_ascii=False, indent=2)
    open(os.path.join(out, "transcript.txt"), "w").write("[photo slideshow: no speech; read the slide-NN.jpg images]")

    ffmpeg = imageio_ffmpeg.get_ffmpeg_exe()
    slides, missing = [], []
    for n, img in enumerate(images, 1):
        # Every rendition is the same photo; try each until one downloads.
        urls = [u for k in ("display_image", "owner_watermark_image", "user_watermark_image")
                for u in ((img.get(k) or {}).get("url_list") or [])]
        raw, dest = os.path.join(out, f"slide-{n:02d}.img"), os.path.join(out, f"slide-{n:02d}.jpg")
        for u in urls:
            try:
                req = urllib.request.Request(u, headers={"User-Agent": "Mozilla/5.0", "Referer": "https://www.tiktok.com/"})
                open(raw, "wb").write(urllib.request.urlopen(req, timeout=60).read())
            except Exception:  # noqa: BLE001
                continue
            # Slides come as WebP; JPEG at most 1200 px tall stays readable and small.
            ok = subprocess.run([ffmpeg, "-loglevel", "error", "-y", "-i", raw, "-vf", "scale=-2:'min(1200,ih)'", dest]).returncode == 0
            os.remove(raw)
            if ok:
                slides.append(dest)
                break
        else:
            missing.append(n)
    if not slides:
        print("photo slideshow: TikTok's image server refused every slide: run /process-videos locally.", file=sys.stderr)
        return 3
    note = f", slides {missing} failed" if missing else ""
    print(json.dumps({**info, "caption": desc[:200], "slides": slides, "note": f"{len(images)} photos{note}"}, ensure_ascii=False, indent=2))
    return 0


def main() -> int:
    global IDEA
    argv = sys.argv[1:]
    if "--idea" in argv:
        i = argv.index("--idea")
        IDEA = argv[i + 1] if i + 1 < len(argv) else ""
        argv = argv[:i] + argv[i + 2:]
    args = [a for a in argv if not a.startswith("--")]
    if len(args) != 2:
        print(__doc__)
        return 2
    url, out = args
    os.makedirs(out, exist_ok=True)
    meta_path = os.path.join(out, "video.info.json")
    errors = ytdlp(url, out, meta_path)
    if os.path.exists(meta_path):
        meta = json.load(open(meta_path))
        os.remove(meta_path)
    else:
        # yt-dlp can't read TikTok photo slideshows ("Unsupported URL: …/photo/…"): get the slides another way.
        photo = next((m.group(0) for e in errors for m in [re.search(r"https://www\.tiktok\.com/@[^/\s]+/photo/\d+", e)] if m), None)
        if photo or re.search(r"tiktok\.com/@[^/]+/photo/", url):
            return slideshow(url, photo or url, out)
        print("download failed:\n" + "\n".join(errors), file=sys.stderr)
        blocked = any(k in e for e in errors for k in ("Unexpected response", "403", "blocked", "login", "IP address", "captcha"))
        if not blocked:
            return 1
        # Blocked: partial files from the failed tries would be mistaken for the video below.
        for p in glob.glob(os.path.join(out, "video.*")):
            os.remove(p)
        meta = direct(url, out)
        if meta is None:
            print("BLOCKED: the site refused this server, and the direct download didn't work either. "
                  "Try scripts/transcript.ts in the same folder; if that isn't enough, mark the item needs-local.", file=sys.stderr)
            return 3
        print("yt-dlp was blocked; downloaded the video file directly (links from ScrapeCreators).", file=sys.stderr)
    video = next((p for p in glob.glob(os.path.join(out, "video.*")) if not p.endswith((".vtt", ".json"))), None)
    if video and not meta.get("duration"):
        meta["duration"] = probe_duration(video)
    desc = meta.get("description") or ""
    info = build_info(url, meta)
    if meta.get("download"):
        info["download"] = meta["download"]
    json.dump(info, open(os.path.join(out, "info.json"), "w"), ensure_ascii=False, indent=2)

    # Prefer English subtitles, then Chinese; fall back to Whisper.
    subs = sorted(glob.glob(os.path.join(out, "video.*.vtt")), key=lambda p: (0 if re.search(r"\.(en|eng)", p) else 1, p))
    transcript = "\n\n".join(f"[subtitles {os.path.basename(p).split('.')[1]}] {clean_vtt(p)}" for p in subs)
    if not transcript and video and "--no-whisper" not in sys.argv:
        try:
            transcript = whisper(video)
        except Exception as e:  # noqa: BLE001 - a missing transcript is fine, frames still help
            transcript = f"[no transcript: {e}]"
    for p in subs:
        os.remove(p)
    open(os.path.join(out, "transcript.txt"), "w").write(transcript or "[no speech or subtitles found]")

    if video:
        import imageio_ffmpeg

        dur = float(meta.get("duration") or 60)
        step = max(2.0, dur / 40)  # at most ~40 frames = 5 sheets
        subprocess.run(
            [imageio_ffmpeg.get_ffmpeg_exe(), "-loglevel", "error", "-y", "-i", video,
             "-vf", f"fps=1/{step:.2f},scale=360:-1,tile=4x2", os.path.join(out, "sheet-%02d.jpg")],
            check=False,
        )
        os.remove(video)
    sheets = sorted(glob.glob(os.path.join(out, "sheet-*.jpg")))
    print(json.dumps({**info, "caption": desc[:200], "transcript_chars": len(transcript), "sheets": sheets}, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
