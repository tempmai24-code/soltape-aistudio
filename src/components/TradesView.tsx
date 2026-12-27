import { useMemo, useState } from 'react';
import { Download, Search } from 'lucide-react';
import { PaperTrade } from '../types';
import {
  csvCell,
  formatPct,
  formatSignedUsd,
  formatTime,
  formatTokenPrice,
  formatUsd,
} from '../utils/format';

interface TradesViewProps {
  trades: PaperTrade[];
  onInspectTrade: (trade: PaperTrade) => void;
  compact?: boolean;
}

export function TradesView({ trades, onInspectTrade, compact = false }: TradesViewProps) {
  const [search, setSearch] = useState('');
  const [sideFilter, setSideFilter] = useState<'ALL' | 'BUY' | 'SELL'>('ALL');
  const [venueFilter, setVenueFilter] = useState<string>('ALL');

  const venues = useMemo(() => {
    const set = new Set<string>(trades.map((t) => t.venue));
    return ['ALL', ...Array.from(set)];
  }, [trades]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return trades.filter((t) => {
      if (sideFilter !== 'ALL' && t.side !== sideFilter) return false;
      if (venueFilter !== 'ALL' && t.venue !== venueFilter) return false;
      if (
        q &&
        !t.symbol.toLowerCase().includes(q) &&
        !t.name.toLowerCase().includes(q) &&
        !t.venue.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [trades, search, sideFilter, venueFilter]);

  const exportCsv = () => {
    const header = [
      'timestamp',
      'side',
      'symbol',
      'venue',
      'priceUsd',
      'notionalUsd',
      'pnlUsd',
      'pnlPct',
      'feesUsd',
      'slippageBps',
      'jitoTipSol',
      'gateLatencyMs',
      'fusionScore',
      'aiVerdict',
    ].join(',');

    const rows = filtered.map((t) =>
      [
        csvCell(new Date(t.timestamp).toISOString()),
        csvCell(t.side),
        csvCell(t.symbol),
        csvCell(t.venue),
        t.priceUsd,
        t.notionalUsd.toFixed(2),
        t.pnlUsd === null ? '' : t.pnlUsd.toFixed(2),
        t.pnlPct === null ? '' : t.pnlPct.toFixed(2),
        t.feesUsd.toFixed(4),
        t.slippageBps,
        t.jitoTipSol.toFixed(4),
        t.gateLatencyMs.toFixed(2),
        t.fusionScore.toFixed(1),
        csvCell(t.aiScore?.verdict ?? ''),
      ].join(',')
    );

    const blob = new Blob([[header, ...rows].join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `soltape-trades-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-xl font-semibold tracking-tight text-[#f3f6f8]">
            Execution ledger
          </h1>
          <p className="mt-0.5 text-xs text-[#8b9aa4] font-mono tabular-nums">
            {filtered.length} fills · click any row to inspect 8-agent votes and Jupiter route
          </p>
        </div>

        <button
          type="button"
          onClick={exportCsv}
          disabled={filtered.length === 0}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[#27333a] bg-[#101518] px-3 py-2 text-xs font-medium text-[#f3f6f8] transition-colors hover:bg-[#151c21] disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Download className="h-3.5 w-3.5" />
          Export CSV
        </button>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="relative min-w-[200px] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#657580]" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter by symbol or venue..."
            className="h-9 w-full rounded-lg border border-[#1d262b] bg-[#101518] pl-9 pr-3 text-xs text-[#f3f6f8] placeholder:text-[#657580] focus:border-[#2c3a42] focus:outline-none"
          />
        </div>

        <div className="flex items-center gap-1 rounded-lg border border-[#1d262b] bg-[#101518] p-1">
          {(['ALL', 'BUY', 'SELL'] as const).map((side) => (
            <button
              key={side}
              type="button"
              onClick={() => setSideFilter(side)}
              className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                sideFilter === side
                  ? 'bg-[#1c262c] text-[#f3f6f8]'
                  : 'text-[#8b9aa4] hover:text-[#f3f6f8]'
              }`}
            >
              {side}
            </button>
          ))}
        </div>

        {venues.length > 2 && (
          <select
            value={venueFilter}
            onChange={(e) => setVenueFilter(e.target.value)}
            className="h-9 rounded-lg border border-[#1d262b] bg-[#101518] px-2.5 text-xs text-[#f3f6f8] focus:border-[#2c3a42] focus:outline-none cursor-pointer"
            aria-label="Filter by DEX venue"
          >
            {venues.map((v) => (
              <option key={v} value={v}>
                {v === 'ALL' ? 'All venues' : v}
              </option>
            ))}
          </select>
        )}
      </div>

      {/* Empty state */}
      {filtered.length === 0 ? (
        <div className="rounded-2xl border border-[#1d262b] bg-[#101518] px-6 py-12 text-center">
          <p className="text-sm font-medium text-[#f3f6f8]">No executions recorded yet</p>
          <p className="mt-1 text-xs text-[#8b9aa4]">
            SolTape fills simulated trades automatically when the 8-agent Core gate crosses your fusion threshold on live Solana pairs.
          </p>
        </div>
      ) : compact ? (
        <div className="divide-y divide-[#1d262b] rounded-2xl border border-[#1d262b] bg-[#101518]">
          {filtered.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => onInspectTrade(t)}
              className="flex w-full items-center justify-between gap-3 px-3.5 py-3 text-left transition-colors hover:bg-[#151c21] cursor-pointer"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2 font-mono text-xs">
                  <span className="text-[#8b9aa4]">{formatTime(t.timestamp)}</span>
                  <span
                    className={`font-semibold ${
                      t.side === 'BUY' ? 'text-[#22c55e]' : 'text-[#f43f5e]'
                    }`}
                  >
                    {t.side}
                  </span>
                  <span className="font-semibold text-[#f3f6f8]">${t.symbol}</span>
                </div>
                <div className="mt-0.5 truncate text-[11px] text-[#8b9aa4]">
                  {t.venue} · {t.summary}
                </div>
              </div>
              <div className="shrink-0 text-right font-mono text-xs tabular-nums">
                {t.pnlUsd !== null ? (
                  <div className={t.pnlUsd >= 0 ? 'text-[#22c55e]' : 'text-[#f43f5e]'}>
                    {formatSignedUsd(t.pnlUsd)}
                  </div>
                ) : (
                  <div className="text-[#d5dee4]">{formatUsd(t.notionalUsd)}</div>
                )}
                <div className="text-[11px] text-[#8b9aa4]">{t.gateLatencyMs.toFixed(1)}ms</div>
              </div>
            </button>
          ))}
        </div>
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-[#1d262b] bg-[#101518]">
          <table className="w-full min-w-[740px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-[#1d262b] text-[#8b9aa4]">
                <th className="px-4 py-3 font-medium">Time</th>
                <th className="px-4 py-3 font-medium">Side</th>
                <th className="px-4 py-3 font-medium">Token</th>
                <th className="px-4 py-3 font-medium">Venue</th>
                <th className="px-4 py-3 text-right font-medium">Price</th>
                <th className="px-4 py-3 text-right font-medium">Notional</th>
                <th className="px-4 py-3 text-right font-medium">PnL</th>
                <th className="px-4 py-3 text-right font-medium">Core</th>
                <th className="px-4 py-3 text-right font-medium">Gate ms</th>
                <th className="px-4 py-3 font-medium">AI</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1d262b] font-mono tabular-nums">
              {filtered.map((t) => (
                <tr
                  key={t.id}
                  onClick={() => onInspectTrade(t)}
                  className="transition-colors hover:bg-[#151c21] cursor-pointer"
                >
                  <td className="px-4 py-2.5 text-[#8b9aa4]">{formatTime(t.timestamp)}</td>
                  <td
                    className={`px-4 py-2.5 font-semibold ${
                      t.side === 'BUY' ? 'text-[#22c55e]' : 'text-[#f43f5e]'
                    }`}
                  >
                    {t.side}
                  </td>
                  <td className="px-4 py-2.5 font-sans font-medium text-[#f3f6f8]">
                    ${t.symbol}
                  </td>
                  <td className="px-4 py-2.5 font-sans text-[#8b9aa4]">{t.venue}</td>
                  <td className="px-4 py-2.5 text-right text-[#d5dee4]">
                    {formatTokenPrice(t.priceUsd)}
                  </td>
                  <td className="px-4 py-2.5 text-right text-[#d5dee4]">
                    {formatUsd(t.notionalUsd)}
                  </td>
                  <td
                    className={`px-4 py-2.5 text-right font-medium ${
                      t.pnlUsd === null
                        ? 'text-[#657580]'
                        : t.pnlUsd >= 0
                          ? 'text-[#22c55e]'
                          : 'text-[#f43f5e]'
                    }`}
                  >
                    {t.pnlUsd === null
                      ? '—'
                      : `${formatSignedUsd(t.pnlUsd)} (${formatPct(t.pnlPct ?? 0)})`}
                  </td>
                  <td className="px-4 py-2.5 text-right text-[#d5dee4]">
                    {t.fusionScore.toFixed(0)}
                  </td>
                  <td className="px-4 py-2.5 text-right text-[#8b9aa4]">
                    {t.gateLatencyMs.toFixed(1)}
                  </td>
                  <td
                    className={`px-4 py-2.5 font-semibold ${
                      !t.aiScore
                        ? 'text-[#657580]'
                        : t.aiScore.verdict === 'BOOST'
                          ? 'text-[#22c55e]'
                          : t.aiScore.verdict === 'VETO'
                            ? 'text-[#f43f5e]'
                            : t.aiScore.verdict === 'CAUTION'
                              ? 'text-[#f59e0b]'
                              : 'text-[#38bdf8]'
                    }`}
                  >
                    {t.aiScore?.verdict ?? '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
