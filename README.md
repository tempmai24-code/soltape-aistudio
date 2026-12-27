# SolTape

Server-side 8-agent Solana trading cockpit. The FEED, RANK, SURGE, ALPHA, COPY, HOLD, WHALE, and DEV agents plus the Core gate run in a Node worker, so trading continues with no browser open.

## Default mode

The engine starts in **paper** mode. The dashboard is publicly readable. Trading controls stay locked until the owner unlocks them with `SOLTAPE_OWNER_PASSWORD`. Live trading stays off until the owner types `ENABLE LIVE TRADING` and the wallet secrets are present.

## Required services

- PostgreSQL (`DATABASE_URL`) for sessions, positions, the trade journal, and application logs
- Redis (`REDIS_URL`) for journal and log pub/sub

Grok Build provisions Postgres for a published app. Redis is not provisioned by Grok Build. Set `REDIS_URL` to a Redis instance the published app can reach. A Redis server that only listens on a Cloud Agent VM is not reachable from `https://soltape.apps.grok.bot`. Upstash Redis requires TLS, so the value must be a `rediss://` URL.

## Secrets

- `GEMINI_API_KEY` — optional AI risk scoring through the Gemini API free tier (`gemini-3.5-flash-lite`)
- `CRON_SECRET` — required bearer secret for `/api/engine/cron`, which advances paper-trading ticks
- `REDIS_URL` — Redis pub/sub (`rediss://` for Upstash TLS)
- `SOLTAPE_OWNER_PASSWORD` — unlocks owner trading controls
- `SOLANA_SECRET_KEY` — live wallet (base58 or JSON byte array)
- `SOLANA_RPC_URL` or `ALCHEMY_API_KEY` — Solana RPC for live swaps
- `JUPITER_API_KEY` — optional Jupiter API key

## Local run

```bash
npm install
npm run migrate
npm run dev
```

## Enable live trading

1. Bind the wallet and RPC secrets.
2. Unlock owner controls.
3. Type `ENABLE LIVE TRADING` and click Enable live.

Emergency stop pauses the worker and flattens open positions. Risk limits cap trade size, daily loss, daily trade count, and live SOL size.
