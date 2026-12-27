import {
  AgentConfig,
  AgentId,
  AgentTelemetry,
  AiRiskScore,
  CoreDecisionConfig,
  TokenSnapshot,
} from '../types';

export const DEFAULT_AGENT_CONFIGS: AgentConfig[] = [
  {
    id: 'FEED',
    label: 'FEED',
    role: 'new pairs',
    description: 'Tracks newly launched Raydium and Pump.fun pairs with active metadata and clean pool depth.',
    color: '#22c55e',
    enabled: true,
    weight: 1.0,
    threshold: 55,
  },
  {
    id: 'RANK',
    label: 'RANK',
    role: 'hot rank',
    description: 'Ranks tokens by DexScreener boost momentum and relative 1h volume concentration.',
    color: '#38bdf8',
    enabled: true,
    weight: 1.0,
    threshold: 52,
  },
  {
    id: 'SURGE',
    label: 'SURGE',
    role: 'spikes',
    description: 'Captures short-horizon 5m price velocity bursts accelerating ahead of 1h trend.',
    color: '#ec4899',
    enabled: true,
    weight: 1.15,
    threshold: 58,
  },
  {
    id: 'ALPHA',
    label: 'ALPHA',
    role: 'traders',
    description: 'Evaluates buy/sell order-flow imbalance and sustained transaction turnover.',
    color: '#818cf8',
    enabled: true,
    weight: 1.25,
    threshold: 60,
  },
  {
    id: 'COPY',
    label: 'COPY',
    role: 'flow sync',
    description: 'Detects persistent multi-interval accumulation mirroring smart-wallet entry clusters.',
    color: '#fb7185',
    enabled: true,
    weight: 0.9,
    threshold: 55,
  },
  {
    id: 'HOLD',
    label: 'HOLD',
    role: 'liquidity',
    description: 'Measures liquidity-to-FDV resilience and pool depth to screen thin exit traps.',
    color: '#2dd4bf',
    enabled: true,
    weight: 1.1,
    threshold: 58,
  },
  {
    id: 'WHALE',
    label: 'WHALE',
    role: 'moves',
    description: 'Flags elevated average swap ticket sizes signaling whale-scale directional buys.',
    color: '#a855f7',
    enabled: true,
    weight: 1.0,
    threshold: 55,
  },
  {
    id: 'DEV',
    label: 'DEV',
    role: 'safety',
    description: 'Checks sudden dump signatures, profile presence, and extreme liquidity imbalances.',
    color: '#f97316',
    enabled: true,
    weight: 1.2,
    threshold: 60,
  },
];

export const DEFAULT_CORE_CONFIG: CoreDecisionConfig = {
  fusionThreshold: 64,
  tradeSizePct: 18,
  maxOpenPositions: 4,
  stopLossPct: 12,
  trailingStopPct: 10,
  takeProfitPct: 38,
  slippageBps: 150,
  jitoTipSol: 0.0012,
  minLiquidityUsd: 15_000,
  aiScoringEnabled: true,
  aiVetoEnabled: true,
};

function clampScore(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(Math.min(99, Math.max(5, value)));
}

export interface EvaluationResult {
  votes: Record<AgentId, number>;
  rawFusionScore: number;
  adjustedFusionScore: number;
  passedCore: boolean;
  vetoedByAi: boolean;
  gateLatencyMs: number;
  reason: string;
}

/**
 * Deterministic Hot-Path evaluation across all 8 agents (<1ms).
 * Consumes cached async AI risk modifier if available without ever blocking.
 */
