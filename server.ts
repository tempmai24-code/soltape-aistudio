import 'dotenv/config';
import express, { Request, Response } from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import { GoogleGenAI } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

const SOL_MINT = 'So11111111111111111111111111111111111111112';
const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const MINT_REGEX = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

const VALID_AGENTS = ['FEED', 'RANK', 'SURGE', 'ALPHA', 'COPY', 'HOLD', 'WHALE', 'DEV'] as const;

interface NormalizedToken {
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

interface DexPairRaw {
  chainId?: string;
  dexId?: string;
  url?: string;
  pairAddress?: string;
  baseToken?: {
    address?: string;
    name?: string;
    symbol?: string;
  };
  priceUsd?: string;
  txns?: {
    m5?: { buys?: number; sells?: number };
    h1?: { buys?: number; sells?: number };
  };
  volume?: {
    m5?: number;
    h1?: number;
    h24?: number;
  };
  priceChange?: {
    m5?: number;
    h1?: number;
    h24?: number;
  };
  liquidity?: {
    usd?: number;
  };
  fdv?: number;
  marketCap?: number;
  pairCreatedAt?: number;
}

interface BoostRaw {
  chainId?: string;
  tokenAddress?: string;
  amount?: number;
  totalAmount?: number;
  description?: string;
  url?: string;
}

// In-memory TTL caches to protect free-tier public APIs
let tapeCache: {
  timestamp: number;
  tokens: NormalizedToken[];
  source: string;
  fetchedAt: string;
  latencyMs: number;
} | null = null;

const TAPE_TTL_MS = 10_000;
let tapeFetchPromise: Promise<void> | null = null;

const quoteCache = new Map<string, { timestamp: number; data: unknown }>();
const QUOTE_TTL_MS = 15_000;
let lastQuoteCallMs = 0;

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured in the server environment.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

function formatVenue(dexId: string): string {
  const lower = dexId.toLowerCase();
  if (lower.includes('pump')) return 'Pump.fun';
  if (lower.includes('raydium')) return 'Raydium';
  if (lower.includes('orca')) return 'Orca';
  if (lower.includes('meteora')) return 'Meteora';
  return 'Jupiter';
}

function isSafeHttpUrl(url: string | undefined): string {
  if (!url) return '';
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return '';
  } catch {
    return '';
  }
}

