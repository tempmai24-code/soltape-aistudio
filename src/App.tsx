import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  Home,
  Monitor,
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
  Position,
  SessionState,
  TokenSnapshot,
  ViewTab,
} from './types';
import {
  buildAgentTelemetry,
  estimateSlippageBps,
  evaluateToken,
} from './engine/agents';
import { createFreshSession, loadSession, saveSession } from './engine/storage';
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

const SOL_EST_PRICE_USD = 180;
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

export default function App() {
  const [session, setSession] = useState<SessionState>(() => loadSession());
  const [activeTab, setActiveTab] = useState<ViewTab>('home');
  const [layoutMode, setLayoutMode] = useState<LayoutMode>('desktop');
  const [isRunning, setIsRunning] = useState(true);
  const [selectedAgentId, setSelectedAgentId] = useState<AgentId | null>(null);
  const [inspectedTrade, setInspectedTrade] = useState<PaperTrade | null>(null);

  // Real Solana tape state
  const [tokens, setTokens] = useState<TokenSnapshot[]>([]);
  const [feedLoading, setFeedLoading] = useState(true);
  const [feedError, setFeedError] = useState<string | null>(null);
  const [feedSource, setFeedSource] = useState<string>('DexScreener Live API');
  const [feedLatencyMs, setFeedLatencyMs] = useState<number>(0);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<number | null>(null);
  const [nowTs, setNowTs] = useState<number>(() => Date.now());

  // Live Core evaluation display state
  const [tickCount, setTickCount] = useState(0);
  const [lastVotes, setLastVotes] = useState<Record<AgentId, number>>(INITIAL_VOTES);
  const [lastCoreScore, setLastCoreScore] = useState<number>(72);
  const [coreAction, setCoreAction] = useState<'EXECUTE' | 'WATCH' | 'VETO'>('WATCH');
  const [lastCandidateSymbol, setLastCandidateSymbol] = useState<string>('SOL');

  // Natural-language console state
  const [commandMessages, setCommandMessages] = useState<CommandMessage[]>([]);
  const [commandLoading, setCommandLoading] = useState(false);

  // Refs to avoid stale closures in intervals
  const tokensRef = useRef<TokenSnapshot[]>([]);
  const cooldownByMintRef = useRef<Map<string, number>>(new Map());
  const sessionRef = useRef<SessionState>(session);
  const isRunningRef = useRef<boolean>(isRunning);
  const aiBackoffUntilRef = useRef<number>(0);
  const aiScoringInFlightRef = useRef<boolean>(false);

  useEffect(() => {
    tokensRef.current = tokens;
  }, [tokens]);

  useEffect(() => {
    sessionRef.current = session;
    saveSession(session);
  }, [session]);

  useEffect(() => {
    isRunningRef.current = isRunning;
  }, [isRunning]);

  // Update session clock every 30s
  useEffect(() => {
    const timer = window.setInterval(() => setNowTs(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  // Poll live Solana market tape from backend proxy
  const fetchTape = useCallback(async () => {
    try {
      const res = await fetch('/api/market/tape');
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to pull live Solana tape.');
      }
      const nextTokens = Array.isArray(data.tokens) ? (data.tokens as TokenSnapshot[]) : [];
      setTokens(nextTokens);
      setFeedSource(String(data.source ?? 'DexScreener Live API'));
      setFeedLatencyMs(Number(data.latencyMs ?? 0));
      setLastUpdatedAt(Date.now());
      setFeedError(data.warning ? String(data.warning) : null);

      // Mark open positions to live DexScreener prices immediately
      if (nextTokens.length > 0) {
        const priceMap = new Map<string, TokenSnapshot>();
        for (const t of nextTokens) priceMap.set(t.address, t);

        setSession((prev) => {
          let changed = false;
          const updatedPositions = prev.positions.map((pos) => {
            const live = priceMap.get(pos.token.address);
            if (!live) return pos;
            changed = true;
            return {
              ...pos,
              token: live,
              currentPrice: live.priceUsd,
              peakPrice: Math.max(pos.peakPrice, live.priceUsd),
            };
          });
          if (!changed) return prev;
          return { ...prev, positions: updatedPositions };
        });
      }
    } catch (err) {
      setFeedError(err instanceof Error ? err.message : 'Unable to reach market data proxy.');
    } finally {
      setFeedLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchTape();
    const interval = window.setInterval(fetchTape, 12_000);
    return () => window.clearInterval(interval);
  }, [fetchTape]);

  // Helper to execute paper AI risk scoring (warm path)
  const requestAiScore = useCallback(
    async (
      token: TokenSnapshot,
      votes: Record<string, number>
    ): Promise<AiRiskScore | null> => {
      const cur = sessionRef.current;
      const openValue = cur.positions.reduce((s, p) => s + p.qty * p.currentPrice, 0);
      const res = await fetch('/api/core/score', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token,
          agentVotes: votes,
          marketContext: {
            openPositions: cur.positions.length,
            equityUsd: Math.round(cur.cashUsd + openValue),
            fusionThreshold: cur.coreConfig.fusionThreshold,
          },
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'AI risk scoring unavailable.');
      }
      const scored = data as AiRiskScore;
      setSession((prev) => ({
        ...prev,
        aiScoresByMint: {
          ...prev.aiScoresByMint,
          [scored.address]: scored,
        },
        positions: prev.positions.map((p) =>
          p.token.address === scored.address ? { ...p, aiScore: scored } : p
        ),
        trades: prev.trades.map((t) =>
          t.address === scored.address && !t.aiScore ? { ...t, aiScore: scored } : t
        ),
      }));
      return scored;
    },
    []
  );

  // Close a paper position cleanly
  const closePosition = useCallback((positionId: string, reason: string) => {
    setSession((prev) => {
      const pos = prev.positions.find((p) => p.id === positionId);
      if (!pos) return prev;

      const grossUsd = pos.qty * pos.currentPrice;
      const slippageBps = estimateSlippageBps(
        grossUsd,
        pos.token.liquidityUsd,
        prev.coreConfig.slippageBps
      );
      const dexFeeUsd = grossUsd * 0.0025;
      const jitoTipUsd = prev.coreConfig.jitoTipSol * SOL_EST_PRICE_USD;
      const slippageCostUsd = grossUsd * (slippageBps / 10_000) * 0.35;
      const exitFeesUsd = dexFeeUsd + jitoTipUsd + slippageCostUsd;
      const netProceeds = Math.max(0, grossUsd - exitFeesUsd);
      const pnlUsd = netProceeds - pos.costUsd;
      const pnlPct = pos.costUsd > 0 ? (pnlUsd / pos.costUsd) * 100 : 0;

      const sellTrade: PaperTrade = {
        id: `tr-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        side: 'SELL',
        symbol: pos.token.symbol,
        name: pos.token.name,
        address: pos.token.address,
        pairUrl: pos.token.url,
        venue: pos.venue,
        timestamp: Date.now(),
        priceUsd: pos.currentPrice,
        qty: pos.qty,
        notionalUsd: netProceeds,
        pnlUsd,
        pnlPct,
        feesUsd: exitFeesUsd,
        slippageBps,
        jitoTipSol: prev.coreConfig.jitoTipSol,
        gateLatencyMs: 0.7,
        fusionScore: pos.fusionScore,
        agentVotes: pos.agentVotes,
        aiScore: pos.aiScore,
        summary: `${formatSignedUsd(pnlUsd)} via ${pos.venue}`,
        exitReason: reason,
      };

      const remaining = prev.positions.filter((p) => p.id !== positionId);
      const nextCash = prev.cashUsd + netProceeds;
      const openVal = remaining.reduce((s, p) => s + p.qty * p.currentPrice, 0);
      cooldownByMintRef.current.set(pos.token.address, Date.now() + 90_000);

      return {
        ...prev,
        cashUsd: nextCash,
        wins: pnlUsd >= 0 ? prev.wins + 1 : prev.wins,
        losses: pnlUsd < 0 ? prev.losses + 1 : prev.losses,
        positions: remaining,
        trades: [sellTrade, ...prev.trades].slice(0, 200),
        equityHistory: [
          ...prev.equityHistory.slice(-179),
          {
            timestamp: Date.now(),
            valueUsd: nextCash + openVal,
            putInUsd: prev.startingCapitalUsd,
          },
        ],
      };
    });
  }, []);

  // Manual paper buy from candidate table
  const manualPaperBuy = useCallback((token: TokenSnapshot) => {
    setSession((prev) => {
      if (prev.positions.some((p) => p.token.address === token.address)) return prev;
      const notional = Math.max(
        10,
        Math.min(prev.cashUsd * 0.95, prev.cashUsd * (prev.coreConfig.tradeSizePct / 100))
      );
      if (notional < 10 || prev.cashUsd < notional) return prev;

      const evalRes = evaluateToken(
        token,
        prev.agentConfigs,
        prev.coreConfig,
        prev.aiScoresByMint[token.address]
      );
      const slippageBps = estimateSlippageBps(
        notional,
        token.liquidityUsd,
        prev.coreConfig.slippageBps
      );
      const dexFeeUsd = notional * 0.0025;
      const jitoTipUsd = prev.coreConfig.jitoTipSol * SOL_EST_PRICE_USD;
      const totalFees = dexFeeUsd + jitoTipUsd;
      const fillPrice = token.priceUsd * (1 + (slippageBps / 10_000) * 0.25);
      const netCost = Math.max(0, notional - totalFees);
      const qty = netCost / fillPrice;

      const newPos: Position = {
        id: `pos-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        token,
        entryPrice: fillPrice,
        currentPrice: token.priceUsd,
        peakPrice: Math.max(fillPrice, token.priceUsd),
        qty,
        costUsd: notional,
        feesUsd: totalFees,
        openedAt: Date.now(),
        venue: token.venueLabel,
        agentVotes: evalRes.votes,
        fusionScore: evalRes.adjustedFusionScore,
        aiScore: prev.aiScoresByMint[token.address],
        reason: `Manual entry · ${evalRes.reason}`,
      };

      const buyTrade: PaperTrade = {
        id: `tr-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        side: 'BUY',
        symbol: token.symbol,
        name: token.name,
        address: token.address,
        pairUrl: token.url,
        venue: token.venueLabel,
        timestamp: Date.now(),
        priceUsd: fillPrice,
        qty,
        notionalUsd: notional,
        pnlUsd: null,
        pnlPct: null,
        feesUsd: totalFees,
        slippageBps,
        jitoTipSol: prev.coreConfig.jitoTipSol,
        gateLatencyMs: evalRes.gateLatencyMs,
        fusionScore: evalRes.adjustedFusionScore,
        agentVotes: evalRes.votes,
        aiScore: prev.aiScoresByMint[token.address],
        summary: `manual · ${formatUsd(notional)} via ${token.venueLabel}`,
      };

      const nextPositions = [newPos, ...prev.positions];
      const nextCash = prev.cashUsd - notional;
      const openVal = nextPositions.reduce((s, p) => s + p.qty * p.currentPrice, 0);

      return {
        ...prev,
        cashUsd: nextCash,
        positions: nextPositions,
        trades: [buyTrade, ...prev.trades].slice(0, 200),
        equityHistory: [
          ...prev.equityHistory.slice(-179),
          {
            timestamp: Date.now(),
            valueUsd: nextCash + openVal,
            putInUsd: prev.startingCapitalUsd,
          },
        ],
      };
    });
  }, []);

  // Fast deterministic Hot-Path tick loop (every 3.2s)
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (!isRunningRef.current) return;
      const liveTokens = tokensRef.current;
      if (liveTokens.length === 0) return;

      const cur = sessionRef.current;
      const idx = Math.floor(Date.now() / 3200) % liveTokens.length;
      const candidate = liveTokens[idx];
      const cachedAi = cur.aiScoresByMint[candidate.address];

      const evalRes = evaluateToken(candidate, cur.agentConfigs, cur.coreConfig, cachedAi);

      setTickCount((c) => c + 1);
      setLastVotes(evalRes.votes);
      setLastCoreScore(evalRes.adjustedFusionScore);
      setLastCandidateSymbol(candidate.symbol);
      setCoreAction(evalRes.vetoedByAi ? 'VETO' : evalRes.passedCore ? 'EXECUTE' : 'WATCH');

      // 1. Check stop-loss / trailing stop / take-profit on open bags
      for (const pos of cur.positions) {
        const changeFromEntryPct = ((pos.currentPrice - pos.entryPrice) / pos.entryPrice) * 100;
        const drawdownFromPeakPct = ((pos.peakPrice - pos.currentPrice) / pos.peakPrice) * 100;
        const ageMinutes = (Date.now() - pos.openedAt) / 60_000;

        if (changeFromEntryPct <= -cur.coreConfig.stopLossPct) {
          closePosition(pos.id, `Stop-loss (${formatPct(changeFromEntryPct)})`);
          return;
        }
        if (
          changeFromEntryPct > 6 &&
          drawdownFromPeakPct >= cur.coreConfig.trailingStopPct
        ) {
          closePosition(pos.id, `Trailing stop (-${drawdownFromPeakPct.toFixed(1)}% off peak)`);
          return;
        }
        if (changeFromEntryPct >= cur.coreConfig.takeProfitPct) {
          closePosition(pos.id, `Take-profit (${formatPct(changeFromEntryPct)})`);
          return;
        }
        if (ageMinutes > 45 && Math.abs(changeFromEntryPct) < 2) {
          closePosition(pos.id, 'Time stop (flat momentum)');
          return;
        }
      }

      // 2. Increment signal counter & append equity snapshot cleanly
      setSession((prev) => {
        const openVal = prev.positions.reduce((s, p) => s + p.qty * p.currentPrice, 0);
        const totalEquity = prev.cashUsd + openVal;
        const lastEq = prev.equityHistory[prev.equityHistory.length - 1];
        const shouldRecordEq = !lastEq || Date.now() - lastEq.timestamp >= 8_000;

        const nextHistory = shouldRecordEq
          ? [
              ...prev.equityHistory.slice(-179),
              { timestamp: Date.now(), valueUsd: totalEquity, putInUsd: prev.startingCapitalUsd },
            ]
          : prev.equityHistory;

        // Evaluate automated paper BUY entry
        const alreadyHeld = prev.positions.some((p) => p.token.address === candidate.address);
        const onCooldown = (cooldownByMintRef.current.get(candidate.address) ?? 0) > Date.now();
        const canOpen =
          evalRes.passedCore &&
          !alreadyHeld &&
          !onCooldown &&
          prev.positions.length < prev.coreConfig.maxOpenPositions &&
          prev.cashUsd >= 25;

        if (!canOpen) {
          return {
            ...prev,
            totalSignals: prev.totalSignals + 1,
            equityHistory: nextHistory,
          };
        }

        const notional = Math.min(
          prev.cashUsd * 0.9,
          prev.cashUsd * (prev.coreConfig.tradeSizePct / 100)
        );
        if (notional < 15) {
          return {
            ...prev,
            totalSignals: prev.totalSignals + 1,
            equityHistory: nextHistory,
          };
        }

        const slippageBps = estimateSlippageBps(
          notional,
          candidate.liquidityUsd,
          prev.coreConfig.slippageBps
        );
        const dexFeeUsd = notional * 0.0025;
        const jitoTipUsd = prev.coreConfig.jitoTipSol * SOL_EST_PRICE_USD;
        const totalFees = dexFeeUsd + jitoTipUsd;
        const fillPrice = candidate.priceUsd * (1 + (slippageBps / 10_000) * 0.25);
        const qty = Math.max(0, notional - totalFees) / fillPrice;

        cooldownByMintRef.current.set(candidate.address, Date.now() + 60_000);

        const newPos: Position = {
          id: `pos-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          token: candidate,
          entryPrice: fillPrice,
          currentPrice: candidate.priceUsd,
          peakPrice: Math.max(fillPrice, candidate.priceUsd),
          qty,
          costUsd: notional,
          feesUsd: totalFees,
          openedAt: Date.now(),
          venue: candidate.venueLabel,
          agentVotes: evalRes.votes,
          fusionScore: evalRes.adjustedFusionScore,
          aiScore: prev.aiScoresByMint[candidate.address],
          reason: evalRes.reason,
        };

        const buyTrade: PaperTrade = {
          id: `tr-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          side: 'BUY',
          symbol: candidate.symbol,
          name: candidate.name,
          address: candidate.address,
          pairUrl: candidate.url,
          venue: candidate.venueLabel,
          timestamp: Date.now(),
          priceUsd: fillPrice,
          qty,
          notionalUsd: notional,
          pnlUsd: null,
          pnlPct: null,
          feesUsd: totalFees,
          slippageBps,
          jitoTipSol: prev.coreConfig.jitoTipSol,
          gateLatencyMs: evalRes.gateLatencyMs,
          fusionScore: evalRes.adjustedFusionScore,
          agentVotes: evalRes.votes,
          aiScore: prev.aiScoresByMint[candidate.address],
          summary: `${formatUsd(notional)} via ${candidate.venueLabel}`,
        };

        return {
          ...prev,
          totalSignals: prev.totalSignals + 1,
          cashUsd: prev.cashUsd - notional,
          positions: [newPos, ...prev.positions],
          trades: [buyTrade, ...prev.trades].slice(0, 200),
          equityHistory: nextHistory,
        };
      });

      // 3. Background async AI scoring (strictly non-blocking, paced)
      if (
        cur.coreConfig.aiScoringEnabled &&
        !cachedAi &&
        !aiScoringInFlightRef.current &&
        Date.now() > aiBackoffUntilRef.current &&
        evalRes.rawFusionScore >= Math.max(52, cur.coreConfig.fusionThreshold - 10)
      ) {
        aiScoringInFlightRef.current = true;
        requestAiScore(candidate, evalRes.votes)
          .catch(() => {
            // Back off for 90s on upstream/key errors without interrupting paper engine
            aiBackoffUntilRef.current = Date.now() + 90_000;
          })
          .finally(() => {
            aiScoringInFlightRef.current = false;
          });
      }
    }, 3200);

    return () => window.clearInterval(timer);
  }, [closePosition, requestAiScore]);

  // Strategy mutation helpers
  const updateAgent = useCallback((id: AgentId, patch: Partial<AgentConfig>) => {
    setSession((prev) => ({
      ...prev,
      agentConfigs: prev.agentConfigs.map((a) => (a.id === id ? { ...a, ...patch } : a)),
    }));
  }, []);

  const updateCore = useCallback((patch: Partial<CoreDecisionConfig>) => {
    setSession((prev) => ({
      ...prev,
      coreConfig: { ...prev.coreConfig, ...patch },
    }));
  }, []);

  const resetSession = useCallback((newCapital: number) => {
    cooldownByMintRef.current.clear();
    setSession(createFreshSession(newCapital));
    setInspectedTrade(null);
  }, []);

  // Handle natural-language commands sent via CommandBar
  const handleSendCommand = useCallback(async (text: string) => {
    const userMsg: CommandMessage = {
      id: `cmd-u-${Date.now()}`,
      role: 'user',
      text,
      timestamp: Date.now(),
    };
    setCommandMessages((prev) => [...prev, userMsg]);
    setCommandLoading(true);

    try {
      const cur = sessionRef.current;
      const openVal = cur.positions.reduce((s, p) => s + p.qty * p.currentPrice, 0);
      const totalEquity = cur.cashUsd + openVal;

      const res = await fetch('/api/core/command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: text,
          state: {
            isRunning: isRunningRef.current,
            equityUsd: Number(totalEquity.toFixed(2)),
            startingCapitalUsd: cur.startingCapitalUsd,
            pnlUsd: Number((totalEquity - cur.startingCapitalUsd).toFixed(2)),
            wins: cur.wins,
            losses: cur.losses,
            openBags: cur.positions.map((p) => p.token.symbol),
            coreConfig: cur.coreConfig,
            agents: cur.agentConfigs.map((a) => ({
              id: a.id,
              enabled: a.enabled,
              weight: a.weight,
              threshold: a.threshold,
            })),
            recentTrades: cur.trades.slice(0, 6).map((t) => ({
              side: t.side,
              symbol: t.symbol,
              venue: t.venue,
              pnlUsd: t.pnlUsd,
            })),
          },
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Command failed.');

      const applied: string[] = [];

      if (data.pauseToggle === 'pause') {
        setIsRunning(false);
        applied.push('Engine paused');
      } else if (data.pauseToggle === 'resume') {
        setIsRunning(true);
        applied.push('Engine resumed');
      }

      if (data.configPatch && typeof data.configPatch === 'object') {
        const patch = data.configPatch as Partial<CoreDecisionConfig>;
        setSession((prev) => ({
          ...prev,
          coreConfig: { ...prev.coreConfig, ...patch },
        }));
        for (const [k, v] of Object.entries(patch)) {
          applied.push(`${k} → ${String(v)}`);
        }
      }

      if (Array.isArray(data.agentPatches)) {
        const patches = data.agentPatches as Array<Partial<AgentConfig> & { id: AgentId }>;
        setSession((prev) => ({
          ...prev,
          agentConfigs: prev.agentConfigs.map((a) => {
            const p = patches.find((item) => item.id === a.id);
            return p ? { ...a, ...p } : a;
          }),
        }));
        for (const p of patches) {
          applied.push(`${p.id} updated`);
        }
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
  }, []);

  // Derived KPI metrics
  const openValueUsd = useMemo(
    () => session.positions.reduce((sum, p) => sum + p.qty * p.currentPrice, 0),
    [session.positions]
  );
  const totalEquityUsd = session.cashUsd + openValueUsd;
  const totalPnlUsd = totalEquityUsd - session.startingCapitalUsd;
  const multiplier =
    session.startingCapitalUsd > 0 ? totalEquityUsd / session.startingCapitalUsd : 1;
  const lastClosed = session.trades.find((t) => t.side === 'SELL' && t.pnlUsd !== null);

  const openSymbols = useMemo(
    () => new Set(session.positions.map((p) => p.token.symbol)),
    [session.positions]
  );

  const agentTelemetry = useMemo(
    () =>
      buildAgentTelemetry(
        session.agentConfigs,
        tokens,
        openSymbols,
        lastVotes,
        tickCount
      ),
    [session.agentConfigs, tokens, openSymbols, lastVotes, tickCount]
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

  // Reusable Home Cockpit Content
  const renderHomeContent = (compact: boolean) => (
    <div className={compact ? 'space-y-4' : 'space-y-6'}>
      {/* Hero Portfolio Balance & Live Equity Chart */}
      <div className={compact ? 'space-y-4' : 'grid gap-5 lg:grid-cols-12 lg:items-stretch'}>
        <section
          className={`flex flex-col rounded-2xl border border-[#1d262b] bg-[#101518] p-4 sm:p-5 ${
            compact ? '' : 'lg:col-span-7'
          }`}
        >
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2 text-xs text-[#8b9aa4]">
                <span className="font-mono tabular-nums">
                  {formatDuration(nowTs - session.startedAt)}
                </span>
                <span aria-hidden="true">·</span>
                <span>{feedLoading ? 'Pulling the Solana tape...' : feedSource}</span>
              </div>
              <div className="mt-1.5 flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <h1
                  className={`font-display font-bold tracking-tight tabular-nums text-[#f3f6f8] ${
                    compact ? 'text-4xl' : 'text-4xl sm:text-5xl'
                  }`}
                >
                  {formatUsd(totalEquityUsd)}
                </h1>
                {lastClosed && lastClosed.pnlUsd !== null && (
                  <span
                    className={`font-mono text-xs font-semibold tabular-nums ${
                      lastClosed.pnlUsd >= 0 ? 'text-[#22c55e]' : 'text-[#f43f5e]'
                    }`}
                  >
                    {formatSignedUsd(lastClosed.pnlUsd)} last
                  </span>
                )}
              </div>

              <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-mono tabular-nums">
                <span className="text-[#8b9aa4]">
                  in {formatUsd(session.startingCapitalUsd).replace('.00', '')}
                </span>
                <span className="text-[#56646e]" aria-hidden="true">·</span>
                <span className="text-[#8b9aa4]">{session.trades.length} trades</span>
                <span className="text-[#56646e]" aria-hidden="true">·</span>
                <span className="font-semibold text-[#f3f6f8]">{multiplier.toFixed(2)}×</span>
              </div>

              <div className="mt-1.5 flex items-center justify-between gap-2 text-xs font-mono tabular-nums">
                <div>
                  <span className={totalPnlUsd >= 0 ? 'text-[#22c55e]' : 'text-[#f43f5e]'}>
                    {formatSignedUsd(totalPnlUsd)}
                  </span>
                  <span className="mx-1.5 text-[#56646e]" aria-hidden="true">·</span>
                  <span className="text-[#d5dee4]">
                    {session.wins}W {session.losses}L
                  </span>
                </div>
                {lastUpdatedAt && (
                  <span className="text-[#8b9aa4]">{formatTime(lastUpdatedAt)}</span>
                )}
              </div>
            </div>
          </div>

          <div className="mt-4 flex-1">
            <EquityChart
              history={session.equityHistory}
              startingCapital={session.startingCapitalUsd}
              compact={compact}
            />
          </div>

          {/* Live Trade Tape embedded cleanly inside hero column on desktop/mobile */}
          <div className="mt-4 border-t border-[#1d262b] pt-3">
            {session.trades.length === 0 ? (
              <div className="flex items-center justify-between py-2 text-xs text-[#8b9aa4]">
                <span>
                  {feedLoading
                    ? 'Connecting to live Solana DEX pairs...'
                    : `Scanning ${tokens.length} live Solana pairs for Core threshold ${session.coreConfig.fusionThreshold}%...`}
                </span>
                <button
                  type="button"
                  onClick={() => setActiveTab('agents')}
                  className="font-medium text-[#22c55e] hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                >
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
                    <span className="w-10 shrink-0 font-mono tabular-nums text-[#8b9aa4]">
                      {formatTime(trade.timestamp)}
                    </span>
                    <span
                      className={`w-9 shrink-0 font-mono font-semibold ${
                        trade.side === 'BUY' ? 'text-[#22c55e]' : 'text-[#f43f5e]'
                      }`}
                    >
                      {trade.side}
                    </span>
                    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#1a242a] font-mono text-[10px] font-semibold text-[#f3f6f8]">
                      {trade.symbol.slice(0, 1)}
                    </span>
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

        {/* Right Column on Desktop: Signal Funnel + Active Bags Snapshot */}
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
                <button
                  type="button"
                  onClick={() => setActiveTab('wallet')}
                  className="text-xs text-[#22c55e] hover:underline cursor-pointer"
                >
                  Open wallet
                </button>
              </div>
              {session.positions.length === 0 ? (
                <p className="text-xs leading-relaxed text-[#8b9aa4]">
                  Holding {formatUsd(session.cashUsd)} in cash reserve. Automatic paper entries trigger when weighted agent fusion exceeds {session.coreConfig.fusionThreshold}% and passes the DEV safety check.
                </p>
              ) : (
                <div className="space-y-2.5">
                  {session.positions.map((pos) => {
                    const unrealized = pos.qty * pos.currentPrice - pos.costUsd;
                    const pct = pos.costUsd > 0 ? (unrealized / pos.costUsd) * 100 : 0;
                    return (
                      <div
                        key={pos.id}
                        className="flex items-center justify-between gap-3 border-t border-[#1d262b] pt-2.5 first:border-t-0 first:pt-0 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="font-semibold text-[#f3f6f8]">
                            ${pos.token.symbol}{' '}
                            <span className="font-normal text-[#8b9aa4]">· {pos.venue}</span>
                          </div>
                          <div className="text-[11px] text-[#8b9aa4] truncate">
                            {pos.aiScore ? `AI ${pos.aiScore.verdict}` : `Core ${pos.fusionScore.toFixed(0)}%`}
                          </div>
                        </div>
                        <div className="flex items-center gap-3 shrink-0 font-mono tabular-nums">
                          <span className={unrealized >= 0 ? 'text-[#22c55e]' : 'text-[#f43f5e]'}>
                            {formatPct(pct)}
                          </span>
                          <button
                            type="button"
                            onClick={() => closePosition(pos.id, 'Quick close')}
                            className="rounded border border-[#27333a] px-2 py-0.5 font-sans text-[11px] text-[#d5dee4] hover:border-[#f43f5e]/50 hover:text-[#fda4af] cursor-pointer"
                          >
                            Close
                          </button>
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

      {/* 8 Agents Live Load Grid */}
      <AgentGrid
        agents={session.agentConfigs}
        telemetry={agentTelemetry}
        compact={compact}
        onSelectAgent={handleSelectAgent}
      />

      {/* Mobile shortcut to Blueprint view */}
      {compact && (
        <button
          type="button"
          onClick={() => {
            setLayoutMode('desktop');
            setActiveTab('blueprint');
          }}
          className="w-full rounded-xl border border-[#1d262b] bg-[#101518] px-4 py-3 text-left text-xs font-medium text-[#d5dee4] hover:border-[#2c3a42] cursor-pointer"
        >
          View full HFT architecture & hosting blueprint →
        </button>
      )}
    </div>
  );

  const renderActiveView = (compact: boolean) => {
    if (activeTab === 'trades') {
      return (
        <TradesView
          trades={session.trades}
          onInspectTrade={setInspectedTrade}
          compact={compact}
        />
      );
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
    if (activeTab === 'blueprint') {
      return <BlueprintView />;
    }
    return renderHomeContent(compact);
  };

  return (
    <div className="min-h-screen bg-[#070a0c] text-[#f3f6f8] flex flex-col">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-30 border-b border-[#1d262b] bg-[#070a0c]/95 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-[1440px] items-center justify-between gap-8 px-4 sm:px-6">
          <button
            type="button"
            onClick={() => setActiveTab('home')}
            className="font-display text-lg font-bold tracking-tight text-[#f3f6f8] whitespace-nowrap shrink-0 cursor-pointer"
          >
            SolTape
          </button>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium">
            {NAV_ITEMS.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`relative py-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  activeTab === item.id
                    ? 'text-[#f3f6f8]'
                    : 'text-[#8b9aa4] hover:text-[#f3f6f8]'
                }`}
              >
                {item.label}
                {activeTab === item.id && (
                  <span className="absolute inset-x-0 -bottom-[17px] h-[2px] bg-[#22c55e]" />
                )}
              </button>
            ))}
          </nav>

          <div className="flex items-center shrink-0">
            <button
              type="button"
              onClick={() => setIsRunning((r) => !r)}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                isRunning
                  ? 'border border-[#27333a] bg-[#101518] text-[#f3f6f8] hover:bg-[#151c21]'
                  : 'bg-[#22c55e] text-[#070a0c] hover:opacity-90'
              }`}
            >
              {isRunning ? (
                <>
                  <Pause className="h-3.5 w-3.5" />
                  Pause
                </>
              ) : (
                <>
                  <Play className="h-3.5 w-3.5" />
                  Resume
                </>
              )}
            </button>
          </div>
        </div>
      </header>

      {/* Workspace Toolbar (Mode Switch & Live Stream Status) */}
      <div className="border-b border-[#1d262b]/70 bg-[#0a0e11]">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-3 px-4 py-2 sm:px-6">
          <div className="flex items-center gap-3 text-xs">
            <span className="inline-flex items-center gap-1.5 font-mono text-[#d5dee4]">
              <span
                className={`h-2 w-2 rounded-full ${
                  isRunning && !feedError ? 'bg-[#22c55e] animate-pulse-subtle' : 'bg-[#f59e0b]'
                }`}
                aria-hidden="true"
              />
              {isRunning ? 'Live paper mode' : 'Engine paused'}
            </span>
            <span className="hidden sm:inline text-[#56646e]" aria-hidden="true">·</span>
            <span className="hidden sm:inline font-mono tabular-nums text-[#8b9aa4]">
              {tokens.length} pairs · feed {feedLatencyMs}ms
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={fetchTape}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#1d262b] bg-[#101518] px-2.5 py-1 text-xs text-[#8b9aa4] hover:text-[#f3f6f8] whitespace-nowrap shrink-0 cursor-pointer"
              aria-label="Refresh Solana market feed"
            >
              <RefreshCw className="h-3 w-3" />
              Refresh
            </button>

            <div className="hidden sm:flex items-center gap-1 rounded-lg border border-[#1d262b] bg-[#101518] p-0.5">
              <button
                type="button"
                onClick={() => setLayoutMode('desktop')}
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  layoutMode === 'desktop'
                    ? 'bg-[#1c262c] text-[#f3f6f8]'
                    : 'text-[#8b9aa4] hover:text-[#f3f6f8]'
                }`}
              >
                <Monitor className="h-3.5 w-3.5" />
                Desktop
              </button>
              <button
                type="button"
                onClick={() => {
                  setLayoutMode('mobile');
                  if (activeTab === 'blueprint') setActiveTab('home');
                }}
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  layoutMode === 'mobile'
                    ? 'bg-[#1c262c] text-[#f3f6f8]'
                    : 'text-[#8b9aa4] hover:text-[#f3f6f8]'
                }`}
              >
                <Smartphone className="h-3.5 w-3.5" />
                Mobile
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Inline error notice for upstream APIs */}
      {feedError && (
        <div className="mx-auto mt-3 w-full max-w-[1440px] px-4 sm:px-6">
          <div className="flex items-center gap-2 rounded-xl border border-[#f59e0b]/30 bg-[#f59e0b]/10 px-3.5 py-2 text-xs text-[#fde68a]">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span>{feedError}</span>
          </div>
        </div>
      )}

      {/* Main Viewport: Desktop Cockpit vs Interactive 390px Mobile Frame */}
      {isMobilePreview ? (
        <main className="flex flex-1 justify-center px-4 py-6">
          <div className="flex w-full max-w-[396px] flex-col overflow-hidden rounded-[32px] border border-[#27333a] bg-[#070a0c] shadow-2xl">
            <div className="flex items-center justify-between border-b border-[#1d262b] px-5 py-3">
              <div className="flex items-center gap-2">
                <span className="font-display text-sm font-bold text-[#f3f6f8]">SolTape</span>
                <span className="text-[11px] font-mono text-[#8b9aa4]">24h session</span>
              </div>
              <span
                className={`text-[11px] font-mono font-medium ${
                  isRunning ? 'text-[#22c55e]' : 'text-[#f59e0b]'
                }`}
              >
                {isRunning ? 'Live' : 'Paused'}
              </span>
            </div>

            <div className="max-h-[700px] flex-1 overflow-y-auto px-3.5 py-4">
              {renderActiveView(true)}
            </div>

            <div className="border-t border-[#1d262b] bg-[#090d10] px-3 pt-2.5 pb-2">
              <CommandBar
                messages={commandMessages}
                loading={commandLoading}
                onSend={handleSendCommand}
                onClear={() => setCommandMessages([])}
                compact
              />
              <div className="mt-2 grid grid-cols-4 gap-1 border-t border-[#1d262b] pt-2">
                {(
                  [
                    { id: 'home', label: 'Home', Icon: Home },
                    { id: 'trades', label: 'Trades', Icon: ArrowLeftRight },
                    { id: 'agents', label: 'Agents', Icon: Sparkles },
                    { id: 'wallet', label: 'Wallet', Icon: Wallet },
                  ] as const
                ).map(({ id, label, Icon }) => {
                  const active = activeTab === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setActiveTab(id)}
                      className={`flex min-h-[44px] flex-col items-center justify-center rounded-lg text-[10px] font-medium transition-colors cursor-pointer ${
                        active ? 'text-[#ec4899]' : 'text-[#8b9aa4] hover:text-[#f3f6f8]'
                      }`}
                    >
                      <Icon className="h-4 w-4 mb-0.5" />
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </main>
      ) : (
        <>
          <main className="mx-auto w-full max-w-[1440px] flex-1 px-4 pt-5 pb-28 sm:px-6 md:pb-24">
            {renderActiveView(false)}
          </main>

          {/* Desktop Command Bar */}
          <div className="fixed inset-x-0 bottom-14 md:bottom-0 z-20 border-t border-[#1d262b] bg-[#070a0c]/95 px-4 py-2.5 backdrop-blur-md sm:px-6">
            <div className="mx-auto max-w-[1440px]">
              <CommandBar
                messages={commandMessages}
                loading={commandLoading}
                onSend={handleSendCommand}
                onClear={() => setCommandMessages([])}
              />
            </div>
          </div>

          {/* Native Mobile Bottom Navigation (< md viewport) */}
          <nav
            className="fixed inset-x-0 bottom-0 z-30 grid h-14 grid-cols-4 border-t border-[#1d262b] bg-[#070a0c]/95 backdrop-blur-md md:hidden"
            aria-label="Mobile navigation"
          >
            {(
              [
                { id: 'home', label: 'Home', Icon: Home },
                { id: 'trades', label: 'Trades', Icon: ArrowLeftRight },
                { id: 'agents', label: 'Agents', Icon: Sparkles },
                { id: 'wallet', label: 'Wallet', Icon: Wallet },
              ] as const
            ).map(({ id, label, Icon }) => {
              const active = activeTab === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setActiveTab(id)}
                  className={`flex flex-col items-center justify-center text-[10px] font-medium cursor-pointer ${
                    active ? 'text-[#ec4899]' : 'text-[#8b9aa4]'
                  }`}
                >
                  <Icon className="h-4 w-4 mb-0.5" />
                  {label}
                </button>
              );
            })}
          </nav>
        </>
      )}

      {/* Trade / Token Inspection Drawer */}
      <TradeDrawer
        trade={inspectedTrade}
        token={inspectedToken}
        agentConfigs={session.agentConfigs}
        cachedAiScore={
          inspectedTrade ? session.aiScoresByMint[inspectedTrade.address] : undefined
        }
        onClose={() => setInspectedTrade(null)}
        onRequestAiScore={requestAiScore}
      />
    </div>
  );
}
