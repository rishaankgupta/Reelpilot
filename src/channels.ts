import type { Config } from "./config";
import { errorMessage, log } from "./log";
import { listShortsWithYtDlp } from "./media/download";
import { addVideo } from "./queue";
import type { ChannelState, Db } from "./store";
import { hoursAgo } from "./time";
import { listChannelShorts, resolveChannel, type ShortInfo } from "./youtube";

const SCAN_EVERY_HOURS = 6;
const MAX_NEW_PER_SCAN = 30;

function score(cfg: Config, s: ShortInfo): number {
  if (cfg.channel_order === "newest") {
    const t = s.publishedAt ? new Date(s.publishedAt).getTime() : 0;
    return 100 + Math.max(0, Math.min(99, (t - Date.UTC(2005, 0, 1)) / (Date.now() - Date.UTC(2005, 0, 1)) * 99));
  }
  return 100 + Math.min(99, 10 * Math.log10(Math.max(0, s.views ?? 0) + 1));
}

/** Checks the YouTube channels listed in reelpilot.yml and queues Shorts it has not seen yet. */
export async function scanChannels(db: Db, cfg: Config, force = false) {
  const wanted = new Set(cfg.youtube_channels.map((c) => c.trim()).filter(Boolean));

  // Channels you removed from the settings: drop their waiting Shorts.
  for (const [input, ch] of Object.entries(db.channels)) {
    if (wanted.has(input)) continue;
    let dropped = 0;
    for (const v of db.videos) {
      if (v.status === "queued" && v.origin === "channel" && v.channelId === ch.channelId) {
        v.status = "skipped";
        v.lastError = "Channel removed from reelpilot.yml";
        dropped++;
      }
    }
    delete db.channels[input];
    log("info", `Channel ${ch.title ?? input} removed from settings${dropped ? `; ${dropped} waiting Shorts skipped` : ""}.`);
  }

  for (const input of wanted) {
    let ch: ChannelState | undefined = db.channels[input];
    if (!force && ch && hoursAgo(ch.lastScanAt) < SCAN_EVERY_HOURS) continue;
    try {
      if (!ch) {
        const ref = await resolveChannel(input);
        ch = { input, channelId: ref.channelId, title: ref.title ?? undefined, handle: ref.handle ?? undefined, addedAt: new Date().toISOString() };
        db.channels[input] = ch;
        log("info", `Added YouTube channel ${ch.title ?? input}.`);
      }
      const firstScan = !ch.lastScanAt;
      const { items, via } = await listChannelShorts(ch.channelId, 200);
      let found = [...items];
      let viaText = via;
      // Without an API key the public feed only has the latest 15: find older ones once with yt-dlp.
      if (cfg.include_old_shorts && !ch.backfilledAt && via.startsWith("rss")) {
        try {
          const more = await listShortsWithYtDlp(ch.channelId, ch.handle ?? null, 200);
          const seen = new Set(found.map((f) => f.videoId));
          for (const m of more) if (!seen.has(m.videoId)) found.push(m);
          viaText += ` + ${more.length} via yt-dlp`;
          ch.backfilledAt = new Date().toISOString();
        } catch (err) {
          log("warn", `Could not list older Shorts of ${ch.title ?? input}: ${errorMessage(err)}`);
        }
      } else if (!ch.backfilledAt) {
        ch.backfilledAt = new Date().toISOString();
      }
      found = found.filter((s) => s.durationS === null || (s.durationS >= 3 && s.durationS <= 900));
      if (!ch.title && found[0]?.channelTitle) ch.title = found[0].channelTitle;
      let queued = 0;
      let parked = 0;
      for (const s of found.sort((a, b) => score(cfg, b) - score(cfg, a))) {
        const onlyNew = firstScan && !cfg.include_old_shorts;
        if (!onlyNew && queued >= MAX_NEW_PER_SCAN) break;
        const res = addVideo(db, s.url, {
          origin: "channel",
          channelId: ch.channelId,
          title: s.title || undefined,
          description: s.description || undefined,
          channelName: s.channelTitle ?? ch.title,
          thumbnail: s.thumbnail ?? undefined,
          durationS: s.durationS ?? undefined,
          sourceViews: s.views ?? undefined,
          sourcePublishedAt: s.publishedAt ?? undefined,
          tags: s.tags.slice(0, 30),
        });
        if (!res) continue;
        if (!res.added) {
          if (s.views !== null && res.video.status === "queued") res.video.sourceViews = s.views; // keep view counts fresh
          continue;
        }
        res.video.priority = score(cfg, s);
        if (onlyNew) {
          res.video.status = "skipped";
          res.video.lastError = "Uploaded before the channel was added (include_old_shorts: false).";
          parked++;
        } else {
          queued++;
        }
      }
      ch.lastScanAt = new Date().toISOString();
      ch.lastScanResult = `${found.length} Shorts found (${viaText}), ${queued} new${parked ? `, ${parked} older ones ignored` : ""}`;
      if (queued) log("success", `${ch.title ?? input}: ${queued} new Shorts queued.`);
      db.state.lastChannelScan = new Date().toISOString();
    } catch (err) {
      if (ch) {
        ch.lastScanAt = new Date().toISOString();
        ch.lastScanResult = `error: ${errorMessage(err)}`;
      }
      log("warn", `Channel ${input}: ${errorMessage(err)}`);
    }
  }
}
