import "dotenv/config";
import express, { Request, Response } from "express";
import path from "path";
import { fileURLToPath } from "url";
import { createServer as createViteServer } from "vite";
import { VALID_AGENTS } from "./src/server/constants.ts";
import { formatApiError, runCommandModel, scoreTokenWithAi } from "./src/server/ai.ts";
import { allowRequest } from "./src/server/rateLimit.ts";
import {
  clearOwnerSession,
  createOwnerSession,
  hasOwnerSession,
  isSameOriginWrite,
  ownerPasswordConfigured,
  passwordsMatch,
  requireOwnerControl,
} from "./src/server/ownerAuth.ts";
import {
  closePosition,
  getEngineStatus,
  getRiskLimits,
  loadSessionState,
  loadTape,
  manualBuy,
  persistAiScore,
  recentLogs,
  resetSession,
  setEmergencyStop,
  setRunning,
  setTradingMode,
  startWorker,
  stopWorker,
  updateAgent,
  updateCore,
  updateRiskLimits,
} from "./src/server/engine.ts";
import { clamp, getJupiterQuote, MINT_REGEX, SOL_MINT } from "./src/server/market.ts";
import { logEvent } from "./src/server/logger.ts";
import type { AgentConfig, AgentId, CoreDecisionConfig, TokenSnapshot } from "./src/types.ts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === "production";

async function requireOwner(req: Request, res: Response) {
  return requireOwnerControl(req, res);
}

