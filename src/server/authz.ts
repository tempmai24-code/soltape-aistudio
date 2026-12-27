import type { VerifiedIdentity } from "../../cursor/identity.ts";
import { sql } from "./db";

export async function getOwner(): Promise<{ ownerSub: string | null; ownerUserId: number | null }> {
  const rows = await sql<{ owner_sub: string | null; owner_user_id: number | null }>(
    "select owner_sub, owner_user_id from engine_runtime where id = 1",
  );
  return {
    ownerSub: rows[0]?.owner_sub ?? null,
    ownerUserId: rows[0]?.owner_user_id ?? null,
  };
}

export async function claimOrAuthorize(identity: VerifiedIdentity): Promise<boolean> {
  const owner = await getOwner();

  if (!owner.ownerSub) {
    if (identity.kind !== "person") return false;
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

  if (identity.kind === "person") {
    return identity.sub === owner.ownerSub;
  }

  if (identity.kind === "key" && typeof identity.ownerUserId === "number" && owner.ownerUserId != null) {
    return identity.ownerUserId === owner.ownerUserId;
  }

  return false;
}
