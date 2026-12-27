import type { TokenSnapshot } from "../types";

const SOL_MINT = "So11111111111111111111111111111111111111112";
const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const MINT_REGEX = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const TAPE_TTL_MS = 10_000;

interface DexPairRaw {
  chainId?: string;
  dexId?: string;
  url?: string;
  pairAddress?: string;
  baseToken?: { address?: string; name?: string; symbol?: string };
  priceUsd?: string;
  txns?: { m5?: { buys?: number; sells?: number }; h1?: { buys?: number; sells?: number } };
  volume?: { m5?: number; h1?: number; h24?: number };
  priceChange?: { m5?: number; h1?: number; h24?: number };
  liquidity?: { usd?: number };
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

export interface TapeSnapshot {
  tokens: TokenSnapshot[];
  source: string;
  fetchedAt: string;
  latencyMs: number;
  stale: boolean;
  warning?: string;
}

let tapeCache: TapeSnapshot | null = null;
let tapeFetchPromise: Promise<void> | null = null;
const quoteCache = new Map<string, { timestamp: number; data: unknown }>();
const QUOTE_TTL_MS = 15_000;
let lastQuoteCallMs = 0;

export { SOL_MINT, USDC_MINT, MINT_REGEX };

function formatVenue(dexId: string): string {
  const lower = dexId.toLowerCase();
  if (lower.includes("pump")) return "Pump.fun";
  if (lower.includes("raydium")) return "Raydium";
  if (lower.includes("orca")) return "Orca";
  if (lower.includes("meteora")) return "Meteora";
  return "Jupiter";
}

function isSafeHttpUrl(url: string | undefined): string {
  if (!url) return "";
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") return parsed.toString();
    return "";
  } catch {
    return "";
  }
}

export async function fetchJsonWithTimeout(url: string, timeoutMs = 7000, headers: Record<string, string> = {}): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        Accept: "application/json",
        "User-Agent": "SolTape-Cockpit/1.0",
        ...headers,
      },
    });
    if (!res.ok) throw new Error(`Upstream HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

function normalizePair(
  pair: DexPairRaw,
  boostMap: Map<string, BoostRaw>,
  profileMap: Map<string, BoostRaw>,
): TokenSnapshot | null {
  if (pair.chainId !== "solana") return null;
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
  const dexId = String(pair.dexId ?? "raydium");

  return {
    address,
    pairAddress: String(pair.pairAddress ?? ""),
    symbol: String(pair.baseToken?.symbol ?? "UNK").slice(0, 16),
    name: String(pair.baseToken?.name ?? "Unknown").slice(0, 48),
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
    description: String(profile?.description ?? boost?.description ?? "").slice(0, 220),
    url: isSafeHttpUrl(pair.url),
  };
}

async function refreshMarketTape(): Promise<void> {
  const started = Date.now();
  const boostMap = new Map<string, BoostRaw>();
  const profileMap = new Map<string, BoostRaw>();
  const mintSet = new Set<string>();

  const [boostRes, profileRes, searchRes] = await Promise.allSettled([
    fetchJsonWithTimeout("https://api.dexscreener.com/token-boosts/top/v1"),
    fetchJsonWithTimeout("https://api.dexscreener.com/token-profiles/latest/v1"),
    fetchJsonWithTimeout("https://api.dexscreener.com/latest/dex/search?q=SOL"),
  ]);

  if (boostRes.status === "fulfilled" && Array.isArray(boostRes.value)) {
    for (const item of boostRes.value as BoostRaw[]) {
      if (item.chainId === "solana" && item.tokenAddress && MINT_REGEX.test(item.tokenAddress)) {
        boostMap.set(item.tokenAddress, item);
        mintSet.add(item.tokenAddress);
      }
    }
  }

  if (profileRes.status === "fulfilled" && Array.isArray(profileRes.value)) {
    for (const item of profileRes.value as BoostRaw[]) {
      if (item.chainId === "solana" && item.tokenAddress && MINT_REGEX.test(item.tokenAddress)) {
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
        `https://api.dexscreener.com/tokens/v1/solana/${mintList.join(",")}`,
      );
      if (Array.isArray(tokenPairs)) collectedPairs.push(...(tokenPairs as DexPairRaw[]));
    } catch {
      // Fall back to search results below
    }
  }

  if (searchRes.status === "fulfilled" && searchRes.value && typeof searchRes.value === "object") {
    const maybePairs = (searchRes.value as { pairs?: unknown }).pairs;
    if (Array.isArray(maybePairs)) collectedPairs.push(...(maybePairs as DexPairRaw[]));
  }

  const bestByMint = new Map<string, TokenSnapshot>();
  for (const raw of collectedPairs) {
    const normalized = normalizePair(raw, boostMap, profileMap);
    if (!normalized) continue;
    const existing = bestByMint.get(normalized.address);
    if (!existing || normalized.liquidityUsd > existing.liquidityUsd) {
      bestByMint.set(normalized.address, normalized);
    }
  }

  const tokens = Array.from(bestByMint.values())
    .sort((a, b) => b.volume5m + b.boostAmount * 50 - (a.volume5m + a.boostAmount * 50))
    .slice(0, 32);

  if (tokens.length === 0) throw new Error("DexScreener returned no active Solana pairs.");

  tapeCache = {
    tokens,
    source: "DexScreener Live API",
    fetchedAt: new Date().toISOString(),
    latencyMs: Date.now() - started,
    stale: false,
  };
}

