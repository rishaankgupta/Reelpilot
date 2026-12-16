import { ok, parseBody, route } from "@/lib/api";
import { planSchedule } from "@/lib/scheduler";
import { getSettings, SettingsPatchSchema, updateSettings } from "@/lib/settings";

export const dynamic = "force-dynamic";

export const GET = route(async () => ok({ settings: await getSettings() }));

export const PUT = route(async (req: Request) => {
  const patch = await parseBody(req, SettingsPatchSchema);
  const settings = await updateSettings(patch);
  // Slot-related changes take effect for not-yet-planned reels right away.
  await planSchedule();
  return ok({ settings });
});
