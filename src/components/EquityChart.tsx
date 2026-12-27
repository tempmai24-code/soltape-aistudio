import { useMemo, useState } from 'react';
import { EquityPoint } from '../types';
import { formatClock, formatSignedUsd, formatUsd } from '../utils/format';

interface EquityChartProps {
  history: EquityPoint[];
  startingCapital: number;
  compact?: boolean;
}

export function EquityChart({ history, startingCapital, compact = false }: EquityChartProps) {
  const [seriesMode, setSeriesMode] = useState<'value' | 'putIn'>('value');
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const width = 640;
  const height = compact ? 148 : 200;
  const padX = 8;
  const padTop = 18;
  const padBottom = 10;

  const points = useMemo(() => {
    if (history.length >= 2) return history;
    const now = Date.now();
    return [
      { timestamp: now - 60_000, valueUsd: startingCapital, putInUsd: startingCapital },
      { timestamp: now, valueUsd: startingCapital, putInUsd: startingCapital },
    ];
  }, [history, startingCapital]);

  const { linePath, areaPath, coords, minVal, maxVal, isProfit } = useMemo(() => {
    const vals = points.map((p) => (seriesMode === 'value' ? p.valueUsd : p.putInUsd));
    const baseline = startingCapital;
    const rawMin = Math.min(...vals, baseline);
    const rawMax = Math.max(...vals, baseline);
    const spread = Math.max(rawMax - rawMin, baseline * 0.015, 5);
    const min = rawMin - spread * 0.14;
    const max = rawMax + spread * 0.18;

    const plotW = width - padX * 2;
    const plotH = height - padTop - padBottom;

    const mapped = points.map((p, i) => {
      const val = seriesMode === 'value' ? p.valueUsd : p.putInUsd;
      const x = padX + (i / Math.max(1, points.length - 1)) * plotW;
      const y = padTop + (1 - (val - min) / Math.max(1e-6, max - min)) * plotH;
      return { x, y, val, point: p };
    });

    const d = mapped
      .map((c, i) => {
        if (i === 0) return `M ${c.x.toFixed(1)} ${c.y.toFixed(1)}`;
        const prev = mapped[i - 1];
        const midX = (prev.x + c.x) / 2;
        return `C ${midX.toFixed(1)} ${prev.y.toFixed(1)}, ${midX.toFixed(1)} ${c.y.toFixed(1)}, ${c.x.toFixed(1)} ${c.y.toFixed(1)}`;
      })
      .join(' ');

    const last = mapped[mapped.length - 1];
    const first = mapped[0];
    const area = `${d} L ${last.x.toFixed(1)} ${height} L ${first.x.toFixed(1)} ${height} Z`;

    const lastVal = vals[vals.length - 1] ?? baseline;
    return {
      linePath: d,
      areaPath: area,
      coords: mapped,
      minVal: min,
      maxVal: max,
      isProfit: lastVal >= baseline,
    };
  }, [points, seriesMode, startingCapital, height]);

  const active = hoverIdx !== null && coords[hoverIdx] ? coords[hoverIdx] : null;
  const strokeColor = seriesMode === 'putIn' ? '#8b9aa4' : isProfit ? '#22c55e' : '#f43f5e';
  const fillId = seriesMode === 'putIn' ? 'soltapePutInFill' : isProfit ? 'soltapeProfitFill' : 'soltapeLossFill';

  const startLabel = formatClock(points[0].timestamp).slice(0, 5);
  const endLabel = formatClock(points[points.length - 1].timestamp).slice(0, 5);
  const baselineY =
    padTop +
    (1 - (startingCapital - minVal) / Math.max(1e-6, maxVal - minVal)) *
      (height - padTop - padBottom);

  return (
    <div className="w-full select-none">
      <div className="relative">
        {active && (
          <div className="pointer-events-none absolute top-1 left-2 z-10 flex items-center gap-3 rounded-lg border border-[#27333a] bg-[#0b1013]/95 px-2.5 py-1 text-xs font-mono tabular-nums">
            <span className="text-[#8b9aa4]">{formatClock(active.point.timestamp)}</span>
            <span className="text-[#f3f6f8] font-medium">{formatUsd(active.val)}</span>
            {seriesMode === 'value' && (
              <span className={active.val >= startingCapital ? 'text-[#22c55e]' : 'text-[#f43f5e]'}>
                {formatSignedUsd(active.val - startingCapital)}
              </span>
            )}
          </div>
        )}

        <svg
          viewBox={`0 0 ${width} ${height}`}
          className={`w-full overflow-visible ${compact ? 'h-[148px]' : 'h-[200px]'}`}
          role="img"
          aria-label="Session equity curve"
          onMouseLeave={() => setHoverIdx(null)}
          onMouseMove={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const relX = (e.clientX - rect.left) / Math.max(1, rect.width);
            const idx = Math.round(relX * (coords.length - 1));
            setHoverIdx(Math.max(0, Math.min(coords.length - 1, idx)));
          }}
        >
          <defs>
            <linearGradient id="soltapeProfitFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#22c55e" stopOpacity="0.28" />
              <stop offset="100%" stopColor="#22c55e" stopOpacity="0.01" />
            </linearGradient>
            <linearGradient id="soltapeLossFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#f43f5e" stopOpacity="0.25" />
              <stop offset="100%" stopColor="#f43f5e" stopOpacity="0.01" />
            </linearGradient>
            <linearGradient id="soltapePutInFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#8b9aa4" stopOpacity="0.18" />
              <stop offset="100%" stopColor="#8b9aa4" stopOpacity="0.01" />
            </linearGradient>
          </defs>

          {/* Subtle starting capital baseline */}
          <line
            x1={padX}
            y1={baselineY}
            x2={width - padX}
            y2={baselineY}
            stroke="#27333a"
            strokeWidth="1"
            strokeDasharray="3 5"
          />

          <path d={areaPath} fill={`url(#${fillId})`} />
          <path
            d={linePath}
            fill="none"
            stroke={strokeColor}
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />

          {active && (
            <>
              <line
                x1={active.x}
                y1={padTop}
                x2={active.x}
                y2={height}
                stroke="#3a4a54"
                strokeWidth="1"
                strokeDasharray="3 3"
              />
              <circle
                cx={active.x}
                cy={active.y}
                r="4"
                fill={strokeColor}
                stroke="#070a0c"
                strokeWidth="2"
              />
            </>
          )}
        </svg>
      </div>

      {/* Bottom axis & value / put-in segmented underline toggle matching reference */}
      <div className="mt-2 border-t border-[#1d262b] pt-2">
        <div className="grid grid-cols-4 items-center text-xs">
          <span className="font-mono tabular-nums text-[#8b9aa4]">{startLabel}</span>
          <button
            type="button"
            onClick={() => setSeriesMode('value')}
            className={`relative pb-1 text-center font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              seriesMode === 'value' ? 'text-[#f3f6f8]' : 'text-[#8b9aa4] hover:text-[#f3f6f8]'
            }`}
          >
            value
            {seriesMode === 'value' && (
              <span
                className="absolute inset-x-1 -top-[9px] h-[2px] rounded-full"
                style={{ backgroundColor: isProfit ? '#22c55e' : '#f43f5e' }}
              />
            )}
          </button>
          <button
            type="button"
            onClick={() => setSeriesMode('putIn')}
            className={`relative pb-1 text-center font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              seriesMode === 'putIn' ? 'text-[#f3f6f8]' : 'text-[#8b9aa4] hover:text-[#f3f6f8]'
            }`}
          >
            put in
            {seriesMode === 'putIn' && (
              <span className="absolute inset-x-1 -top-[9px] h-[2px] rounded-full bg-[#8b9aa4]" />
            )}
          </button>
          <span className="text-right font-mono tabular-nums text-[#8b9aa4]">{endLabel}</span>
        </div>
      </div>
    </div>
  );
}
