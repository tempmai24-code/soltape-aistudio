import { randomUUID } from "node:crypto";
import {
  DEFAULT_AGENT_CONFIGS,
  DEFAULT_CORE_CONFIG,
  evaluateToken,
} from "../engine/agents";
import type {
  AgentConfig,
  AgentId,
  AiRiskScore,
  CoreDecisionConfig,
  EquityPoint,
  PaperTrade,
  Position,
  SessionState,
  TokenSnapshot,
} from "../types";
import { scoreTokenWithAi } from "./ai";
import { advisoryUnlock, sql, tryAdvisoryLock, withTransaction } from "./db";
import {
  fetchSolPriceUsd,
  liveBuyFill,
  liveSellFill,
  liveWalletConfigured,
  paperBuyFill,
  paperSellFill,
} from "./execution";
import { journalEvent, logEvent } from "./logger";
import { getMarketTape, type TapeSnapshot } from "./market";
import { redisPing } from "./redis";

const ENGINE_LOCK = 88442211;
const TICK_MS = 3200;
const WORKER_ID = `worker-${process.pid}-${randomUUID().slice(0, 8)}`;

export interface RiskLimits {
  maxTradeUsd: number;
  maxDailyLossUsd: number;
  maxDailyTrades: number;
  maxOpenPositions: number;
  minCashUsd: number;
  maxPositionPct: number;
  liveMaxTradeSol: number;
  liveMaxDailySol: number;
}

export interface EngineStatus {
  running: boolean;
  tradingMode: "paper" | "live";
  emergencyStop: boolean;
  emergencyReason: string | null;
  workerId: string | null;
  heartbeatAt: string | null;
  lastTickAt: string | null;
  lastTickId: number;
  workerAlive: boolean;
  redisOk: boolean;
  liveWalletConfigured: boolean;
  lastCandidateSymbol: string;
  lastCoreScore: number;
  lastCoreAction: "EXECUTE" | "WATCH" | "VETO";
  lastVotes: Record<AgentId, number>;
}

interface RuntimeRow {
  running: boolean;
  trading_mode: "paper" | "live";
  emergency_stop: boolean;
  emergency_reason: string | null;
  worker_id: string | null;
  heartbeat_at: Date | string | null;
  last_tick_at: Date | string | null;
  last_tick_id: string | number;
  last_candidate_symbol: string | null;
  last_core_score: string | number | null;
  last_core_action: string | null;
  last_votes: Record<AgentId, number> | string;
}

let tickTimer: NodeJS.Timeout | null = null;
let ticking = false;
let aiInFlight = false;
let aiBackoffUntil = 0;
let ownsLock = false;

function num(value: unknown, fallback = 0): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function ts(value: Date | string | null | undefined): number {
  if (!value) return Date.now();
  return new Date(value).getTime();
}

function parseJson<T>(value: T | string, fallback: T): T {
  if (value == null) return fallback;
  if (typeof value === "string") {
    try {
      return JSON.parse(value) as T;
    } catch {
      return fallback;
    }
  }
  return value;
}

async function getRuntime(): Promise<RuntimeRow> {
  const rows = await sql<RuntimeRow>("select * from engine_runtime where id = 1");
  if (!rows[0]) {
    await sql("insert into engine_runtime (id) values (1) on conflict (id) do nothing");
    const again = await sql<RuntimeRow>("select * from engine_runtime where id = 1");
    return again[0];
  }
  return rows[0];
}

export async function getRiskLimits(): Promise<RiskLimits> {
  const rows = await sql<Record<string, unknown>>("select * from risk_limits where id = 1");
  const row = rows[0] ?? {};
  return {
    maxTradeUsd: num(row.max_trade_usd, 90),
    maxDailyLossUsd: num(row.max_daily_loss_usd, 80),
    maxDailyTrades: num(row.max_daily_trades, 48),
    maxOpenPositions: num(row.max_open_positions, 4),
    minCashUsd: num(row.min_cash_usd, 25),
    maxPositionPct: num(row.max_position_pct, 25),
    liveMaxTradeSol: num(row.live_max_trade_sol, 0.05),
    liveMaxDailySol: num(row.live_max_daily_sol, 0.25),
  };
}

async function currentOwnerSub(): Promise<string | null> {
  const rows = await sql<{ owner_sub: string | null }>(
    "select owner_sub from engine_runtime where id = 1",
  );
  return rows[0]?.owner_sub ?? null;
}

