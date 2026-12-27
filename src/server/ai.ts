import type { AiRiskScore, TokenSnapshot } from "../types";
import { clamp } from "./market";

const GROK_API_URL = "https://api.x.ai/v1/chat/completions";
const GROK_MODEL = "grok-4.7";

function getGrokApiKey(): string {
  const apiKey = process.env.GROK_API_KEY?.trim() ?? "";
  if (!apiKey) throw new Error("GROK_API_KEY is not configured in the server environment.");
  return apiKey;
}

function extractJsonObject(text: string | undefined): Record<string, unknown> {
  const cleaned = (text ?? "").trim();
  if (!cleaned) throw new Error("Empty response received from Grok.");
  const fenced = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/);
  return JSON.parse(fenced?.[1] ?? cleaned) as Record<string, unknown>;
}

export function formatApiError(err: unknown): { status: number; message: string } {
  const msg = err instanceof Error ? err.message : "Unexpected server error.";
  if (msg.includes("GROK_API_KEY")) {
    return { status: 503, message: "AI scoring requires a server-side Grok API key." };
  }
  if (msg.includes("429") || msg.includes("RESOURCE_EXHAUSTED")) {
    return { status: 429, message: "Grok rate limit reached. Try again in a few seconds." };
  }
  if (msg.includes("401") || msg.includes("403") || msg.includes("invalid") || msg.includes("API_KEY")) {
    return { status: 403, message: "Grok API key was rejected." };
  }
  return { status: 502, message: msg };
}

async function grokJson(system: string, user: string): Promise<Record<string, unknown>> {
  const res = await fetch(GROK_API_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${getGrokApiKey()}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: GROK_MODEL,
      temperature: 0.2,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
    }),
  });
  if (!res.ok) {
    throw new Error(`Grok API HTTP ${res.status}`);
  }
  const payload = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  return extractJsonObject(payload.choices?.[0]?.message?.content);
}

export async function scoreTokenWithAi(input: {
  token: TokenSnapshot;
  agentVotes: Record<string, number>;
  marketContext: Record<string, unknown>;
}): Promise<AiRiskScore> {
  const started = Date.now();
  const { token, agentVotes, marketContext } = input;
  const safeSummary = {
    symbol: String(token.symbol).slice(0, 16),
    name: String(token.name ?? "").slice(0, 48),
    venue: String(token.venueLabel ?? "Jupiter").slice(0, 20),
    priceUsd: Number(token.priceUsd ?? 0),
    change5mPct: Number(token.priceChange5m ?? 0),
    change1hPct: Number(token.priceChange1h ?? 0),
    volume5mUsd: Math.round(Number(token.volume5m ?? 0)),
    liquidityUsd: Math.round(Number(token.liquidityUsd ?? 0)),
    fdvUsd: Math.round(Number(token.fdv ?? 0)),
    buys5m: Math.round(Number(token.buys5m ?? 0)),
    sells5m: Math.round(Number(token.sells5m ?? 0)),
    boostAmount: Math.round(Number(token.boostAmount ?? 0)),
    description: String(token.description ?? "").slice(0, 180),
    agentVotes,
    marketContext,
  };

  const parsed = await grokJson(
    "You are the asynchronous Warm-Path Risk Scorer for SolTape, a Solana DEX trading cockpit. Evaluate liquidity-to-FDV ratio, 5m buy/sell pressure, velocity sustainability, boost manipulation risk, and multi-agent consensus. Be concise, quantitative, and conservative against rugs. Never claim certainty of profit. Return JSON with keys riskModifier, conviction, verdict, reasoning, keyRisk. verdict must be BOOST, NEUTRAL, CAUTION, or VETO.",
    `Evaluate this live Solana token snapshot and return a risk-adjusted modifier for the fast deterministic core gate:\n${JSON.stringify(safeSummary)}`,
  );

  const verdictRaw = String(parsed.verdict ?? "NEUTRAL");
  const verdict = ["BOOST", "NEUTRAL", "CAUTION", "VETO"].includes(verdictRaw)
    ? (verdictRaw as AiRiskScore["verdict"])
    : "NEUTRAL";

  return {
    address: String(token.address ?? ""),
    symbol: safeSummary.symbol,
    riskModifier: Number(clamp(Number(parsed.riskModifier ?? 1), 0.35, 1.3).toFixed(2)),
    conviction: Math.round(clamp(Number(parsed.conviction ?? 50), 0, 100)),
    verdict,
    reasoning: String(parsed.reasoning ?? "").slice(0, 360),
    keyRisk: String(parsed.keyRisk ?? "Liquidity volatility").slice(0, 80),
    latencyMs: Date.now() - started,
    scoredAt: new Date().toISOString(),
  };
}

export async function runCommandModel(message: string, state: unknown): Promise<Record<string, unknown>> {
  const started = Date.now();
  const parsed = await grokJson(
    "You are SolTape, an intelligent controller for an 8-agent Solana DEX trading cockpit (agents: FEED, RANK, SURGE, ALPHA, COPY, HOLD, WHALE, DEV). Help the user inspect PnL, explain Core decisions, or safely tune strategy config parameters. Only return configPatch or agentPatches when the user asks to change settings, rules, risk limits, or agents. Keep reply concise (2-4 sentences max) and practical. Never enable live trading. Return JSON with keys reply, pauseToggle, configPatch, agentPatches. pauseToggle must be none, pause, or resume.",
    `User command: "${message}"\nCurrent cockpit state:\n${JSON.stringify(state ?? {})}`,
  );
  return { ...parsed, latencyMs: Date.now() - started };
}
