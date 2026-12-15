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
 * `max` is 10 clients. Every `/api` request now runs its limit checks in the database, one statement each (one to four
 * per request), and a statement holds its client for about 1 ms on the internal network, so 10 clients serve several
 * thousand checks per second per replica before a request waits for a client. The upper bound is the connection budget:
 * PostgreSQL allows 100 connections by default, and a zero-downtime deploy runs the old and the new replicas together,
 * so 3 replicas use at most 2 x 3 x 10 = 60 connections during a deploy.
 */
export const POOL_OPTIONS = {
  max: 10,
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

/**
 * The schema of the database as forward-only steps, applied in this order by `applySchemaSteps`. Step n is element
 * n - 1. Only append a new step at the end: never change what a step makes, and never remove or reorder a step,
 * because a database records the steps it applied by number. Every step must run inside a transaction (no
 * `CREATE INDEX CONCURRENTLY`), and each step is one statement.
 * Each step is idempotent: a table or an index is made with IF NOT EXISTS, and a row is added only when it is missing.
 * Thus a database that lost its record `schema_steps` gets every step again without an error.
 * Each step must also work with the code of the previous release, because the old and the new replicas share the
 * database during a deploy: expand, then contract. A release adds a table, a column or an index that the old code
 * ignores. Only a later release, after no running replica reads it any more, drops the old one.
 * Steps 4 to 9 hold the swap state of packages/core/swap-orders.ts: `swap_orders` (one row per order, from the cap take to 7
 * days after it), `swap_answers` (answers read from the chain for a fee payer signature) and `swap_settle` (one row,
 * the start time of the last settle pass of all replicas). Steps 10 to 13 index the predicates of the settle start
 * (packages/core/swap-orders.ts), which every swap call runs: the phase with the signing time, the creation time, the end of a
 * result and the end of a recovered answer.
 */
export const SCHEMA_STEPS: readonly string[] = [
  "CREATE TABLE IF NOT EXISTS daily_counts (day date NOT NULL, key text NOT NULL, count integer NOT NULL CHECK (count >= 0), PRIMARY KEY (day, key))",
  "CREATE UNLOGGED TABLE IF NOT EXISTS rate_windows (key text PRIMARY KEY, ends_at bigint NOT NULL, count integer NOT NULL)",
  "CREATE INDEX IF NOT EXISTS rate_windows_ends ON rate_windows (ends_at)",
  "CREATE TABLE IF NOT EXISTS swap_orders (" +
    "request_id text PRIMARY KEY, wallet text NOT NULL, " +
    "phase text NOT NULL CHECK (phase IN ('placing', 'pending', 'settling', 'closed')), created_at bigint NOT NULL, " +
    "cap_day text NOT NULL, cap_keys text[] NOT NULL, counts text NOT NULL CHECK (counts IN ('held', 'kept', 'refunded')), " +
    "message text, payer_signature text, blockhash text, last_valid_block_height bigint, signed_at bigint, settle_since bigint, " +
    "started boolean NOT NULL DEFAULT false, sent boolean NOT NULL DEFAULT false, jupiter_failed boolean NOT NULL DEFAULT false, " +
    "claim text, claimed_until bigint, settle_claim text, settle_until bigint, result jsonb, result_expires_at bigint)",
  "CREATE INDEX IF NOT EXISTS swap_orders_open ON swap_orders (wallet) WHERE phase <> 'closed'",
  "CREATE INDEX IF NOT EXISTS swap_orders_signature ON swap_orders (payer_signature)",
  "CREATE TABLE IF NOT EXISTS swap_answers (signature text PRIMARY KEY, result jsonb NOT NULL, expires_at bigint NOT NULL)",
  "CREATE TABLE IF NOT EXISTS swap_settle (id integer PRIMARY KEY CHECK (id = 1), last_pass_at bigint)",
  "INSERT INTO swap_settle (id) VALUES (1) ON CONFLICT (id) DO NOTHING",
  "CREATE INDEX IF NOT EXISTS swap_orders_phase ON swap_orders (phase, signed_at)",
  "CREATE INDEX IF NOT EXISTS swap_orders_created ON swap_orders (created_at)",
  "CREATE INDEX IF NOT EXISTS swap_orders_result_expiry ON swap_orders (result_expires_at) WHERE result_expires_at IS NOT NULL",
  "CREATE INDEX IF NOT EXISTS swap_answers_expiry ON swap_answers (expires_at)",
];

/**
 * The key of the transaction-scoped advisory lock of `applySchemaSteps`. Only the step runner takes it.
 */
const STEP_LOCK = 7_301_224_017;

/**
 * The longest wait of the step runner for one lock, the step lock of another replica included.
 */
export const STEP_LOCK_WAIT_MS = 10000;

/**
 * Applies every step of `steps` that the database has not applied yet, in order, in one transaction, and records each
 * one by its number in the table `schema_steps`. The transaction first lifts the statement limit
 * (`SET LOCAL statement_timeout = 0`), so a slow step finishes, and limits each lock wait to `STEP_LOCK_WAIT_MS`
 * (`SET LOCAL lock_timeout`), so a step that waits behind the lock of a long query fails with SQLSTATE 55P03 in place
 * of a wait without end. Then it takes the advisory lock `STEP_LOCK` (`pg_advisory_xact_lock`), so two replicas that
 * start together run it one after the other, and the second one finds every step recorded. `schema_steps` is made
 * under that lock only when it does not exist, so a start with every step applied runs no CREATE and needs no CREATE
 * right. A failed step rolls back the whole run and rejects with its error; the next run starts again from the last
 * recorded step.
 */
export async function applySchemaSteps(db: Db, steps: readonly string[] = SCHEMA_STEPS): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.query("SET LOCAL statement_timeout = 0");
    await tx.query(`SET LOCAL lock_timeout = ${STEP_LOCK_WAIT_MS}`);
    await tx.query("SELECT pg_advisory_xact_lock($1)", [STEP_LOCK]);
    const [table] = (await tx.query("SELECT to_regclass('schema_steps') AS name")).rows as { name: unknown }[];
    if (table.name === null) await tx.query("CREATE TABLE schema_steps (id integer PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())");
    const [last] = (await tx.query("SELECT coalesce(max(id), 0) AS id FROM schema_steps")).rows as { id: number }[];
    for (let id = last.id + 1; id <= steps.length; id++) {
      await tx.query(steps[id - 1]);
      await tx.query("INSERT INTO schema_steps (id) VALUES ($1)", [id]);
    }
  });
}

