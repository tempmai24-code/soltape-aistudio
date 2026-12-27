import { AgentConfig, AgentId, AgentTelemetry } from '../types';

interface AgentGridProps {
  agents: AgentConfig[];
  telemetry: AgentTelemetry[];
  compact?: boolean;
  onSelectAgent: (id: AgentId) => void;
}

export function AgentGrid({ agents, telemetry, compact = false, onSelectAgent }: AgentGridProps) {
  const telemetryMap = new Map<AgentId, AgentTelemetry>();
  for (const t of telemetry) {
    telemetryMap.set(t.id, t);
  }

  const runningCount = agents.filter((a) => a.enabled).length;
  const totalOps = telemetry.reduce((sum, t) => sum + t.opsPerMin, 0);

  return (
    <section aria-label="Agent live load">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-display text-sm sm:text-base font-semibold tracking-tight text-[#f3f6f8]">
          8 agents · live load
        </h2>
        <div className="font-mono text-xs tabular-nums text-[#8b9aa4] whitespace-nowrap">
          <span className="text-[#22c55e]">{runningCount} running</span>
          <span className="mx-1.5" aria-hidden="true">·</span>
          <span>{totalOps.toLocaleString('en-US')} ops/min</span>
        </div>
      </div>

      <div className={`grid gap-2.5 ${compact ? 'grid-cols-2' : 'grid-cols-2 lg:grid-cols-4'}`}>
        {agents.map((agent) => {
          const t = telemetryMap.get(agent.id);
          const score = agent.enabled ? (t?.score ?? 0) : 0;
          const queue = t?.queueDepth ?? 0;

          return (
            <button
              key={agent.id}
              type="button"
              onClick={() => onSelectAgent(agent.id)}
              className={`group flex flex-col rounded-xl border border-[#1d262b] bg-[#101518] p-3 text-left transition-colors duration-150 hover:border-[#2c3a42] hover:bg-[#151c21] cursor-pointer ${
                agent.enabled ? 'opacity-100' : 'opacity-55'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[#27333a] bg-[#151c21] font-mono text-[10px] font-bold"
                    style={{ color: agent.enabled ? agent.color : '#66757f' }}
                  >
                    {agent.label.slice(0, 2)}
                  </div>
                  <div className="min-w-0">
                    <div
                      className="font-mono text-xs font-semibold tracking-wide truncate"
                      style={{ color: agent.enabled ? agent.color : '#8b9aa4' }}
                    >
                      {agent.label}
                    </div>
                    <div className="text-[11px] text-[#8b9aa4] font-mono tabular-nums truncate">
                      {agent.role} q{queue}
                    </div>
                  </div>
                </div>
                <span className="font-mono text-xs font-medium tabular-nums text-[#d5dee4] shrink-0">
                  {agent.enabled ? `${score}%` : 'off'}
                </span>
              </div>

              <div className="mt-2.5 text-[11px] text-[#8b9aa4] truncate">
                {t?.statusText ?? 'initializing'}
              </div>

              <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[#1a2227]">
                <div
                  className="h-full rounded-full transition-all duration-300"
                  style={{
                    width: `${Math.max(0, Math.min(100, score))}%`,
                    backgroundColor: agent.enabled ? agent.color : '#3f4c55',
                  }}
                />
              </div>
            </button>
          );
        })}
      </div>
    </section>
  );
}
