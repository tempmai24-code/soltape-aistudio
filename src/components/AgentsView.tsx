import { useState } from 'react';
import { Loader2, Sparkles, Zap } from 'lucide-react';
import {
  AgentConfig,
  AgentId,
  AiRiskScore,
  CoreDecisionConfig,
  TokenSnapshot,
} from '../types';
import { evaluateToken } from '../engine/agents';
import { formatPct, formatTokenPrice, formatUsd } from '../utils/format';

interface AgentsViewProps {
  agentConfigs: AgentConfig[];
  coreConfig: CoreDecisionConfig;
  tokens: TokenSnapshot[];
  aiScoresByMint: Record<string, AiRiskScore>;
  selectedAgentId: AgentId | null;
  onUpdateAgent: (id: AgentId, patch: Partial<AgentConfig>) => void;
  onUpdateCore: (patch: Partial<CoreDecisionConfig>) => void;
  onRequestAiScore: (token: TokenSnapshot, votes: Record<string, number>) => Promise<AiRiskScore | null>;
  onManualPaperBuy: (token: TokenSnapshot) => void;
  compact?: boolean;
}

export function AgentsView({
  agentConfigs,
  coreConfig,
  tokens,
  aiScoresByMint,
  selectedAgentId,
  onUpdateAgent,
  onUpdateCore,
  onRequestAiScore,
  onManualPaperBuy,
  compact = false,
}: AgentsViewProps) {
  const [scoringMint, setScoringMint] = useState<string | null>(null);
  const [scoreErr, setScoreErr] = useState<string | null>(null);

  const handleScore = async (token: TokenSnapshot) => {
    const evalRes = evaluateToken(token, agentConfigs, coreConfig, aiScoresByMint[token.address]);
    setScoringMint(token.address);
    setScoreErr(null);
    try {
      await onRequestAiScore(token, evalRes.votes);
    } catch (err) {
      setScoreErr(err instanceof Error ? err.message : 'AI scoring failed.');
    } finally {
      setScoringMint(null);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-xl font-semibold tracking-tight text-[#f3f6f8]">
          Agent weights & core risk gate
        </h1>
        <p className="mt-0.5 text-xs text-[#8b9aa4]">
          Tune the 8 fast deterministic signal workers and Core execution thresholds. Changes apply on the very next scan tick.
        </p>
      </div>

      {/* Core Decision Parameters */}
      <section className="rounded-2xl border border-[#1d262b] bg-[#101518] p-4 sm:p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-display text-sm sm:text-base font-semibold text-[#f3f6f8]">
            Core Fusion & Risk Controls
          </h2>
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <label className="inline-flex items-center gap-2 cursor-pointer text-[#d5dee4]">
              <input
                type="checkbox"
                checked={coreConfig.aiScoringEnabled}
                onChange={(e) => onUpdateCore({ aiScoringEnabled: e.target.checked })}
                className="h-4 w-4 rounded accent-[#22c55e]"
              />
              Async AI modifier
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer text-[#d5dee4]">
              <input
                type="checkbox"
                checked={coreConfig.aiVetoEnabled}
                onChange={(e) => onUpdateCore({ aiVetoEnabled: e.target.checked })}
                className="h-4 w-4 rounded accent-[#22c55e]"
              />
              Allow AI veto
            </label>
          </div>
        </div>

        <div className={`grid gap-4 ${compact ? 'grid-cols-1' : 'sm:grid-cols-2 lg:grid-cols-4'}`}>
          <SliderControl
            label="Fusion threshold"
            value={coreConfig.fusionThreshold}
            min={35}
            max={95}
            step={1}
            format={(v) => `${v}%`}
            onChange={(v) => onUpdateCore({ fusionThreshold: v })}
          />
          <SliderControl
            label="Position size"
            value={coreConfig.tradeSizePct}
            min={5}
            max={40}
            step={1}
            format={(v) => `${v}% cash`}
            onChange={(v) => onUpdateCore({ tradeSizePct: v })}
          />
          <SliderControl
            label="Stop-loss"
            value={coreConfig.stopLossPct}
            min={2}
            max={40}
            step={1}
            format={(v) => `-${v}%`}
            onChange={(v) => onUpdateCore({ stopLossPct: v })}
          />
          <SliderControl
            label="Trailing stop"
            value={coreConfig.trailingStopPct}
            min={2}
            max={35}
            step={1}
            format={(v) => `${v}%`}
            onChange={(v) => onUpdateCore({ trailingStopPct: v })}
          />
          <SliderControl
            label="Take-profit target"
            value={coreConfig.takeProfitPct}
            min={10}
            max={250}
            step={2}
            format={(v) => `+${v}%`}
            onChange={(v) => onUpdateCore({ takeProfitPct: v })}
          />
          <SliderControl
            label="Max slippage"
            value={coreConfig.slippageBps}
            min={25}
            max={800}
            step={25}
            format={(v) => `${v} bps`}
            onChange={(v) => onUpdateCore({ slippageBps: v })}
          />
          <SliderControl
            label="Max open bags"
            value={coreConfig.maxOpenPositions}
            min={1}
            max={8}
            step={1}
            format={(v) => `${v}`}
            onChange={(v) => onUpdateCore({ maxOpenPositions: v })}
          />
          <SliderControl
            label="Min liquidity"
            value={coreConfig.minLiquidityUsd}
            min={2000}
            max={250000}
            step={2000}
            format={(v) => formatUsd(v, true)}
            onChange={(v) => onUpdateCore({ minLiquidityUsd: v })}
          />
        </div>
      </section>

      {/* 8 Agent Tuning Grid */}
      <section className={`grid gap-3 ${compact ? 'grid-cols-1' : 'md:grid-cols-2 xl:grid-cols-4'}`}>
        {agentConfigs.map((agent) => {
          const isSelected = selectedAgentId === agent.id;
          return (
            <div
              key={agent.id}
              className={`rounded-2xl border bg-[#101518] p-4 transition-colors ${
                isSelected ? 'border-[#22c55e]' : 'border-[#1d262b]'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="font-mono text-sm font-semibold" style={{ color: agent.color }}>
                    {agent.label}
                  </div>
                  <div className="text-[11px] font-mono text-[#8b9aa4]">{agent.role}</div>
                </div>
                <button
                  type="button"
                  onClick={() => onUpdateAgent(agent.id, { enabled: !agent.enabled })}
                  className={`rounded-md border px-2 py-1 text-[11px] font-mono font-medium transition-colors cursor-pointer ${
                    agent.enabled
                      ? 'border-[#22c55e]/40 bg-[#22c55e]/15 text-[#22c55e]'
                      : 'border-[#27333a] bg-[#151c21] text-[#8b9aa4]'
                  }`}
                >
                  {agent.enabled ? 'ON' : 'OFF'}
                </button>
              </div>

              <p className="mt-2.5 text-xs leading-relaxed text-[#8b9aa4]">{agent.description}</p>

              <div className="mt-4 space-y-3">
                <SliderControl
                  label="Weight"
                  value={agent.weight}
                  min={0}
                  max={2}
                  step={0.05}
                  format={(v) => `${v.toFixed(2)}×`}
                  onChange={(v) => onUpdateAgent(agent.id, { weight: v })}
                />
                <SliderControl
                  label="Signal threshold"
                  value={agent.threshold}
                  min={20}
                  max={90}
                  step={1}
                  format={(v) => `${v}%`}
                  onChange={(v) => onUpdateAgent(agent.id, { threshold: v })}
                />
              </div>
            </div>
          );
        })}
      </section>

      {/* Live Token Candidate Scanner */}
      <section className="rounded-2xl border border-[#1d262b] bg-[#101518] p-4 sm:p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-display text-sm sm:text-base font-semibold text-[#f3f6f8]">
              Live Solana tape candidates
            </h2>
            <p className="text-xs text-[#8b9aa4]">
              Scored continuously by all 8 agents. Trigger an async AI risk review or manual paper entry.
            </p>
          </div>
          {scoreErr && <span className="text-xs text-[#fda4af]">{scoreErr}</span>}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[660px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-[#1d262b] text-[#8b9aa4]">
                <th className="py-2.5 pr-3 font-medium">Token</th>
                <th className="py-2.5 px-3 font-medium">Venue</th>
                <th className="py-2.5 px-3 text-right font-medium">Price</th>
                <th className="py-2.5 px-3 text-right font-medium">5m</th>
                <th className="py-2.5 px-3 text-right font-medium">Liq</th>
                <th className="py-2.5 px-3 text-right font-medium">Core</th>
                <th className="py-2.5 px-3 font-medium">AI</th>
                <th className="py-2.5 pl-3 text-right font-medium">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1d262b] font-mono tabular-nums">
              {tokens.slice(0, 10).map((tok) => {
                const ai = aiScoresByMint[tok.address];
                const ev = evaluateToken(tok, agentConfigs, coreConfig, ai);
                const busy = scoringMint === tok.address;
                return (
                  <tr key={tok.address} className="hover:bg-[#151c21]">
                    <td className="py-2.5 pr-3 font-sans font-medium text-[#f3f6f8]">
                      ${tok.symbol}
                    </td>
                    <td className="py-2.5 px-3 font-sans text-[#8b9aa4]">{tok.venueLabel}</td>
                    <td className="py-2.5 px-3 text-right text-[#d5dee4]">
                      {formatTokenPrice(tok.priceUsd)}
                    </td>
                    <td
                      className={`py-2.5 px-3 text-right ${
                        tok.priceChange5m >= 0 ? 'text-[#22c55e]' : 'text-[#f43f5e]'
                      }`}
                    >
                      {formatPct(tok.priceChange5m)}
                    </td>
                    <td className="py-2.5 px-3 text-right text-[#d5dee4]">
                      {formatUsd(tok.liquidityUsd, true)}
                    </td>
                    <td
                      className={`py-2.5 px-3 text-right font-semibold ${
                        ev.passedCore ? 'text-[#22c55e]' : 'text-[#d5dee4]'
                      }`}
                    >
                      {ev.adjustedFusionScore.toFixed(0)}
                    </td>
                    <td
                      className={`py-2.5 px-3 font-semibold ${
                        !ai
                          ? 'text-[#657580]'
                          : ai.verdict === 'BOOST'
                            ? 'text-[#22c55e]'
                            : ai.verdict === 'VETO'
                              ? 'text-[#f43f5e]'
                              : ai.verdict === 'CAUTION'
                                ? 'text-[#f59e0b]'
                                : 'text-[#38bdf8]'
                      }`}
                    >
                      {ai ? `${ai.verdict} ${ai.riskModifier}×` : '—'}
                    </td>
                    <td className="py-2.5 pl-3 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleScore(tok)}
                          disabled={busy}
                          className="inline-flex items-center gap-1 rounded-md border border-[#27333a] bg-[#151c21] px-2 py-1 font-sans text-[11px] font-medium text-[#d5dee4] hover:border-[#3a4a54] disabled:opacity-50 cursor-pointer"
                        >
                          {busy ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <Sparkles className="h-3 w-3" />
                          )}
                          Score
                        </button>
                        <button
                          type="button"
                          onClick={() => onManualPaperBuy(tok)}
                          className="inline-flex items-center gap-1 rounded-md bg-[#22c55e] px-2 py-1 font-sans text-[11px] font-semibold text-[#070a0c] hover:opacity-90 cursor-pointer"
                        >
                          <Zap className="h-3 w-3" />
                          Buy
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

interface SliderControlProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  format: (v: number) => string;
  onChange: (v: number) => void;
}

function SliderControl({ label, value, min, max, step, format, onChange }: SliderControlProps) {
  return (
    <label className="block space-y-1.5">
      <div className="flex items-center justify-between text-xs">
        <span className="text-[#8b9aa4]">{label}</span>
        <span className="font-mono font-medium tabular-nums text-[#f3f6f8]">{format(value)}</span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-[#1f2930] accent-[#22c55e]"
      />
    </label>
  );
}
