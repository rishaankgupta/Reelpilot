import { DateTime } from "luxon";
import { getCredentials, onlineFollowers } from "../instagram";
import { setMeta } from "../meta";
import { DEFAULT_BEST_HOURS, pickSlots, type BestHours } from "../scheduler";
import { getSettings } from "../settings";
import { hhmm, localHour } from "../time";
import { median, narrate, reelStats, saveReport } from "./common";

/**
 * Scores each local hour with a Bayesian average:
 *   score(h) = (sum of relative views of posts at h + K * prior(h)) / (posts at h + K)
 * prior(h) comes from a generic Reels prior, blended with Instagram's "online followers"
 * when available. With little data the prior dominates; with more posts your own data wins.
 */
const K = 2;

export async function runTimingAgent() {
  const settings = await getSettings();
  const tz = settings.timezone;
  const reels = (await reelStats(90)).filter((r) => Date.now() - new Date(r.posted_at).getTime() > 36 * 3600 * 1000);
  const med = median(reels.map((r) => r.views)) || 1;

  const prior = new Array<number>(24).fill(0.6);
  DEFAULT_BEST_HOURS.forEach((h, i) => (prior[h] = 1.2 - (i / DEFAULT_BEST_HOURS.length) * 0.5));

  let online: number[] | null = null;
  try {
    online = await onlineFollowers(await getCredentials());
  } catch {
    online = null;
  }
  if (online) {
    // Assumption: Instagram reports online_followers hours in US Pacific time; convert to local.
    const max = Math.max(...online) || 1;
    for (let pacificHour = 0; pacificHour < 24; pacificHour++) {
      const local = DateTime.fromObject({ hour: pacificHour }, { zone: "America/Los_Angeles" }).setZone(tz).hour;
      prior[local] = 0.5 * prior[local] + 0.5 * (0.6 + 0.6 * (online[pacificHour] / max));
    }
  }

  const sums = new Array<number>(24).fill(0);
  const counts = new Array<number>(24).fill(0);
  for (const r of reels) {
    const h = localHour(new Date(r.posted_at), tz);
    sums[h] += Math.min(r.views / med, 5); // cap outliers so one viral reel does not dominate
    counts[h] += 1;
  }
  const scores = prior.map((p, h) => (sums[h] + K * p) / (counts[h] + K));
  const ranked = scores
    .map((s, h) => ({ h, s }))
    .filter(({ h }) => h >= 6 || counts[h] > 0) // do not suggest the middle of the night without evidence
    .sort((a, b) => b.s - a.s)
    .map(({ h }) => h);

  const source = reels.length
    ? `your data (${reels.length} reels)${online ? " + online followers" : ""}`
    : online
      ? "online followers + generic prior"
      : "generic prior (no data yet)";
  const best: BestHours = { hours: ranked, source, updatedAt: new Date().toISOString() };
  await setMeta("best_hours", best);

  const slots = pickSlots({ ...settings, slotMode: "auto" }, ranked, Math.max(1, settings.dailyLimit));
  const perHour = scores.map((s, h) => ({ hour: hhmm(h), score: Number(s.toFixed(3)), posts: counts[h] }));
  const fallback = {
    headline: `Best times to post (${tz}): ${slots.join(", ")}`,
    summary: `Based on ${source}. ${settings.slotMode === "manual" ? "You use manual slots, so these are suggestions only." : "Auto-scheduling uses these hours from now on."}`,
    insights: perHour
      .filter((p) => p.posts > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 4)
      .map((p) => `${p.hour}: ${p.posts} post(s), score ${p.score}`),
    actions: reels.length < 10 ? ["Keep posting at varied hours for 2 weeks so the timing model has real data."] : [],
    metrics: { reels_used: reels.length, online_followers: online ? "yes" : "no" },
    data: { ranked, perHour, slots },
  };
  // Timing is computed, not generated; the LLM only words the explanation.
  const { report, model } = await narrate("Timing optimizer", { timezone: tz, chosen_slots: slots, per_hour: perHour, source }, fallback);
  report.headline = fallback.headline;
  report.data = fallback.data;
  await saveReport("timing", report, model);
  return report;
}
