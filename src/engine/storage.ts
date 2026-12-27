import { SessionState } from '../types';
import { DEFAULT_AGENT_CONFIGS, DEFAULT_CORE_CONFIG } from './agents';

const STORAGE_KEY = 'soltape_paper_session_v1';

export function createFreshSession(startingCapitalUsd = 500): SessionState {
  const now = Date.now();
  return {
    startingCapitalUsd,
    cashUsd: startingCapitalUsd,
    startedAt: now,
    totalSignals: 0,
    wins: 0,
    losses: 0,
    positions: [],
    trades: [],
    equityHistory: [
      {
        timestamp: now - 60_000,
        valueUsd: startingCapitalUsd,
        putInUsd: startingCapitalUsd,
      },
      {
        timestamp: now,
        valueUsd: startingCapitalUsd,
        putInUsd: startingCapitalUsd,
      },
    ],
    agentConfigs: DEFAULT_AGENT_CONFIGS.map((cfg) => ({ ...cfg })),
    coreConfig: { ...DEFAULT_CORE_CONFIG },
    aiScoresByMint: {},
  };
}

export function loadSession(): SessionState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return createFreshSession();
    const parsed = JSON.parse(raw) as Partial<SessionState>;
    if (
      typeof parsed.startingCapitalUsd !== 'number' ||
      typeof parsed.cashUsd !== 'number' ||
      !Array.isArray(parsed.agentConfigs) ||
      !parsed.coreConfig
    ) {
      return createFreshSession();
    }

    // Merge agent defaults to stay safe across schema additions
    const mergedAgents = DEFAULT_AGENT_CONFIGS.map((def) => {
      const existing = parsed.agentConfigs?.find((a) => a.id === def.id);
      return existing ? { ...def, ...existing } : { ...def };
    });

    return {
      startingCapitalUsd: parsed.startingCapitalUsd,
      cashUsd: parsed.cashUsd,
      startedAt: typeof parsed.startedAt === 'number' ? parsed.startedAt : Date.now(),
      totalSignals: typeof parsed.totalSignals === 'number' ? parsed.totalSignals : 0,
      wins: typeof parsed.wins === 'number' ? parsed.wins : 0,
      losses: typeof parsed.losses === 'number' ? parsed.losses : 0,
      positions: Array.isArray(parsed.positions) ? parsed.positions : [],
      trades: Array.isArray(parsed.trades) ? parsed.trades.slice(0, 200) : [],
      equityHistory:
        Array.isArray(parsed.equityHistory) && parsed.equityHistory.length > 0
          ? parsed.equityHistory.slice(-180)
          : createFreshSession(parsed.startingCapitalUsd).equityHistory,
      agentConfigs: mergedAgents,
      coreConfig: { ...DEFAULT_CORE_CONFIG, ...parsed.coreConfig },
      aiScoresByMint:
        parsed.aiScoresByMint && typeof parsed.aiScoresByMint === 'object'
          ? parsed.aiScoresByMint
          : {},
    };
  } catch {
    return createFreshSession();
  }
}

export function saveSession(state: SessionState): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota errors gracefully
  }
}
