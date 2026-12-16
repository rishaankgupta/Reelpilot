import { env } from "./env";
import { logEvent } from "./log";

/**
 * Optional: lets the dashboard start the GitHub Actions worker immediately
 * (needs GITHUB_DISPATCH_TOKEN = fine-grained token with "Actions: Read and write" on this repo).
 * Returns a short human-readable status.
 */
export async function dispatchWorker(task: "tick" | "prepare" | "publish" | "daily" | "scan" = "tick"): Promise<string> {
  if (!env.githubDispatchToken || !env.githubRepo) {
    return "Worker will pick this up on its next scheduled run (add GITHUB_DISPATCH_TOKEN to start it instantly).";
  }
  const ref = process.env.GITHUB_REF_BRANCH || "main";
  const res = await fetch(
    `https://api.github.com/repos/${env.githubRepo}/actions/workflows/${encodeURIComponent(env.githubWorkflowFile)}/dispatches`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.githubDispatchToken}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ ref, inputs: { task } }),
      signal: AbortSignal.timeout(15_000),
    },
  );
  if (res.status === 204) {
    await logEvent("info", "worker", `Started the GitHub worker (${task})`);
    return "Worker started on GitHub Actions — it usually finishes within a few minutes.";
  }
  const text = (await res.text()).slice(0, 200);
  await logEvent("warn", "worker", `Could not start the GitHub worker: HTTP ${res.status} ${text}`);
  return `Could not start the worker (HTTP ${res.status}). Check GITHUB_DISPATCH_TOKEN / GITHUB_REPO.`;
}
