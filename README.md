# ReelPilot

Paste a link, and ReelPilot posts it to your Instagram as a Reel. It adds your branding, writes the caption and hashtags with AI, and posts at a good time, never more than your daily limit. It can also take the Shorts from your YouTube channel by itself.

**Everything runs on GitHub, for free.** There's no website to host, no database, no password and no storage account. Videos are never saved anywhere.

👉 **[STATUS.md](STATUS.md)** shows what's queued, what's been posted, your numbers and the AI agents' advice.

---

## Setup (once, about 10 minutes)

### 1. Make your Instagram a Professional account
In the Instagram app: **Settings → Account type and tools → Switch to professional account → Creator**. It's free and takes a minute. Instagram only lets apps post to Professional accounts, and the account must be public.

### 2. Get your Instagram token and save it in GitHub
This is the **only** secret. Instagram requires a token before any app can post for you. Your repository is public, so the token can't sit in a file; it goes in GitHub's secret box.

1. Go to [developers.facebook.com/apps](https://developers.facebook.com/apps) (log in with Facebook; a developer account is free) and click **Create app**. Choose **Other**, then **Business**, give it any name, and click **Create**.
2. Find the **Instagram** product and click **Set up**, then open **API setup with Instagram login**.
3. Under **Generate access tokens**, click **Add account**, log in with your Instagram, then click **Generate token** and copy it (it starts with `IG`).
4. In this repository, go to **Settings → Secrets and variables → Actions → New repository secret**. Set **Name** to `INSTAGRAM_TOKEN`, paste the token as the **Secret**, and click **Add secret**.

ReelPilot renews the token automatically every week, so it won't expire.

### 3. Adjust the settings
Open **[reelpilot.yml](reelpilot.yml)**, click the pencil ✏️, and set your time zone, reels per day, your YouTube channel (optional) and your watermark text (e.g. `"@yourhandle"`). Then click **Commit changes**.

That's it. Within an hour, [STATUS.md](STATUS.md) shows your account.

---

## Using it

| You want to… | Do this |
|---|---|
| **Post a video** | **Issues → New issue → "Add a reel"**, paste the link, choose *Next free time slot* or *Right now*, and click **Submit**. ReelPilot replies with the posting time, then with the Instagram link, and closes the issue. Works in the GitHub phone app too. |
| Post your own video file | Same as above, but drag the video file into the issue box instead of pasting a link. GitHub allows videos up to 10 MB on free accounts. |
| Auto-post your YouTube Shorts | Add your channel to `youtube_channels` in reelpilot.yml, e.g. `["@yourchannel"]`. New Shorts are picked up every 6 hours. |
| Cancel a video | Close its issue before it's posted. |
| Change anything | Edit [reelpilot.yml](reelpilot.yml). |
| Run it right now | **Actions → ReelPilot → Run workflow**. |
| Check the setup | **Actions → ReelPilot → Run workflow**, then pick task `doctor`. |

Links that work: YouTube Shorts, Instagram Reels, TikTok, and most other video links.

> Only add videos you own or have permission to repost. Reposting other people's videos is usually copyright infringement, and Instagram restricts accounts that do it.

---

## How it works

```
 Every hour (and whenever you open an issue), GitHub Actions starts ReelPilot:
   1. read new issues + your YouTube channel          -> queue in data/videos.json
   2. a posting time has come?  download the video     (yt-dlp; YouTube goes through Cloudflare WARP)
                                 brand it              (ffmpeg: 9:16, your text/logo, Instagram's format)
                                 write the caption     (built-in AI model on the runner, no key)
                                 upload to Instagram   (official API), wait, publish
   3. once a day: Instagram numbers + 4 AI agents      -> data/stats.json, data/reports.json
   4. save everything by committing data/ and STATUS.md to this repository
```

- **The repository is the database.** The `data/` folder holds the queue, history and stats as JSON files. Every change is a commit, so you get the full history for free.
- **No videos are stored.** A video only exists on GitHub's temporary server while it's being posted. If Instagram won't take the file directly, ReelPilot puts it in this repo's *Releases* for a few minutes so Instagram can download it, then deletes it.
- **The AI runs for free, with no key.** A small open model (Qwen3-4B) runs on GitHub's server. On a GitHub runner a caption takes about 10 seconds. If you add a free Gemini or Groq key as a secret, it's used first (optional).
- **Posting times:** with `post_times: auto`, the timing agent learns your best hours from your own results; until then it uses common Reels hours. Since your repo is public, the run waits for the exact time when a slot is close.

### The four AI agents (daily)
| Agent | What it does |
|---|---|
| Content strategist | Picks which channel Shorts go next, using what worked on your Instagram and YouTube views |
| Performance analyst | Compares your reels: views, engagement, watch time |
| Growth tracker | Follower and view trends over 1, 7 and 28 days |
| Timing optimizer | Learns your best posting hours |

The numbers are calculated in code and the AI only explains them, so it can't make up stats. With only a few posts, the advice is general.

---

## What's been tested, and what hasn't

**Tested on GitHub's real servers:**
- YouTube Shorts downloads through WARP: 18 of 18 worked, all at 1080p. Direct YouTube downloads were always blocked.
- Instagram reel downloads.
- Listing a YouTube channel's Shorts.
- AI captions with the built-in model: about 10 seconds each.
- Temporary release files: uploaded, downloaded without logging in, and deleted.
- Saving data/ back to the repository.

**Tested here against a stand-in Instagram that follows Meta's documented API:**
- Posting, with both upload methods.
- Daily limits, retries, cancelling, and no double posts after errors.
- Stats and the AI agents.

**Not tested:** posting to a real Instagram account, because that needs your token. Your first post is the real test. If it fails, the reason shows in STATUS.md and in the issue.

## Limits worth knowing
- **YouTube:** if YouTube blocks downloads again, ReelPilot retries on later runs (each run gets a different GitHub server). If YouTube keeps failing, add an optional `YTDLP_COOKIES` secret with your youtube.com cookies (cookies.txt format, from a secondary Google account), or upload the file in an issue.
- **Your repo is public**, which keeps GitHub Actions free with unlimited minutes. It also means STATUS.md, data/ (video titles, captions, stats) and the run logs are public. Tokens are never shown.
    - You can make the repo private: Settings → General → Change visibility.
    - Private repos get 2,000 free minutes a month. That's enough: roughly 700 for the hourly checks, plus a few minutes per post.
    - In a private repo, the temporary-release upload doesn't work, so only direct upload is available.
- **Instagram rules:** at most 5 hashtags per post, and at most 100 API posts in 24 hours.
- **Timing:** GitHub's hourly schedule sometimes starts late, so posts land close to the planned time, not to the minute.

## Optional secrets
All optional. ReelPilot works without them.

| Secret | What for |
|---|---|
| `YTDLP_COOKIES` | Use this if YouTube keeps blocking downloads. |
| `GEMINI_API_KEY` or `GROQ_API_KEY` | A bigger cloud AI for captions. Free keys: [aistudio.google.com/apikey](https://aistudio.google.com/apikey), [console.groq.com/keys](https://console.groq.com/keys). |
| `YOUTUBE_API_KEY` | View counts for your channel's full history. Without it, ReelPilot reads the public feed plus a one-time listing. |

## Troubleshooting
| STATUS.md says | Fix |
|---|---|
| Setup needed: add your Instagram token | Do step 2. |
| Instagram rejected the token | Generate a new token (step 2.3) and replace the `INSTAGRAM_TOKEN` secret. |
| YouTube blocked the download | It retries by itself. If it keeps failing, see *Limits*. |
| Nothing happens at all | Open the **Actions** tab. If workflows are disabled, click **Enable**. Then run task `doctor`. |
| Posts work but the numbers stay empty | The token may be missing the insights permission. In your Meta app, add the `instagram_business_manage_insights` permission, then generate a new token and replace the secret. |

## Files
| File | What it is |
|---|---|
| `reelpilot.yml` | Your settings |
| `STATUS.md` | The dashboard (written by the bot) |
| `data/` | The database (written by the bot) |
| `branding/` | Font for the watermark; put your `logo.png` here |
| `src/` | The program (TypeScript, runs on Node.js 24) |
| `.github/workflows/reelpilot.yml` | When it runs |
| `vercel.json` | Vercel isn't used anymore; this only stops Vercel from trying to build this repo if you connected it earlier |