async function fetchJsonWithTimeout(url: string, timeoutMs = 7000): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'SolTape-Cockpit/1.0',
      },
    });
    if (!res.ok) {
      throw new Error(`Upstream HTTP ${res.status}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

function normalizePair(
  pair: DexPairRaw,
  boostMap: Map<string, BoostRaw>,
  profileMap: Map<string, BoostRaw>
): NormalizedToken | null {
  if (pair.chainId !== 'solana') return null;
  const address = pair.baseToken?.address;
  if (!address || !MINT_REGEX.test(address)) return null;
  if (address === SOL_MINT || address === USDC_MINT) return null;

  const priceUsd = Number(pair.priceUsd ?? 0);
  if (!Number.isFinite(priceUsd) || priceUsd <= 0) return null;

  const liquidityUsd = Number(pair.liquidity?.usd ?? 0);
  const volume5m = Number(pair.volume?.m5 ?? 0);
  const volume1h = Number(pair.volume?.h1 ?? 0);
  const volume24h = Number(pair.volume?.h24 ?? 0);
  const boost = boostMap.get(address);
  const profile = profileMap.get(address);
  const dexId = String(pair.dexId ?? 'raydium');

  return {
    address,
    pairAddress: String(pair.pairAddress ?? ''),
    symbol: String(pair.baseToken?.symbol ?? 'UNK').slice(0, 16),
    name: String(pair.baseToken?.name ?? 'Unknown').slice(0, 48),
    dexId,
    venueLabel: formatVenue(dexId),
    priceUsd,
    priceChange5m: Number(pair.priceChange?.m5 ?? 0),
    priceChange1h: Number(pair.priceChange?.h1 ?? 0),
    priceChange24h: Number(pair.priceChange?.h24 ?? 0),
    volume5m: Number.isFinite(volume5m) ? volume5m : 0,
    volume1h: Number.isFinite(volume1h) ? volume1h : 0,
    volume24h: Number.isFinite(volume24h) ? volume24h : 0,
    liquidityUsd: Number.isFinite(liquidityUsd) ? liquidityUsd : 0,
    fdv: Number(pair.fdv ?? 0),
    marketCap: Number(pair.marketCap ?? pair.fdv ?? 0),
    buys5m: Number(pair.txns?.m5?.buys ?? 0),
    sells5m: Number(pair.txns?.m5?.sells ?? 0),
    buys1h: Number(pair.txns?.h1?.buys ?? 0),
    sells1h: Number(pair.txns?.h1?.sells ?? 0),
    pairCreatedAt: Number(pair.pairCreatedAt ?? Date.now()),
    boostAmount: Number(boost?.totalAmount ?? boost?.amount ?? 0),
    hasProfile: Boolean(profile || boost),
    description: String(profile?.description ?? boost?.description ?? '').slice(0, 220),
    url: isSafeHttpUrl(pair.url),
  };
}

async function refreshMarketTape(): Promise<void> {
  const started = Date.now();
  const boostMap = new Map<string, BoostRaw>();
  const profileMap = new Map<string, BoostRaw>();
  const mintSet = new Set<string>();

  const [boostRes, profileRes, searchRes] = await Promise.allSettled([
    fetchJsonWithTimeout('https://api.dexscreener.com/token-boosts/top/v1'),
    fetchJsonWithTimeout('https://api.dexscreener.com/token-profiles/latest/v1'),
    fetchJsonWithTimeout('https://api.dexscreener.com/latest/dex/search?q=SOL'),
  ]);

  if (boostRes.status === 'fulfilled' && Array.isArray(boostRes.value)) {
    for (const item of boostRes.value as BoostRaw[]) {
      if (item.chainId === 'solana' && item.tokenAddress && MINT_REGEX.test(item.tokenAddress)) {
        boostMap.set(item.tokenAddress, item);
        mintSet.add(item.tokenAddress);
      }
    }
  }

  if (profileRes.status === 'fulfilled' && Array.isArray(profileRes.value)) {
    for (const item of profileRes.value as BoostRaw[]) {
      if (item.chainId === 'solana' && item.tokenAddress && MINT_REGEX.test(item.tokenAddress)) {
        profileMap.set(item.tokenAddress, item);
        mintSet.add(item.tokenAddress);
      }
    }
  }

  const collectedPairs: DexPairRaw[] = [];
  const mintList = Array.from(mintSet).slice(0, 28);

  if (mintList.length > 0) {
    try {
      const tokenPairs = await fetchJsonWithTimeout(
        `https://api.dexscreener.com/tokens/v1/solana/${mintList.join(',')}`
      );
      if (Array.isArray(tokenPairs)) {
        collectedPairs.push(...(tokenPairs as DexPairRaw[]));
      }
    } catch {
      // Fall back to search results below
    }
  }

  if (searchRes.status === 'fulfilled' && searchRes.value && typeof searchRes.value === 'object') {
    const maybePairs = (searchRes.value as { pairs?: unknown }).pairs;
    if (Array.isArray(maybePairs)) {
      collectedPairs.push(...(maybePairs as DexPairRaw[]));
    }
  }

  // Deduplicate by token address keeping the highest-liquidity Solana pool
  const bestByMint = new Map<string, NormalizedToken>();
  for (const raw of collectedPairs) {
    const normalized = normalizePair(raw, boostMap, profileMap);
    if (!normalized) continue;
    const existing = bestByMint.get(normalized.address);
    if (!existing || normalized.liquidityUsd > existing.liquidityUsd) {
      bestByMint.set(normalized.address, normalized);
    }
  }

  const tokens = Array.from(bestByMint.values())
    .sort((a, b) => (b.volume5m + b.boostAmount * 50) - (a.volume5m + a.boostAmount * 50))
    .slice(0, 32);

  if (tokens.length === 0) {
    throw new Error('DexScreener returned no active Solana pairs.');
  }

  tapeCache = {
    timestamp: Date.now(),
    tokens,
    source: 'DexScreener Live API',
    fetchedAt: new Date().toISOString(),
    latencyMs: Date.now() - started,
  };
}

