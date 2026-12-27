import { Keypair, Connection, VersionedTransaction } from "@solana/web3.js";
import bs58 from "bs58";
import { estimateSlippageBps } from "../engine/agents";
import type { CoreDecisionConfig, TokenSnapshot } from "../types";
import { fetchJsonWithTimeout, getJupiterQuote, SOL_MINT } from "./market";

const SOL_EST_PRICE_USD = 180;

export interface FillResult {
  priceUsd: number;
  qty: number;
  notionalUsd: number;
  feesUsd: number;
  slippageBps: number;
  txSignature: string | null;
}

export function liveWalletConfigured(): boolean {
  return Boolean(process.env.SOLANA_SECRET_KEY?.trim()) && Boolean(resolveRpcUrl());
}

export function resolveRpcUrl(): string {
  const explicit = process.env.SOLANA_RPC_URL?.trim();
  if (explicit) return explicit;
  const alchemy = process.env.ALCHEMY_API_KEY?.trim();
  if (alchemy) return `https://solana-mainnet.g.alchemy.com/v2/${alchemy}`;
  return "";
}

function loadKeypair(): Keypair {
  const raw = process.env.SOLANA_SECRET_KEY?.trim() ?? "";
  if (!raw) throw new Error("SOLANA_SECRET_KEY is not configured.");
  if (raw.startsWith("[")) {
    const arr = JSON.parse(raw) as number[];
    return Keypair.fromSecretKey(Uint8Array.from(arr));
  }
  return Keypair.fromSecretKey(bs58.decode(raw));
}

export function paperBuyFill(
  token: TokenSnapshot,
  notionalUsd: number,
  core: CoreDecisionConfig,
): FillResult {
  const slippageBps = estimateSlippageBps(notionalUsd, token.liquidityUsd, core.slippageBps);
  const dexFeeUsd = notionalUsd * 0.0025;
  const jitoTipUsd = core.jitoTipSol * SOL_EST_PRICE_USD;
  const feesUsd = dexFeeUsd + jitoTipUsd;
  const priceUsd = token.priceUsd * (1 + (slippageBps / 10_000) * 0.25);
  const qty = Math.max(0, notionalUsd - feesUsd) / priceUsd;
  return { priceUsd, qty, notionalUsd, feesUsd, slippageBps, txSignature: null };
}

export function paperSellFill(
  token: TokenSnapshot,
  qty: number,
  currentPrice: number,
  core: CoreDecisionConfig,
): FillResult {
  const grossUsd = qty * currentPrice;
  const slippageBps = estimateSlippageBps(grossUsd, token.liquidityUsd, core.slippageBps);
  const dexFeeUsd = grossUsd * 0.0025;
  const jitoTipUsd = core.jitoTipSol * SOL_EST_PRICE_USD;
  const slippageCostUsd = grossUsd * (slippageBps / 10_000) * 0.35;
  const feesUsd = dexFeeUsd + jitoTipUsd + slippageCostUsd;
  const notionalUsd = Math.max(0, grossUsd - feesUsd);
  return {
    priceUsd: currentPrice,
    qty,
    notionalUsd,
    feesUsd,
    slippageBps,
    txSignature: null,
  };
}

async function jupiterSwap(params: {
  inputMint: string;
  outputMint: string;
  amountRaw: string;
  slippageBps: number;
}): Promise<{ signature: string; outAmount: string }> {
  const rpc = resolveRpcUrl();
  if (!rpc) throw new Error("SOLANA_RPC_URL or ALCHEMY_API_KEY is required for live trading.");
  const keypair = loadKeypair();
  const quote = await getJupiterQuote(params);
  const quoteRaw = (quote.raw ?? quote) as Record<string, unknown>;
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const jupKey = process.env.JUPITER_API_KEY?.trim();
  if (jupKey) headers["x-api-key"] = jupKey;

  const swapRes = await fetch("https://api.jup.ag/swap/v1/swap", {
    method: "POST",
    headers,
    body: JSON.stringify({
      quoteResponse: quoteRaw,
      userPublicKey: keypair.publicKey.toBase58(),
      wrapAndUnwrapSol: true,
      dynamicComputeUnitLimit: true,
    }),
  });
  if (!swapRes.ok) {
    throw new Error(`Jupiter swap build failed (${swapRes.status}).`);
  }
  const swapJson = (await swapRes.json()) as { swapTransaction?: string };
  if (!swapJson.swapTransaction) throw new Error("Jupiter did not return a swap transaction.");

  const tx = VersionedTransaction.deserialize(Buffer.from(swapJson.swapTransaction, "base64"));
  tx.sign([keypair]);
  const connection = new Connection(rpc, "confirmed");
  const signature = await connection.sendRawTransaction(tx.serialize(), {
    skipPreflight: false,
    maxRetries: 3,
  });
  const latest = await connection.getLatestBlockhash("confirmed");
  await connection.confirmTransaction({ signature, ...latest }, "confirmed");
  return { signature, outAmount: String(quote.outAmount ?? "0") };
}

export async function liveBuyFill(
  token: TokenSnapshot,
  notionalUsd: number,
  core: CoreDecisionConfig,
  solPriceUsd: number,
): Promise<FillResult> {
  const solAmount = notionalUsd / Math.max(solPriceUsd, 1);
  const lamports = Math.max(1, Math.floor(solAmount * 1_000_000_000));
  const swapped = await jupiterSwap({
    inputMint: SOL_MINT,
    outputMint: token.address,
    amountRaw: String(lamports),
    slippageBps: core.slippageBps,
  });
  const outAmount = Number(swapped.outAmount);
  const decimalsGuess = outAmount > 1_000_000 ? 6 : 9;
  const qty = outAmount / 10 ** decimalsGuess;
  const priceUsd = qty > 0 ? notionalUsd / qty : token.priceUsd;
  return {
    priceUsd,
    qty,
    notionalUsd,
    feesUsd: core.jitoTipSol * solPriceUsd,
    slippageBps: core.slippageBps,
    txSignature: swapped.signature,
  };
}

export async function liveSellFill(
  token: TokenSnapshot,
  qty: number,
  core: CoreDecisionConfig,
  solPriceUsd: number,
): Promise<FillResult> {
  const rawAmount = Math.max(1, Math.floor(qty * 1_000_000));
  const swapped = await jupiterSwap({
    inputMint: token.address,
    outputMint: SOL_MINT,
    amountRaw: String(rawAmount),
    slippageBps: core.slippageBps,
  });
  const lamports = Number(swapped.outAmount);
  const proceedsSol = lamports / 1_000_000_000;
  const notionalUsd = proceedsSol * solPriceUsd;
  return {
    priceUsd: qty > 0 ? notionalUsd / qty : token.priceUsd,
    qty,
    notionalUsd,
    feesUsd: core.jitoTipSol * solPriceUsd,
    slippageBps: core.slippageBps,
    txSignature: swapped.signature,
  };
}

export async function fetchSolPriceUsd(): Promise<number> {
  try {
    const data = (await fetchJsonWithTimeout(
      "https://api.dexscreener.com/latest/dex/tokens/So11111111111111111111111111111111111111112",
    )) as { pairs?: Array<{ priceUsd?: string; chainId?: string }> };
    const pair = data.pairs?.find((p) => p.chainId === "solana" && Number(p.priceUsd) > 0);
    const price = Number(pair?.priceUsd ?? 0);
    if (price > 0) return price;
  } catch {
    // Fall through to estimate
  }
  return SOL_EST_PRICE_USD;
}
