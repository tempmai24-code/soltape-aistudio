import {
  AUTOMATION_UPGRADES,
  DEPLOYMENT_CHECKLIST,
  INFRA_PROVIDERS,
  JITO_REGIONS,
  STACK_MATRIX,
} from '../data/blueprint';
import { Server, ShieldCheck, Cpu, Globe2 } from 'lucide-react';

export function BlueprintView() {
  return (
    <div className="space-y-8">
      <header className="max-w-3xl">
        <h1 className="font-display text-2xl font-semibold tracking-tight text-[#f3f6f8]">
          Production HFT architecture & latency blueprint
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-[#8b9aa4]">
          SolTape runs in the browser on live DexScreener and Jupiter feeds with zero risk. Below is the complete blueprint to evolve this exact 8-agent-to-1-core model into a sub-second Solana execution engine using Rust, Yellowstone gRPC, and Jito regional bundles.
        </p>
      </header>

      {/* ASCII Architecture Diagram */}
      <section className="rounded-2xl border border-[#1d262b] bg-[#101518] p-4 sm:p-5">
        <div className="mb-3 flex items-center gap-2">
          <Cpu className="h-4 w-4 text-[#22c55e]" />
          <h2 className="font-display text-base font-semibold text-[#f3f6f8]">
            Hot / Warm / Cold Path Separation
          </h2>
        </div>
        <pre className="overflow-x-auto rounded-xl border border-[#1d262b] bg-[#070a0c] p-4 font-mono text-[11px] sm:text-xs leading-relaxed text-[#c9d6de]">
{`Solana Validators ──(Yellowstone gRPC / Jito ShredStream, <10ms)──┐
                                                                  ▼
┌─────────────────────────────────────────────────────────────────────┐
│ HOT PATH  (Rust / Tokio · <100µs · Zero LLM Calls)                  │
│   IDL Decoder (Pump.fun / Raydium / Jupiter)                        │
│     → 8 Concurrent Workers (FEED RANK SURGE ALPHA COPY HOLD WHALE DEV)
│     → Core Rule Gate (weighted score × cached AI Risk Modifier)     │
│     → Pre-Built Tx Signer (cached blockhash + ALT lookup tables)    │
└─────────────────────────┬───────────────────────────────────────────┘
                          │ Multi-Path Transaction Race
             ┌────────────┴────────────┐
             ▼                         ▼
  Jito Regional Block Engine     SWQoS Staked RPC Sender
  (FRA / AMS / NY / SLC / TYO)   (Helius / Triton direct)

┌─────────────────────────────────────────────────────────────────────┐
│ WARM / COLD PATH  (Async Out-of-Band Workers)                       │
│   • Gemini / ONNX scores token metadata, rug clusters & boosts      │
│   • Publishes AI Risk Modifiers back to shared memory / Redis       │
│   • ClickHouse archives raw slot events for strategy replay         │
└─────────────────────────────────────────────────────────────────────┘`}
        </pre>
      </section>

      {/* Better Ideas for DEX Automation */}
      <section className="space-y-3">
        <h2 className="font-display text-base font-semibold text-[#f3f6f8]">
          Six upgrades over naive DEX trading bots
        </h2>
        <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
          {AUTOMATION_UPGRADES.map((item) => (
            <article
              key={item.problem}
              className="flex flex-col rounded-2xl border border-[#1d262b] bg-[#101518] p-4"
            >
              <div className="flex items-center justify-between text-[11px] font-mono">
                <span className="text-[#8b9aa4]">Upgrade</span>
                <span
                  className={
                    item.priority === 'Critical'
                      ? 'text-[#f43f5e]'
                      : item.priority === 'High'
                        ? 'text-[#f59e0b]'
                        : 'text-[#38bdf8]'
                  }
                >
                  {item.priority}
                </span>
              </div>
              <h3 className="mt-2 text-sm font-semibold leading-snug text-[#f3f6f8]">
                {item.solution}
              </h3>
              <p className="mt-2 text-xs leading-relaxed text-[#8b9aa4]">
                Replaces: {item.problem}
              </p>
              <p className="mt-auto pt-3 text-xs font-medium text-[#22c55e]">{item.impact}</p>
            </article>
          ))}
        </div>
      </section>

      {/* Tech Stack Matrix */}
      <section className="space-y-3">
        <h2 className="font-display text-base font-semibold text-[#f3f6f8]">
          Tech stack: interactive cockpit vs production HFT
        </h2>
        <div className="overflow-x-auto rounded-2xl border border-[#1d262b] bg-[#101518]">
          <table className="w-full min-w-[680px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-[#1d262b] text-[#8b9aa4]">
                <th className="px-4 py-3 font-medium">Layer</th>
                <th className="px-4 py-3 font-medium">SolTape Cockpit (Live Here)</th>
                <th className="px-4 py-3 font-medium">Production HFT Stack</th>
                <th className="px-4 py-3 font-medium">Why It Matters</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1d262b]">
              {STACK_MATRIX.map((row) => (
                <tr key={row.layer}>
                  <td className="px-4 py-3 font-medium text-[#f3f6f8] whitespace-nowrap">
                    {row.layer}
                  </td>
                  <td className="px-4 py-3 text-[#8b9aa4]">{row.cockpitApp}</td>
                  <td className="px-4 py-3 font-mono text-[11px] text-[#22c55e]">
                    {row.productionHft}
                  </td>
                  <td className="px-4 py-3 text-[#d5dee4]">{row.whyItMatters}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Jito Block Engine Regions */}
      <section className="space-y-3">
        <div className="flex items-center gap-2">
          <Globe2 className="h-4 w-4 text-[#38bdf8]" />
          <h2 className="font-display text-base font-semibold text-[#f3f6f8]">
            Jito Block Engine co-location regions & local RTT benchmarks
          </h2>
        </div>
        <div className="overflow-x-auto rounded-2xl border border-[#1d262b] bg-[#101518]">
          <table className="w-full min-w-[660px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-[#1d262b] text-[#8b9aa4]">
                <th className="px-4 py-3 font-medium">Region</th>
                <th className="px-4 py-3 font-medium">Endpoint</th>
                <th className="px-4 py-3 text-right font-medium">Co-Lo RTT</th>
                <th className="px-4 py-3 font-medium">Best Strategic Use</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1d262b]">
              {JITO_REGIONS.map((r) => (
                <tr key={r.region}>
                  <td className="px-4 py-3 font-medium text-[#f3f6f8] whitespace-nowrap">
                    {r.region}
                  </td>
                  <td className="px-4 py-3 font-mono text-[11px] text-[#8b9aa4]">{r.endpoint}</td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums text-[#22c55e] whitespace-nowrap">
                    {r.rttMs}
                  </td>
                  <td className="px-4 py-3 text-[#d5dee4]">{r.bestUse}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Hosting & RPC Providers */}
      <section className="space-y-3">
        <div className="flex items-center gap-2">
          <Server className="h-4 w-4 text-[#a855f7]" />
          <h2 className="font-display text-base font-semibold text-[#f3f6f8]">
            Recommended hosting, gRPC data & MEV providers
          </h2>
        </div>
        <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
          {INFRA_PROVIDERS.map((p) => (
            <div
              key={p.name}
              className="rounded-2xl border border-[#1d262b] bg-[#101518] p-4"
            >
              <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-[#8b9aa4]">
                <span>{p.category}</span>
              </div>
              <h3 className="mt-1.5 font-display text-sm font-semibold text-[#f3f6f8]">
                {p.name}
              </h3>
              <p className="mt-1 font-mono text-[11px] text-[#38bdf8]">{p.regions}</p>
              <p className="mt-2 text-xs leading-relaxed text-[#8b9aa4]">{p.strength}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Deployment checklist */}
      <section className="rounded-2xl border border-[#1d262b] bg-[#101518] p-5">
        <div className="mb-3 flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 text-[#22c55e]" />
          <h2 className="font-display text-base font-semibold text-[#f3f6f8]">
            Pre-live HFT infrastructure checklist
          </h2>
        </div>
        <ul className="space-y-2 text-xs leading-relaxed text-[#d5dee4]">
          {DEPLOYMENT_CHECKLIST.map((line, i) => (
            <li key={line} className="flex items-start gap-2.5">
              <span className="font-mono text-[#22c55e] tabular-nums">
                {String(i + 1).padStart(2, '0')}.
              </span>
              <span>{line}</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
