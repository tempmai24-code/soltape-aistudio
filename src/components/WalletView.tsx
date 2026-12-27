import { useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { Position } from '../types';
import { formatPct, formatSignedUsd, formatTokenPrice, formatUsd } from '../utils/format';

interface WalletViewProps {
  startingCapitalUsd: number;
  cashUsd: number;
  positions: Position[];
  onClosePosition: (positionId: string, reason: string) => void;
  onResetSession: (newCapital: number) => void;
  compact?: boolean;
}

const CAPITAL_PRESETS = [500, 2500, 10000, 50000];

export function WalletView({
  startingCapitalUsd,
  cashUsd,
  positions,
  onClosePosition,
  onResetSession,
  compact = false,
}: WalletViewProps) {
  const [selectedCapital, setSelectedCapital] = useState(startingCapitalUsd);
  const [confirmReset, setConfirmReset] = useState(false);

  const openValueUsd = positions.reduce((sum, p) => sum + p.qty * p.currentPrice, 0);
  const totalEquity = cashUsd + openValueUsd;
  const totalPnl = totalEquity - startingCapitalUsd;
  const roiPct = startingCapitalUsd > 0 ? (totalPnl / startingCapitalUsd) * 100 : 0;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-xl font-semibold tracking-tight text-[#f3f6f8]">
          Paper wallet & open bags
        </h1>
        <p className="mt-0.5 text-xs text-[#8b9aa4]">
          Server-side vault marked to live Solana prices. Paper mode stays on until live trading is explicitly enabled.
        </p>
      </div>

      {/* Portfolio summary */}
      <div className={`grid gap-3 ${compact ? 'grid-cols-2' : 'grid-cols-2 lg:grid-cols-4'}`}>
        <SummaryMetric label="Total equity" value={formatUsd(totalEquity)} />
        <SummaryMetric label="Available cash" value={formatUsd(cashUsd)} />
        <SummaryMetric label="In open bags" value={formatUsd(openValueUsd)} />
        <SummaryMetric
          label="Net PnL"
          value={`${formatSignedUsd(totalPnl)} (${formatPct(roiPct)})`}
          tone={totalPnl >= 0 ? 'profit' : 'loss'}
        />
      </div>

      {/* Open positions */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="font-display text-sm sm:text-base font-semibold text-[#f3f6f8]">
            Open positions ({positions.length})
          </h2>
          {positions.length > 0 && (
            <button
              type="button"
              onClick={() => {
                for (const p of positions) {
                  onClosePosition(p.id, 'Manual close all');
                }
              }}
              className="text-xs font-medium text-[#f43f5e] hover:underline cursor-pointer"
            >
              Close all
            </button>
          )}
        </div>

        {positions.length === 0 ? (
          <div className="rounded-2xl border border-[#1d262b] bg-[#101518] px-6 py-10 text-center">
            <p className="text-sm font-medium text-[#f3f6f8]">All capital in cash</p>
            <p className="mt-1 text-xs text-[#8b9aa4]">
              New paper entries open automatically when the Core engine approves a live Solana signal.
            </p>
          </div>
        ) : (
          <div className={`grid gap-3 ${compact ? 'grid-cols-1' : 'md:grid-cols-2'}`}>
            {positions.map((pos) => {
              const markUsd = pos.qty * pos.currentPrice;
              const unrealizedUsd = markUsd - pos.costUsd;
              const unrealizedPct = pos.costUsd > 0 ? (unrealizedUsd / pos.costUsd) * 100 : 0;

              return (
                <div
                  key={pos.id}
                  className="rounded-2xl border border-[#1d262b] bg-[#101518] p-4"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-display text-base font-semibold text-[#f3f6f8]">
                          ${pos.token.symbol}
                        </span>
                        <span className="font-mono text-[11px] text-[#8b9aa4]">{pos.venue}</span>
                      </div>
                      <div className="mt-0.5 text-xs text-[#8b9aa4] truncate max-w-[200px]">
                        {pos.reason}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => onClosePosition(pos.id, 'Manual sell')}
                      className="rounded-lg border border-[#f43f5e]/35 bg-[#f43f5e]/10 px-3 py-1.5 text-xs font-semibold text-[#fda4af] transition-colors hover:bg-[#f43f5e]/20 whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      Sell now
                    </button>
                  </div>

                  <div className="mt-4 grid grid-cols-3 gap-2 border-t border-[#1d262b] pt-3 font-mono text-xs tabular-nums">
                    <div>
                      <div className="text-[11px] text-[#8b9aa4]">Entry</div>
                      <div className="mt-0.5 text-[#d5dee4]">{formatTokenPrice(pos.entryPrice)}</div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#8b9aa4]">Mark</div>
                      <div className="mt-0.5 text-[#f3f6f8]">{formatTokenPrice(pos.currentPrice)}</div>
                    </div>
                    <div className="text-right">
                      <div className="text-[11px] text-[#8b9aa4]">Unrealized</div>
                      <div
                        className={`mt-0.5 font-semibold ${
                          unrealizedUsd >= 0 ? 'text-[#22c55e]' : 'text-[#f43f5e]'
                        }`}
                      >
                        {formatSignedUsd(unrealizedUsd)} ({formatPct(unrealizedPct)})
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Session Reset */}
      <section className="rounded-2xl border border-[#1d262b] bg-[#101518] p-4 sm:p-5">
        <h2 className="font-display text-sm sm:text-base font-semibold text-[#f3f6f8]">
          Reset paper session
        </h2>
        <p className="mt-1 text-xs text-[#8b9aa4]">
          Choose a starting bankroll to clear the trade ledger and begin a fresh simulation.
        </p>

        <div className="mt-4 flex flex-wrap items-center gap-2">
          {CAPITAL_PRESETS.map((amount) => (
            <button
              key={amount}
              type="button"
              onClick={() => setSelectedCapital(amount)}
              className={`rounded-lg border px-3 py-1.5 font-mono text-xs font-medium tabular-nums transition-colors cursor-pointer ${
                selectedCapital === amount
                  ? 'border-[#22c55e] bg-[#22c55e]/15 text-[#22c55e]'
                  : 'border-[#1d262b] bg-[#151c21] text-[#d5dee4] hover:border-[#2c3a42]'
              }`}
            >
              {formatUsd(amount, false).replace('.00', '')}
            </button>
          ))}
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-3">
          {confirmReset ? (
            <>
              <button
                type="button"
                onClick={() => {
                  onResetSession(selectedCapital);
                  setConfirmReset(false);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#f43f5e] px-3.5 py-2 text-xs font-semibold text-white hover:opacity-90 cursor-pointer"
              >
                Confirm reset to {formatUsd(selectedCapital).replace('.00', '')}
              </button>
              <button
                type="button"
                onClick={() => setConfirmReset(false)}
                className="rounded-lg border border-[#27333a] px-3 py-2 text-xs text-[#8b9aa4] hover:text-[#f3f6f8] cursor-pointer"
              >
                Cancel
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmReset(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#27333a] bg-[#151c21] px-3.5 py-2 text-xs font-medium text-[#f3f6f8] hover:border-[#3a4a54] cursor-pointer"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Reset session
            </button>
          )}
        </div>
      </section>
    </div>
  );
}

function SummaryMetric({
  label,
  value,
  tone = 'default',
}: {
  label: string;
  value: string;
  tone?: 'default' | 'profit' | 'loss';
}) {
  return (
    <div className="rounded-2xl border border-[#1d262b] bg-[#101518] p-4">
      <div className="text-xs text-[#8b9aa4]">{label}</div>
      <div
        className={`mt-1 font-mono text-sm sm:text-base font-semibold tabular-nums ${
          tone === 'profit'
            ? 'text-[#22c55e]'
            : tone === 'loss'
              ? 'text-[#f43f5e]'
              : 'text-[#f3f6f8]'
        }`}
      >
        {value}
      </div>
    </div>
  );
}
