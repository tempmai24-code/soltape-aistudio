import { AgentConfig, AgentId, AgentTelemetry } from '../types';
import { ShieldAlert, CheckCircle2, Eye } from 'lucide-react';

interface SignalFunnelProps {
  agents: AgentConfig[];
  telemetry: AgentTelemetry[];
  totalSignals: number;
  isRunning: boolean;
  coreAction: 'EXECUTE' | 'WATCH' | 'VETO';
  lastCoreScore: number;
  lastSymbol: string;
  compact?: boolean;
  onSelectAgent?: (id: AgentId) => void;
}

export function SignalFunnel({
  agents,
  telemetry,
  totalSignals,
  isRunning,
  coreAction,
  lastCoreScore,
  lastSymbol,
  compact = false,
  onSelectAgent,
}: SignalFunnelProps) {
  const width = 640;
  const height = compact ? 196 : 214;
  const coreX = width / 2;
  const coreY = compact ? 148 : 162;

  const nodeY = 58;
  const stepX = width / agents.length;

  const telemetryMap = new Map<AgentId, AgentTelemetry>();
  for (const t of telemetry) {
    telemetryMap.set(t.id, t);
  }

  const coreStroke =
    coreAction === 'EXECUTE' ? '#22c55e' : coreAction === 'VETO' ? '#f43f5e' : '#38bdf8';

  return (
    <div className="rounded-2xl border border-[#1d262b] bg-[#101518] p-4 sm:p-5">
      <div className="flex items-center justify-between gap-4">
        <h3 className="font-display text-sm sm:text-base font-semibold tracking-tight text-[#f3f6f8] whitespace-nowrap">
          8 agents → SolTape core
        </h3>
        <span className="font-mono text-xs tabular-nums text-[#8b9aa4] whitespace-nowrap">
          {totalSignals.toLocaleString('en-US')} signals
        </span>
      </div>

      <div className="mt-3">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className={`w-full overflow-visible ${compact ? 'h-[178px]' : 'h-[196px]'}`}
          role="img"
          aria-label="8 agents converging into SolTape Core decision engine"
        >
          {/* Bezier convergence paths */}
          {agents.map((agent, i) => {
            const x = stepX * i + stepX / 2;
            const t = telemetryMap.get(agent.id);
            const score = t?.score ?? 50;
            const active = agent.enabled && isRunning;
            const strokeW = agent.enabled ? Math.max(1.5, (score / 100) * 3.1) : 1;
            const opacity = agent.enabled ? Math.max(0.28, score / 100) : 0.14;

            const path = `M ${x.toFixed(1)} ${nodeY + 20} C ${x.toFixed(1)} ${nodeY + 72}, ${(
              coreX + (x - coreX) * 0.15
            ).toFixed(1)} ${coreY - 56}, ${coreX} ${coreY - 26}`;

            return (
              <g key={agent.id}>
                <path
                  d={path}
                  fill="none"
                  stroke={agent.color}
                  strokeWidth={strokeW}
                  strokeOpacity={opacity}
                  strokeLinecap="round"
                />
                {active && score >= agent.threshold && (
                  <path
                    d={path}
                    fill="none"
                    stroke={agent.color}
                    strokeWidth={strokeW + 0.4}
                    strokeLinecap="round"
                    className="animate-signal-flow"
                  />
                )}
              </g>
            );
          })}

          {/* 8 Agent Nodes */}
          {agents.map((agent, i) => {
            const x = stepX * i + stepX / 2;
            const t = telemetryMap.get(agent.id);
            const score = t?.score ?? 0;

            return (
              <g
                key={`node-${agent.id}`}
                onClick={() => onSelectAgent?.(agent.id)}
                className={onSelectAgent ? 'cursor-pointer' : undefined}
              >
                <text
                  x={x}
                  y={22}
                  textAnchor="middle"
                  fill={agent.enabled ? agent.color : '#5d6b75'}
                  fontSize="11"
                  fontWeight="700"
                  fontFamily="var(--font-mono)"
                >
                  {agent.label}
                </text>
                <rect
                  x={x - 22}
                  y={34}
                  width={44}
                  height={44}
                  rx={13}
                  fill="#151c21"
                  stroke={agent.enabled ? agent.color : '#1d262b'}
                  strokeOpacity={agent.enabled ? 0.65 : 1}
                  strokeWidth={1.5}
                />
                <text
                  x={x}
                  y={61}
                  textAnchor="middle"
                  fill={agent.enabled ? '#f3f6f8' : '#5d6b75'}
                  fontSize="12"
                  fontWeight="600"
                  fontFamily="var(--font-mono)"
                >
                  {agent.enabled ? `${score}` : 'OFF'}
                </text>
              </g>
            );
          })}

          {/* Core Fusion Node */}
          <g>
            <rect
              x={coreX - 36}
              y={coreY - 30}
              width={72}
              height={58}
              rx={18}
              fill="#151c21"
              stroke={coreStroke}
              strokeWidth={2.5}
            />
            <text
              x={coreX}
              y={coreY - 4}
              textAnchor="middle"
              fill="#f3f6f8"
              fontSize="15"
              fontWeight="700"
              fontFamily="var(--font-mono)"
            >
              {lastCoreScore.toFixed(0)}
            </text>
            <text
              x={coreX}
              y={coreY + 13}
              textAnchor="middle"
              fill="#8b9aa4"
              fontSize="10"
              fontWeight="600"
              fontFamily="var(--font-mono)"
            >
              ${lastSymbol.slice(0, 6)}
            </text>
          </g>
        </svg>
      </div>

      {/* Footer status row */}
      <div className="mt-1 flex items-center justify-between gap-3 border-t border-[#1d262b] pt-3 text-xs">
        <span className="font-mono tabular-nums text-[#8b9aa4] whitespace-nowrap">
          {agents.filter((a) => a.enabled).length} → 1 · SolTape Core
        </span>
        <span
          className={`inline-flex items-center gap-1.5 font-mono font-semibold whitespace-nowrap ${
            coreAction === 'EXECUTE'
              ? 'text-[#22c55e]'
              : coreAction === 'VETO'
                ? 'text-[#f43f5e]'
                : 'text-[#38bdf8]'
          }`}
        >
          {coreAction === 'EXECUTE' ? (
            <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
          ) : coreAction === 'VETO' ? (
            <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <Eye className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          {coreAction}
        </span>
      </div>
    </div>
  );
}
