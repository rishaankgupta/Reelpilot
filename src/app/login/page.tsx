import { LoginForm } from "@/components/LoginForm";
import { Logo } from "@/components/Logo";
import { configSummary } from "@/lib/env";

export const dynamic = "force-dynamic";

export default async function LoginPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const next = typeof params.next === "string" ? params.next : "/";
  const cfg = configSummary();
  const missing = [
    !cfg.dashboardPassword && "DASHBOARD_PASSWORD (10+ characters)",
    !cfg.appSecret && "APP_SECRET (32+ random characters)",
    !cfg.database && "DATABASE_URL",
  ].filter(Boolean) as string[];

  return (
    <main className="flex min-h-screen items-center justify-center p-6">
      <div className="card w-full max-w-sm">
        <div className="mb-6 flex items-center gap-3">
          <Logo />
          <div>
            <div className="text-lg font-bold">ReelPilot</div>
            <div className="muted">Shorts to Instagram Reels autopilot</div>
          </div>
        </div>
        {missing.length ? (
          <div className="space-y-2 text-sm">
            <p className="font-semibold">Almost there — set these environment variables in Vercel and redeploy:</p>
            <ul className="list-disc pl-5">
              {missing.map((m) => (
                <li key={m}>
                  <code>{m}</code>
                </li>
              ))}
            </ul>
            <p className="muted">The README in the repository walks through every step.</p>
          </div>
        ) : (
          <LoginForm next={next} />
        )}
      </div>
    </main>
  );
}
