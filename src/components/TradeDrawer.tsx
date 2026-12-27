import { useEffect, useState } from 'react';
import { ExternalLink, Loader2, RefreshCw, ShieldAlert, X } from 'lucide-react';
import {
  AgentConfig,
  AiRiskScore,
  JupiterQuoteResult,
  PaperTrade,
  TokenSnapshot,
} from '../types';
import { formatClock, formatPct, formatSignedUsd, formatTokenPrice, formatUsd } from '../utils/format';

interface TradeDrawerProps {
  trade: PaperTrade | null;
  token?: TokenSnapshot | null;
  agentConfigs: AgentConfig[];
  cachedAiScore?: AiRiskScore;
  onClose: () => void;
  onRequestAiScore: (token: TokenSnapshot, votes: Record<string, number>) => Promise<AiRiskScore | null>;
}

const SOL_MINT = 'So11111111111111111111111111111111111111112';

export function TradeDrawer({
  trade,
  token,
  agentConfigs,
  cachedAiScore,
  onClose,
  onRequestAiScore,
}: TradeDrawerProps) {
  const [quote, setQuote] = useState<JupiterQuoteResult | null>(null);
  const [quoteLoading, setQuoteLoading] = useState(false);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [localAi, setLocalAi] = useState<AiRiskScore | null>(null);

  useEffect(() => {
    setQuote(null);
    setQuoteError(null);
    setAiError(null);
    setLocalAi(null);
  }, [trade?.id]);

  if (!trade) return null;

  const activeAi = localAi ?? cachedAiScore ?? trade.aiScore;

  const fetchQuote = async () => {
    setQuoteLoading(true);
    setQuoteError(null);
    try {
      const res = await fetch(
        `/api/market/quote?inputMint=${SOL_MINT}&outputMint=${encodeURIComponent(trade.address)}&amount=100000000&slippageBps=${trade.slippageBps}`
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Quote unavailable');
      setQuote(data as JupiterQuoteResult);
    } catch (err) {
      setQuoteError(err instanceof Error ? err.message : 'Failed to fetch Jupiter quote.');
    } finally {
      setQuoteLoading(false);
    }
  };

  const runAiScore = async () => {
    const snap: TokenSnapshot = token ?? {
      address: trade.address,
      pairAddress: '',
      symbol: trade.symbol,
      name: trade.name,
      dexId: trade.venue.toLowerCase(),
      venueLabel: trade.venue,
      priceUsd: trade.priceUsd,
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
      pairCreatedAt: trade.timestamp,
      boostAmount: 0,
      hasProfile: true,
      description: '',
      url: trade.pairUrl,
    };

    setAiLoading(true);
    setAiError(null);
    try {
      const score = await onRequestAiScore(snap, trade.agentVotes);
      if (score) setLocalAi(score);
    } catch (err) {
      setAiError(err instanceof Error ? err.message : 'AI evaluation failed.');
    } finally {
      setAiLoading(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/65 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label={`Trade inspection for ${trade.symbol}`}
      onClick={onClose}
    >
      <div
        className="flex h-full w-full max-w-md flex-col border-l border-[#1d262b] bg-[#0c1114] text-[#f3f6f8]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[#1d262b] px-5 py-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2 font-mono text-xs">
              <span
                className={`font-semibold ${
                  trade.side === 'BUY' ? 'text-[#22c55e]' : 'text-[#f43f5e]'
                }`}
              >
                {trade.side}
              </span>
              <span className="text-[#8b9aa4]">·</span>
              <span className="text-[#8b9aa4]">{formatClock(trade.timestamp)}</span>
              <span className="text-[#8b9aa4]">·</span>
              <span className="text-[#8b9aa4]">{trade.venue}</span>
            </div>
            <h2 className="mt-1 font-display text-lg font-semibold truncate">
              ${trade.symbol} <span className="text-sm font-normal text-[#8b9aa4]">{trade.name}</span>
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-9 w-9 items-center justify-center rounded-lg border border-[#1d262b] text-[#8b9aa4] hover:text-[#f3f6f8] cursor-pointer"
            aria-label="Close drawer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto p-5">
          {/* Core execution metrics */}
          <div className="grid grid-cols-2 gap-3 text-xs">
            <div className="rounded-xl border border-[#1d262b] bg-[#101518] p-3">
              <div className="text-[#8b9aa4]">Fill Price</div>
              <div className="mt-1 font-mono text-sm font-semibold tabular-nums">
                {formatTokenPrice(trade.priceUsd)}
              </div>
            </div>
            <div className="rounded-xl border border-[#1d262b] bg-[#101518] p-3">
              <div className="text-[#8b9aa4]">Notional</div>
              <div className="mt-1 font-mono text-sm font-semibold tabular-nums">
                {formatUsd(trade.notionalUsd)}
              </div>
            </div>
            <div className="rounded-xl border border-[#1d262b] bg-[#101518] p-3">
              <div className="text-[#8b9aa4]">Realized PnL</div>
              <div
                className={`mt-1 font-mono text-sm font-semibold tabular-nums ${
                  trade.pnlUsd === null
                    ? 'text-[#8b9aa4]'
                    : trade.pnlUsd >= 0
                      ? 'text-[#22c55e]'
                      : 'text-[#f43f5e]'
                }`}
              >
                {trade.pnlUsd === null
                  ? 'Entry fill'
                  : `${formatSignedUsd(trade.pnlUsd)} (${formatPct(trade.pnlPct ?? 0)})`}
              </div>
            </div>
            <div className="rounded-xl border border-[#1d262b] bg-[#101518] p-3">
              <div className="text-[#8b9aa4]">Gate Latency</div>
              <div className="mt-1 font-mono text-sm font-semibold tabular-nums">
                {trade.gateLatencyMs.toFixed(2)} ms
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-mono tabular-nums text-[#8b9aa4]">
            <span>Fees {formatUsd(trade.feesUsd)}</span>
            <span aria-hidden="true">·</span>
            <span>Slippage {trade.slippageBps} bps</span>
            <span aria-hidden="true">·</span>
            <span>Jito tip {trade.jitoTipSol.toFixed(4)} SOL</span>
            <span aria-hidden="true">·</span>
            <span>Core {trade.fusionScore.toFixed(1)}</span>
          </div>

          {trade.exitReason && (
            <div className="rounded-xl border border-[#1d262b] bg-[#101518] px-3.5 py-2.5 text-xs text-[#d5dee4]">
              Exit trigger: <span className="font-mono text-[#f3f6f8]">{trade.exitReason}</span>
            </div>
          )}

          {/* 8-Agent Vote Breakdown */}
          <div>
            <h3 className="mb-2.5 font-display text-sm font-semibold text-[#f3f6f8]">
              8-Agent Vote Breakdown
            </h3>
            <div className="space-y-2">
              {agentConfigs.map((cfg) => {
                const vote = trade.agentVotes[cfg.id] ?? 0;
                return (
                  <div key={cfg.id} className="flex items-center gap-3 text-xs">
                    <span
                      className="w-12 font-mono font-semibold shrink-0"
                      style={{ color: cfg.color }}
                    >
                      {cfg.label}
                    </span>
                    <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[#1a2227]">
                      <div
                        className="h-full rounded-full"
                        style={{ width: `${Math.min(100, vote)}%`, backgroundColor: cfg.color }}
                      />
                    </div>
                    <span className="w-9 text-right font-mono tabular-nums text-[#d5dee4]">
                      {vote}%
                    </span>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Async AI Risk Assessment */}
          <div className="rounded-xl border border-[#1d262b] bg-[#101518] p-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-display text-sm font-semibold text-[#f3f6f8]">
                Warm-Path AI Risk Score
              </h3>
              <button
                type="button"
                onClick={runAiScore}
                disabled={aiLoading}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#27333a] bg-[#151c21] px-2.5 py-1 text-xs font-medium text-[#f3f6f8] hover:border-[#3a4a54] disabled:opacity-50 cursor-pointer"
              >
                {aiLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                {activeAi ? 'Re-score' : 'Run AI Score'}
              </button>
            </div>

            {aiError && (
              <p className="mt-2.5 flex items-start gap-1.5 text-xs text-[#fda4af]">
                <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                {aiError}
              </p>
            )}

            {activeAi ? (
              <div className="mt-3 space-y-2 text-xs">
                <div className="flex items-center gap-2 font-mono tabular-nums">
                  <span
                    className={`font-semibold ${
                      activeAi.verdict === 'BOOST'
                        ? 'text-[#22c55e]'
                        : activeAi.verdict === 'VETO'
                          ? 'text-[#f43f5e]'
                          : activeAi.verdict === 'CAUTION'
                            ? 'text-[#f59e0b]'
                            : 'text-[#38bdf8]'
                    }`}
                  >
                    {activeAi.verdict}
                  </span>
                  <span className="text-[#8b9aa4]">·</span>
                  <span>Modifier {activeAi.riskModifier.toFixed(2)}×</span>
                  <span className="text-[#8b9aa4]">·</span>
                  <span>Conviction {activeAi.conviction}/100</span>
                </div>
                <p className="leading-relaxed text-[#d5dee4]">{activeAi.reasoning}</p>
                <p className="text-[#8b9aa4]">
                  Primary risk: <span className="text-[#f3f6f8]">{activeAi.keyRisk}</span> · {activeAi.latencyMs}ms
                </p>
              </div>
            ) : (
              <p className="mt-2 text-xs text-[#8b9aa4]">
                Run asynchronous AI scoring to evaluate liquidity resilience, volume sustainability, and rug risk without blocking execution.
              </p>
            )}
          </div>

          {/* Live Jupiter Quote Enrichment */}
          <div className="rounded-xl border border-[#1d262b] bg-[#101518] p-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-display text-sm font-semibold text-[#f3f6f8]">
                Live Jupiter Route Quote
              </h3>
              <button
                type="button"
                onClick={fetchQuote}
                disabled={quoteLoading}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#27333a] bg-[#151c21] px-2.5 py-1 text-xs font-medium text-[#f3f6f8] hover:border-[#3a4a54] disabled:opacity-50 cursor-pointer"
              >
                {quoteLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                Fetch 0.1 SOL
              </button>
            </div>
            {quoteError && <p className="mt-2 text-xs text-[#fda4af]">{quoteError}</p>}
            {quote ? (
              <div className="mt-3 space-y-1.5 font-mono text-xs tabular-nums text-[#d5dee4]">
                <div>Endpoint: {quote.endpoint}</div>
                <div>Price impact: {(quote.priceImpactPct * 100).toFixed(3)}%</div>
                <div>Quote latency: {quote.quoteLatencyMs} ms {quote.cached ? '(cached)' : ''}</div>
                {quote.routes.length > 0 && (
                  <div className="text-[#8b9aa4]">Path: {quote.routes.join(' → ')}</div>
                )}
              </div>
            ) : (
              <p className="mt-2 text-xs text-[#8b9aa4]">
                Query Jupiter live routing for 0.1 SOL → ${trade.symbol} to verify actual slippage and route hops.
              </p>
            )}
          </div>
        </div>

        <div className="flex items-center justify-between gap-3 border-t border-[#1d262b] px-5 py-3 text-xs">
          <span className="font-mono text-[#8b9aa4] truncate">
            {trade.address.slice(0, 6)}...{trade.address.slice(-6)}
          </span>
          {trade.pairUrl && (
            <a
              href={trade.pairUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-medium text-[#22c55e] hover:underline whitespace-nowrap shrink-0"
            >
              DexScreener <ExternalLink className="h-3.5 w-3.5" />
            </a>
          )}
        </div>
      </div>
    </div>
  );
}
