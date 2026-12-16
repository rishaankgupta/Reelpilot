import type { Config } from "./config";
import { accountInsights, fetchProfile, mediaInsights, recentMedia, type Creds } from "./instagram";
import { log } from "./log";
import type { Db } from "./store";
import { localDay } from "./time";

/** Pulls your account and reel numbers from Instagram (once a day) into data/stats.json. */
export async function syncInsights(creds: Creds, db: Db, cfg: Config) {
  const profile = await fetchProfile(creds.token);
  db.state.account = { ...profile, checkedAt: new Date().toISOString() };
  const day = localDay(cfg.timezone);
  const acct = await accountInsights(creds, new Date(Date.now() - 86_400_000), new Date());
  const snap = { day, followers: profile.followers, mediaCount: profile.mediaCount, reach: acct.reach, views: acct.views, accountsEngaged: acct.accounts_engaged, totalInteractions: acct.total_interactions };
  const i = db.stats.days.findIndex((d) => d.day === day);
  if (i >= 0) db.stats.days[i] = { ...db.stats.days[i], ...Object.fromEntries(Object.entries(snap).filter(([, v]) => v !== undefined)) };
  else db.stats.days.push(snap);
  db.stats.days.sort((a, b) => a.day.localeCompare(b.day));

  const media = await recentMedia(creds, 40);
  let measured = 0;
  for (const m of media) {
    const isReel = (m.media_product_type ?? "").toUpperCase() === "REELS";
    const ageDays = m.timestamp ? (Date.now() - new Date(m.timestamp).getTime()) / 86_400_000 : 999;
    const prev = db.stats.posts[m.id] ?? { igMediaId: m.id };
    const video = db.videos.find((v) => v.igMediaId === m.id);
    db.stats.posts[m.id] = {
      ...prev,
      videoId: prev.videoId ?? video?.id,
      caption: m.caption ?? prev.caption,
      permalink: m.permalink ?? prev.permalink,
      postedAt: m.timestamp ?? prev.postedAt,
      productType: m.media_product_type ?? prev.productType,
      likes: m.like_count ?? prev.likes,
      comments: m.comments_count ?? prev.comments,
    };
    if (!isReel || ageDays > 60) continue;
    const x = await mediaInsights(creds, m.id);
    if (!Object.keys(x).length) continue;
    Object.assign(db.stats.posts[m.id], {
      views: x.views,
      reach: x.reach,
      likes: x.likes ?? db.stats.posts[m.id].likes,
      comments: x.comments ?? db.stats.posts[m.id].comments,
      shares: x.shares,
      saved: x.saved,
      totalInteractions: x.total_interactions,
      avgWatchMs: x.ig_reels_avg_watch_time,
      updatedAt: new Date().toISOString(),
    });
    measured++;
  }
  log("info", `Stats updated: ${profile.followers ?? "?"} followers, ${measured} reels measured.`);
}
