import type { PoolClient } from "pg";
import { pool } from "../db";

const KEY = "expansion-missing-set-fixtures";

/**
 * Tests that insert the registry's missing baseball sets share those ids.
 * A session lock keeps one file from deleting the rows another file is using.
 * The returned function unlocks on the same connection.
 */
export async function lockExpansionFixtures(): Promise<() => Promise<void>> {
  const client: PoolClient = await pool.connect();
  await client.query("SELECT pg_advisory_lock(hashtext($1))", [KEY]);
  let released = false;
  return async () => {
    if (released) return;
    released = true;
    try {
      await client.query("SELECT pg_advisory_unlock(hashtext($1))", [KEY]);
    } finally {
      client.release();
    }
  };
}