export async function getMarketTape(force = false): Promise<TapeSnapshot> {
  const now = Date.now();
  if (force || !tapeCache || now - Date.parse(tapeCache.fetchedAt) > TAPE_TTL_MS) {
    if (!tapeFetchPromise) {
      tapeFetchPromise = refreshMarketTape().finally(() => {
        tapeFetchPromise = null;
      });
    }
    try {
      await tapeFetchPromise;
    } catch (err) {
      if (tapeCache) {
        return {
          ...tapeCache,
          source: `${tapeCache.source} (cached fallback)`,
          stale: true,
          warning: err instanceof Error ? err.message : "Upstream refresh delayed.",
        };
      }
      throw err;
    }
  }
  if (!tapeCache) throw new Error("Unable to load Solana market tape.");
  return {
    ...tapeCache,
    stale: Date.now() - Date.parse(tapeCache.fetchedAt) > TAPE_TTL_MS * 2,
  };
}

export function clamp(num: number, min: number, max: number): number {
  if (!Number.isFinite(num)) return min;
  return Math.min(max, Math.max(min, num));
}

export async function getJupiterQuote(params: {
  inputMint: string;
  outputMint: string;
  amountRaw: string;
  slippageBps: number;
}): Promise<Record<string, unknown>> {
  const { inputMint, outputMint, amountRaw } = params;
  const slippageBps = Math.round(clamp(params.slippageBps, 10, 2500));
  const cacheKey = `${inputMint}:${outputMint}:${amountRaw}:${slippageBps}`;
  const cached = quoteCache.get(cacheKey);
  if (cached && Date.now() - cached.timestamp < QUOTE_TTL_MS) {
    return { ...(cached.data as Record<string, unknown>), cached: true };
  }

  const sinceLast = Date.now() - lastQuoteCallMs;
  if (sinceLast < 950 && cached) {
    return { ...(cached.data as Record<string, unknown>), cached: true };
  }
  lastQuoteCallMs = Date.now();

  const started = Date.now();
  const headers: Record<string, string> = {};
  const jupKey = process.env.JUPITER_API_KEY?.trim();
  if (jupKey) headers["x-api-key"] = jupKey;

  const v2Url = new URL("https://api.jup.ag/swap/v2/order");
  v2Url.searchParams.set("inputMint", inputMint);
  v2Url.searchParams.set("outputMint", outputMint);
  v2Url.searchParams.set("amount", amountRaw);

  let payload: Record<string, unknown> | null = null;
  let endpointUsed = "jupiter-v2-order";

  try {
    const raw = await fetchJsonWithTimeout(v2Url.toString(), 5500, headers);
    if (raw && typeof raw === "object") payload = raw as Record<string, unknown>;
  } catch {
    const v1Url = new URL("https://api.jup.ag/swap/v1/quote");
    v1Url.searchParams.set("inputMint", inputMint);
    v1Url.searchParams.set("outputMint", outputMint);
    v1Url.searchParams.set("amount", amountRaw);
    v1Url.searchParams.set("slippageBps", String(slippageBps));
    const raw = await fetchJsonWithTimeout(v1Url.toString(), 5500, headers);
    if (raw && typeof raw === "object") {
      payload = raw as Record<string, unknown>;
      endpointUsed = "jupiter-v1-quote";
    }
  }

  if (!payload) throw new Error("No quote payload returned by Jupiter.");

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
    outAmount: String(payload.outAmount ?? "0"),
    priceImpactPct: Number(payload.priceImpactPct ?? payload.priceImpact ?? 0),
    slippageBps: Number(payload.slippageBps ?? slippageBps),
    routes: Array.from(new Set(routeLabels)).slice(0, 4),
    quoteLatencyMs: Date.now() - started,
    fetchedAt: new Date().toISOString(),
    cached: false,
    raw: payload,
  };

  quoteCache.set(cacheKey, { timestamp: Date.now(), data: result });
  if (quoteCache.size > 100) {
    const oldestKey = quoteCache.keys().next().value;
    if (oldestKey) quoteCache.delete(oldestKey);
  }
  return result;
}
