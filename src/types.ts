export type AgentId = 'FEED' | 'RANK' | 'SURGE' | 'ALPHA' | 'COPY' | 'HOLD' | 'WHALE' | 'DEV';

export type ViewTab = 'home' | 'trades' | 'agents' | 'wallet' | 'blueprint';

export type LayoutMode = 'desktop' | 'mobile';

export interface TokenSnapshot {
  address: string;
  pairAddress: string;
  symbol: string;
  name: string;
  dexId: string;
  venueLabel: string;
  priceUsd: number;
  priceChange5m: number;
  priceChange1h: number;
  priceChange24h: number;
  volume5m: number;
  volume1h: number;
  volume24h: number;
  liquidityUsd: number;
  fdv: number;
  marketCap: number;
  buys5m: number;
  sells5m: number;
  buys1h: number;
  sells1h: number;
  pairCreatedAt: number;
  boostAmount: number;
  hasProfile: boolean;
  description: string;
  url: string;
}

export interface JupiterQuoteResult {
  endpoint: string;
  inputMint: string;
  outputMint: string;
  inAmount: string;
  outAmount: string;
  priceImpactPct: number;
  slippageBps: number;
  routes: string[];
  quoteLatencyMs: number;
  fetchedAt: string;
  cached: boolean;
}

export interface AiRiskScore {
  address: string;
  symbol: string;
  riskModifier: number; // 0.35 - 1.30
  conviction: number; // 0 - 100
  verdict: 'BOOST' | 'NEUTRAL' | 'CAUTION' | 'VETO';
  reasoning: string;
  keyRisk: string;
  latencyMs: number;
  scoredAt: string;
}

export interface AgentConfig {
  id: AgentId;
  label: string;
  role: string;
  description: string;
  color: string;
  enabled: boolean;
  weight: number; // 0 - 2.0
  threshold: number; // 0 - 100
}

export interface AgentTelemetry {
  id: AgentId;
  score: number; // 0 - 100
  queueDepth: number;
  opsPerMin: number;
  statusText: string;
  lastSymbol: string;
  signalStrength: 'execute' | 'watch' | 'skip';
}

export interface CoreDecisionConfig {
  fusionThreshold: number; // 0 - 100
  tradeSizePct: number; // % of available cash
  maxOpenPositions: number;
  stopLossPct: number;
  trailingStopPct: number;
  takeProfitPct: number;
  slippageBps: number;
  jitoTipSol: number;
  minLiquidityUsd: number;
  aiScoringEnabled: boolean;
  aiVetoEnabled: boolean;
}

export interface Position {
  id: string;
  token: TokenSnapshot;
  entryPrice: number;
  currentPrice: number;
  peakPrice: number;
  qty: number;
  costUsd: number;
  feesUsd: number;
  openedAt: number;
  venue: string;
  agentVotes: Record<AgentId, number>;
  fusionScore: number;
  aiScore?: AiRiskScore;
  reason: string;
}

export interface PaperTrade {
  id: string;
  side: 'BUY' | 'SELL';
  symbol: string;
  name: string;
  address: string;
  pairUrl: string;
  venue: string;
  timestamp: number;
  priceUsd: number;
  qty: number;
  notionalUsd: number;
  pnlUsd: number | null;
  pnlPct: number | null;
  feesUsd: number;
  slippageBps: number;
  jitoTipSol: number;
  gateLatencyMs: number;
  fusionScore: number;
  agentVotes: Record<AgentId, number>;
  aiScore?: AiRiskScore;
  summary: string;
  exitReason?: string;
}

export interface EquityPoint {
  timestamp: number;
  valueUsd: number;
  putInUsd: number;
}

export interface CommandMessage {
  id: string;
  role: 'user' | 'assistant' | 'error';
  text: string;
  timestamp: number;
  changes?: string[];
  latencyMs?: number;
}

export interface SessionState {
  startingCapitalUsd: number;
  cashUsd: number;
  startedAt: number;
  totalSignals: number;
  wins: number;
  losses: number;
  positions: Position[];
  trades: PaperTrade[];
  equityHistory: EquityPoint[];
  agentConfigs: AgentConfig[];
  coreConfig: CoreDecisionConfig;
  aiScoresByMint: Record<string, AiRiskScore>;
}
