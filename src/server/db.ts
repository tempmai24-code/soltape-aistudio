import { readdir, readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import pg from "pg";

const databaseUrl = process.env.DATABASE_URL?.trim() ?? "";
const published = (process.env.CURSOR_APP_ID?.trim() ?? "") !== "";

type QueryResult<T> = { rows: T[] };

const cache = globalThis as unknown as {
  dbPool?: pg.Pool;
  dbLocal?: Promise<PGlite>;
  lockClient?: pg.Client;
};

export function usingPostgres(): boolean {
  return databaseUrl !== "";
}

export async function sql<T = Record<string, unknown>>(
  text: string,
  params: unknown[] = [],
): Promise<T[]> {
  if (databaseUrl !== "") {
    cache.dbPool ??= new pg.Pool({ connectionString: databaseUrl, max: 8 });
    return (await cache.dbPool.query(text, params)).rows as T[];
  }
  const building =
    process.env.npm_lifecycle_event === "build" || process.env.NEXT_PHASE === "phase-production-build";
  if (published && !building) {
    throw new Error("DATABASE_URL is not set: declare the database in cursor-app.json and publish again");
  }
  cache.dbLocal ??= startLocal().catch((error: unknown) => {
    cache.dbLocal = undefined;
    throw error;
  });
  return (await (await cache.dbLocal).query<T>(text, params)).rows;
}

export async function withTransaction<T>(fn: (query: typeof sql) => Promise<T>): Promise<T> {
  if (databaseUrl !== "") {
    cache.dbPool ??= new pg.Pool({ connectionString: databaseUrl, max: 8 });
    const client = await cache.dbPool.connect();
    const query = (async <R = Record<string, unknown>>(text: string, params: unknown[] = []) => {
      return (await client.query(text, params)).rows as R[];
    }) as typeof sql;
    try {
      await client.query("begin");
      const result = await fn(query);
      await client.query("commit");
      return result;
    } catch (error) {
      await client.query("rollback");
      throw error;
    } finally {
      client.release();
    }
  }

  cache.dbLocal ??= startLocal();
  const db = await cache.dbLocal;
  return db.transaction(async (tx) => {
    const query = (async <R = Record<string, unknown>>(text: string, params: unknown[] = []) => {
      return (await tx.query<R>(text, params)).rows;
    }) as typeof sql;
    return fn(query);
  });
}

export async function tryAdvisoryLock(key: number): Promise<boolean> {
  if (databaseUrl !== "") {
    if (!cache.lockClient) {
      cache.lockClient = new pg.Client({
        connectionString: process.env.DATABASE_URL_UNPOOLED?.trim() || databaseUrl,
      });
      await cache.lockClient.connect();
    }
    const result = await cache.lockClient.query<{ locked: boolean }>(
      "select pg_try_advisory_lock($1) as locked",
      [key],
    );
    return Boolean(result.rows[0]?.locked);
  }
  const rows = await sql<{ locked: boolean }>("select pg_try_advisory_lock($1) as locked", [key]);
  return Boolean(rows[0]?.locked);
}

export async function advisoryUnlock(key: number): Promise<void> {
  if (cache.lockClient) {
    await cache.lockClient.query("select pg_advisory_unlock($1)", [key]);
    return;
  }
  await sql("select pg_advisory_unlock($1)", [key]);
}

async function startLocal(): Promise<PGlite> {
  const db = new PGlite(process.env.NODE_ENV === "production" ? undefined : ".pglite");
  try {
    await db.exec("create table if not exists schema_migrations (name text primary key)");
    const done = new Set(
      (await db.query<{ name: string }>("select name from schema_migrations")).rows.map((r) => r.name),
    );
    const files = (await readdir("migrations").catch(() => [])).filter((f) => f.endsWith(".sql")).sort();
    for (const file of files.filter((f) => !done.has(f))) {
      const migration = await readFile(`migrations/${file}`, "utf8");
      await db.transaction(async (tx) => {
        await tx.exec(migration);
        await tx.query("insert into schema_migrations (name) values ($1)", [file]);
      });
    }
    return db;
  } catch (error) {
    await db.close().catch(() => undefined);
    throw error;
  }
}

export async function closeDb(): Promise<void> {
  if (cache.lockClient) {
    await cache.lockClient.end().catch(() => undefined);
    cache.lockClient = undefined;
  }
  if (cache.dbPool) {
    await cache.dbPool.end();
    cache.dbPool = undefined;
  }
  if (cache.dbLocal) {
    const db = await cache.dbLocal.catch(() => null);
    cache.dbLocal = undefined;
    await db?.close().catch(() => undefined);
  }
}

export type { QueryResult };
