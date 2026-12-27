import { NextRequest } from "next/server";
import { formatApiError, runCommandModel, scoreTokenWithAi } from "../../../src/server/ai";
import { VALID_AGENTS } from "../../../src/server/constants";
import {
  closePosition,
  getEngineStatus,
  getRiskLimits,
  loadSessionState,
  loadTape,
  manualBuy,
  persistAiScore,
  pulseEngine,
  recentLogs,
  resetSession,
  setEmergencyStop,
  setRunning,
  setTradingMode,
  updateAgent,
  updateCore,
  updateRiskLimits,
} from "../../../src/server/engine";
import { clamp, getJupiterQuote, MINT_REGEX, SOL_MINT } from "../../../src/server/market";
import {
  clearOwnerSessionCookie,
  createOwnerSessionToken,
  deleteOwnerSessionToken,
  hasOwnerSessionToken,
  isSameOriginHeaders,
  ownerPasswordConfigured,
  ownerSessionCookie,
  passwordsMatch,
  readCookieFromHeader,
} from "../../../src/server/ownerAuth";
import { allowRequest } from "../../../src/server/rateLimit";
import type { AgentConfig, AgentId, CoreDecisionConfig, TokenSnapshot } from "../../../src/types";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function json(data: unknown, status = 200, headers?: HeadersInit) {
  return Response.json(data, {
    status,
    headers: { "cache-control": "no-store", ...headers },
  });
}