function extractJsonObject(text: string | undefined): Record<string, unknown> {
  const cleaned = (text ?? '').trim();
  if (!cleaned) {
    throw new Error('Empty response received from Gemini.');
  }
  return JSON.parse(cleaned) as Record<string, unknown>;
}

function clamp(num: number, min: number, max: number): number {
  if (!Number.isFinite(num)) return min;
  return Math.min(max, Math.max(min, num));
}

function formatApiError(err: unknown): { status: number; message: string } {
  const msg = err instanceof Error ? err.message : 'Unexpected server error.';
  if (msg.includes('GEMINI_API_KEY')) {
    return { status: 503, message: 'AI scoring requires a server-side Gemini API key in Settings > Secrets.' };
  }
  if (msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED')) {
    return { status: 429, message: 'Gemini rate limit reached. Try again in a few seconds.' };
  }
  if (msg.includes('403') || msg.includes('PERMISSION_DENIED') || msg.includes('API_KEY_INVALID')) {
    return { status: 403, message: 'Gemini API key was rejected. Check Settings > Secrets.' };
  }
  return { status: 502, message: msg };
}

async function createApp() {
  const app = express();
  app.use(express.json({ limit: '64kb' }));

  // Live Solana market tape from DexScreener (no API key needed)
  app.get('/api/market/tape', async (_req: Request, res: Response) => {
    try {
      const now = Date.now();
      if (!tapeCache || now - tapeCache.timestamp > TAPE_TTL_MS) {
        if (!tapeFetchPromise) {
          tapeFetchPromise = refreshMarketTape().finally(() => {
            tapeFetchPromise = null;
          });
        }
        await tapeFetchPromise;
      }

      if (!tapeCache) {
        res.status(502).json({ error: 'Unable to load Solana market tape.' });
        return;
      }

      res.json({
        tokens: tapeCache.tokens,
        source: tapeCache.source,
        fetchedAt: tapeCache.fetchedAt,
        latencyMs: tapeCache.latencyMs,
        stale: Date.now() - tapeCache.timestamp > TAPE_TTL_MS * 2,
      });
    } catch (err) {
      if (tapeCache) {
        res.json({
          tokens: tapeCache.tokens,
          source: `${tapeCache.source} (cached fallback)`,
          fetchedAt: tapeCache.fetchedAt,
          latencyMs: tapeCache.latencyMs,
          stale: true,
          warning: err instanceof Error ? err.message : 'Upstream refresh delayed.',
        });
        return;
      }
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Failed to fetch Solana market data.',
      });
    }
  });

  // Live Jupiter swap quote enrichment (keyless free tier with caching + rate limiting)
  app.get('/api/market/quote', async (req: Request, res: Response) => {
    const inputMint = String(req.query.inputMint ?? SOL_MINT);
    const outputMint = String(req.query.outputMint ?? '');
    const amountRaw = String(req.query.amount ?? '100000000'); // 0.1 SOL default
    const slippageBpsRaw = Number(req.query.slippageBps ?? 150);

    if (!MINT_REGEX.test(inputMint) || !MINT_REGEX.test(outputMint)) {
      res.status(400).json({ error: 'Invalid Solana token mint address.' });
      return;
    }
    if (!/^\d{1,18}$/.test(amountRaw) || BigInt(amountRaw) <= 0n) {
      res.status(400).json({ error: 'Invalid swap amount.' });
      return;
    }
    const slippageBps = Math.round(clamp(slippageBpsRaw, 10, 2500));

    const cacheKey = `${inputMint}:${outputMint}:${amountRaw}:${slippageBps}`;
    const cached = quoteCache.get(cacheKey);
    if (cached && Date.now() - cached.timestamp < QUOTE_TTL_MS) {
      res.json({ ...(cached.data as Record<string, unknown>), cached: true });
      return;
    }

    // Light server pacing to respect Jupiter keyless tier (~1 req/sec)
    const sinceLast = Date.now() - lastQuoteCallMs;
    if (sinceLast < 950 && cached) {
      res.json({ ...(cached.data as Record<string, unknown>), cached: true });
      return;
    }
    lastQuoteCallMs = Date.now();

    const started = Date.now();
    try {
      const v2Url = new URL('https://api.jup.ag/swap/v2/order');
      v2Url.searchParams.set('inputMint', inputMint);
      v2Url.searchParams.set('outputMint', outputMint);
      v2Url.searchParams.set('amount', amountRaw);

      let payload: Record<string, unknown> | null = null;
      let endpointUsed = 'jupiter-v2-order';

      try {
        const raw = await fetchJsonWithTimeout(v2Url.toString(), 5500);
        if (raw && typeof raw === 'object') {
          payload = raw as Record<string, unknown>;
        }
      } catch {
        // Fallback to classic v1 quote endpoint
        const v1Url = new URL('https://api.jup.ag/swap/v1/quote');
        v1Url.searchParams.set('inputMint', inputMint);
        v1Url.searchParams.set('outputMint', outputMint);
        v1Url.searchParams.set('amount', amountRaw);
        v1Url.searchParams.set('slippageBps', String(slippageBps));
        const raw = await fetchJsonWithTimeout(v1Url.toString(), 5500);
        if (raw && typeof raw === 'object') {
          payload = raw as Record<string, unknown>;
          endpointUsed = 'jupiter-v1-quote';
        }
      }

      if (!payload) {
        throw new Error('No quote payload returned by Jupiter.');
      }

      const routePlan = Array.isArray(payload.routePlan) ? payload.routePlan : [];
      const routeLabels = routePlan
        .map((step) => {
          const s = step as { swapInfo?: { label?: string } };
          return s.swapInfo?.label;
        })
        .filter((lbl): lbl is string => Boolean(lbl));

      const result = {
        endpoint: endpointUsed,
        inputMint,
        outputMint,
        inAmount: String(payload.inAmount ?? amountRaw),
        outAmount: String(payload.outAmount ?? '0'),
        priceImpactPct: Number(payload.priceImpactPct ?? payload.priceImpact ?? 0),
        slippageBps: Number(payload.slippageBps ?? slippageBps),
        routes: Array.from(new Set(routeLabels)).slice(0, 4),
        quoteLatencyMs: Date.now() - started,
        fetchedAt: new Date().toISOString(),
        cached: false,
      };

      quoteCache.set(cacheKey, { timestamp: Date.now(), data: result });
      if (quoteCache.size > 100) {
        const oldestKey = quoteCache.keys().next().value;
        if (oldestKey) quoteCache.delete(oldestKey);
      }

      res.json(result);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Jupiter quote temporarily unavailable.',
        quoteLatencyMs: Date.now() - started,
      });
    }
  });

  // Async Warm-Path AI Scoring via Gemini Interactions API
  app.post('/api/core/score', async (req: Request, res: Response) => {
    try {
      const { token, agentVotes, marketContext } = req.body ?? {};
      if (!token || typeof token !== 'object' || typeof token.symbol !== 'string') {
        res.status(400).json({ error: 'Token snapshot is required.' });
        return;
      }

      const ai = getAiClient();
      const started = Date.now();

      const safeSummary = {
        symbol: String(token.symbol).slice(0, 16),
        name: String(token.name ?? '').slice(0, 48),
        venue: String(token.venueLabel ?? 'Jupiter').slice(0, 20),
        priceUsd: Number(token.priceUsd ?? 0),
        change5mPct: Number(token.priceChange5m ?? 0),
        change1hPct: Number(token.priceChange1h ?? 0),
        volume5mUsd: Math.round(Number(token.volume5m ?? 0)),
        liquidityUsd: Math.round(Number(token.liquidityUsd ?? 0)),
        fdvUsd: Math.round(Number(token.fdv ?? 0)),
        buys5m: Math.round(Number(token.buys5m ?? 0)),
        sells5m: Math.round(Number(token.sells5m ?? 0)),
        boostAmount: Math.round(Number(token.boostAmount ?? 0)),
        description: String(token.description ?? '').slice(0, 180),
        agentVotes: agentVotes && typeof agentVotes === 'object' ? agentVotes : {},
        marketContext: marketContext && typeof marketContext === 'object' ? marketContext : {},
      };

      const interaction = await ai.interactions.create({
        model: 'gemini-helium',
        system_instruction:
          'You are the asynchronous Warm-Path Risk Scorer for SolTape, a Solana DEX trading cockpit. Evaluate liquidity-to-FDV ratio, 5m buy/sell pressure, velocity sustainability, boost manipulation risk, and multi-agent consensus. Be concise, quantitative, and conservative against rugs. Never claim certainty of profit.',
        input: `Evaluate this live Solana token snapshot and return a risk-adjusted modifier for the fast deterministic core gate:\n${JSON.stringify(safeSummary)}`,
        generation_config: { thinking_level: 'low' },
        store: false,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              riskModifier: {
                type: 'number',
                description: 'Multiplier for Core signal score between 0.35 (high risk) and 1.30 (high conviction).',
              },
              conviction: {
                type: 'integer',
                description: 'Conviction score from 0 to 100.',
              },
              verdict: {
                type: 'string',
                enum: ['BOOST', 'NEUTRAL', 'CAUTION', 'VETO'],
              },
              reasoning: {
                type: 'string',
                description: '2 crisp sentences citing liquidity, volume ratio, or risk factors.',
              },
              keyRisk: {
                type: 'string',
                description: 'Short primary risk factor under 8 words.',
              },
            },
            required: ['riskModifier', 'conviction', 'verdict', 'reasoning', 'keyRisk'],
          },
        },
      });

      const parsed = extractJsonObject(interaction.output_text);
      const verdictRaw = String(parsed.verdict ?? 'NEUTRAL');
      const verdict = ['BOOST', 'NEUTRAL', 'CAUTION', 'VETO'].includes(verdictRaw)
        ? verdictRaw
        : 'NEUTRAL';

      res.json({
        address: String(token.address ?? ''),
        symbol: safeSummary.symbol,
        riskModifier: Number(clamp(Number(parsed.riskModifier ?? 1), 0.35, 1.3).toFixed(2)),
        conviction: Math.round(clamp(Number(parsed.conviction ?? 50), 0, 100)),
        verdict,
        reasoning: String(parsed.reasoning ?? '').slice(0, 360),
        keyRisk: String(parsed.keyRisk ?? 'Liquidity volatility').slice(0, 80),
        latencyMs: Date.now() - started,
        scoredAt: new Date().toISOString(),
      });
    } catch (err) {
      const formatted = formatApiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // Cold-Path Natural Language Command Console
  app.post('/api/core/command', async (req: Request, res: Response) => {
    try {
      const { message, state } = req.body ?? {};
      const userMessage = String(message ?? '').trim().slice(0, 500);
      if (!userMessage) {
        res.status(400).json({ error: 'Command message is required.' });
        return;
      }

      const ai = getAiClient();
      const started = Date.now();

      const interaction = await ai.interactions.create({
        model: 'gemini-helium',
        system_instruction:
          'You are SolTape, an intelligent controller for an 8-agent Solana DEX paper-trading cockpit (agents: FEED, RANK, SURGE, ALPHA, COPY, HOLD, WHALE, DEV). Help the user inspect PnL, explain Core decisions, or safely tune strategy config parameters. Only return configPatch or agentPatches when the user asks to change settings, rules, risk limits, or agents. Keep reply concise (2-4 sentences max) and practical. This is a paper-trading simulator.',
        input: `User command: "${userMessage}"\nCurrent cockpit state:\n${JSON.stringify(state ?? {})}`,
        generation_config: { thinking_level: 'low' },
        store: false,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              reply: { type: 'string', description: 'Concise plain-English response.' },
              pauseToggle: {
                type: 'string',
                enum: ['none', 'pause', 'resume'],
              },
              configPatch: {
                type: 'object',
                properties: {
                  fusionThreshold: { type: 'number' },
                  tradeSizePct: { type: 'number' },
                  maxOpenPositions: { type: 'integer' },
                  stopLossPct: { type: 'number' },
                  trailingStopPct: { type: 'number' },
                  takeProfitPct: { type: 'number' },
                  slippageBps: { type: 'integer' },
                  jitoTipSol: { type: 'number' },
                  minLiquidityUsd: { type: 'number' },
                  aiScoringEnabled: { type: 'boolean' },
                  aiVetoEnabled: { type: 'boolean' },
                },
              },
              agentPatches: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    id: { type: 'string', enum: [...VALID_AGENTS] },
                    enabled: { type: 'boolean' },
                    weight: { type: 'number' },
                    threshold: { type: 'number' },
                  },
                  required: ['id'],
                },
              },
            },
            required: ['reply', 'pauseToggle'],
          },
        },
      });

      const parsed = extractJsonObject(interaction.output_text);

      // Sanitize config patch bounds strictly on the server
      const rawPatch =
        parsed.configPatch && typeof parsed.configPatch === 'object'
          ? (parsed.configPatch as Record<string, unknown>)
          : null;

      const configPatch: Record<string, unknown> = {};
      if (rawPatch) {
        if (typeof rawPatch.fusionThreshold === 'number') {
          configPatch.fusionThreshold = Math.round(clamp(rawPatch.fusionThreshold, 35, 95));
        }
        if (typeof rawPatch.tradeSizePct === 'number') {
          configPatch.tradeSizePct = Number(clamp(rawPatch.tradeSizePct, 2, 40).toFixed(1));
        }
        if (typeof rawPatch.maxOpenPositions === 'number') {
          configPatch.maxOpenPositions = Math.round(clamp(rawPatch.maxOpenPositions, 1, 8));
        }
        if (typeof rawPatch.stopLossPct === 'number') {
          configPatch.stopLossPct = Number(clamp(rawPatch.stopLossPct, 2, 50).toFixed(1));
        }
        if (typeof rawPatch.trailingStopPct === 'number') {
          configPatch.trailingStopPct = Number(clamp(rawPatch.trailingStopPct, 2, 40).toFixed(1));
        }
        if (typeof rawPatch.takeProfitPct === 'number') {
          configPatch.takeProfitPct = Number(clamp(rawPatch.takeProfitPct, 5, 500).toFixed(1));
        }
        if (typeof rawPatch.slippageBps === 'number') {
          configPatch.slippageBps = Math.round(clamp(rawPatch.slippageBps, 25, 1000));
        }
        if (typeof rawPatch.jitoTipSol === 'number') {
          configPatch.jitoTipSol = Number(clamp(rawPatch.jitoTipSol, 0.0001, 0.05).toFixed(4));
        }
        if (typeof rawPatch.minLiquidityUsd === 'number') {
          configPatch.minLiquidityUsd = Math.round(clamp(rawPatch.minLiquidityUsd, 1000, 1_000_000));
        }
        if (typeof rawPatch.aiScoringEnabled === 'boolean') {
          configPatch.aiScoringEnabled = rawPatch.aiScoringEnabled;
        }
        if (typeof rawPatch.aiVetoEnabled === 'boolean') {
          configPatch.aiVetoEnabled = rawPatch.aiVetoEnabled;
        }
      }

      const rawAgents = Array.isArray(parsed.agentPatches) ? parsed.agentPatches : [];
      const agentPatches = rawAgents
        .map((item) => {
          const p = item as Record<string, unknown>;
          const id = String(p.id ?? '');
          if (!VALID_AGENTS.includes(id as (typeof VALID_AGENTS)[number])) return null;
          const out: Record<string, unknown> = { id };
          if (typeof p.enabled === 'boolean') out.enabled = p.enabled;
          if (typeof p.weight === 'number') out.weight = Number(clamp(p.weight, 0, 2).toFixed(2));
          if (typeof p.threshold === 'number') out.threshold = Math.round(clamp(p.threshold, 10, 95));
          return out;
        })
        .filter((x): x is Record<string, unknown> => x !== null);

      const pauseRaw = String(parsed.pauseToggle ?? 'none');
      const pauseToggle = ['none', 'pause', 'resume'].includes(pauseRaw) ? pauseRaw : 'none';

      res.json({
        reply: String(parsed.reply ?? '').slice(0, 600),
        pauseToggle,
        configPatch: Object.keys(configPatch).length > 0 ? configPatch : undefined,
        agentPatches: agentPatches.length > 0 ? agentPatches : undefined,
        latencyMs: Date.now() - started,
      });
    } catch (err) {
      const formatted = formatApiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  if (!IS_PROD) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`SolTape server listening on http://localhost:${PORT}`);
  });
}

createApp().catch((err) => {
  console.error('Failed to start SolTape server:', err);
  process.exit(1);
});