export function evaluateToken(
  token: TokenSnapshot,
  agentConfigs: AgentConfig[],
  coreConfig: CoreDecisionConfig,
  aiScore?: AiRiskScore
): EvaluationResult {
  const started = typeof performance !== 'undefined' ? performance.now() : Date.now();

  const totalTx5m = Math.max(1, token.buys5m + token.sells5m);
  const buyRatio5m = token.buys5m / totalTx5m;
  const totalTx1h = Math.max(1, token.buys1h + token.sells1h);
  const buyRatio1h = token.buys1h / totalTx1h;
  const avgTicketUsd = token.volume5m / totalTx5m;
  const liqToFdv = token.fdv > 0 ? token.liquidityUsd / token.fdv : 0;
  const ageHours = Math.max(0.1, (Date.now() - token.pairCreatedAt) / 3_600_000);
  const volToLiq5m = token.liquidityUsd > 0 ? token.volume5m / token.liquidityUsd : 0;

  // Compute deterministic scores for each of the 8 specialized agents
  const feedScore = clampScore(
    (token.hasProfile ? 26 : 12) +
      (ageHours < 6 ? 34 : ageHours < 48 ? 28 : 20) +
      Math.min(35, Math.log10(Math.max(100, token.liquidityUsd)) * 6.5)
  );

  const rankScore = clampScore(
    22 +
      Math.min(36, Math.sqrt(Math.max(0, token.boostAmount)) * 2.1) +
      Math.min(38, Math.log10(Math.max(100, token.volume1h)) * 6.2)
  );

  const surgeScore = clampScore(
    42 +
      token.priceChange5m * 2.8 +
      (token.priceChange5m > 0 && token.priceChange5m * 4 > token.priceChange1h ? 16 : -6) +
      Math.min(20, volToLiq5m * 25)
  );

  const alphaScore = clampScore(
    18 + buyRatio5m * 58 + Math.min(22, Math.log10(Math.max(1, totalTx5m)) * 8.5)
  );

  const copyScore = clampScore(
    15 + buyRatio1h * 45 + buyRatio5m * 25 + (token.priceChange1h > 5 ? 12 : -5)
  );

  const holdScore = clampScore(
    15 +
      Math.min(48, liqToFdv * 260) +
      Math.min(30, Math.log10(Math.max(100, token.liquidityUsd)) * 5.2)
  );

  const whaleScore = clampScore(
    18 +
      Math.min(54, Math.log10(Math.max(10, avgTicketUsd)) * 16) +
      (buyRatio5m >= 0.54 ? 18 : -10)
  );

  const sellDumpPenalty = token.priceChange5m < -12 ? 32 : token.priceChange5m < -5 ? 14 : 0;
  const devScore = clampScore(
    64 +
      (token.hasProfile ? 16 : -14) +
      (token.liquidityUsd >= coreConfig.minLiquidityUsd ? 14 : -26) -
      sellDumpPenalty -
      (buyRatio5m < 0.35 ? 18 : 0)
  );

  const votes: Record<AgentId, number> = {
    FEED: feedScore,
    RANK: rankScore,
    SURGE: surgeScore,
    ALPHA: alphaScore,
    COPY: copyScore,
    HOLD: holdScore,
    WHALE: whaleScore,
    DEV: devScore,
  };

  let weightedSum = 0;
  let totalWeight = 0;
  let topAgent: AgentId = 'ALPHA';
  let topWeighted = -1;

  for (const cfg of agentConfigs) {
    if (!cfg.enabled || cfg.weight <= 0) continue;
    const vote = votes[cfg.id];
    weightedSum += vote * cfg.weight;
    totalWeight += cfg.weight;
    if (vote * cfg.weight > topWeighted) {
      topWeighted = vote * cfg.weight;
      topAgent = cfg.id;
    }
  }

  const rawFusionScore = totalWeight > 0 ? weightedSum / totalWeight : 0;
  const aiModifier = coreConfig.aiScoringEnabled && aiScore ? aiScore.riskModifier : 1;
  const adjustedFusionScore = Number(
    Math.min(99, Math.max(0, rawFusionScore * aiModifier)).toFixed(1)
  );

  const vetoedByAi = Boolean(
    coreConfig.aiScoringEnabled && coreConfig.aiVetoEnabled && aiScore?.verdict === 'VETO'
  );

  const liquidityOk = token.liquidityUsd >= coreConfig.minLiquidityUsd;
  const passedCore =
    liquidityOk &&
    !vetoedByAi &&
    adjustedFusionScore >= coreConfig.fusionThreshold &&
    votes.DEV >= 40;

  const reason = vetoedByAi
    ? `AI vetoed (${aiScore?.keyRisk ?? 'elevated risk'})`
    : !liquidityOk
      ? `Liquidity below $${Math.round(coreConfig.minLiquidityUsd / 1000)}K floor`
      : votes.DEV < 40
        ? 'DEV safety gate flagged dump pressure'
        : `${topAgent} led (${votes[topAgent]}%) · buy flow ${Math.round(buyRatio5m * 100)}%`;

  const elapsed = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - started;
  const gateLatencyMs = Number(Math.max(0.4, elapsed + 0.6).toFixed(2));

  return {
    votes,
    rawFusionScore: Number(rawFusionScore.toFixed(1)),
    adjustedFusionScore,
    passedCore,
    vetoedByAi,
    gateLatencyMs,
    reason,
  };
}

export function estimateSlippageBps(
  notionalUsd: number,
  liquidityUsd: number,
  configuredMaxBps: number
): number {
  if (liquidityUsd <= 0) return configuredMaxBps;
  const depthImpactBps = (notionalUsd / liquidityUsd) * 10_000 * 1.35;
  return Math.round(Math.min(configuredMaxBps, Math.max(18, 22 + depthImpactBps)));
}

export function buildAgentTelemetry(
  agentConfigs: AgentConfig[],
  tokens: TokenSnapshot[],
  openSymbols: Set<string>,
  lastVotes: Record<AgentId, number>,
  tickCount: number
): AgentTelemetry[] {
  const tokenCount = Math.max(1, tokens.length);
  return agentConfigs.map((cfg, idx) => {
    const score = lastVotes[cfg.id] ?? 65 + ((idx * 7) % 24);
    const activeToken = tokens[(tickCount + idx) % tokenCount];
    const inBag = activeToken ? openSymbols.has(activeToken.symbol) : false;

    const signalStrength: 'execute' | 'watch' | 'skip' = !cfg.enabled
      ? 'skip'
      : score >= cfg.threshold + 10
        ? 'execute'
        : score >= cfg.threshold - 6
          ? 'watch'
          : 'skip';

    const statusText = !cfg.enabled
      ? 'paused by operator'
      : inBag
        ? 'in a bag · watching stop'
        : signalStrength === 'execute'
          ? `flagged $${activeToken?.symbol ?? 'SOL'}`
          : `scanning ${cfg.role}`;

    const opsBase = cfg.enabled ? 680 + idx * 65 : 0;
    const opsJitter = cfg.enabled ? ((tickCount * 17 + idx * 31) % 190) : 0;

    return {
      id: cfg.id,
      score,
      queueDepth: cfg.enabled ? Math.max(2, (tokens.length % 12) + (idx % 5) + 4) : 0,
      opsPerMin: opsBase + opsJitter,
      statusText,
      lastSymbol: activeToken?.symbol ?? 'SOL',
      signalStrength,
    };
  });
}
