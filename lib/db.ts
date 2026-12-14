import pg from "pg";
import { optionalEnv, requireEnv } from "./env.ts";

/**
 * The one query call that the PostgreSQL stores need. A `pg.Pool`, a `pg.PoolClient` and a PGlite transaction all
 * have it.
 */
export type Sql = { query(text: string, params?: unknown[]): Promise<{ rows: unknown[] }> };

/**
 * A database for the PostgreSQL stores: plain queries, and `transaction`, which commits when `run` resolves and rolls
 * back and rethrows when it rejects. `poolDb` wraps a `pg.Pool`. A PGlite instance has this shape as it is.
 */
export type Db = Sql & { transaction<T>(run: (tx: Sql) => Promise<T>): Promise<T> };

/**
 * The options of the one pool of the process. `statement_timeout` stops a slow statement on the server, and
 * `query_timeout` stops the wait on the client when the server or the network does not answer, so a stalled database
 * gives BUSY and frees its client. `keepAlive` finds a dropped connection. A session idle inside a transaction for
 * 5 s ends, so a stuck client cannot hold a row lock.
 */
export const POOL_OPTIONS = {
  max: 5,
  connectionTimeoutMillis: 5000,
  idleTimeoutMillis: 30000,
  statement_timeout: 5000,
  query_timeout: 5000,
  idle_in_transaction_session_timeout: 5000,
  keepAlive: true,
} satisfies pg.PoolConfig;

/**
 * Fixed words for the pg and pg-pool errors that carry no code, so a log line tells the capacity failures apart.
 */
const KNOWN_FAILURES: [text: string, word: string][] = [
  ["timeout exceeded when trying to connect", "pool-timeout"],
  ["Connection terminated due to connection timeout", "connect-timeout"],
  ["Connection terminated", "connection-lost"],
  ["Client has encountered a connection error", "connection-error"],
  ["Query read timeout", "query-timeout"],
];

/**
 * The code of a database error for a log line: a SQLSTATE, a Node code such as ECONNREFUSED, a fixed word of
 * `KNOWN_FAILURES`, or the error name. Never the error message, which can hold the database host.
 */
export function failureCode(err: unknown): string {
  if (!(err instanceof Error)) return typeof err;
  const code = (err as { code?: unknown }).code;
  if (code !== undefined) return String(code);
  return KNOWN_FAILURES.find(([text]) => err.message.includes(text))?.[1] ?? err.name;
}

function logFailure(step: string, err: unknown): void {
  console.error(`db: ${step} failed (${failureCode(err)})`);
}

/**
 * Wraps a `pg.Pool` as a `Db`. A transaction takes one client: BEGIN, `run`, COMMIT; on any error ROLLBACK and
 * rethrow. A client whose ROLLBACK fails is destroyed, not put back in the pool. While the client is checked out, an
 * error event of its connection logs one line and marks the client broken, so the release destroys it. The listener is
 * removed before the release.
 */
export function poolDb(pool: pg.Pool): Db {
  return {
    query: (text, params) => pool.query(text, params),
    async transaction(run) {
      const client = await pool.connect();
      let broken: Error | undefined;
      const onError = (err: Error) => {
        broken = err;
        logFailure("connection", err);
      };
      client.on("error", onError);
      try {
        await client.query("BEGIN");
        const result = await run(client);
        await client.query("COMMIT");
        return result;
      } catch (err) {
        await client.query("ROLLBACK").catch((rollbackErr: Error) => {
          broken = rollbackErr;
        });
        throw err;
      } finally {
        client.off("error", onError);
        client.release(broken);
      }
    },
  };
}

let shared: Db | undefined;

/**
 * The database of this process, or undefined when the stores keep their state in process memory. With `DATABASE_URL`
 * set: one module-level `pg.Pool` with `POOL_OPTIONS`, made at the first call, and no connection until a store uses
 * it. Without it in production (`NODE_ENV=production`): CONFIG_MISSING. Without it elsewhere: undefined, so
 * `npm run dev` and the tests need no database. This is the only reader of `DATABASE_URL`.
 * An error of an idle pool connection logs one line and does not stop the process.
 */
export function database(): Db | undefined {
  if (!optionalEnv("DATABASE_URL") && optionalEnv("NODE_ENV") !== "production") return undefined;
  if (shared) return shared;
  const pool = new pg.Pool({ connectionString: requireEnv("DATABASE_URL"), ...POOL_OPTIONS });
  pool.on("error", (err) => logFailure("idle connection", err));
  shared = poolDb(pool);
  return shared;
}
