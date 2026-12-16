/**
 * Central place for reading configuration from environment variables.
 * Everything is read lazily so the same modules work in Next.js (Vercel)
 * and in the standalone worker (GitHub Actions / your own computer).
 */

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

function read(name: string): string {
  return (process.env[name] ?? "").trim();
}

export const env = {
  get databaseUrl() {
    return read("DATABASE_URL") || read("POSTGRES_URL");
  },
  get appSecret() {
    return read("APP_SECRET");
  },
  get dashboardPassword() {
    return process.env.DASHBOARD_PASSWORD ?? "";
  },
  get cronSecret() {
    return read("CRON_SECRET");
  },
  get igAppId() {
    return read("IG_APP_ID");
  },
  get igAppSecret() {
    return read("IG_APP_SECRET");
  },
  get igGraphVersion() {
    return read("IG_GRAPH_VERSION") || "v27.0";
  },
  get blobToken() {
    return read("BLOB_READ_WRITE_TOKEN");
  },
  get youtubeApiKey() {
    return read("YOUTUBE_API_KEY");
  },
  get githubDispatchToken() {
    return read("GITHUB_DISPATCH_TOKEN");
  },
  get githubRepo() {
    const explicit = read("GITHUB_REPO");
    if (explicit) return explicit;
    const owner = read("VERCEL_GIT_REPO_OWNER");
    const slug = read("VERCEL_GIT_REPO_SLUG");
    return owner && slug ? `${owner}/${slug}` : "";
  },
  get githubWorkflowFile() {
    return read("GITHUB_WORKFLOW_FILE") || "reelpilot-worker.yml";
  },
  /** Public base URL of the dashboard, used for the Instagram OAuth redirect. */
  get appUrl() {
    const explicit = read("APP_URL").replace(/\/+$/, "");
    if (explicit) return explicit;
    const prod = read("VERCEL_PROJECT_PRODUCTION_URL");
    if (prod) return `https://${prod}`;
    return "";
  },
  get isGithubActions() {
    return read("GITHUB_ACTIONS") === "true";
  },
};

export function requireAppSecret(): string {
  const s = env.appSecret;
  if (s.length < 32) {
    throw new ConfigError(
      "APP_SECRET must be set to a random string of at least 32 characters (use the same value on Vercel and in GitHub Actions).",
    );
  }
  return s;
}

/** Non-secret summary of what is configured, shown on the Setup page. */
export function configSummary() {
  return {
    database: Boolean(env.databaseUrl),
    appSecret: env.appSecret.length >= 32,
    dashboardPassword: env.dashboardPassword.length >= 10,
    cronSecret: env.cronSecret.length >= 16,
    blob: Boolean(env.blobToken),
    igOAuth: Boolean(env.igAppId && env.igAppSecret),
    youtubeApiKey: Boolean(env.youtubeApiKey),
    githubDispatch: Boolean(env.githubDispatchToken && env.githubRepo),
    githubRepo: env.githubRepo || null,
    appUrl: env.appUrl || null,
  };
}
