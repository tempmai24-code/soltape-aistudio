import type { VerifiedIdentity } from "../../cursor/identity.ts";
import { sql } from "./db";

const published = (process.env.CURSOR_APP_ID?.trim() ?? "") !== "";

export async function getOwner(): Promise<{ ownerSub: string | null; ownerUserId: number | null }> {
  const rows = await sql<{ owner_sub: string | null; owner_user_id: number | null }>(
    "select owner_sub, owner_user_id from engine_runtime where id = 1",
  );
  return {
    ownerSub: rows[0]?.owner_sub ?? null,
    ownerUserId: rows[0]?.owner_user_id ?? null,
  };
}

async function bindOwner(identity: Extract<VerifiedIdentity, { kind: "person" }>): Promise<boolean> {
  await sql(
    `update engine_runtime
     set owner_sub = $1, owner_user_id = $2, updated_at = now()
     where id = 1 and owner_sub is null`,
    [identity.sub, identity.userId],
  );
  await sql(
    `update trading_sessions
     set owner_sub = $1
     where is_active = true and owner_sub is null`,
    [identity.sub],
  );
  const claimed = await getOwner();
  return claimed.ownerSub === identity.sub;
}

export async function claimOrAuthorize(identity: VerifiedIdentity): Promise<boolean> {
  if (!published && identity.simulated && identity.kind === "person") {
    const owner = await getOwner();
    if (!owner.ownerSub) return bindOwner(identity);
    return identity.sub === owner.ownerSub;
  }

  if (identity.kind === "person") {
    if (identity.appVisibility !== "private") return false;
    const owner = await getOwner();
    if (!owner.ownerSub) return bindOwner(identity);
    return identity.sub === owner.ownerSub;
  }

  if (identity.kind === "key" && typeof identity.ownerUserId === "number") {
    const owner = await getOwner();
    return owner.ownerUserId != null && identity.ownerUserId === owner.ownerUserId;
  }

  return false;
}
