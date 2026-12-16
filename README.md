# ReelPilot — free Shorts → Instagram Reels autopilot

Paste a Shorts/Reels link (or add a YouTube channel) and ReelPilot will:

1. download the video,
2. brand it (your watermark/logo, fitted to 9:16, re-encoded to Instagram's Reels spec) without cutting the content,
3. write a caption + up to 5 hashtags with a free AI model,
4. publish it to your Instagram account as a Reel at the best time of day, never more than your daily limit,
5. pull your numbers every day, and let four AI agents report on growth, performance, timing and what to post next.

Everything runs on free tiers: **Vercel Hobby** (dashboard), **Neon Postgres** (database), **Vercel Blob** (temporary video hand-off), **GitHub Actions** (video worker), and free LLM APIs (Gemini / Groq / OpenRouter / Cerebras / Mistral).

> Use it only for videos you own or have permission to repost. The app refuses to publish until you tick that confirmation in Settings. Reposting other people's videos is usually copyright infringement and Instagram restricts accounts that do it.

---

## How it works

```
 You ──► Dashboard on Vercel (Next.js) ──► Postgres (queue, settings, stats, AI reports)
                │  daily cron: token refresh, channel scan, insights, AI agents
                ▼
 GitHub Actions worker (every hour)
   yt-dlp download ─► ffmpeg branding ─► public Vercel Blob URL ─► Instagram Graph API
                                                       (deleted after publishing)
```

* **Why a separate worker?** Vercel functions can't run yt-dlp/ffmpeg for minutes. GitHub Actions can, for free.
* **Why Vercel Blob?** Instagram's API (Instagram-login flavour) only accepts a video from a public URL. The finished reel sits there for a few hours and is deleted right after it is published.
* **Scheduling:** you set a daily limit (e.g. 3). Each day gets that many slots at the best hours (learned from your own results; a generic prior until there is data), with a minimum gap. Pasted links go first, channel Shorts after them in the order the AI strategist picks.

### What is *not* possible for free (read this)

| Limitation | What ReelPilot does about it |
|---|---|
| **YouTube blocks downloads from cloud servers** ("Sign in to confirm you're not a bot"). This happened in testing from an AWS IP; GitHub runners (Azure) are usually blocked too. | Three fixes, pick one: add `YTDLP_COOKIES` (cookies from a logged-in browser) to GitHub secrets, **or** run the worker on your own computer (`npm run worker -- loop`), **or** upload the file in the dashboard. The queue shows the exact error. Instagram reel links downloaded fine from the same server in testing. |
| Instagram API needs a **Professional** (Creator/Business) account and a Meta developer app. | Free; step 3 below. For your own account Meta's "Standard Access" is enough, no App Review. |
| Instagram allows **max 5 hashtags** per post (since Dec 2025) and ~50-100 API posts per 24 h. | Captions are capped at 5 hashtags; ReelPilot checks the API quota before each post. |
| Licensed music can't be added through the API. | The original audio is kept. |
| Free AI tiers have rate limits and model names change. | Providers are tried in order with automatic model discovery; if none answers, a template caption is used, so posting never stops. |
| GitHub's scheduler can start runs 5-30 min late. | Posts land within roughly an hour of the slot. For punctual posting, call `/api/cron/tick` every 15-30 min (see "Optional" below). |
| Vercel Hobby is for non-commercial use. | Fine for a personal account; upgrade if it becomes a business. |

---

## Setup (about 30 minutes, all free, no credit card)

### 1. Put the code on GitHub

Create a **private** repository and push this folder to it. Private repos get 2,000 free Actions minutes/month; my estimate for the hourly worker is about 800-1,300 minutes/month at 3 reels/day (each idle run bills ~1 minute; not measured on GitHub yet). Public repos have unlimited minutes, but GitHub pauses their schedules after 60 days without a commit.

### 2. Deploy the dashboard on Vercel

1. vercel.com → **Add New → Project** → import the repository → Deploy (the first deploy may show "Almost there" until the variables below are set).
2. Project → **Storage → Create Database → Neon (Postgres) → Free** → connect it to the project. This adds `DATABASE_URL`.
3. Project → **Storage → Create → Blob** → choose **Public** access → connect it. This adds `BLOB_READ_WRITE_TOKEN`.
4. Project → **Settings → Environment Variables**, add:

| Name | Value |
|---|---|
| `APP_SECRET` | 32+ random characters. Generate: `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`. Keep it: GitHub needs the **same** value. |
| `DASHBOARD_PASSWORD` | Your login password (10+ characters). |
| `CRON_SECRET` | 16+ random characters (Vercel's daily cron sends it). |
| `GEMINI_API_KEY` and/or `GROQ_API_KEY` | Free AI keys: [aistudio.google.com/apikey](https://aistudio.google.com/apikey), [console.groq.com/keys](https://console.groq.com/keys). Optional extras: `OPENROUTER_API_KEY`, `CEREBRAS_API_KEY`, `MISTRAL_API_KEY`. |
| `YOUTUBE_API_KEY` (recommended) | Google Cloud Console → enable "YouTube Data API v3" → Credentials → API key. Gives full channel history and view counts. Without it, ReelPilot reads the public feed (latest 15 Shorts) and the worker backfills older ones with yt-dlp. |

5. **Deployments → Redeploy**. Open `https://<your-project>.vercel.app`, sign in with `DASHBOARD_PASSWORD`, and open **Setup check**.

### 3. Connect Instagram

1. In the Instagram app: **Settings → Account type and tools → Switch to professional account** (Creator is fine). The account must be public.
2. [developers.facebook.com/apps](https://developers.facebook.com/apps) → **Create App** → use case **Other** → type **Business** → name it.
3. In the app: add the **Instagram** product → **API setup with Instagram login**.
4. Under **Generate access tokens** → **Add account** → log in with your Instagram account (accept the tester invite in Instagram if asked) → click **Generate token** next to it → copy.
5. ReelPilot → **Settings → Instagram account** → paste the token → **Save token**.
   The token is encrypted at rest and renewed automatically every few days (it would otherwise expire after 60 days).

Optional one-click login instead of pasting: in **Set up Instagram business login → Business login settings**, add the redirect URI shown in ReelPilot's Settings (`https://<your-project>.vercel.app/api/instagram/callback`), then set `IG_APP_ID` and `IG_APP_SECRET` (the *Instagram* app ID/secret from that screen) in Vercel.

### 4. Turn on the worker (GitHub Actions)

Repository → **Settings → Secrets and variables → Actions → New repository secret**:

| Secret | Where to get it |
|---|---|
| `DATABASE_URL` | Vercel → Storage → your Neon database → `.env.local` tab |
| `APP_SECRET` | the same value as on Vercel |
| `BLOB_READ_WRITE_TOKEN` | Vercel → Storage → your Blob store → `.env.local` tab |
| `GEMINI_API_KEY` / `GROQ_API_KEY` / … | same keys as on Vercel |
| `YOUTUBE_API_KEY` | same as on Vercel (optional) |
| `YTDLP_COOKIES` | see "YouTube downloads" below (optional but usually needed for YouTube) |

Then **Actions** tab → enable workflows → **ReelPilot worker → Run workflow** with task `doctor` to check everything, then `tick`. After that it runs every hour by itself.

### 5. Configure and go

In the dashboard:

* **Settings → Posting**: tick the content-rights confirmation, set your time zone, reels per day, auto or manual times.
* **Settings → Branding**: type your @handle and/or upload a logo, choose the position (kept outside Instagram's UI areas), Save. Non-vertical videos are placed on a blurred 9:16 background by default; nothing is trimmed.
* **Settings → Captions**: niche, tone, language, call to action, fixed hashtags.
* **Overview / Queue**: paste links. **Channels**: add your YouTube channel (`@handle` or URL).

---

## YouTube downloads (the one part that needs your input)

YouTube treats data-center IPs as bots. Options, from easiest:

1. **Cookies (works in GitHub Actions).** In a private/incognito window, log in to YouTube with a secondary Google account, export cookies for youtube.com with a "cookies.txt" browser extension (Netscape format), close the window, paste the file's content into the `YTDLP_COOKIES` secret. Cookies expire eventually; when downloads fail again, export fresh ones. YouTube can restrict accounts used for automation, so don't use your main account.
2. **Run the worker on your own computer** (home internet is not blocked). Install Node.js 22+, clone the repo, then:
   ```bash
   npm install
   cp .env.example .env.local   # fill DATABASE_URL, APP_SECRET, BLOB_READ_WRITE_TOKEN (+ AI keys)
   npm run worker -- doctor
   npm run worker -- loop       # runs every 20 minutes while the computer is on
   ```
   Set **Settings → Posting → Prepare videos this many hours ahead** to 36-48 so it can prepare a day's reels in one go; publishing itself also runs from GitHub Actions and the Vercel cron, so the computer does not have to be on at posting time.
3. **Upload the file** in Queue → "Upload your own file" (up to 300 MB).

---

## The AI agents

They run once a day after the insights sync (or **AI agents → Run agents now**). Numbers are computed in code; the model only interprets them, so it cannot invent statistics.

| Agent | What it does |
|---|---|
| Content strategist | Re-orders queued channel Shorts using what already worked on your Instagram, YouTube view counts and variety. Pasted links always stay first. |
| Performance analyst | Ranks your reels by views, engagement, shares+saves, watch time and duration buckets. |
| Growth tracker | Followers and views trends (1/7/28 days), posting consistency. |
| Timing optimizer | Learns the best posting hours with a Bayesian average of your own results (plus Instagram's online-follower data when your account has 100+ followers). Auto-scheduling uses its output. |

The caption writer uses your top-performing captions as examples once you have some.

With fewer than ~10 published reels the reports are mostly generic. That is expected: there is nothing to learn from yet.

---

## Optional

* **Punctual posting:** create a free job at [cron-job.org](https://cron-job.org) calling `https://<your-project>.vercel.app/api/cron/tick` every 15-30 minutes with header `Authorization: Bearer <CRON_SECRET>`. It publishes prepared reels on time from Vercel and wakes the worker when something needs preparing.
* **"Post now" starts the worker instantly:** create a fine-grained GitHub token (this repository only, permission *Actions: Read and write*) and set it as `GITHUB_DISPATCH_TOKEN` on Vercel.
* **Other AI endpoints:** any OpenAI-compatible API via `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL` (tried first).

## Troubleshooting

| Symptom | Fix |
|---|---|
| Queue item: "YouTube blocked this cloud server's IP" | See "YouTube downloads" above. |
| "Instagram token rejected — reconnect" | Generate a new token (step 3.4) and paste it again. |
| "Your Vercel Blob store is private" | Create a new Blob store with **Public** access, connect it, update the GitHub secret. |
| Worker never ran | GitHub → Actions: enable workflows; check the secrets; run task `doctor`. |
| Nothing gets published | Overview shows the reason (rights not confirmed, paused, daily limit reached, no account). |
| Captions are plain templates | No AI provider answered: add a Gemini or Groq key, then AI agents → "Test AI connection". |

## Security notes

* Single-owner dashboard behind a password; signed, HTTP-only session cookie; per-IP login throttling; cross-origin writes are blocked.
* The Instagram token is encrypted with AES-256-GCM using a key derived from `APP_SECRET`; it is never sent to the browser, and in GitHub Actions it is masked in logs.
* Cron endpoints require `CRON_SECRET`. All database access is parameterized; yt-dlp and ffmpeg run without a shell.

## Local development

```bash
npm install
cp .env.example .env.local     # at least DATABASE_URL, APP_SECRET, DASHBOARD_PASSWORD
npm run dev                    # dashboard on http://localhost:3000
npm run worker -- doctor       # worker checks
npm run typecheck && npm run lint && npm run build
```

Worker commands: `tick`, `prepare`, `publish`, `daily`, `scan`, `agents`, `loop [minutes]`, `doctor`, `brand <in.mp4> <out.mp4>`.

## What has been tested

* **Tested for real** (in a Linux sandbox): production build, real PostgreSQL 19, the full worker with real yt-dlp + ffmpeg (an Instagram reel downloaded, branded and re-encoded to spec), YouTube channel listing (public feed + yt-dlp backfill), scheduling with daily limit and time zones, captions through the AI provider chain and the template fallback, all four agents, duplicate-post protection, auth/CSRF/cron security checks, and the dashboard in a real browser (login, branding editor, mobile layout).
* **Tested against local mocks** that follow Meta's/Vercel's documented request and response formats: Instagram publishing + insights, Vercel Blob, the LLM endpoint.
* **Not tested yet**: a real Instagram account, a real Vercel deployment, a real GitHub Actions runner, real Gemini/Groq keys, YouTube downloads with cookies. Run **Setup check** and the worker's `doctor` task after deploying; the first real post is the true end-to-end test.

## Project layout

```
src/app/            dashboard pages + API routes (Next.js 16)
src/lib/            shared logic: db, scheduler, instagram, youtube, llm, captions, agents, pipeline
src/lib/media/      worker-only: yt-dlp download + ffmpeg branding
worker/index.ts     worker CLI (GitHub Actions or your computer)
.github/workflows/  hourly worker schedule
vercel.json         daily Vercel cron
```
