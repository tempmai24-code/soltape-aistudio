export interface AutomationUpgrade {
  problem: string;
  solution: string;
  impact: string;
  priority: 'Critical' | 'High' | 'Medium';
}

export interface StackRow {
  layer: string;
  cockpitApp: string;
  productionHft: string;
  whyItMatters: string;
}

export interface JitoRegion {
  region: string;
  endpoint: string;
  rttMs: string;
  bestUse: string;
  tier: 'Primary' | 'Secondary' | 'APAC';
}

export interface ProviderCard {
  name: string;
  category: 'Bare-Metal Host' | 'gRPC / RPC' | 'MEV / Landing';
  regions: string;
  strength: string;
}

export const AUTOMATION_UPGRADES: AutomationUpgrade[] = [
  {
    problem: 'LLM calls sitting inside the buy/sell execution loop (500–2,500ms lag)',
    solution: 'Hot / Warm / Cold Path Split: deterministic rules trade in <5ms; async AI updates a cached risk modifier every few seconds.',
    impact: 'Eliminates missed Solana slots and stale fills during viral launches.',
    priority: 'Critical',
  },
  {
    problem: 'Single RPC endpoint dropping transactions under congestion',
    solution: 'Multi-Path Transaction Racing: submit simultaneously via Jito Block Engine bundles and Stake-Weighted QoS (SWQoS) direct RPC.',
    impact: 'Substantially higher landing rates when Raydium and Pump.fun spike.',
    priority: 'Critical',
  },
  {
    problem: 'Static slippage and flat priority-fee tips overpaying or failing',
    solution: 'Dynamic Slippage & Tip Curve: scale Jito tips by expected EV and trailing p75–p90 landed priority fee percentile, capped as % of size.',
    impact: 'Protects net edge on small trades while winning competitive slots.',
    priority: 'High',
  },
  {
    problem: 'Sniping honeypots, mintable supplies, or bundled dev wallets',
    solution: 'Pre-Trade Simulation Gate: verify mint/freeze authority revoked, LP burn status, swap simulation, and top-10 holder concentration before signing.',
    impact: 'Filters out the majority of instant-rug token launches before capital enters.',
    priority: 'Critical',
  },
  {
    problem: 'Flat all-in sizing and rigid single exit targets',
    solution: 'Liquidity-Capped Fractional Sizing + Ladder TP / Trailing Stop: scale out progressively and trail peak price automatically.',
    impact: 'Preserves equity curve through volatile meme-coin drawdowns.',
    priority: 'High',
  },
  {
    problem: 'Tuning weights blind without historical slot verification',
    solution: 'Event-Sourced Tape Replay: archive raw gRPC events in columnar storage to backtest rule weights on exact past slots.',
    impact: 'Prevents curve-fitting live capital to recent outliers.',
    priority: 'Medium',
  },
];

export const STACK_MATRIX: StackRow[] = [
  {
    layer: 'Execution Core',
    cockpitApp: 'Express + TypeScript simulation loop',
    productionHft: 'Rust (Tokio, DashMap, lock-free ring buffers)',
    whyItMatters: 'Zero garbage-collection pauses and sub-100µs signal routing.',
  },
  {
    layer: 'Chain Data Feed',
    cockpitApp: 'DexScreener REST (300/60 RPM public)',
    productionHft: 'Yellowstone gRPC (Geyser) + Jito ShredStream',
    whyItMatters: 'Streams pool state in <10ms vs 200–400ms WebSocket/HTTP lag.',
  },
  {
    layer: 'DEX Routing',
    cockpitApp: 'Jupiter Swap v2/v1 quote proxy',
    productionHft: 'Direct Raydium / Pump.fun instructions + Jupiter fallback',
    whyItMatters: 'Saves extra HTTP hop and tightens compute-unit budgets.',
  },
  {
    layer: 'Tx Submission',
    cockpitApp: 'Paper fill engine with fee & impact model',
    productionHft: 'Jito regional bundles + SWQoS staked RPC racing',
    whyItMatters: 'Atomic bundle protection and guaranteed leader packet quota.',
  },
  {
    layer: 'AI Intelligence',
    cockpitApp: 'Server-side Gemini Interactions API (gemini-helium)',
    productionHft: 'Async worker updating cached AI Risk Modifiers + ONNX models',
    whyItMatters: 'Adds rug/narrative context without blocking execution latency.',
  },
  {
    layer: 'State & Replay',
    cockpitApp: 'Browser localStorage + server TTL cache',
    productionHft: 'DragonflyDB / Redis hot cache + ClickHouse slot archive',
    whyItMatters: 'Fast state lookup plus reproducible historical backtests.',
  },
  {
    layer: 'Operator Cockpit',
    cockpitApp: 'React 19 + Tailwind v4 + live SVG charts',
    productionHft: 'Same cockpit fed by binary WebSocket / SSE telemetry',
    whyItMatters: 'Zero-reload live monitoring, overrides, and risk controls.',
  },
];