async function ensureSession(): Promise<string> {
  const ownerSub = await currentOwnerSub();
  const existing = await sql<{ id: string }>(
    `select id from trading_sessions
     where is_active = true
       and (owner_sub is not distinct from $1 or owner_sub is null)
     order by created_at desc
     limit 1`,
    [ownerSub],
  );
  if (existing[0]) {
    if (ownerSub) {
      await sql(
        "update trading_sessions set owner_sub = $2 where id = $1 and owner_sub is null",
        [existing[0].id, ownerSub],
      );
    }
    return existing[0].id;
  }

  const id = randomUUID();
  await withTransaction(async (query) => {
    await query(
      `insert into trading_sessions (id, starting_capital_usd, cash_usd, started_at, is_active, owner_sub)
       values ($1, 500, 500, now(), true, $2)`,
      [id, ownerSub],
    );
    for (const cfg of DEFAULT_AGENT_CONFIGS) {
      await query(
        `insert into agent_configs
          (session_id, agent_id, label, role, description, color, enabled, weight, threshold)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [id, cfg.id, cfg.label, cfg.role, cfg.description, cfg.color, cfg.enabled, cfg.weight, cfg.threshold],
      );
    }
    await query(
      `insert into core_config (
         session_id, fusion_threshold, trade_size_pct, max_open_positions, stop_loss_pct,
         trailing_stop_pct, take_profit_pct, slippage_bps, jito_tip_sol, min_liquidity_usd,
         ai_scoring_enabled, ai_veto_enabled
       ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [
        id,
        DEFAULT_CORE_CONFIG.fusionThreshold,
        DEFAULT_CORE_CONFIG.tradeSizePct,
        DEFAULT_CORE_CONFIG.maxOpenPositions,
        DEFAULT_CORE_CONFIG.stopLossPct,
        DEFAULT_CORE_CONFIG.trailingStopPct,
        DEFAULT_CORE_CONFIG.takeProfitPct,
        DEFAULT_CORE_CONFIG.slippageBps,
        DEFAULT_CORE_CONFIG.jitoTipSol,
        DEFAULT_CORE_CONFIG.minLiquidityUsd,
        DEFAULT_CORE_CONFIG.aiScoringEnabled,
        DEFAULT_CORE_CONFIG.aiVetoEnabled,
      ],
    );
    await query(
      `insert into equity_points (session_id, value_usd, put_in_usd) values ($1, 500, 500), ($1, 500, 500)`,
      [id],
    );
  });
  await logEvent("info", "engine", "Created paper trading session", { sessionId: id });
  return id;
}

async function loadAgents(sessionId: string): Promise<AgentConfig[]> {
  const rows = await sql<Record<string, unknown>>(
    "select * from agent_configs where session_id = $1",
    [sessionId],
  );
  return DEFAULT_AGENT_CONFIGS.map((def) => {
    const row = rows.find((r) => r.agent_id === def.id);
    if (!row) return { ...def };
    return {
      ...def,
      enabled: Boolean(row.enabled),
      weight: num(row.weight, def.weight),
      threshold: num(row.threshold, def.threshold),
    };
  });
}

async function loadCore(sessionId: string): Promise<CoreDecisionConfig> {
  const rows = await sql<Record<string, unknown>>("select * from core_config where session_id = $1", [
    sessionId,
  ]);
  const row = rows[0];
  if (!row) return { ...DEFAULT_CORE_CONFIG };
  return {
    fusionThreshold: num(row.fusion_threshold, DEFAULT_CORE_CONFIG.fusionThreshold),
    tradeSizePct: num(row.trade_size_pct, DEFAULT_CORE_CONFIG.tradeSizePct),
    maxOpenPositions: num(row.max_open_positions, DEFAULT_CORE_CONFIG.maxOpenPositions),
    stopLossPct: num(row.stop_loss_pct, DEFAULT_CORE_CONFIG.stopLossPct),
    trailingStopPct: num(row.trailing_stop_pct, DEFAULT_CORE_CONFIG.trailingStopPct),
    takeProfitPct: num(row.take_profit_pct, DEFAULT_CORE_CONFIG.takeProfitPct),
    slippageBps: num(row.slippage_bps, DEFAULT_CORE_CONFIG.slippageBps),
    jitoTipSol: num(row.jito_tip_sol, DEFAULT_CORE_CONFIG.jitoTipSol),
    minLiquidityUsd: num(row.min_liquidity_usd, DEFAULT_CORE_CONFIG.minLiquidityUsd),
    aiScoringEnabled: Boolean(row.ai_scoring_enabled),
    aiVetoEnabled: Boolean(row.ai_veto_enabled),
  };
}

async function loadAiScores(sessionId: string): Promise<Record<string, AiRiskScore>> {
  const rows = await sql<Record<string, unknown>>("select * from ai_scores where session_id = $1", [
    sessionId,
  ]);
  const out: Record<string, AiRiskScore> = {};
  for (const row of rows) {
    const mint = String(row.mint);
    out[mint] = {
      address: mint,
      symbol: String(row.symbol),
      riskModifier: num(row.risk_modifier, 1),
      conviction: num(row.conviction, 50),
      verdict: String(row.verdict) as AiRiskScore["verdict"],
      reasoning: String(row.reasoning ?? ""),
      keyRisk: String(row.key_risk ?? ""),
      latencyMs: num(row.latency_ms, 0),
      scoredAt: new Date(String(row.scored_at)).toISOString(),
    };
  }
  return out;
}

function mapPosition(row: Record<string, unknown>): Position {
  return {
    id: String(row.id),
    token: parseJson<TokenSnapshot>(row.token as TokenSnapshot | string, {
      address: String(row.mint),
      pairAddress: "",
      symbol: String(row.symbol),
      name: String(row.symbol),
      dexId: "",
      venueLabel: String(row.venue),
      priceUsd: num(row.current_price),
      priceChange5m: 0,
      priceChange1h: 0,
      priceChange24h: 0,
      volume5m: 0,
      volume1h: 0,
      volume24h: 0,
      liquidityUsd: 0,
      fdv: 0,
      marketCap: 0,
      buys5m: 0,
      sells5m: 0,
      buys1h: 0,
      sells1h: 0,
      pairCreatedAt: Date.now(),
      boostAmount: 0,
      hasProfile: false,
      description: "",
      url: "",
    }),
    entryPrice: num(row.entry_price),
    currentPrice: num(row.current_price),
    peakPrice: num(row.peak_price),
    qty: num(row.qty),
    costUsd: num(row.cost_usd),
    feesUsd: num(row.fees_usd),
    openedAt: ts(row.opened_at as string),
    venue: String(row.venue),
    agentVotes: parseJson(row.agent_votes as Record<AgentId, number> | string, {} as Record<AgentId, number>),
    fusionScore: num(row.fusion_score),
    aiScore: row.ai_score ? parseJson(row.ai_score as AiRiskScore | string, undefined as unknown as AiRiskScore) : undefined,
    reason: String(row.reason ?? ""),
  };
}

function mapTrade(row: Record<string, unknown>): PaperTrade {
  return {
    id: String(row.id),
    side: String(row.side) as "BUY" | "SELL",
    symbol: String(row.symbol),
    name: String(row.name),
    address: String(row.mint),
    pairUrl: String(row.pair_url ?? ""),
    venue: String(row.venue),
    timestamp: ts(row.executed_at as string),
    priceUsd: num(row.price_usd),
    qty: num(row.qty),
    notionalUsd: num(row.notional_usd),
    pnlUsd: row.pnl_usd == null ? null : num(row.pnl_usd),
    pnlPct: row.pnl_pct == null ? null : num(row.pnl_pct),
    feesUsd: num(row.fees_usd),
    slippageBps: num(row.slippage_bps),
    jitoTipSol: num(row.jito_tip_sol),
    gateLatencyMs: num(row.gate_latency_ms),
    fusionScore: num(row.fusion_score),
    agentVotes: parseJson(row.agent_votes as Record<AgentId, number> | string, {} as Record<AgentId, number>),
    aiScore: row.ai_score ? parseJson(row.ai_score as AiRiskScore | string, undefined as unknown as AiRiskScore) : undefined,
    summary: String(row.summary ?? ""),
    exitReason: row.exit_reason ? String(row.exit_reason) : undefined,
  };
}

export async function loadSessionState(): Promise<SessionState> {
  const sessionId = await ensureSession();
  const sessions = await sql<Record<string, unknown>>("select * from trading_sessions where id = $1", [
    sessionId,
  ]);
  const session = sessions[0];
  const positions = await sql<Record<string, unknown>>(
    "select * from positions where session_id = $1 and closed_at is null order by opened_at desc",
    [sessionId],
  );
  const trades = await sql<Record<string, unknown>>(
    "select * from trades where session_id = $1 order by executed_at desc limit 200",
    [sessionId],
  );
  const equity = await sql<Record<string, unknown>>(
    "select * from equity_points where session_id = $1 order by recorded_at asc",
    [sessionId],
  );
  const equityHistory: EquityPoint[] = equity.slice(-180).map((row) => ({
    timestamp: ts(row.recorded_at as string),
    valueUsd: num(row.value_usd),
    putInUsd: num(row.put_in_usd),
  }));

  return {
    startingCapitalUsd: num(session.starting_capital_usd, 500),
    cashUsd: num(session.cash_usd, 500),
    startedAt: ts(session.started_at as string),
    totalSignals: num(session.total_signals, 0),
    wins: num(session.wins, 0),
    losses: num(session.losses, 0),
    positions: positions.map(mapPosition),
    trades: trades.map(mapTrade),
    equityHistory:
      equityHistory.length > 0
        ? equityHistory
        : [{ timestamp: Date.now(), valueUsd: 500, putInUsd: 500 }],
    agentConfigs: await loadAgents(sessionId),
    coreConfig: await loadCore(sessionId),
    aiScoresByMint: await loadAiScores(sessionId),
  };
}

export async function getEngineStatus(): Promise<EngineStatus> {
  const runtime = await getRuntime();
  const heartbeatAt = runtime.heartbeat_at ? new Date(runtime.heartbeat_at).toISOString() : null;
  const workerAlive = Boolean(
    runtime.heartbeat_at && Date.now() - new Date(runtime.heartbeat_at).getTime() < 120_000,
  );
  return {
    running: Boolean(runtime.running) && !runtime.emergency_stop,
    tradingMode: runtime.trading_mode === "live" ? "live" : "paper",
    emergencyStop: Boolean(runtime.emergency_stop),
    emergencyReason: runtime.emergency_reason,
    workerId: runtime.worker_id,
    heartbeatAt,
    lastTickAt: runtime.last_tick_at ? new Date(runtime.last_tick_at).toISOString() : null,
    lastTickId: num(runtime.last_tick_id, 0),
    workerAlive,
    redisOk: await redisPing(),
    liveWalletConfigured: liveWalletConfigured(),
    lastCandidateSymbol: runtime.last_candidate_symbol ?? "SOL",
    lastCoreScore: num(runtime.last_core_score, 0),
    lastCoreAction: (["EXECUTE", "WATCH", "VETO"].includes(String(runtime.last_core_action))
      ? runtime.last_core_action
      : "WATCH") as EngineStatus["lastCoreAction"],
    lastVotes: parseJson(runtime.last_votes, {
      FEED: 0,
      RANK: 0,
      SURGE: 0,
      ALPHA: 0,
      COPY: 0,
      HOLD: 0,
      WHALE: 0,
      DEV: 0,
    }),
  };
}

async function persistTape(tape: TapeSnapshot): Promise<void> {
  await sql(
    `update market_tape
     set tokens = $1::jsonb, source = $2, fetched_at = $3, latency_ms = $4, stale = $5, warning = $6
     where id = 1`,
    [JSON.stringify(tape.tokens), tape.source, tape.fetchedAt, tape.latencyMs, tape.stale, tape.warning ?? null],
  );
}

export async function loadTape(): Promise<TapeSnapshot> {
  try {
    const tape = await getMarketTape();
    await persistTape(tape);
    return tape;
  } catch (error) {
    const rows = await sql<Record<string, unknown>>("select * from market_tape where id = 1");
    const row = rows[0];
    const tokens = parseJson<TokenSnapshot[]>(row?.tokens as TokenSnapshot[] | string, []);
    if (tokens.length > 0) {
      return {
        tokens,
        source: String(row.source ?? "cached"),
        fetchedAt: row.fetched_at ? new Date(String(row.fetched_at)).toISOString() : new Date().toISOString(),
        latencyMs: num(row.latency_ms, 0),
        stale: true,
        warning: error instanceof Error ? error.message : "Tape unavailable",
      };
    }
    throw error;
  }
}

async function recoverPendingIntents(sessionId: string): Promise<void> {
  const stale = await sql<{ id: string; status: string; idempotency_key: string }>(
    `select id, status, idempotency_key from trade_intents
     where session_id = $1 and status in ('pending', 'submitted')
       and updated_at < now() - interval '2 minutes'`,
    [sessionId],
  );
  for (const intent of stale) {
    const filled = await sql("select id from trades where intent_id = $1", [intent.id]);
    if (filled[0]) {
      await sql("update trade_intents set status = 'filled', updated_at = now() where id = $1", [intent.id]);
    } else {
      await sql(
        "update trade_intents set status = 'failed', error = $2, updated_at = now() where id = $1",
        [intent.id, "Recovered after restart without a fill"],
      );
      await logEvent("warn", "engine", "Marked stale trade intent failed after restart", {
        intentId: intent.id,
        key: intent.idempotency_key,
      });
    }
  }
}

async function dailyStats(sessionId: string): Promise<{ trades: number; pnl: number; liveUsd: number }> {
  const rows = await sql<{ trades: string; pnl: string; live_usd: string }>(
    `select count(*)::text as trades,
            coalesce(sum(case when side = 'SELL' then pnl_usd else 0 end), 0)::text as pnl,
            coalesce(sum(case when mode = 'live' and side = 'BUY' then notional_usd else 0 end), 0)::text as live_usd
     from trades
     where session_id = $1 and executed_at >= date_trunc('day', now())`,
    [sessionId],
  );
  return {
    trades: num(rows[0]?.trades, 0),
    pnl: num(rows[0]?.pnl, 0),
    liveUsd: num(rows[0]?.live_usd, 0),
  };
}

async function setCooldown(sessionId: string, mint: string, ms: number): Promise<void> {
  await sql(
    `insert into cooldowns (session_id, mint, until_at)
     values ($1, $2, now() + ($3 || ' milliseconds')::interval)
     on conflict (session_id, mint) do update set until_at = excluded.until_at`,
    [sessionId, mint, String(ms)],
  );
}

async function onCooldown(sessionId: string, mint: string): Promise<boolean> {
  const rows = await sql<{ until_at: string }>(
    "select until_at from cooldowns where session_id = $1 and mint = $2 and until_at > now()",
    [sessionId, mint],
  );
  return Boolean(rows[0]);
}

async function insertTrade(params: {
  sessionId: string;
  intentId: string;
  trade: PaperTrade;
  mode: "paper" | "live";
  txSignature: string | null;
}): Promise<void> {
  const t = params.trade;
  await sql(
    `insert into trades (
       id, session_id, intent_id, side, symbol, name, mint, pair_url, venue, executed_at,
       price_usd, qty, notional_usd, pnl_usd, pnl_pct, fees_usd, slippage_bps, jito_tip_sol,
       gate_latency_ms, fusion_score, agent_votes, ai_score, summary, exit_reason, mode, tx_signature
     ) values (
       $1,$2,$3,$4,$5,$6,$7,$8,$9,to_timestamp($10 / 1000.0),
       $11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb,$22::jsonb,$23,$24,$25,$26
     )
     on conflict (id) do nothing`,
    [
      t.id,
      params.sessionId,
      params.intentId,
      t.side,
      t.symbol,
      t.name,
      t.address,
      t.pairUrl,
      t.venue,
      t.timestamp,
      t.priceUsd,
      t.qty,
      t.notionalUsd,
      t.pnlUsd,
      t.pnlPct,
      t.feesUsd,
      t.slippageBps,
      t.jitoTipSol,
      t.gateLatencyMs,
      t.fusionScore,
      JSON.stringify(t.agentVotes),
      t.aiScore ? JSON.stringify(t.aiScore) : null,
      t.summary,
      t.exitReason ?? null,
      params.mode,
      params.txSignature,
    ],
  );
}

async function executeBuy(params: {
  sessionId: string;
  token: TokenSnapshot;
  reason: string;
  manual?: boolean;
  evalVotes: Record<AgentId, number>;
  fusionScore: number;
  gateLatencyMs: number;
}): Promise<boolean> {
  const runtime = await getRuntime();
  if (runtime.emergency_stop) return false;
  const session = await loadSessionState();
  const limits = await getRiskLimits();
  const stats = await dailyStats(params.sessionId);
  const mode = runtime.trading_mode === "live" ? "live" : "paper";

  if (session.positions.some((p) => p.token.address === params.token.address)) return false;
  if (await onCooldown(params.sessionId, params.token.address)) return false;
  if (session.positions.length >= Math.min(session.coreConfig.maxOpenPositions, limits.maxOpenPositions)) {
    return false;
  }
  if (stats.trades >= limits.maxDailyTrades) {
    await logEvent("warn", "risk", "Daily trade cap reached", stats);
    return false;
  }
  if (stats.pnl <= -Math.abs(limits.maxDailyLossUsd)) {
    await logEvent("warn", "risk", "Daily loss limit reached", stats);
    return false;
  }

  const maxByPct = session.cashUsd * (limits.maxPositionPct / 100);
  const sized = session.cashUsd * (session.coreConfig.tradeSizePct / 100);
  const notional = Math.min(session.cashUsd * 0.9, sized, limits.maxTradeUsd, maxByPct);
  if (notional < 15 || session.cashUsd < notional || session.cashUsd - notional < 0) return false;
  if (session.cashUsd < limits.minCashUsd) return false;

  if (mode === "live") {
    if (!liveWalletConfigured()) {
      await logEvent("error", "live", "Live buy blocked: wallet or RPC is not configured");
      return false;
    }
    const solPrice = await fetchSolPriceUsd();
    const tradeSol = notional / Math.max(solPrice, 1);
    if (tradeSol > limits.liveMaxTradeSol) {
      await logEvent("warn", "risk", "Live trade exceeds SOL cap", { notional, solPrice });
      return false;
    }
    const spentSol = stats.liveUsd / Math.max(solPrice, 1);
    if (spentSol + tradeSol > limits.liveMaxDailySol) {
      await logEvent("warn", "risk", "Live daily SOL cap reached", {
        spentSol,
        tradeSol,
        liveMaxDailySol: limits.liveMaxDailySol,
      });
      return false;
    }
  }

  const bucket = Math.floor(Date.now() / 60_000);
  const idempotencyKey = `${mode}:BUY:${params.sessionId}:${params.token.address}:${params.manual ? "manual" : "auto"}:${bucket}`;
  const intentId = randomUUID();

  try {
    await sql(
      `insert into trade_intents
        (id, idempotency_key, session_id, mint, symbol, side, mode, status, notional_usd)
       values ($1,$2,$3,$4,$5,'BUY',$6,'pending',$7)`,
      [intentId, idempotencyKey, params.sessionId, params.token.address, params.token.symbol, mode, notional],
    );
  } catch {
    await logEvent("info", "engine", "Skipped duplicate buy intent", { idempotencyKey });
    return false;
  }

  try {
    const fill =
      mode === "live"
        ? await liveBuyFill(params.token, notional, session.coreConfig, await fetchSolPriceUsd())
        : paperBuyFill(params.token, notional, session.coreConfig);

    const positionId = `pos-${Date.now()}-${randomUUID().slice(0, 6)}`;
    const trade: PaperTrade = {
      id: `tr-${Date.now()}-${randomUUID().slice(0, 6)}`,
      side: "BUY",
      symbol: params.token.symbol,
      name: params.token.name,
      address: params.token.address,
      pairUrl: params.token.url,
      venue: params.token.venueLabel,
      timestamp: Date.now(),
      priceUsd: fill.priceUsd,
      qty: fill.qty,
      notionalUsd: notional,
      pnlUsd: null,
      pnlPct: null,
      feesUsd: fill.feesUsd,
      slippageBps: fill.slippageBps,
      jitoTipSol: session.coreConfig.jitoTipSol,
      gateLatencyMs: params.gateLatencyMs,
      fusionScore: params.fusionScore,
      agentVotes: params.evalVotes,
      aiScore: session.aiScoresByMint[params.token.address],
      summary: `${params.manual ? "manual · " : ""}$${notional.toFixed(2)} via ${params.token.venueLabel}`,
    };

    await withTransaction(async (query) => {
      await query(
        `insert into positions (
           id, session_id, mint, symbol, token, entry_price, current_price, peak_price, qty,
           cost_usd, fees_usd, opened_at, venue, agent_votes, fusion_score, ai_score, reason, mode, tx_signature
         ) values ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9,$10,$11,now(),$12,$13::jsonb,$14,$15::jsonb,$16,$17,$18)`,
        [
          positionId,
          params.sessionId,
          params.token.address,
          params.token.symbol,
          JSON.stringify(params.token),
          fill.priceUsd,
          params.token.priceUsd,
          Math.max(fill.priceUsd, params.token.priceUsd),
          fill.qty,
          notional,
          fill.feesUsd,
          params.token.venueLabel,
          JSON.stringify(params.evalVotes),
          params.fusionScore,
          trade.aiScore ? JSON.stringify(trade.aiScore) : null,
          params.reason,
          mode,
          fill.txSignature,
        ],
      );
      await query("update trading_sessions set cash_usd = cash_usd - $2 where id = $1", [
        params.sessionId,
        notional,
      ]);
      await query(
        `update trade_intents
         set status = 'filled', qty = $2, price_usd = $3, tx_signature = $4, updated_at = now()
         where id = $1`,
        [intentId, fill.qty, fill.priceUsd, fill.txSignature],
      );
    });

    await insertTrade({
      sessionId: params.sessionId,
      intentId,
      trade,
      mode,
      txSignature: fill.txSignature,
    });
    await setCooldown(params.sessionId, params.token.address, 60_000);
    await journalEvent(params.sessionId, "trade.buy", {
      tradeId: trade.id,
      symbol: trade.symbol,
      mint: trade.address,
      notionalUsd: notional,
      mode,
      txSignature: fill.txSignature,
    });
    await logEvent("info", "engine", `BUY ${trade.symbol} (${mode})`, {
      tradeId: trade.id,
      notional,
      mode,
    });
    return true;
  } catch (error) {
    await sql(
      "update trade_intents set status = 'failed', error = $2, updated_at = now() where id = $1",
      [intentId, error instanceof Error ? error.message : "buy failed"],
    );
    await logEvent("error", "engine", "Buy execution failed", {
      mint: params.token.address,
      error: error instanceof Error ? error.message : "unknown",
    });
    return false;
  }
}

async function executeSell(sessionId: string, positionId: string, reason: string): Promise<boolean> {
  const runtime = await getRuntime();
  const session = await loadSessionState();
  const pos = session.positions.find((p) => p.id === positionId);
  if (!pos) return false;
  const mode = runtime.trading_mode === "live" ? "live" : "paper";
  const idempotencyKey = `${mode}:SELL:${sessionId}:${pos.id}`;
  const intentId = randomUUID();

  try {
    await sql(
      `insert into trade_intents
        (id, idempotency_key, session_id, mint, symbol, side, mode, status, qty, price_usd)
       values ($1,$2,$3,$4,$5,'SELL',$6,'pending',$7,$8)`,
      [intentId, idempotencyKey, sessionId, pos.token.address, pos.token.symbol, mode, pos.qty, pos.currentPrice],
    );
  } catch {
    return false;
  }

  try {
    const fill =
      mode === "live"
        ? await liveSellFill(pos.token, pos.qty, session.coreConfig, await fetchSolPriceUsd())
        : paperSellFill(pos.token, pos.qty, pos.currentPrice, session.coreConfig);
    const pnlUsd = fill.notionalUsd - pos.costUsd;
    const pnlPct = pos.costUsd > 0 ? (pnlUsd / pos.costUsd) * 100 : 0;
    const trade: PaperTrade = {
      id: `tr-${Date.now()}-${randomUUID().slice(0, 6)}`,
      side: "SELL",
      symbol: pos.token.symbol,
      name: pos.token.name,
      address: pos.token.address,
      pairUrl: pos.token.url,
      venue: pos.venue,
      timestamp: Date.now(),
      priceUsd: fill.priceUsd,
      qty: pos.qty,
      notionalUsd: fill.notionalUsd,
      pnlUsd,
      pnlPct,
      feesUsd: fill.feesUsd,
      slippageBps: fill.slippageBps,
      jitoTipSol: session.coreConfig.jitoTipSol,
      gateLatencyMs: 0.7,
      fusionScore: pos.fusionScore,
      agentVotes: pos.agentVotes,
      aiScore: pos.aiScore,
      summary: `${pnlUsd >= 0 ? "+" : ""}$${pnlUsd.toFixed(2)} via ${pos.venue}`,
      exitReason: reason,
    };

    await withTransaction(async (query) => {
      await query("update positions set closed_at = now(), current_price = $2 where id = $1 and closed_at is null", [
        pos.id,
        fill.priceUsd,
      ]);
      await query(
        `update trading_sessions
         set cash_usd = cash_usd + $2,
             wins = wins + $3,
             losses = losses + $4
         where id = $1`,
        [sessionId, fill.notionalUsd, pnlUsd >= 0 ? 1 : 0, pnlUsd < 0 ? 1 : 0],
      );
      await query(
        `update trade_intents
         set status = 'filled', tx_signature = $2, updated_at = now()
         where id = $1`,
        [intentId, fill.txSignature],
      );
    });

    await insertTrade({ sessionId, intentId, trade, mode, txSignature: fill.txSignature });
    await setCooldown(sessionId, pos.token.address, 90_000);
    await journalEvent(sessionId, "trade.sell", {
      tradeId: trade.id,
      symbol: trade.symbol,
      pnlUsd,
      reason,
      mode,
      txSignature: fill.txSignature,
    });
    await logEvent("info", "engine", `SELL ${trade.symbol} (${mode})`, { reason, pnlUsd, mode });
    return true;
  } catch (error) {
    await sql(
      "update trade_intents set status = 'failed', error = $2, updated_at = now() where id = $1",
      [intentId, error instanceof Error ? error.message : "sell failed"],
    );
    await logEvent("error", "engine", "Sell execution failed", {
      positionId,
      error: error instanceof Error ? error.message : "unknown",
    });
    return false;
  }
}

async function markPositions(sessionId: string, tokens: TokenSnapshot[]): Promise<void> {
  const priceMap = new Map(tokens.map((t) => [t.address, t]));
  const rows = await sql<Record<string, unknown>>(
    "select id, mint, peak_price from positions where session_id = $1 and closed_at is null",
    [sessionId],
  );
  for (const row of rows) {
    const live = priceMap.get(String(row.mint));
    if (!live) continue;
    const peak = Math.max(num(row.peak_price), live.priceUsd);
    await sql(
      `update positions
       set current_price = $2, peak_price = $3, token = $4::jsonb
       where id = $1`,
      [row.id, live.priceUsd, peak, JSON.stringify(live)],
    );
  }
}

async function maybeScoreAi(session: SessionState, token: TokenSnapshot, votes: Record<AgentId, number>, rawFusion: number) {
  if (!session.coreConfig.aiScoringEnabled) return;
  if (session.aiScoresByMint[token.address]) return;
  if (aiInFlight || Date.now() < aiBackoffUntil) return;
  if (rawFusion < Math.max(52, session.coreConfig.fusionThreshold - 10)) return;
  if (!process.env.GEMINI_API_KEY) return;
  aiInFlight = true;
  try {
    const openValue = session.positions.reduce((s, p) => s + p.qty * p.currentPrice, 0);
    const scored = await scoreTokenWithAi({
      token,
      agentVotes: votes,
      marketContext: {
        openPositions: session.positions.length,
        equityUsd: Math.round(session.cashUsd + openValue),
        fusionThreshold: session.coreConfig.fusionThreshold,
      },
    });
    const sessionId = await ensureSession();
    await sql(
      `insert into ai_scores
        (session_id, mint, symbol, risk_modifier, conviction, verdict, reasoning, key_risk, latency_ms, scored_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,now())
       on conflict (session_id, mint) do update set
         risk_modifier = excluded.risk_modifier,
         conviction = excluded.conviction,
         verdict = excluded.verdict,
         reasoning = excluded.reasoning,
         key_risk = excluded.key_risk,
         latency_ms = excluded.latency_ms,
         scored_at = excluded.scored_at`,
      [
        sessionId,
        scored.address,
        scored.symbol,
        scored.riskModifier,
        scored.conviction,
        scored.verdict,
        scored.reasoning,
        scored.keyRisk,
        scored.latencyMs,
      ],
    );
  } catch {
    aiBackoffUntil = Date.now() + 90_000;
  } finally {
    aiInFlight = false;
  }
}

export async function runTick(): Promise<void> {
  if (ticking) return;
  ticking = true;
  try {
    const sessionId = await ensureSession();
    await recoverPendingIntents(sessionId);
    const runtime = await getRuntime();
    await sql(
      `update engine_runtime
       set heartbeat_at = now(), worker_id = $1, updated_at = now()
       where id = 1`,
      [WORKER_ID],
    );

    if (!runtime.running || runtime.emergency_stop) return;

    const tape = await loadTape();
    await markPositions(sessionId, tape.tokens);
    const session = await loadSessionState();
    if (tape.tokens.length === 0) return;

    for (const pos of session.positions) {
      const changeFromEntryPct = ((pos.currentPrice - pos.entryPrice) / pos.entryPrice) * 100;
      const drawdownFromPeakPct = ((pos.peakPrice - pos.currentPrice) / pos.peakPrice) * 100;
      const ageMinutes = (Date.now() - pos.openedAt) / 60_000;
      if (changeFromEntryPct <= -session.coreConfig.stopLossPct) {
        await executeSell(sessionId, pos.id, `Stop-loss (${changeFromEntryPct.toFixed(1)}%)`);
        return;
      }
      if (changeFromEntryPct > 6 && drawdownFromPeakPct >= session.coreConfig.trailingStopPct) {
        await executeSell(sessionId, pos.id, `Trailing stop (-${drawdownFromPeakPct.toFixed(1)}% off peak)`);
        return;
      }
      if (changeFromEntryPct >= session.coreConfig.takeProfitPct) {
        await executeSell(sessionId, pos.id, `Take-profit (${changeFromEntryPct.toFixed(1)}%)`);
        return;
      }
      if (ageMinutes > 45 && Math.abs(changeFromEntryPct) < 2) {
        await executeSell(sessionId, pos.id, "Time stop (flat momentum)");
        return;
      }
    }

    const idx = Math.floor(Date.now() / TICK_MS) % tape.tokens.length;
    const candidate = tape.tokens[idx];
    const cachedAi = session.aiScoresByMint[candidate.address];
    const evalRes = evaluateToken(candidate, session.agentConfigs, session.coreConfig, cachedAi);
    const action = evalRes.vetoedByAi ? "VETO" : evalRes.passedCore ? "EXECUTE" : "WATCH";

    await sql("update trading_sessions set total_signals = total_signals + 1 where id = $1", [sessionId]);
    const openVal = session.positions.reduce((s, p) => s + p.qty * p.currentPrice, 0);
    const equity = session.cashUsd + openVal;
    const lastEq = session.equityHistory[session.equityHistory.length - 1];
    if (!lastEq || Date.now() - lastEq.timestamp >= 8_000) {
      await sql(
        "insert into equity_points (session_id, value_usd, put_in_usd) values ($1,$2,$3)",
        [sessionId, equity, session.startingCapitalUsd],
      );
    }

    await sql(
      `update engine_runtime
       set last_tick_at = now(),
           last_tick_id = last_tick_id + 1,
           last_candidate_symbol = $1,
           last_core_score = $2,
           last_core_action = $3,
           last_votes = $4::jsonb,
           heartbeat_at = now(),
           updated_at = now()
       where id = 1`,
      [candidate.symbol, evalRes.adjustedFusionScore, action, JSON.stringify(evalRes.votes)],
    );

    if (evalRes.passedCore) {
      await executeBuy({
        sessionId,
        token: candidate,
        reason: evalRes.reason,
        evalVotes: evalRes.votes,
        fusionScore: evalRes.adjustedFusionScore,
        gateLatencyMs: evalRes.gateLatencyMs,
      });
    }

    void maybeScoreAi(session, candidate, evalRes.votes, evalRes.rawFusionScore);
  } catch (error) {
    await logEvent("error", "engine", "Tick failed", {
      error: error instanceof Error ? error.message : "unknown",
    });
  } finally {
    ticking = false;
  }
}

export async function pulseEngine(maxTicks = 4): Promise<void> {
  const runtime = await getRuntime();
  if (runtime.emergency_stop) return;
  if (!runtime.running && num(runtime.last_tick_id, 0) === 0) {
    await sql("update engine_runtime set running = true, updated_at = now() where id = 1 and emergency_stop = false");
  }
  const latest = await getRuntime();
  if (!latest.running) return;
  const last = latest.last_tick_at ? new Date(latest.last_tick_at).getTime() : 0;
  const due = Math.min(maxTicks, Math.max(1, Math.floor((Date.now() - last) / TICK_MS) || 1));
  for (let i = 0; i < due; i += 1) {
    await runTick();
  }
}

export async function startWorker(): Promise<void> {
  await ensureSession();
  const locked = await tryAdvisoryLock(ENGINE_LOCK);
  ownsLock = locked;
  if (!locked) {
    await logEvent("warn", "engine", "Another worker holds the engine lock; this process will serve HTTP only");
    return;
  }
  const sessionId = await ensureSession();
  await recoverPendingIntents(sessionId);
  await sql(
    `update engine_runtime
     set worker_id = $1, heartbeat_at = now(), started_at = coalesce(started_at, now()), updated_at = now()
     where id = 1`,
    [WORKER_ID],
  );
  await logEvent("info", "engine", "Trading worker started", {
    workerId: WORKER_ID,
    mode: (await getRuntime()).trading_mode,
  });
  await runTick();
  tickTimer = setInterval(() => {
    void runTick();
  }, TICK_MS);
}

export async function stopWorker(): Promise<void> {
  if (tickTimer) clearInterval(tickTimer);
  tickTimer = null;
  if (ownsLock) {
    await advisoryUnlock(ENGINE_LOCK).catch(() => undefined);
    ownsLock = false;
  }
}

export async function setRunning(running: boolean): Promise<void> {
  const runtime = await getRuntime();
  if (runtime.emergency_stop && running) {
    throw new Error("Emergency stop is engaged. Clear it before resuming.");
  }
  await sql("update engine_runtime set running = $1, updated_at = now() where id = 1", [running]);
  await logEvent("info", "engine", running ? "Engine resumed" : "Engine paused");
}

export async function setEmergencyStop(enabled: boolean, reason: string, closePositions: boolean): Promise<void> {
  await sql(
    `update engine_runtime
     set emergency_stop = $1,
         emergency_reason = $2,
         running = case when $1 then false else running end,
         updated_at = now()
     where id = 1`,
    [enabled, enabled ? reason : null],
  );
  await logEvent(enabled ? "warn" : "info", "risk", enabled ? "Emergency stop engaged" : "Emergency stop cleared", {
    reason,
  });
  if (enabled && closePositions) {
    const sessionId = await ensureSession();
    const session = await loadSessionState();
    for (const pos of session.positions) {
      await executeSell(sessionId, pos.id, "Emergency stop flatten");
    }
  }
}

export async function setTradingMode(mode: "paper" | "live", confirm: string): Promise<void> {
  if (mode === "live") {
    if (confirm !== "ENABLE LIVE TRADING") {
      throw new Error("Live trading requires the confirmation phrase ENABLE LIVE TRADING.");
    }
    if (!liveWalletConfigured()) {
      throw new Error("Live trading needs SOLANA_SECRET_KEY and SOLANA_RPC_URL or ALCHEMY_API_KEY.");
    }
    const runtime = await getRuntime();
    if (runtime.emergency_stop) throw new Error("Clear the emergency stop before enabling live trading.");
  }
  await sql("update engine_runtime set trading_mode = $1, updated_at = now() where id = 1", [mode]);
  await journalEvent(await ensureSession(), "mode.change", { mode });
  await logEvent("warn", "engine", `Trading mode set to ${mode}`);
}

export async function updateAgent(id: AgentId, patch: Partial<AgentConfig>): Promise<void> {
  const sessionId = await ensureSession();
  const current = (await loadAgents(sessionId)).find((a) => a.id === id);
  if (!current) throw new Error("Unknown agent");
  await sql(
    `update agent_configs
     set enabled = $3, weight = $4, threshold = $5
     where session_id = $1 and agent_id = $2`,
    [
      sessionId,
      id,
      patch.enabled ?? current.enabled,
      patch.weight ?? current.weight,
      patch.threshold ?? current.threshold,
    ],
  );
}

export async function updateCore(patch: Partial<CoreDecisionConfig>): Promise<void> {
  const sessionId = await ensureSession();
  const cur = await loadCore(sessionId);
  const next = { ...cur, ...patch };
  await sql(
    `update core_config set
       fusion_threshold = $2, trade_size_pct = $3, max_open_positions = $4, stop_loss_pct = $5,
       trailing_stop_pct = $6, take_profit_pct = $7, slippage_bps = $8, jito_tip_sol = $9,
       min_liquidity_usd = $10, ai_scoring_enabled = $11, ai_veto_enabled = $12
     where session_id = $1`,
    [
      sessionId,
      next.fusionThreshold,
      next.tradeSizePct,
      next.maxOpenPositions,
      next.stopLossPct,
      next.trailingStopPct,
      next.takeProfitPct,
      next.slippageBps,
      next.jitoTipSol,
      next.minLiquidityUsd,
      next.aiScoringEnabled,
      next.aiVetoEnabled,
    ],
  );
}

export async function updateRiskLimits(patch: Partial<RiskLimits>): Promise<RiskLimits> {
  const cur = await getRiskLimits();
  const next = { ...cur, ...patch };
  await sql(
    `update risk_limits set
       max_trade_usd = $1, max_daily_loss_usd = $2, max_daily_trades = $3, max_open_positions = $4,
       min_cash_usd = $5, max_position_pct = $6, live_max_trade_sol = $7, live_max_daily_sol = $8,
       updated_at = now()
     where id = 1`,
    [
      next.maxTradeUsd,
      next.maxDailyLossUsd,
      next.maxDailyTrades,
      next.maxOpenPositions,
      next.minCashUsd,
      next.maxPositionPct,
      next.liveMaxTradeSol,
      next.liveMaxDailySol,
    ],
  );
  return next;
}

export async function manualBuy(mint: string): Promise<void> {
  const runtime = await getRuntime();
  if (runtime.emergency_stop) throw new Error("Emergency stop is engaged.");
  const tape = await loadTape();
  const token = tape.tokens.find((t) => t.address === mint);
  if (!token) throw new Error("Token is not on the current tape.");
  const session = await loadSessionState();
  const evalRes = evaluateToken(token, session.agentConfigs, session.coreConfig, session.aiScoresByMint[mint]);
  const ok = await executeBuy({
    sessionId: await ensureSession(),
    token,
    reason: `Manual entry · ${evalRes.reason}`,
    manual: true,
    evalVotes: evalRes.votes,
    fusionScore: evalRes.adjustedFusionScore,
    gateLatencyMs: evalRes.gateLatencyMs,
  });
  if (!ok) throw new Error("Manual buy was blocked by risk limits, cooldown, or cash.");
}

export async function closePosition(positionId: string, reason: string): Promise<void> {
  const ok = await executeSell(await ensureSession(), positionId, reason);
  if (!ok) throw new Error("Unable to close position.");
}

export async function resetSession(startingCapitalUsd: number): Promise<void> {
  const capital = Math.max(50, Math.min(1_000_000, startingCapitalUsd));
  const ownerSub = await currentOwnerSub();
  await sql("update trading_sessions set is_active = false where is_active = true");
  await sql("delete from cooldowns");
  const id = randomUUID();
  await withTransaction(async (query) => {
    await query(
      `insert into trading_sessions (id, starting_capital_usd, cash_usd, started_at, is_active, owner_sub)
       values ($1,$2,$2,now(),true,$3)`,
      [id, capital, ownerSub],
    );
    for (const cfg of DEFAULT_AGENT_CONFIGS) {
      await query(
        `insert into agent_configs
          (session_id, agent_id, label, role, description, color, enabled, weight, threshold)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [id, cfg.id, cfg.label, cfg.role, cfg.description, cfg.color, cfg.enabled, cfg.weight, cfg.threshold],
      );
    }
    await query(
      `insert into core_config (
         session_id, fusion_threshold, trade_size_pct, max_open_positions, stop_loss_pct,
         trailing_stop_pct, take_profit_pct, slippage_bps, jito_tip_sol, min_liquidity_usd,
         ai_scoring_enabled, ai_veto_enabled
       ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [
        id,
        DEFAULT_CORE_CONFIG.fusionThreshold,
        DEFAULT_CORE_CONFIG.tradeSizePct,
        DEFAULT_CORE_CONFIG.maxOpenPositions,
        DEFAULT_CORE_CONFIG.stopLossPct,
        DEFAULT_CORE_CONFIG.trailingStopPct,
        DEFAULT_CORE_CONFIG.takeProfitPct,
        DEFAULT_CORE_CONFIG.slippageBps,
        DEFAULT_CORE_CONFIG.jitoTipSol,
        DEFAULT_CORE_CONFIG.minLiquidityUsd,
        DEFAULT_CORE_CONFIG.aiScoringEnabled,
        DEFAULT_CORE_CONFIG.aiVetoEnabled,
      ],
    );
    await query(`insert into equity_points (session_id, value_usd, put_in_usd) values ($1,$2,$2)`, [id, capital]);
  });
  await logEvent("info", "engine", "Paper session reset", { capital, sessionId: id });
}

export async function persistAiScore(score: AiRiskScore): Promise<void> {
  const sessionId = await ensureSession();
  await sql(
    `insert into ai_scores
      (session_id, mint, symbol, risk_modifier, conviction, verdict, reasoning, key_risk, latency_ms, scored_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,now())
     on conflict (session_id, mint) do update set
       risk_modifier = excluded.risk_modifier,
       conviction = excluded.conviction,
       verdict = excluded.verdict,
       reasoning = excluded.reasoning,
       key_risk = excluded.key_risk,
       latency_ms = excluded.latency_ms,
       scored_at = excluded.scored_at`,
    [
      sessionId,
      score.address,
      score.symbol,
      score.riskModifier,
      score.conviction,
      score.verdict,
      score.reasoning,
      score.keyRisk,
      score.latencyMs,
    ],
  );
}

export async function recentLogs(limit = 80): Promise<Array<Record<string, unknown>>> {
  return sql(
    `select id, logged_at, level, source, message, context
     from application_logs order by logged_at desc limit $1`,
    [limit],
  );
}
