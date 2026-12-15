import { ActionButton } from "@/components/ActionButton";
import { TestAi } from "@/components/TestAi";
import { Badge, Card, Empty, PageHeader } from "@/components/ui";
import { AGENT_INFO, latestReports, reportHistory, type AgentName } from "@/lib/agents";
import { providerSummary } from "@/lib/llm";
import { relative } from "@/lib/time";

export const dynamic = "force-dynamic";

const ORDER: AgentName[] = ["strategy", "performance", "growth", "timing"];

export default async function AgentsPage() {
  const [latest, history] = await Promise.all([latestReports(), reportHistory(20)]);
  const providers = providerSummary();
  return (
    <div className="space-y-6">
      <PageHeader
        title="AI agents"
        subtitle="Four agents run once a day after the insights sync. Numbers are computed in code; the AI only interprets them, so it cannot invent stats."
        actions={<ActionButton endpoint="/api/jobs" body={{ job: "agents" }} label="Run agents now" busyLabel="Thinking…" />}
      />
      <div className="grid gap-6 lg:grid-cols-2">
        {ORDER.map((name) => {
          const r = latest[name];
          return (
            <Card
              key={name}
              title={
                <span className="flex items-center gap-2">
                  {AGENT_INFO[name].title}
                  {r ? <Badge status={r.report.ai ? "ready" : "queued"}>{r.report.ai ? "AI" : "rules"}</Badge> : null}
                </span>
              }
            >
              <p className="muted mb-3">{AGENT_INFO[name].role}</p>
              {r ? (
                <div className="space-y-3">
                  <p className="font-semibold">{r.report.headline}</p>
                  {r.report.summary ? <p className="text-sm">{r.report.summary}</p> : null}
                  {r.report.insights?.length ? (
                    <div>
                      <div className="label">Insights</div>
                      <ul className="list-disc space-y-1 pl-5 text-sm">
                        {r.report.insights.map((x, i) => (
                          <li key={i}>{x}</li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                  {r.report.actions?.length ? (
                    <div>
                      <div className="label">Do next</div>
                      <ul className="list-[square] space-y-1 pl-5 text-sm marker:text-pink-600">
                        {r.report.actions.map((x, i) => (
                          <li key={i}>{x}</li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                  <p className="text-xs text-zinc-400">
                    {relative(r.created_at)} · {r.model ?? "deterministic rules (no AI answered)"}
                  </p>
                </div>
              ) : (
                <Empty>Not run yet.</Empty>
              )}
            </Card>
          );
        })}
      </div>
      <Card title="Free AI providers">
        <p className="muted mb-3">
          Tried in this order until one answers. Add any of: <code>GEMINI_API_KEY</code>, <code>GROQ_API_KEY</code>, <code>OPENROUTER_API_KEY</code>,{" "}
          <code>CEREBRAS_API_KEY</code>, <code>MISTRAL_API_KEY</code> (all have free tiers, no card). Pollinations needs no key but is often overloaded.
        </p>
        <ul className="mb-4 space-y-1 text-sm">
          {providers.map((p, i) => (
            <li key={p.id}>
              {i + 1}. <b>{p.label}</b> <span className="text-xs text-zinc-500">({p.models.join(", ")})</span>
            </li>
          ))}
        </ul>
        <TestAi />
      </Card>
      <Card title="History">
        {history.length ? (
          <ul className="space-y-1.5 text-sm">
            {history.map((h) => (
              <li key={h.id} className="flex gap-3">
                <span className="w-24 flex-none text-xs text-zinc-400">{relative(h.created_at)}</span>
                <span className="w-32 flex-none text-xs font-semibold">{AGENT_INFO[h.agent]?.title ?? h.agent}</span>
                <span className="min-w-0 flex-1 truncate">{h.headline}</span>
              </li>
            ))}
          </ul>
        ) : (
          <Empty>No reports yet.</Empty>
        )}
      </Card>
    </div>
  );
}
