import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  Home,
  Monitor,
  OctagonX,
  Pause,
  Play,
  RefreshCw,
  Smartphone,
  Sparkles,
  Wallet,
} from 'lucide-react';
import {
  AgentConfig,
  AgentId,
  AiRiskScore,
  CommandMessage,
  CoreDecisionConfig,
  LayoutMode,
  PaperTrade,
  SessionState,
  TokenSnapshot,
  ViewTab,
} from './types';
import { buildAgentTelemetry } from './engine/agents';
import { createFreshSession } from './engine/storage';
import { apiGet, apiPost } from './engine/api';
import {
  formatDuration,
  formatPct,
  formatSignedUsd,
  formatTime,
  formatUsd,
} from './utils/format';
import { EquityChart } from './components/EquityChart';
import { SignalFunnel } from './components/SignalFunnel';
import { AgentGrid } from './components/AgentGrid';
import { CommandBar } from './components/CommandBar';
import { TradeDrawer } from './components/TradeDrawer';
import { TradesView } from './components/TradesView';
import { AgentsView } from './components/AgentsView';
import { WalletView } from './components/WalletView';
import { BlueprintView } from './components/BlueprintView';

const NAV_ITEMS: Array<{ id: ViewTab; label: string }> = [
  { id: 'home', label: 'Home' },
  { id: 'trades', label: 'Trades' },
  { id: 'agents', label: 'Agents' },
  { id: 'wallet', label: 'Wallet' },
  { id: 'blueprint', label: 'Blueprint' },
];

const INITIAL_VOTES: Record<AgentId, number> = {
  FEED: 78,
  RANK: 72,
  SURGE: 68,
  ALPHA: 75,
  COPY: 64,
  HOLD: 71,
  WHALE: 69,
  DEV: 82,
};

interface EngineStatus {
  running: boolean;
  tradingMode: 'paper' | 'live';
  emergencyStop: boolean;
  emergencyReason: string | null;
  workerAlive: boolean;
  redisOk: boolean;
  liveWalletConfigured: boolean;
  lastTickId: number;
  lastCandidateSymbol: string;
  lastCoreScore: number;
  lastCoreAction: 'EXECUTE' | 'WATCH' | 'VETO';
  lastVotes: Record<AgentId, number>;
  heartbeatAt: string | null;
}

interface Snapshot {
  session: SessionState;
  engine: EngineStatus;
  tape: {
    tokens: TokenSnapshot[];
    source: string;
    fetchedAt: string;
    latencyMs: number;
    stale: boolean;
    warning?: string;
  };
  logs: Array<{ logged_at: string; level: string; source: string; message: string }>;
  viewer: { name: string };
}