/**
 * The databases whose schema steps `prepareDatabase` applied at the start of the process.
 */
const prepared = new WeakSet<Db>();

/**
 * The schema step of one store: the returned function resolves at once for a database that `prepareDatabase`
 * prepared, so a request of the API service never runs a step. For any other database (the Next service, the tests) it
 * runs `applySchemaSteps` at its first call and keeps the promise, so later calls wait for nothing. Only a run that
 * fails makes the next call run the steps again. A table that is dropped after its step ran is not made again, because
 * its step stays recorded. With the record `schema_steps` dropped too, the next run applies every step again.
 */
export function schemaOnce(db: Db): () => Promise<void> {
  let run: Promise<void> | undefined;
  return () =>
    prepared.has(db)
      ? Promise.resolve()
      : (run ??= applySchemaSteps(db).catch((err: unknown) => {
          run = undefined;
          throw err;
        }));
}

let shared: { db: Db; pool: pg.Pool } | undefined;

/**
 * The database of this process, or undefined when the stores keep their state in process memory. With `DATABASE_URL`
 * set: one module-level `pg.Pool` with `POOL_OPTIONS`, made at the first call, and no connection until a store uses
 * it. Without it in production (`NODE_ENV=production`): CONFIG_MISSING. Without it elsewhere: undefined, so
 * `npm run dev` and the tests need no database. This and `prepareDatabase` are the only readers of `DATABASE_URL`.
 * An error of an idle pool connection logs one line and does not stop the process.
 */
export function database(): Db | undefined {
  if (!optionalEnv("DATABASE_URL") && optionalEnv("NODE_ENV") !== "production") return undefined;
  if (shared) return shared.db;
  const pool = new pg.Pool({ connectionString: requireEnv("DATABASE_URL"), ...POOL_OPTIONS });
  pool.on("error", (err) => logFailure("idle connection", err));
  shared = { db: poolDb(pool), pool };
  return shared.db;
}

/**
 * Applies the schema steps once at the start of the API service, before it takes requests, and marks the database of
 * `database()` as prepared, so its stores never run a step on the request path. The steps run on one connection of
 * their own, without the 5-second statement and query limits of the pool (`applySchemaSteps` lifts the statement
 * limit and bounds each lock wait). It does nothing without a database outside production, and rejects with
 * CONFIG_MISSING without `DATABASE_URL` in production. A failed step rejects with its error, and the caller stops the
 * process, so a replica with a broken schema never takes a request.
 */
export async function prepareDatabase(): Promise<void> {
  const db = database();
  if (!db || prepared.has(db)) return;
  const pool = new pg.Pool({ connectionString: requireEnv("DATABASE_URL"), max: 1, connectionTimeoutMillis: POOL_OPTIONS.connectionTimeoutMillis, keepAlive: true });
  pool.on("error", (err) => logFailure("schema connection", err));
  try {
    await applySchemaSteps(poolDb(pool));
  } finally {
    await pool.end();
  }
  prepared.add(db);
}

/**
 * Ends the pool of `database()` at shutdown: it waits for the checked-out clients to come back and closes every
 * connection. It does nothing when no pool was made, and a second call does nothing. A later `database()` makes a new
 * pool, but the stores keep the Db they got before, whose calls then reject, so call it only after the server stopped
 * taking requests.
 */
export async function closeDb(): Promise<void> {
  const ending = shared;
  shared = undefined;
  await ending?.pool.end();
}
