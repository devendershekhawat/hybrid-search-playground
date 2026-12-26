/**
 * The playground's database, through `pg`.
 */
import pg from "pg";
import type { Sql } from "./store.ts";

/** A pool of connections, and a way to close it. */
export function connect(databaseUrl: string): Sql & { end(): Promise<void> } {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  return {
    query: async <Row>(text: string, params?: unknown[]) => (await pool.query(text, params)).rows as Row[],
    async transaction(work) {
      const client = await pool.connect();
      const tx: Sql = {
        query: async <Row>(text: string, params?: unknown[]) => (await client.query(text, params)).rows as Row[],
        transaction: (inner) => inner(tx),
      };
      try {
        await client.query("BEGIN");
        const result = await work(tx);
        await client.query("COMMIT");
        return result;
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    },
    end: () => pool.end(),
  };
}