async function createApp() {
  const app = express();
  app.use(express.json({ limit: "64kb" }));

  app.get("/api/health", async (_req, res) => {
    try {
      await getEngineStatus();
      res.json({ ok: true });
    } catch {
      res.status(500).json({ ok: false });
    }
  });

  app.get("/api/owner/status", async (req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    res.json({
      controlsConfigured: ownerPasswordConfigured(),
      unlocked: await hasOwnerSession(req),
    });
  });

  app.post("/api/owner/unlock", async (req, res) => {
    if (!isSameOriginWrite(req) && process.env.NODE_ENV === "production") {
      res.status(403).json({ error: "forbidden" });
      return;
    }
    if (!ownerPasswordConfigured()) {
      res.status(403).json({ error: "Owner controls are locked until the owner password is set." });
      return;
    }
    if (!allowRequest(`unlock:${req.ip ?? "local"}`, 8, 60_000)) {
      res.status(429).json({ error: "Too many unlock attempts. Try again in a minute." });
      return;
    }
    const password = String(req.body?.password ?? "");
    if (!passwordsMatch(password)) {
      res.status(401).json({ error: "Owner password was not accepted." });
      return;
    }
    await createOwnerSession(res);
    res.json({ ok: true, unlocked: true });
  });

  app.post("/api/owner/lock", async (req, res) => {
    await clearOwnerSession(req, res);
    res.json({ ok: true, unlocked: false });
  });

  app.get("/api/engine/snapshot", async (_req, res) => {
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
      res.setHeader("Cache-Control", "no-store");
      res.json({
        session,
        engine: {
          ...engine,
          liveWalletConfigured: Boolean(engine.liveWalletConfigured),
        },
        tape,
        logs,
        riskLimits,
        viewer: { name: "Public viewer" },
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : "snapshot failed" });
    }
  });

  app.post("/api/engine/pause", async (req, res) => {
    const identity = await requireOwner(req, res);
    if (!identity) return;
    try {
      await setRunning(false);
      res.json({ ok: true, engine: await getEngineStatus() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "pause failed" });
    }
  });

  app.post("/api/engine/resume", async (req, res) => {
    const identity = await requireOwner(req, res);
    if (!identity) return;
    try {
      await setRunning(true);
      res.json({ ok: true, engine: await getEngineStatus() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "resume failed" });
    }
  });

  app.post("/api/engine/emergency-stop", async (req, res) => {
    const identity = await requireOwner(req, res);
    if (!identity) return;
    const flatten = Boolean(req.body?.flatten);
    const reason = String(req.body?.reason ?? "Operator emergency stop").slice(0, 180);
    await setEmergencyStop(true, reason, flatten);
    res.json({ ok: true, engine: await getEngineStatus() });
  });

  app.post("/api/engine/emergency-clear", async (req, res) => {
    const identity = await requireOwner(req, res);
    if (!identity) return;
    await setEmergencyStop(false, "", false);
    res.json({ ok: true, engine: await getEngineStatus() });
  });

  app.post("/api/engine/mode", async (req, res) => {
    const identity = await requireOwner(req, res);
    if (!identity) return;
    const mode = req.body?.mode === "live" ? "live" : "paper";
    const confirm = String(req.body?.confirm ?? "");
    try {
      await setTradingMode(mode, confirm);
      res.json({ ok: true, engine: await getEngineStatus() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "mode change failed" });
    }
  });

  app.post("/api/engine/risk", async (req, res) => {
    const identity = await requireOwner(req, res);
    if (!identity) return;
    const body = req.body ?? {};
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
      if (typeof body[key] === "number") patch[key] = body[key];
    }
    const riskLimits = await updateRiskLimits(patch);
    res.json({ ok: true, riskLimits });
  });

  app.post("/api/engine/agents", async (req, res) => {
    const identity = await requireOwner(req, res);
    if (!identity) return;
    const id = String(req.body?.id ?? "") as AgentId;
    if (!VALID_AGENTS.includes(id)) {
      res.status(400).json({ error: "Unknown agent" });
      return;
    }
    const patch: Partial<AgentConfig> = {};
    if (typeof req.body?.enabled === "boolean") patch.enabled = req.body.enabled;
    if (typeof req.body?.weight === "number") patch.weight = clamp(req.body.weight, 0, 2);
    if (typeof req.body?.threshold === "number") patch.threshold = clamp(req.body.threshold, 10, 95);
    await updateAgent(id, patch);
    res.json({ ok: true, session: await loadSessionState() });
  });

  app.post("/api/engine/core", async (req, res) => {
    const identity = await requireOwner(req, res);
    if (!identity) return;
    const body = req.body ?? {};
    const patch: Partial<CoreDecisionConfig> = {};
    if (typeof body.fusionThreshold === "number") patch.fusionThreshold = Math.round(clamp(body.fusionThreshold, 35, 95));
    if (typeof body.tradeSizePct === "number") patch.tradeSizePct = Number(clamp(body.tradeSizePct, 2, 40).toFixed(1));
    if (typeof body.maxOpenPositions === "number") patch.maxOpenPositions = Math.round(clamp(body.maxOpenPositions, 1, 8));
    if (typeof body.stopLossPct === "number") patch.stopLossPct = Number(clamp(body.stopLossPct, 2, 50).toFixed(1));
    if (typeof body.trailingStopPct === "number") patch.trailingStopPct = Number(clamp(body.trailingStopPct, 2, 40).toFixed(1));
    if (typeof body.takeProfitPct === "number") patch.takeProfitPct = Number(clamp(body.takeProfitPct, 5, 500).toFixed(1));
    if (typeof body.slippageBps === "number") patch.slippageBps = Math.round(clamp(body.slippageBps, 25, 1000));
    if (typeof body.jitoTipSol === "number") patch.jitoTipSol = Number(clamp(body.jitoTipSol, 0.0001, 0.05).toFixed(4));
    if (typeof body.minLiquidityUsd === "number") patch.minLiquidityUsd = Math.round(clamp(body.minLiquidityUsd, 1000, 1_000_000));
    if (typeof body.aiScoringEnabled === "boolean") patch.aiScoringEnabled = body.aiScoringEnabled;
    if (typeof body.aiVetoEnabled === "boolean") patch.aiVetoEnabled = body.aiVetoEnabled;
    await updateCore(patch);
    res.json({ ok: true, session: await loadSessionState() });
  });

  app.post("/api/engine/buy", async (req, res) => {
    const identity = await requireOwner(req, res);
    if (!identity) return;
    try {
      await manualBuy(String(req.body?.mint ?? ""));
      res.json({ ok: true, session: await loadSessionState() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "buy failed" });
    }
  });

  app.post("/api/engine/sell", async (req, res) => {
    const identity = await requireOwner(req, res);
    if (!identity) return;
    try {
      await closePosition(String(req.body?.positionId ?? ""), String(req.body?.reason ?? "Manual sell"));
      res.json({ ok: true, session: await loadSessionState() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "sell failed" });
    }
  });

  app.post("/api/engine/reset", async (req, res) => {
    const identity = await requireOwner(req, res);
    if (!identity) return;
    const capital = Number(req.body?.startingCapitalUsd ?? 500);
    await resetSession(capital);
    res.json({ ok: true, session: await loadSessionState() });
  });

  app.get("/api/market/tape", async (_req, res) => {
    try {
      res.json(await loadTape());
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : "Failed to fetch Solana market data." });
    }
  });

  app.get("/api/market/quote", async (req, res) => {
    const inputMint = String(req.query.inputMint ?? SOL_MINT);
    const outputMint = String(req.query.outputMint ?? "");
    const amountRaw = String(req.query.amount ?? "100000000");
    const slippageBpsRaw = Number(req.query.slippageBps ?? 150);
    if (!MINT_REGEX.test(inputMint) || !MINT_REGEX.test(outputMint)) {
      res.status(400).json({ error: "Invalid Solana token mint address." });
      return;
    }
    if (!/^\d{1,18}$/.test(amountRaw) || BigInt(amountRaw) <= 0n) {
      res.status(400).json({ error: "Invalid swap amount." });
      return;
    }
    try {
      const quote = await getJupiterQuote({
        inputMint,
        outputMint,
        amountRaw,
        slippageBps: slippageBpsRaw,
      });
      const { raw: _raw, ...safe } = quote;
      res.json(safe);
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : "Jupiter quote temporarily unavailable." });
    }
  });

  app.post("/api/core/score", async (req, res) => {
    const identity = await requireOwner(req, res);
    if (!identity) return;
    if (!allowRequest("score:owner", 12, 60_000)) {
      res.status(429).json({ error: "AI scoring rate limit reached. Try again in a minute." });
      return;
    }
    try {
      const { token, agentVotes, marketContext } = req.body ?? {};
      if (!token || typeof token !== "object" || typeof token.symbol !== "string") {
        res.status(400).json({ error: "Token snapshot is required." });
        return;
      }
      const scored = await scoreTokenWithAi({
        token: token as TokenSnapshot,
        agentVotes: agentVotes && typeof agentVotes === "object" ? agentVotes : {},
        marketContext: marketContext && typeof marketContext === "object" ? marketContext : {},
      });
      await persistAiScore(scored);
      res.json(scored);
    } catch (err) {
      const formatted = formatApiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  app.post("/api/core/command", async (req, res) => {
    const identity = await requireOwner(req, res);
    if (!identity) return;
    if (!allowRequest("command:owner", 20, 60_000)) {
      res.status(429).json({ error: "Command rate limit reached. Try again in a minute." });
      return;
    }
    try {
      const userMessage = String(req.body?.message ?? "").trim().slice(0, 500);
      if (!userMessage) {
        res.status(400).json({ error: "Command message is required." });
        return;
      }
      const parsed = await runCommandModel(userMessage, req.body?.state ?? {});
      const rawPatch =
        parsed.configPatch && typeof parsed.configPatch === "object"
          ? (parsed.configPatch as Record<string, unknown>)
          : null;
      const configPatch: Record<string, unknown> = {};
      if (rawPatch) {
        if (typeof rawPatch.fusionThreshold === "number") configPatch.fusionThreshold = Math.round(clamp(rawPatch.fusionThreshold, 35, 95));
        if (typeof rawPatch.tradeSizePct === "number") configPatch.tradeSizePct = Number(clamp(rawPatch.tradeSizePct, 2, 40).toFixed(1));
        if (typeof rawPatch.maxOpenPositions === "number") configPatch.maxOpenPositions = Math.round(clamp(rawPatch.maxOpenPositions, 1, 8));
        if (typeof rawPatch.stopLossPct === "number") configPatch.stopLossPct = Number(clamp(rawPatch.stopLossPct, 2, 50).toFixed(1));
        if (typeof rawPatch.trailingStopPct === "number") configPatch.trailingStopPct = Number(clamp(rawPatch.trailingStopPct, 2, 40).toFixed(1));
        if (typeof rawPatch.takeProfitPct === "number") configPatch.takeProfitPct = Number(clamp(rawPatch.takeProfitPct, 5, 500).toFixed(1));
        if (typeof rawPatch.slippageBps === "number") configPatch.slippageBps = Math.round(clamp(rawPatch.slippageBps, 25, 1000));
        if (typeof rawPatch.jitoTipSol === "number") configPatch.jitoTipSol = Number(clamp(rawPatch.jitoTipSol, 0.0001, 0.05).toFixed(4));
        if (typeof rawPatch.minLiquidityUsd === "number") configPatch.minLiquidityUsd = Math.round(clamp(rawPatch.minLiquidityUsd, 1000, 1_000_000));
        if (typeof rawPatch.aiScoringEnabled === "boolean") configPatch.aiScoringEnabled = rawPatch.aiScoringEnabled;
        if (typeof rawPatch.aiVetoEnabled === "boolean") configPatch.aiVetoEnabled = rawPatch.aiVetoEnabled;
      }
      const rawAgents = Array.isArray(parsed.agentPatches) ? parsed.agentPatches : [];
      const agentPatches = rawAgents
        .map((item) => {
          const p = item as Record<string, unknown>;
          const id = String(p.id ?? "");
          if (!VALID_AGENTS.includes(id as AgentId)) return null;
          const out: Record<string, unknown> = { id };
          if (typeof p.enabled === "boolean") out.enabled = p.enabled;
          if (typeof p.weight === "number") out.weight = Number(clamp(p.weight, 0, 2).toFixed(2));
          if (typeof p.threshold === "number") out.threshold = Math.round(clamp(p.threshold, 10, 95));
          return out;
        })
        .filter((x): x is Record<string, unknown> => x !== null);

      if (parsed.pauseToggle === "pause") await setRunning(false);
      if (parsed.pauseToggle === "resume") await setRunning(true);
      if (Object.keys(configPatch).length > 0) await updateCore(configPatch as Partial<CoreDecisionConfig>);
      for (const patch of agentPatches) {
        await updateAgent(patch.id as AgentId, patch as Partial<AgentConfig>);
      }

      const pauseRaw = String(parsed.pauseToggle ?? "none");
      res.json({
        reply: String(parsed.reply ?? "").slice(0, 600),
        pauseToggle: ["none", "pause", "resume"].includes(pauseRaw) ? pauseRaw : "none",
        configPatch: Object.keys(configPatch).length > 0 ? configPatch : undefined,
        agentPatches: agentPatches.length > 0 ? agentPatches : undefined,
        latencyMs: Number(parsed.latencyMs ?? 0),
      });
    } catch (err) {
      const formatted = formatApiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  if (!IS_PROD) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, "dist");
    app.use(express.static(distDir));
    app.get("*", (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, "index.html"));
    });
  }

  const server = app.listen(PORT, "0.0.0.0", () => {
    console.log(`SolTape server listening on http://localhost:${PORT}`);
  });

  const shutdown = async () => {
    await stopWorker();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.on("SIGTERM", () => void shutdown());
  process.on("SIGINT", () => void shutdown());
}

await startWorker().catch(async (err) => {
  await logEvent("error", "engine", "Worker failed to start", {
    error: err instanceof Error ? err.message : "unknown",
  });
});

createApp().catch((err) => {
  console.error("Failed to start SolTape server:", err);
  process.exit(1);
});