export const JITO_REGIONS: JitoRegion[] = [
  {
    region: 'Salt Lake City (US)',
    endpoint: 'slc.mainnet.block-engine.jito.wtf',
    rttMs: '0.09 – 0.11 ms',
    bestUse: 'Dense US validator corridor with lowest domestic jitter.',
    tier: 'Primary',
  },
  {
    region: 'New York (US)',
    endpoint: 'ny.mainnet.block-engine.jito.wtf',
    rttMs: '0.10 – 0.12 ms',
    bestUse: 'Cross-venue CEX/DEX arbitrage adjacent to Equinix NY4.',
    tier: 'Primary',
  },
  {
    region: 'Amsterdam (EU)',
    endpoint: 'amsterdam.mainnet.block-engine.jito.wtf',
    rttMs: '0.12 – 0.22 ms',
    bestUse: 'Core European Solana searcher and validator cluster.',
    tier: 'Primary',
  },
  {
    region: 'Frankfurt (EU)',
    endpoint: 'frankfurt.mainnet.block-engine.jito.wtf',
    rttMs: '0.16 – 0.22 ms',
    bestUse: 'Highest EU bare-metal hosting density and direct peering.',
    tier: 'Primary',
  },
  {
    region: 'London (UK)',
    endpoint: 'london.mainnet.block-engine.jito.wtf',
    rttMs: '0.20 – 0.25 ms',
    bestUse: 'Secondary European failover and UK liquidity routes.',
    tier: 'Secondary',
  },
  {
    region: 'Tokyo (APAC)',
    endpoint: 'tokyo.mainnet.block-engine.jito.wtf',
    rttMs: '0.76 – 0.78 ms',
    bestUse: 'Asian-session momentum trading and APAC validator proximity.',
    tier: 'APAC',
  },
];

export const INFRA_PROVIDERS: ProviderCard[] = [
  {
    name: 'Latitude.sh',
    category: 'Bare-Metal Host',
    regions: 'Frankfurt · Amsterdam · NY · Tokyo',
    strength: 'Low-jitter dedicated bare metal with predictable single-tenant NICs.',
  },
  {
    name: 'Cherry Servers / OVHcloud',
    category: 'Bare-Metal Host',
    regions: 'Frankfurt · Amsterdam · London',
    strength: 'Cost-effective EU bare-metal boxes close to major validator ASNs.',
  },
  {
    name: 'OrbitFlare / RPC Fast',
    category: 'Bare-Metal Host',
    regions: 'FRA · AMS · NY · SLC · TYO',
    strength: 'Crypto-native hosts bundled with Jito ShredStream & cross-connects.',
  },
  {
    name: 'Triton One',
    category: 'gRPC / RPC',
    regions: 'Global co-located clusters',
    strength: 'Maintains Yellowstone gRPC; raw throughput with minimal filtering lag.',
  },
  {
    name: 'Helius (LaserStream + Sender)',
    category: 'gRPC / RPC',
    regions: 'EU · US East/West · APAC',
    strength: 'Yellowstone-compatible gRPC stream paired with low-latency tx routing.',
  },
  {
    name: 'Shyft',
    category: 'gRPC / RPC',
    regions: 'US · EU · Asia',
    strength: 'High-volume Geyser streams tailored for Pump.fun and Raydium tracking.',
  },
  {
    name: 'Jito Block Engine + SWQoS',
    category: 'MEV / Landing',
    regions: '6 global regional engines',
    strength: 'Atomic bundle auction plus staked-QoS fallback path racing.',
  },
];

export const DEPLOYMENT_CHECKLIST: string[] = [
  'Run dual-region active-passive failover (e.g., Frankfurt primary + Amsterdam standby) with automatic engine health checks.',
  'Use dedicated bare metal with CPU frequency scaling locked to performance and pinned Tokio worker threads.',
  'Enable NTP/PTP clock synchronization to measure true slot-to-fill latency without drift.',
  'Pre-cache recent blockhashes and Address Lookup Tables (ALTs) in memory before signing swap transactions.',
  'Avoid serverless or shared container PaaS for the execution core due to cold starts and noisy-neighbor jitter.',
  'Start in shadow/paper mode against live gRPC streams for 7+ days before enabling capped live wallet keys.',
];
