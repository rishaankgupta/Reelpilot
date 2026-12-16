import { spawn } from "node:child_process";

/**
 * Saves the database by committing data/ and STATUS.md back to this repository.
 * In GitHub Actions, actions/checkout leaves the run's GITHUB_TOKEN configured for git,
 * so no extra credentials are needed.
 */

const BOT_ENV = {
  GIT_AUTHOR_NAME: "github-actions[bot]",
  GIT_AUTHOR_EMAIL: "41898282+github-actions[bot]@users.noreply.github.com",
  GIT_COMMITTER_NAME: "github-actions[bot]",
  GIT_COMMITTER_EMAIL: "41898282+github-actions[bot]@users.noreply.github.com",
};

function git(args: string[]): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    const child = spawn("git", args, { env: { ...process.env, ...BOT_ENV, GIT_TERMINAL_PROMPT: "0" }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("error", (err) => resolve({ code: -1, out: String(err) }));
    child.on("close", (code) => resolve({ code: code ?? -1, out }));
  });
}

export function gitEnabled() {
  return process.env.GITHUB_ACTIONS === "true" || process.env.REELPILOT_GIT === "1";
}

function branch() {
  return process.env.REELPILOT_GIT_BRANCH || process.env.GITHUB_REF_NAME || "main";
}

/** Commits the given paths if they changed, then pushes. Retries on concurrent pushes. Never throws. */
export async function commitAndPush(paths: string[], message: string): Promise<"pushed" | "nothing" | "disabled" | "failed"> {
  if (!gitEnabled()) return "disabled";
  await git(["add", "--all", "--", ...paths]);
  const diff = await git(["diff", "--cached", "--quiet"]);
  if (diff.code === 0) return "nothing";
  const commit = await git(["commit", "--quiet", "-m", message]);
  if (commit.code !== 0) {
    console.error(`git commit failed: ${commit.out.slice(0, 300)}`);
    return "failed";
  }
  for (let attempt = 1; attempt <= 4; attempt++) {
    const push = await git(["push", "--quiet", "origin", `HEAD:refs/heads/${branch()}`]);
    if (push.code === 0) return "pushed";
    // Someone else pushed (you edited a setting, or another run). Replay our commit on top and retry.
    const pull = await git(["pull", "--quiet", "--rebase", "--autostash", "origin", branch()]);
    if (pull.code !== 0) {
      console.error(`git pull --rebase failed: ${pull.out.slice(0, 300)}`);
      await git(["rebase", "--abort"]);
      return "failed";
    }
    await new Promise((r) => setTimeout(r, attempt * 1500));
  }
  console.error("git push failed after 4 attempts");
  return "failed";
}
