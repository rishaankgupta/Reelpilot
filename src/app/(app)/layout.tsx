import { redirect } from "next/navigation";
import { Logo } from "@/components/Logo";
import { LogoutButton, NavLinks } from "@/components/NavLinks";
import { isAuthed } from "@/lib/api";
import { db } from "@/lib/db";
import { errorMessage } from "@/lib/log";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  if (!(await isAuthed())) redirect("/login");
  let dbError: string | null = null;
  try {
    await db();
  } catch (err) {
    dbError = errorMessage(err);
  }
  return (
    <div className="mx-auto flex min-h-screen max-w-7xl flex-col gap-6 px-4 py-5 lg:flex-row lg:px-6">
      <aside className="lg:sticky lg:top-5 lg:h-[calc(100vh-2.5rem)] lg:w-56 lg:flex-none">
        <div className="mb-4 flex items-center justify-between gap-3 lg:mb-6">
          <div className="flex items-center gap-2.5">
            <Logo size={34} />
            <div>
              <div className="font-bold leading-tight">ReelPilot</div>
              <div className="text-[11px] text-zinc-500">Shorts to Reels autopilot</div>
            </div>
          </div>
          <div className="lg:hidden">
            <LogoutButton />
          </div>
        </div>
        <NavLinks />
        <div className="mt-6 hidden lg:block">
          <LogoutButton />
        </div>
      </aside>
      <main className="min-w-0 flex-1 pb-16">
        {dbError ? (
          <div className="card border-red-300 dark:border-red-900">
            <h1 className="text-lg font-bold">Database not reachable</h1>
            <p className="mt-2 text-sm">{dbError}</p>
            <p className="muted mt-3">
              Add a Postgres database (Vercel &gt; Storage &gt; Neon, free) so <code>DATABASE_URL</code> is set, then redeploy.
            </p>
          </div>
        ) : (
          children
        )}
      </main>
    </div>
  );
}