export default function App() {
  const [session, setSession] = useState<SessionState>(() => createFreshSession());
  const [engine, setEngine] = useState<EngineStatus | null>(null);
  const [activeTab, setActiveTab] = useState<ViewTab>('home');
  const [layoutMode, setLayoutMode] = useState<LayoutMode>('desktop');
  const [selectedAgentId, setSelectedAgentId] = useState<AgentId | null>(null);
  const [inspectedTrade, setInspectedTrade] = useState<PaperTrade | null>(null);
  const [tokens, setTokens] = useState<TokenSnapshot[]>([]);
  const [feedLoading, setFeedLoading] = useState(true);
  const [feedError, setFeedError] = useState<string | null>(null);
  const [feedSource, setFeedSource] = useState<string>('DexScreener Live API');
  const [feedLatencyMs, setFeedLatencyMs] = useState<number>(0);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<number | null>(null);
  const [nowTs, setNowTs] = useState<number>(() => Date.now());
  const [tickCount, setTickCount] = useState(0);
  const [commandMessages, setCommandMessages] = useState<CommandMessage[]>([]);
  const [commandLoading, setCommandLoading] = useState(false);
  const [liveConfirm, setLiveConfirm] = useState('');
  const [actionError, setActionError] = useState<string | null>(null);
  const [logs, setLogs] = useState<Snapshot['logs']>([]);
  const [viewerName, setViewerName] = useState('Public viewer');
  const [ownerUnlocked, setOwnerUnlocked] = useState(false);
  const [controlsConfigured, setControlsConfigured] = useState(false);
  const [ownerPassword, setOwnerPassword] = useState('');

  const isRunning = Boolean(engine?.running);
  const lastVotes = engine?.lastVotes ?? INITIAL_VOTES;
  const lastCoreScore = engine?.lastCoreScore ?? 0;
  const coreAction = engine?.lastCoreAction ?? 'WATCH';
  const lastCandidateSymbol = engine?.lastCandidateSymbol ?? 'SOL';

  const applySnapshot = useCallback((data: Snapshot) => {
    setSession(data.session);
    setEngine(data.engine);
    setTokens(data.tape.tokens ?? []);
    setFeedSource(String(data.tape.source ?? 'DexScreener Live API'));
    setFeedLatencyMs(Number(data.tape.latencyMs ?? 0));
    setLastUpdatedAt(Date.now());
    setFeedError(data.tape.warning ? String(data.tape.warning) : null);
    setTickCount(data.engine.lastTickId);
    setLogs(data.logs ?? []);
    setViewerName(data.viewer?.name || 'Public viewer');
    setFeedLoading(false);
  }, []);

  const refreshOwnerStatus = useCallback(async () => {
    try {
      const status = await apiGet<{ controlsConfigured: boolean; unlocked: boolean }>('/api/owner/status');
      setControlsConfigured(Boolean(status.controlsConfigured));
      setOwnerUnlocked(Boolean(status.unlocked));
    } catch {
      setOwnerUnlocked(false);
    }
  }, []);

  const refreshSnapshot = useCallback(async () => {
    try {
      const data = await apiGet<Snapshot>('/api/engine/snapshot');
      applySnapshot(data);
      await refreshOwnerStatus();
      setActionError(null);
    } catch (err) {
      setFeedError(err instanceof Error ? err.message : 'Unable to reach the trading engine.');
      setFeedLoading(false);
    }
  }, [applySnapshot, refreshOwnerStatus]);

  useEffect(() => {
    void refreshSnapshot();
    const interval = window.setInterval(() => void refreshSnapshot(), 2000);
    return () => window.clearInterval(interval);
  }, [refreshSnapshot]);

  useEffect(() => {
    const timer = window.setInterval(() => setNowTs(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const requestAiScore = useCallback(
    async (token: TokenSnapshot, votes: Record<string, number>): Promise<AiRiskScore | null> => {
      const openValue = session.positions.reduce((s, p) => s + p.qty * p.currentPrice, 0);
      const scored = await apiPost<AiRiskScore>('/api/core/score', {
        token,
        agentVotes: votes,
        marketContext: {
          openPositions: session.positions.length,
          equityUsd: Math.round(session.cashUsd + openValue),
          fusionThreshold: session.coreConfig.fusionThreshold,
        },
      });
      await refreshSnapshot();
      return scored;
    },
    [refreshSnapshot, session],
  );

  const closePosition = useCallback(
    async (positionId: string, reason: string) => {
      if (!ownerUnlocked) {
        setActionError('Unlock owner controls to close a position.');
        return;
      }
      try {
        await apiPost('/api/engine/sell', { positionId, reason });
        await refreshSnapshot();
      } catch (err) {
        setActionError(err instanceof Error ? err.message : 'Unable to close position.');
      }
    },
    [ownerUnlocked, refreshSnapshot],
  );

  const manualPaperBuy = useCallback(
    async (token: TokenSnapshot) => {
      if (!ownerUnlocked) {
        setActionError('Unlock owner controls to place a trade.');
        return;
      }
      try {
        await apiPost('/api/engine/buy', { mint: token.address });
        await refreshSnapshot();
      } catch (err) {
        setActionError(err instanceof Error ? err.message : 'Unable to buy.');
      }
    },
    [ownerUnlocked, refreshSnapshot],
  );

  const updateAgent = useCallback(
    async (id: AgentId, patch: Partial<AgentConfig>) => {
      await apiPost('/api/engine/agents', { id, ...patch });
      await refreshSnapshot();
    },
    [refreshSnapshot],
  );

  const updateCore = useCallback(
    async (patch: Partial<CoreDecisionConfig>) => {
      await apiPost('/api/engine/core', patch);
      await refreshSnapshot();
    },
    [refreshSnapshot],
  );

  const resetSession = useCallback(
    async (newCapital: number) => {
      await apiPost('/api/engine/reset', { startingCapitalUsd: newCapital });
      setInspectedTrade(null);
      await refreshSnapshot();
    },
    [refreshSnapshot],
  );

  const unlockOwner = useCallback(async () => {
    try {
      await apiPost('/api/owner/unlock', { password: ownerPassword });
      setOwnerPassword('');
      await refreshOwnerStatus();
      setActionError(null);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to unlock owner controls.');
    }
  }, [ownerPassword, refreshOwnerStatus]);

  const lockOwner = useCallback(async () => {
    await apiPost('/api/owner/lock');
    await refreshOwnerStatus();
  }, [refreshOwnerStatus]);

  const toggleRunning = useCallback(async () => {
    try {
      await apiPost(isRunning ? '/api/engine/pause' : '/api/engine/resume');
      await refreshSnapshot();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to change engine state.');
    }
  }, [isRunning, refreshSnapshot]);

  const triggerEmergencyStop = useCallback(async () => {
    await apiPost('/api/engine/emergency-stop', { flatten: true, reason: 'Operator emergency stop' });
    await refreshSnapshot();
  }, [refreshSnapshot]);

  const clearEmergencyStop = useCallback(async () => {
    await apiPost('/api/engine/emergency-clear');
    await refreshSnapshot();
  }, [refreshSnapshot]);

  const enableLive = useCallback(async () => {
    try {
      await apiPost('/api/engine/mode', { mode: 'live', confirm: liveConfirm });
      setLiveConfirm('');
      await refreshSnapshot();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to enable live trading.');
    }
  }, [liveConfirm, refreshSnapshot]);

  const switchToPaper = useCallback(async () => {
    await apiPost('/api/engine/mode', { mode: 'paper', confirm: '' });
    await refreshSnapshot();
  }, [refreshSnapshot]);

  const handleSendCommand = useCallback(async (text: string) => {
    if (!ownerUnlocked) {
      setActionError('Unlock owner controls to send commands.');
      return;
    }
    const userMsg: CommandMessage = {
      id: `cmd-u-${Date.now()}`,
      role: 'user',
      text,
      timestamp: Date.now(),
    };
    setCommandMessages((prev) => [...prev, userMsg]);
    setCommandLoading(true);

    try {
      const openVal = session.positions.reduce((s, p) => s + p.qty * p.currentPrice, 0);
      const totalEquity = session.cashUsd + openVal;
      const data = await apiPost<{
        reply?: string;
        pauseToggle?: string;
        configPatch?: Record<string, unknown>;
        agentPatches?: unknown[];
        latencyMs?: number;
      }>('/api/core/command', {
        message: text,
        state: {
          isRunning,
          equityUsd: Number(totalEquity.toFixed(2)),
          startingCapitalUsd: session.startingCapitalUsd,
          pnlUsd: Number((totalEquity - session.startingCapitalUsd).toFixed(2)),
          wins: session.wins,
          losses: session.losses,
          openBags: session.positions.map((p) => p.token.symbol),
          coreConfig: session.coreConfig,
          agents: session.agentConfigs.map((a) => ({
            id: a.id,
            enabled: a.enabled,
            weight: a.weight,
            threshold: a.threshold,
          })),
        },
      });

      const applied: string[] = [];
      if (data.pauseToggle === 'pause') applied.push('Engine paused');
      if (data.pauseToggle === 'resume') applied.push('Engine resumed');
      if (data.configPatch) {
        for (const [k, v] of Object.entries(data.configPatch)) applied.push(`${k} → ${String(v)}`);
      }
      if (Array.isArray(data.agentPatches)) {
        for (const p of data.agentPatches as Array<{ id: string }>) applied.push(`${p.id} updated`);
      }

      setCommandMessages((prev) => [
        ...prev,
        {
          id: `cmd-a-${Date.now()}`,
          role: 'assistant',
          text: String(data.reply ?? 'Command processed.'),
          timestamp: Date.now(),
          changes: applied,
          latencyMs: Number(data.latencyMs ?? 0),
        },
      ]);
      await refreshSnapshot();
    } catch (err) {
      setCommandMessages((prev) => [
        ...prev,
        {
          id: `cmd-e-${Date.now()}`,
          role: 'error',
          text: err instanceof Error ? err.message : 'Unable to process command.',
          timestamp: Date.now(),
        },
      ]);
    } finally {
      setCommandLoading(false);
    }
  }, [isRunning, ownerUnlocked, refreshSnapshot, session]);

  const openValueUsd = useMemo(
    () => session.positions.reduce((sum, p) => sum + p.qty * p.currentPrice, 0),
    [session.positions],
  );
  const totalEquityUsd = session.cashUsd + openValueUsd;
  const totalPnlUsd = totalEquityUsd - session.startingCapitalUsd;
  const multiplier =
    session.startingCapitalUsd > 0 ? totalEquityUsd / session.startingCapitalUsd : 1;
  const lastClosed = session.trades.find((t) => t.side === 'SELL' && t.pnlUsd !== null);
  const openSymbols = useMemo(
    () => new Set(session.positions.map((p) => p.token.symbol)),
    [session.positions],
  );
  const agentTelemetry = useMemo(
    () => buildAgentTelemetry(session.agentConfigs, tokens, openSymbols, lastVotes, tickCount),
    [session.agentConfigs, tokens, openSymbols, lastVotes, tickCount],
  );
  const handleSelectAgent = (id: AgentId) => {
    setSelectedAgentId(id);
    setActiveTab('agents');
  };
  const inspectedToken = useMemo(() => {
    if (!inspectedTrade) return null;
    return tokens.find((t) => t.address === inspectedTrade.address) ?? null;
  }, [inspectedTrade, tokens]);
  const isMobilePreview = layoutMode === 'mobile';
  const modeLabel = engine?.emergencyStop
    ? 'Emergency stop'
    : engine?.tradingMode === 'live'
      ? isRunning
        ? 'Live trading'
        : 'Live paused'
      : isRunning
        ? 'Paper mode · server'
        : 'Engine paused';

  const renderHomeContent = (compact: boolean) => (
    <div className={compact ? 'space-y-4' : 'space-y-6'}>
      <section className="rounded-2xl border border-[#1d262b] bg-[#101518] p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-xs text-[#8b9aa4]">{ownerUnlocked ? 'Owner controls unlocked' : viewerName}</div>
            <div className="mt-1 text-sm font-medium text-[#f3f6f8]">
              Server worker {engine?.workerAlive ? 'alive' : 'waiting'} · tick {engine?.lastTickId ?? 0}
              {engine?.redisOk ? ' · Redis pub/sub on' : ' · Redis offline'}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {!ownerUnlocked ? (
              <div className="flex items-center gap-2">
                <input
                  type="password"
                  value={ownerPassword}
                  onChange={(e) => setOwnerPassword(e.target.value)}
                  placeholder={controlsConfigured ? 'Owner password' : 'Controls locked'}
                  disabled={!controlsConfigured}
                  className="w-40 rounded-lg border border-[#27333a] bg-[#0b1013] px-2 py-1.5 text-[11px] text-[#f3f6f8]"
                />
                <button
                  type="button"
                  onClick={() => void unlockOwner()}
                  disabled={!controlsConfigured}
                  className="rounded-lg border border-[#27333a] px-3 py-1.5 text-xs text-[#f3f6f8] cursor-pointer disabled:opacity-50"
                >
                  Unlock controls
                </button>
              </div>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => void lockOwner()}
                  className="rounded-lg border border-[#27333a] px-3 py-1.5 text-xs text-[#f3f6f8] cursor-pointer"
                >
                  Lock controls
                </button>
                {engine?.emergencyStop ? (
                  <button
                    type="button"
                    onClick={() => void clearEmergencyStop()}
                    className="rounded-lg border border-[#27333a] px-3 py-1.5 text-xs text-[#f3f6f8] cursor-pointer"
                  >
                    Clear emergency stop
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => void triggerEmergencyStop()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#f43f5e] px-3 py-1.5 text-xs font-semibold text-white cursor-pointer"
                  >
                    <OctagonX className="h-3.5 w-3.5" />
                    Emergency stop
                  </button>
                )}
                {engine?.tradingMode === 'live' ? (
                  <button
                    type="button"
                    onClick={() => void switchToPaper()}
                    className="rounded-lg border border-[#27333a] px-3 py-1.5 text-xs text-[#f3f6f8] cursor-pointer"
                  >
                    Switch to paper
                  </button>
                ) : (
                  <div className="flex items-center gap-2">
                    <input
                      value={liveConfirm}
                      onChange={(e) => setLiveConfirm(e.target.value)}
                      placeholder="ENABLE LIVE TRADING"
                      className="w-44 rounded-lg border border-[#27333a] bg-[#0b1013] px-2 py-1.5 text-[11px] text-[#f3f6f8]"
                    />
                    <button
                      type="button"
                      onClick={() => void enableLive()}
                      className="rounded-lg border border-[#f59e0b]/40 px-3 py-1.5 text-xs text-[#fde68a] cursor-pointer"
                    >
                      Enable live
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
        {logs.length > 0 && (
          <div className="mt-3 max-h-24 overflow-y-auto font-mono text-[11px] text-[#8b9aa4]">
            {logs.slice(0, 6).map((entry, idx) => (
              <div key={`${entry.logged_at}-${idx}`}>
                {entry.level} · {entry.source} · {entry.message}
              </div>
            ))}
          </div>
        )}
      </section>

      <div className={compact ? 'space-y-4' : 'grid gap-5 lg:grid-cols-12 lg:items-stretch'}>
        <section
          className={`flex flex-col rounded-2xl border border-[#1d262b] bg-[#101518] p-4 sm:p-5 ${
            compact ? '' : 'lg:col-span-7'
          }`}
        >
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2 text-xs text-[#8b9aa4]">
                <span className="font-mono tabular-nums">{formatDuration(nowTs - session.startedAt)}</span>
                <span aria-hidden="true">·</span>
                <span>{feedLoading ? 'Pulling the Solana tape...' : feedSource}</span>
              </div>
              <div className="mt-1.5 flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <h1 className={`font-display font-bold tracking-tight tabular-nums text-[#f3f6f8] ${compact ? 'text-4xl' : 'text-4xl sm:text-5xl'}`}>
                  {formatUsd(totalEquityUsd)}
                </h1>
                {lastClosed && lastClosed.pnlUsd !== null && (
                  <span className={`font-mono text-xs font-semibold tabular-nums ${lastClosed.pnlUsd >= 0 ? 'text-[#22c55e]' : 'text-[#f43f5e]'}`}>
                    {formatSignedUsd(lastClosed.pnlUsd)} last
                  </span>
                )}
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-mono tabular-nums">
                <span className="text-[#8b9aa4]">in {formatUsd(session.startingCapitalUsd).replace('.00', '')}</span>
                <span className="text-[#56646e]" aria-hidden="true">·</span>
                <span className="text-[#8b9aa4]">{session.trades.length} trades</span>
                <span className="text-[#56646e]" aria-hidden="true">·</span>
                <span className="font-semibold text-[#f3f6f8]">{multiplier.toFixed(2)}×</span>
              </div>
              <div className="mt-1.5 flex items-center justify-between gap-2 text-xs font-mono tabular-nums">
                <div>
                  <span className={totalPnlUsd >= 0 ? 'text-[#22c55e]' : 'text-[#f43f5e]'}>{formatSignedUsd(totalPnlUsd)}</span>
                  <span className="mx-1.5 text-[#56646e]" aria-hidden="true">·</span>
                  <span className="text-[#d5dee4]">{session.wins}W {session.losses}L</span>
                </div>
                {lastUpdatedAt && <span className="text-[#8b9aa4]">{formatTime(lastUpdatedAt)}</span>}
              </div>
            </div>
          </div>
          <div className="mt-4 flex-1">
            <EquityChart history={session.equityHistory} startingCapital={session.startingCapitalUsd} compact={compact} />
          </div>
          <div className="mt-4 border-t border-[#1d262b] pt-3">
            {session.trades.length === 0 ? (
              <div className="flex items-center justify-between py-2 text-xs text-[#8b9aa4]">
                <span>
                  {feedLoading
                    ? 'Connecting to live Solana DEX pairs...'
                    : `Scanning ${tokens.length} live Solana pairs for Core threshold ${session.coreConfig.fusionThreshold}%...`}
                </span>
                <button type="button" onClick={() => setActiveTab('agents')} className="font-medium text-[#22c55e] hover:underline whitespace-nowrap shrink-0 cursor-pointer">
                  Tune rules
                </button>
              </div>
            ) : (
              <div className="divide-y divide-[#1d262b]/70">
                {session.trades.slice(0, compact ? 4 : 5).map((trade) => (
                  <button
                    key={trade.id}
                    type="button"
                    onClick={() => setInspectedTrade(trade)}
                    className="flex w-full items-center gap-3 py-2 text-left text-xs transition-colors hover:bg-[#151c21]/70 cursor-pointer rounded-md px-1"
                  >
                    <span className="w-10 shrink-0 font-mono tabular-nums text-[#8b9aa4]">{formatTime(trade.timestamp)}</span>
                    <span className={`w-9 shrink-0 font-mono font-semibold ${trade.side === 'BUY' ? 'text-[#22c55e]' : 'text-[#f43f5e]'}`}>{trade.side}</span>
                    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#1a242a] font-mono text-[10px] font-semibold text-[#f3f6f8]">{trade.symbol.slice(0, 1)}</span>
                    <span className="min-w-0 flex-1 truncate text-[#f3f6f8]">
                      <span className="font-semibold">${trade.symbol}</span>
                      <span className="mx-1.5 text-[#56646e]" aria-hidden="true">·</span>
                      <span className="text-[#8b9aa4]">{trade.summary}</span>
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </section>

        <div className={`flex flex-col gap-4 ${compact ? '' : 'lg:col-span-5'}`}>
          <SignalFunnel
            agents={session.agentConfigs}
            telemetry={agentTelemetry}
            totalSignals={session.totalSignals}
            isRunning={isRunning}
            coreAction={coreAction}
            lastCoreScore={lastCoreScore}
            lastSymbol={lastCandidateSymbol}
            compact={compact}
            onSelectAgent={handleSelectAgent}
          />
          {!compact && (
            <section className="flex-1 rounded-2xl border border-[#1d262b] bg-[#101518] p-4 sm:p-5">
              <div className="mb-3 flex items-center justify-between">
                <h3 className="font-display text-sm font-semibold text-[#f3f6f8]">
                  Active bags ({session.positions.length}/{session.coreConfig.maxOpenPositions})
                </h3>
                <button type="button" onClick={() => setActiveTab('wallet')} className="text-xs text-[#22c55e] hover:underline cursor-pointer">
                  Open wallet
                </button>
              </div>
              {session.positions.length === 0 ? (
                <p className="text-xs leading-relaxed text-[#8b9aa4]">
                  Holding {formatUsd(session.cashUsd)} in cash reserve. Automatic entries trigger when weighted agent fusion exceeds {session.coreConfig.fusionThreshold}% and passes the DEV safety check.
                </p>
              ) : (
                <div className="space-y-2.5">
                  {session.positions.map((pos) => {
                    const unrealized = pos.qty * pos.currentPrice - pos.costUsd;
                    const pct = pos.costUsd > 0 ? (unrealized / pos.costUsd) * 100 : 0;
                    return (
                      <div key={pos.id} className="flex items-center justify-between gap-3 border-t border-[#1d262b] pt-2.5 first:border-t-0 first:pt-0 text-xs">
                        <div className="min-w-0">
                          <div className="font-semibold text-[#f3f6f8]">
                            ${pos.token.symbol} <span className="font-normal text-[#8b9aa4]">· {pos.venue}</span>
                          </div>
                          <div className="text-[11px] text-[#8b9aa4] truncate">
                            {pos.aiScore ? `AI ${pos.aiScore.verdict}` : `Core ${pos.fusionScore.toFixed(0)}%`}
                          </div>
                        </div>
                        <div className="flex items-center gap-3 shrink-0 font-mono tabular-nums">
                          <span className={unrealized >= 0 ? 'text-[#22c55e]' : 'text-[#f43f5e]'}>{formatPct(pct)}</span>
                          {ownerUnlocked && (
                            <button
                              type="button"
                              onClick={() => void closePosition(pos.id, 'Quick close')}
                              className="rounded border border-[#27333a] px-2 py-0.5 font-sans text-[11px] text-[#d5dee4] hover:border-[#f43f5e]/50 hover:text-[#fda4af] cursor-pointer"
                            >
                              Close
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          )}
        </div>
      </div>

      <AgentGrid agents={session.agentConfigs} telemetry={agentTelemetry} compact={compact} onSelectAgent={handleSelectAgent} />
    </div>
  );

  const renderActiveView = (compact: boolean) => {
    if (activeTab === 'trades') {
      return <TradesView trades={session.trades} onInspectTrade={setInspectedTrade} compact={compact} />;
    }
    if (activeTab === 'agents') {
      return (
        <AgentsView
          agentConfigs={session.agentConfigs}
          coreConfig={session.coreConfig}
          tokens={tokens}
          aiScoresByMint={session.aiScoresByMint}
          selectedAgentId={selectedAgentId}
          onUpdateAgent={updateAgent}
          onUpdateCore={updateCore}
          onRequestAiScore={requestAiScore}
          onManualPaperBuy={manualPaperBuy}
          compact={compact}
        />
      );
    }
    if (activeTab === 'wallet') {
      return (
        <WalletView
          startingCapitalUsd={session.startingCapitalUsd}
          cashUsd={session.cashUsd}
          positions={session.positions}
          onClosePosition={closePosition}
          onResetSession={resetSession}
          compact={compact}
        />
      );
    }
    if (activeTab === 'blueprint') return <BlueprintView />;
    return renderHomeContent(compact);
  };

  return (
    <div className="min-h-screen bg-[#070a0c] text-[#f3f6f8] flex flex-col">
      <header className="sticky top-0 z-30 border-b border-[#1d262b] bg-[#070a0c]/95 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-[1440px] items-center justify-between gap-8 px-4 sm:px-6">
          <button type="button" onClick={() => setActiveTab('home')} className="font-display text-lg font-bold tracking-tight text-[#f3f6f8] whitespace-nowrap shrink-0 cursor-pointer">
            SolTape
          </button>
          <nav className="hidden md:flex items-center gap-6 text-sm font-medium">
            {NAV_ITEMS.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`relative py-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${activeTab === item.id ? 'text-[#f3f6f8]' : 'text-[#8b9aa4] hover:text-[#f3f6f8]'}`}
              >
                {item.label}
                {activeTab === item.id && <span className="absolute inset-x-0 -bottom-[17px] h-[2px] bg-[#22c55e]" />}
              </button>
            ))}
          </nav>
          <div className="flex items-center shrink-0">
            <button
              type="button"
              onClick={() => void toggleRunning()}
              disabled={!ownerUnlocked}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50 ${
                isRunning ? 'border border-[#27333a] bg-[#101518] text-[#f3f6f8] hover:bg-[#151c21]' : 'bg-[#22c55e] text-[#070a0c] hover:opacity-90'
              }`}
            >
              {isRunning ? (<><Pause className="h-3.5 w-3.5" />Pause</>) : (<><Play className="h-3.5 w-3.5" />Resume</>)}
            </button>
          </div>
        </div>
      </header>

      <div className="border-b border-[#1d262b]/70 bg-[#0a0e11]">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-3 px-4 py-2 sm:px-6">
          <div className="flex items-center gap-3 text-xs">
            <span className="inline-flex items-center gap-1.5 font-mono text-[#d5dee4]">
              <span className={`h-2 w-2 rounded-full ${isRunning && !feedError ? 'bg-[#22c55e] animate-pulse-subtle' : 'bg-[#f59e0b]'}`} aria-hidden="true" />
              {modeLabel}
            </span>
            <span className="hidden sm:inline text-[#56646e]" aria-hidden="true">·</span>
            <span className="hidden sm:inline font-mono tabular-nums text-[#8b9aa4]">{tokens.length} pairs · feed {feedLatencyMs}ms</span>
          </div>
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => void refreshSnapshot()} className="inline-flex items-center gap-1.5 rounded-lg border border-[#1d262b] bg-[#101518] px-2.5 py-1 text-xs text-[#8b9aa4] hover:text-[#f3f6f8] whitespace-nowrap shrink-0 cursor-pointer" aria-label="Refresh Solana market feed">
              <RefreshCw className="h-3 w-3" />
              Refresh
            </button>
            <div className="hidden sm:flex items-center gap-1 rounded-lg border border-[#1d262b] bg-[#101518] p-0.5">
              <button type="button" onClick={() => setLayoutMode('desktop')} className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${layoutMode === 'desktop' ? 'bg-[#1c262c] text-[#f3f6f8]' : 'text-[#8b9aa4] hover:text-[#f3f6f8]'}`}>
                <Monitor className="h-3.5 w-3.5" />
                Desktop
              </button>
              <button type="button" onClick={() => { setLayoutMode('mobile'); if (activeTab === 'blueprint') setActiveTab('home'); }} className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${layoutMode === 'mobile' ? 'bg-[#1c262c] text-[#f3f6f8]' : 'text-[#8b9aa4] hover:text-[#f3f6f8]'}`}>
                <Smartphone className="h-3.5 w-3.5" />
                Mobile
              </button>
            </div>
          </div>
        </div>
      </div>

      {(feedError || actionError) && (
        <div className="mx-auto mt-3 w-full max-w-[1440px] px-4 sm:px-6">
          <div className="flex items-center gap-2 rounded-xl border border-[#f59e0b]/30 bg-[#f59e0b]/10 px-3.5 py-2 text-xs text-[#fde68a]">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span>{actionError || feedError}</span>
          </div>
        </div>
      )}

      {isMobilePreview ? (
        <main className="flex flex-1 justify-center px-4 py-6">
          <div className="flex w-full max-w-[396px] flex-col overflow-hidden rounded-[32px] border border-[#27333a] bg-[#070a0c] shadow-2xl">
            <div className="flex items-center justify-between border-b border-[#1d262b] px-5 py-3">
              <div className="flex items-center gap-2">
                <span className="font-display text-sm font-bold text-[#f3f6f8]">SolTape</span>
                <span className="text-[11px] font-mono text-[#8b9aa4]">server session</span>
              </div>
              <span className={`text-[11px] font-mono font-medium ${isRunning ? 'text-[#22c55e]' : 'text-[#f59e0b]'}`}>{isRunning ? 'Live' : 'Paused'}</span>
            </div>
            <div className="max-h-[700px] flex-1 overflow-y-auto px-3.5 py-4">{renderActiveView(true)}</div>
            <div className="border-t border-[#1d262b] bg-[#090d10] px-3 pt-2.5 pb-2">
              <CommandBar messages={commandMessages} loading={commandLoading} onSend={handleSendCommand} onClear={() => setCommandMessages([])} compact />
            </div>
          </div>
        </main>
      ) : (
        <>
          <main className="mx-auto w-full max-w-[1440px] flex-1 px-4 pt-5 pb-28 sm:px-6 md:pb-24">{renderActiveView(false)}</main>
          <div className="fixed inset-x-0 bottom-14 md:bottom-0 z-20 border-t border-[#1d262b] bg-[#070a0c]/95 px-4 py-2.5 backdrop-blur-md sm:px-6">
            <div className="mx-auto max-w-[1440px]">
              <CommandBar messages={commandMessages} loading={commandLoading} onSend={handleSendCommand} onClear={() => setCommandMessages([])} />
            </div>
          </div>
          <nav className="fixed inset-x-0 bottom-0 z-30 grid h-14 grid-cols-4 border-t border-[#1d262b] bg-[#070a0c]/95 backdrop-blur-md md:hidden" aria-label="Mobile navigation">
            {([
              { id: 'home', label: 'Home', Icon: Home },
              { id: 'trades', label: 'Trades', Icon: ArrowLeftRight },
              { id: 'agents', label: 'Agents', Icon: Sparkles },
              { id: 'wallet', label: 'Wallet', Icon: Wallet },
            ] as const).map(({ id, label, Icon }) => (
              <button key={id} type="button" onClick={() => setActiveTab(id)} className={`flex flex-col items-center justify-center text-[10px] font-medium cursor-pointer ${activeTab === id ? 'text-[#ec4899]' : 'text-[#8b9aa4]'}`}>
                <Icon className="h-4 w-4 mb-0.5" />
                {label}
              </button>
            ))}
          </nav>
        </>
      )}

      <TradeDrawer
        trade={inspectedTrade}
        token={inspectedToken}
        agentConfigs={session.agentConfigs}
        cachedAiScore={inspectedTrade ? session.aiScoresByMint[inspectedTrade.address] : undefined}
        onClose={() => setInspectedTrade(null)}
        onRequestAiScore={requestAiScore}
      />
    </div>
  );
}
