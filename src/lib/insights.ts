import { db } from "./db";
import {
  accountInsights,
  fetchProfile,
  getCredentials,
  IgApiError,
  listRecentMedia,
  markAccountError,
  mediaInsights,
} from "./instagram";
import { errorMessage, logEvent } from "./log";
import { setMeta } from "./meta";
import { getSettings } from "./settings";
import { localDayBounds } from "./time";

/** Pulls account + reel metrics from Instagram into the database (daily, or on demand). */
export async function syncInsights(opts: { maxMedia?: number } = {}) {
  const creds = await getCredentials();
  const settings = await getSettings();
  const sql = await db();
  const today = localDayBounds(settings.timezone).key;

  try {
    const profile = await fetchProfile(creds.token);
    await sql`
      update ig_account set username = ${profile.username ?? null}, followers_count = ${profile.followers_count ?? null},
        media_count = ${profile.media_count ?? null}, profile_picture_url = ${profile.profile_picture_url ?? null},
        status = 'ok', last_error = null, updated_at = now()
      where id = 1
    `;
    const since = new Date(Date.now() - 24 * 3600 * 1000);
    const acct = await accountInsights(creds, since, new Date());
    await sql`
      insert into account_snapshots (taken_on, followers_count, media_count, reach, views, accounts_engaged, total_interactions, raw)
      values (${today}, ${profile.followers_count ?? null}, ${profile.media_count ?? null}, ${acct.reach ?? null},
        ${acct.views ?? null}, ${acct.accounts_engaged ?? null}, ${acct.total_interactions ?? null}, ${sql.json(acct)})
      on conflict (taken_on) do update set followers_count = excluded.followers_count, media_count = excluded.media_count,
        reach = coalesce(excluded.reach, account_snapshots.reach), views = coalesce(excluded.views, account_snapshots.views),
        accounts_engaged = coalesce(excluded.accounts_engaged, account_snapshots.accounts_engaged),
        total_interactions = coalesce(excluded.total_interactions, account_snapshots.total_interactions), raw = excluded.raw
    `;

    const media = await listRecentMedia(creds, opts.maxMedia ?? 50);
    let updated = 0;
    for (const m of media) {
      await sql`
        insert into ig_posts (ig_media_id, caption, media_type, media_product_type, permalink, thumbnail_url, posted_at,
          like_count, comments_count)
        values (${m.id}, ${m.caption ?? null}, ${m.media_type ?? null}, ${m.media_product_type ?? null}, ${m.permalink ?? null},
          ${m.thumbnail_url ?? null}, ${m.timestamp ?? null}, ${m.like_count ?? null}, ${m.comments_count ?? null})
        on conflict (ig_media_id) do update set caption = excluded.caption, permalink = excluded.permalink,
          media_product_type = coalesce(excluded.media_product_type, ig_posts.media_product_type),
          thumbnail_url = coalesce(excluded.thumbnail_url, ig_posts.thumbnail_url),
          posted_at = coalesce(excluded.posted_at, ig_posts.posted_at),
          like_count = excluded.like_count, comments_count = excluded.comments_count
      `;
      const isReel = (m.media_product_type ?? "").toUpperCase() === "REELS";
      const ageDays = m.timestamp ? (Date.now() - new Date(m.timestamp).getTime()) / 86_400_000 : 999;
      if (!isReel || ageDays > 90) continue;
      const metrics = await mediaInsights(creds, m.id);
      if (!Object.keys(metrics).length) continue;
      await sql`
        update ig_posts set views = ${metrics.views ?? null}, reach = ${metrics.reach ?? null}, likes = ${metrics.likes ?? null},
          comments = ${metrics.comments ?? null}, shares = ${metrics.shares ?? null}, saved = ${metrics.saved ?? null},
          total_interactions = ${metrics.total_interactions ?? null},
          avg_watch_time_ms = ${metrics.ig_reels_avg_watch_time ?? null},
          total_watch_time_ms = ${metrics.ig_reels_video_view_total_time ?? null},
          metrics_updated_at = now(), raw = ${sql.json(metrics)}
        where ig_media_id = ${m.id}
      `;
      await sql`
        insert into ig_post_snapshots (ig_media_id, taken_on, views, reach, likes, comments, shares, saved)
        values (${m.id}, ${today}, ${metrics.views ?? null}, ${metrics.reach ?? null}, ${metrics.likes ?? null},
          ${metrics.comments ?? null}, ${metrics.shares ?? null}, ${metrics.saved ?? null})
        on conflict (ig_media_id, taken_on) do update set views = excluded.views, reach = excluded.reach,
          likes = excluded.likes, comments = excluded.comments, shares = excluded.shares, saved = excluded.saved
      `;
      updated++;
    }
    // Link posts we published to their queue rows.
    await sql`update ig_posts p set video_id = v.id from videos v where v.ig_media_id = p.ig_media_id and p.video_id is null`;
    await setMeta("insights_last_sync", { at: new Date().toISOString(), media: media.length, reelsWithMetrics: updated });
    await logEvent("info", "insights", `Synced ${media.length} posts (${updated} reels with metrics), followers: ${profile.followers_count ?? "?"}`);
    return { media: media.length, reelsWithMetrics: updated, followers: profile.followers_count ?? null };
  } catch (err) {
    if (err instanceof IgApiError && err.isAuthError) await markAccountError(err.message, true);
    await logEvent("error", "insights", `Insights sync failed: ${errorMessage(err)}`);
    throw err;
  }
}