async function readBody(request: NextRequest): Promise<Record<string, unknown>> {
  try {
    const body = await request.json();
    return body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

async function requireOwner(request: NextRequest): Promise<Response | null> {
  if (!ownerPasswordConfigured()) {
    return json({ error: "Owner controls are locked until the owner password is set." }, 403);
  }
  if (
    !isSameOriginHeaders({
      site: request.headers.get("sec-fetch-site") ?? "",
      origin: request.headers.get("origin") ?? "",
    })
  ) {
    return json({ error: "forbidden" }, 403);
  }
  const token = readCookieFromHeader(request.headers.get("cookie"));
  if (!(await hasOwnerSessionToken(token))) {
    return json({ error: "Owner unlock required." }, 401);
  }
  return null;
}

async function handle(request: NextRequest, path: string[]): Promise<Response> {
  const route = `/${path.join("/")}`;
  const method = request.method.toUpperCase();

  if (method === "GET" && route === "/health") {
    try {
      await getEngineStatus();
      return json({ ok: true });
    } catch {
      return json({ ok: false }, 500);
    }
  }

  if (method === "GET" && route === "/owner/status") {
    const token = readCookieFromHeader(request.headers.get("cookie"));
    return json({
      controlsConfigured: ownerPasswordConfigured(),
      unlocked: await hasOwnerSessionToken(token),
    });
  }

  if (method === "POST" && route === "/owner/unlock") {
    if (
      !isSameOriginHeaders({
        site: request.headers.get("sec-fetch-site") ?? "",
        origin: request.headers.get("origin") ?? "",
      })
    ) {
      return json({ error: "forbidden" }, 403);
    }
    if (!ownerPasswordConfigured()) {
      return json({ error: "Owner controls are locked until the owner password is set." }, 403);
    }
    if (!allowRequest(`unlock:${request.headers.get("x-forwarded-for") ?? "local"}`, 8, 60_000)) {
      return json({ error: "Too many unlock attempts. Try again in a minute." }, 429);
    }
    const body = await readBody(request);
    if (!passwordsMatch(String(body.password ?? ""))) {
      return json({ error: "Owner password was not accepted." }, 401);
    }
    const token = await createOwnerSessionToken();
    return json({ ok: true, unlocked: true }, 200, { "set-cookie": ownerSessionCookie(token) });
  }

  if (method === "POST" && route === "/owner/lock") {
    const token = readCookieFromHeader(request.headers.get("cookie"));
    await deleteOwnerSessionToken(token);
    return json({ ok: true, unlocked: false }, 200, { "set-cookie": clearOwnerSessionCookie() });
  }

  if ((method === "GET" || method === "POST") && route === "/engine/cron") {
    const secret = process.env.CRON_SECRET?.trim() ?? "";
    const auth = request.headers.get("authorization") ?? "";
    if (!secret) {
      return json({ error: "CRON_SECRET is required before the engine can advance." }, 503);
    }
    if (auth !== `Bearer ${secret}`) {
      return json({ error: "unauthorized" }, 401);
    }
    await pulseEngine(12);
    const engine = await getEngineStatus();
    return json({ ok: true, lastTickId: engine.lastTickId, tradingMode: engine.tradingMode });
  }

  if (method === "GET" && route === "/engine/snapshot") {
    try {
      const [session, engine, tape, logs, riskLimits] = await Promise.all([
        loadSessionState(),
        getEngineStatus(),
        loadTape().catch((err: unknown) => ({
          tokens: [],
          source: "unavailable",
          fetchedAt: new Date().toISOString(),
          latencyMs: 0,
          stale: true,
          warning: err instanceof Error ? err.message : "Tape unavailable",
        })),
        recentLogs(40),
        getRiskLimits(),
      ]);
      const publicLogs = logs.map((entry) => ({
        logged_at: entry.logged_at,
        level: entry.level,
        source: entry.source,
        message: entry.message,
      }));
      return json({
        session,
        engine,
        tape,
        logs: publicLogs,
        riskLimits,
        viewer: { name: "Public viewer" },
      });
    } catch (err) {
      return json({ error: err instanceof Error ? err.message : "snapshot failed" }, 500);
    }
  }

  if (method === "GET" && route === "/market/tape") {
    if (!allowRequest(`tape:${request.headers.get("x-forwarded-for") ?? "local"}`, 30, 60_000)) {
      return json({ error: "Market tape rate limit reached. Try again in a minute." }, 429);
    }
    try {
      return json(await loadTape());
    } catch (err) {
      return json({ error: err instanceof Error ? err.message : "Failed to fetch Solana market data." }, 502);
    }
  }

  if (method === "GET" && route === "/market/quote") {
    if (!allowRequest(`quote:${request.headers.get("x-forwarded-for") ?? "local"}`, 20, 60_000)) {
      return json({ error: "Quote rate limit reached. Try again in a minute." }, 429);
    }
    const inputMint = String(request.nextUrl.searchParams.get("inputMint") ?? SOL_MINT);
    const outputMint = String(request.nextUrl.searchParams.get("outputMint") ?? "");
    const amountRaw = String(request.nextUrl.searchParams.get("amount") ?? "100000000");
    const slippageBpsRaw = Number(request.nextUrl.searchParams.get("slippageBps") ?? 150);
    if (!MINT_REGEX.test(inputMint) || !MINT_REGEX.test(outputMint)) {
      return json({ error: "Invalid Solana token mint address." }, 400);
    }
    try {
      const quote = await getJupiterQuote({ inputMint, outputMint, amountRaw, slippageBps: slippageBpsRaw });
      const { raw: _raw, ...safe } = quote;
      return json(safe);
    } catch (err) {
      return json({ error: err instanceof Error ? err.message : "Jupiter quote temporarily unavailable." }, 502);
    }
  }

  const ownerOnly = new Set([
    "/engine/pause",
    "/engine/resume",
    "/engine/emergency-stop",
    "/engine/emergency-clear",
    "/engine/mode",
    "/engine/risk",
    "/engine/agents",
    "/engine/core",
    "/engine/buy",
    "/engine/sell",
    "/engine/reset",
    "/core/score",
    "/core/command",
  ]);
  if (method === "POST" && ownerOnly.has(route)) {
    const denied = await requireOwner(request);
    if (denied) return denied;
  }

  const body = method === "POST" ? await readBody(request) : {};

  try {
    if (method === "POST" && route === "/engine/pause") {
      await setRunning(false);
      return json({ ok: true, engine: await getEngineStatus() });
    }
    if (method === "POST" && route === "/engine/resume") {
      await setRunning(true);
      return json({ ok: true, engine: await getEngineStatus() });
    }
    if (method === "POST" && route === "/engine/emergency-stop") {
      await setEmergencyStop(true, String(body.reason ?? "Operator emergency stop").slice(0, 180), Boolean(body.flatten));
      return json({ ok: true, engine: await getEngineStatus() });
    }
    if (method === "POST" && route === "/engine/emergency-clear") {
      await setEmergencyStop(false, "", false);
      return json({ ok: true, engine: await getEngineStatus() });
    }
    if (method === "POST" && route === "/engine/mode") {
      await setTradingMode(body.mode === "live" ? "live" : "paper", String(body.confirm ?? ""));
      return json({ ok: true, engine: await getEngineStatus() });
    }
    if (method === "POST" && route === "/engine/risk") {
      const patch: Record<string, number> = {};
      for (const key of [
        "maxTradeUsd",
        "maxDailyLossUsd",
        "maxDailyTrades",
        "maxOpenPositions",
        "minCashUsd",
        "maxPositionPct",
        "liveMaxTradeSol",
        "liveMaxDailySol",
      ]) {
        if (typeof body[key] === "number") patch[key] = body[key] as number;
      }
      return json({ ok: true, riskLimits: await updateRiskLimits(patch) });
    }
    if (method === "POST" && route === "/engine/agents") {
      const id = String(body.id ?? "") as AgentId;
      if (!VALID_AGENTS.includes(id)) return json({ error: "Unknown agent" }, 400);
      const patch: Partial<AgentConfig> = {};
      if (typeof body.enabled === "boolean") patch.enabled = body.enabled;
      if (typeof body.weight === "number") patch.weight = clamp(body.weight, 0, 2);
      if (typeof body.threshold === "number") patch.threshold = clamp(body.threshold, 10, 95);
      await updateAgent(id, patch);
      return json({ ok: true, session: await loadSessionState() });
    }
    if (method === "POST" && route === "/engine/core") {
      const patch: Partial<CoreDecisionConfig> = {};
      if (typeof body.fusionThreshold === "number") patch.fusionThreshold = Math.round(clamp(body.fusionThreshold, 35, 95));
      if (typeof body.tradeSizePct === "number") patch.tradeSizePct = Number(clamp(body.tradeSizePct, 2, 40).toFixed(1));
      if (typeof body.maxOpenPositions === "number") patch.maxOpenPositions = Math.round(clamp(body.maxOpenPositions, 1, 8));
      if (typeof body.stopLossPct === "number") patch.stopLossPct = Number(clamp(body.stopLossPct, 2, 50).toFixed(1));
      if (typeof body.trailingStopPct === "number") patch.trailingStopPct = Number(clamp(body.trailingStopPct, 2, 40).toFixed(1));
      if (typeof body.takeProfitPct === "number") patch.takeProfitPct = Number(clamp(body.takeProfitPct, 5, 500).toFixed(1));
      if (typeof body.slippageBps === "number") patch.slippageBps = Math.round(clamp(body.slippageBps, 25, 1000));
      if (typeof body.minLiquidityUsd === "number") patch.minLiquidityUsd = Math.round(clamp(body.minLiquidityUsd, 1000, 1_000_000));
      if (typeof body.aiScoringEnabled === "boolean") patch.aiScoringEnabled = body.aiScoringEnabled;
      if (typeof body.aiVetoEnabled === "boolean") patch.aiVetoEnabled = body.aiVetoEnabled;
      await updateCore(patch);
      return json({ ok: true, session: await loadSessionState() });
    }
    if (method === "POST" && route === "/engine/buy") {
      await manualBuy(String(body.mint ?? ""));
      return json({ ok: true, session: await loadSessionState() });
    }
    if (method === "POST" && route === "/engine/sell") {
      await closePosition(String(body.positionId ?? ""), String(body.reason ?? "Manual sell"));
      return json({ ok: true, session: await loadSessionState() });
    }
    if (method === "POST" && route === "/engine/reset") {
      await resetSession(Number(body.startingCapitalUsd ?? 500));
      return json({ ok: true, session: await loadSessionState() });
    }
    if (method === "POST" && route === "/core/score") {
      if (!allowRequest("score:owner", 12, 60_000)) {
        return json({ error: "AI scoring rate limit reached. Try again in a minute." }, 429);
      }
      const token = body.token as TokenSnapshot | undefined;
      if (!token || typeof token.symbol !== "string") return json({ error: "Token snapshot is required." }, 400);
      const scored = await scoreTokenWithAi({
        token,
        agentVotes: body.agentVotes && typeof body.agentVotes === "object" ? (body.agentVotes as Record<string, number>) : {},
        marketContext:
          body.marketContext && typeof body.marketContext === "object"
            ? (body.marketContext as Record<string, unknown>)
            : {},
      });
      await persistAiScore(scored);
      return json(scored);
    }
    if (method === "POST" && route === "/core/command") {
      if (!allowRequest("command:owner", 20, 60_000)) {
        return json({ error: "Command rate limit reached. Try again in a minute." }, 429);
      }
      const message = String(body.message ?? "").trim().slice(0, 500);
      if (!message) return json({ error: "Command message is required." }, 400);
      const parsed = await runCommandModel(message, body.state ?? {});
      if (parsed.pauseToggle === "pause") await setRunning(false);
      if (parsed.pauseToggle === "resume") await setRunning(true);
      return json({
        reply: String(parsed.reply ?? "").slice(0, 600),
        pauseToggle: ["none", "pause", "resume"].includes(String(parsed.pauseToggle)) ? parsed.pauseToggle : "none",
        configPatch: parsed.configPatch,
        agentPatches: parsed.agentPatches,
        latencyMs: Number(parsed.latencyMs ?? 0),
      });
    }
  } catch (err) {
    const formatted = formatApiError(err);
    return json({ error: formatted.message }, formatted.status);
  }

  return json({ error: "Not found" }, 404);
}

export async function GET(request: NextRequest, context: { params: Promise<{ path: string[] }> }) {
  const { path } = await context.params;
  return handle(request, path);
}

export async function POST(request: NextRequest, context: { params: Promise<{ path: string[] }> }) {
  const { path } = await context.params;
  return handle(request, path);
}
