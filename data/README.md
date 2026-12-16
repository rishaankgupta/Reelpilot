# ReelPilot database

These files are ReelPilot's database. They are written by the bot on every run; you don't need to edit them.

| File | What's in it |
|---|---|
| `videos.json` | Every video: waiting, posted (with the Instagram link), failed (with the reason) |
| `channels.json` | YouTube channels from `reelpilot.yml` and when they were last checked |
| `stats.json` | Daily followers/views and each reel's numbers from Instagram |
| `reports.json` | The latest reports of the four AI agents |
| `activity.json` | The last 300 things the bot did |
| `state.json` | Account info, best posting hours, token renewal dates |
| `token.enc` | Your renewed Instagram token, encrypted with your `INSTAGRAM_TOKEN` secret (useless without it) |

No video files are ever stored here.
