import { errorMessage, logEvent } from "../log";
import { runGrowthAgent } from "./growth";
import { runPerformanceAgent } from "./performance";
import { runStrategyAgent } from "./strategy";
import { runTimingAgent } from "./timing";
import type { AgentName } from "./common";

export { AGENT_INFO, latestReports, reportHistory } from "./common";
export type { AgentName, AgentReport, StoredReport } from "./common";

const RUNNERS: Record<AgentName, () => Promise<unknown>> = {
  timing: runTimingAgent,
  growth: runGrowthAgent,
  performance: runPerformanceAgent,
  strategy: runStrategyAgent,
};

/** Runs every agent; one failing agent never blocks the others. */
export async function runAgents(only?: AgentName[]) {
  const results: Record<string, "ok" | string> = {};
  for (const name of Object.keys(RUNNERS) as AgentName[]) {
    if (only && !only.includes(name)) continue;
    try {
      await RUNNERS[name]();
      results[name] = "ok";
    } catch (err) {
      results[name] = errorMessage(err);
      await logEvent("error", "agents", `${name} agent failed: ${errorMessage(err)}`);
    }
  }
  return results;
}
