import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";

import MessageEmbeddings from "./Migrations/Codeslop/001_MessageEmbeddings.ts";
import LiveShareLookupIndex from "./Migrations/Codeslop/002_LiveShareLookupIndex.ts";

const legacyNames = [
  "MessageEmbeddings",
  "ThreadAsides",
  "ThreadParentAndDropAsides",
  "ThreadHandoff",
] as const;

const embeddingMigrations = { "1_MessageEmbeddings": MessageEmbeddings };
const threadMigrations = { "2_LiveShareLookupIndex": LiveShareLookupIndex };

// Fork schema has its own ledger so upstream ids never need renumbering again.
const migrateCodeslop = Migrator.make({});

// The migrator always takes the write lock; CLI startup must not contend with a live server for a no-op.
export const runCodeslopMigrations = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_master WHERE type = 'table'
      AND name IN ('codeslop_sql_migrations', 'orchestration_v2_projection_threads')
  `;
  const exists = (table: string) => tables.some(({ name }) => name === table);
  // An upstream run stopped at an early id has no thread projection to index yet.
  const migrations = exists("orchestration_v2_projection_threads")
    ? { ...embeddingMigrations, ...threadMigrations }
    : embeddingMigrations;
  if (exists("codeslop_sql_migrations")) {
    const [latest] = yield* sql<{
      readonly id: number | null;
    }>`SELECT MAX(migration_id) AS id FROM codeslop_sql_migrations`;
    if ((latest?.id ?? 0) >= Object.keys(migrations).length) return [];
  }
  return yield* migrateCodeslop({
    table: "codeslop_sql_migrations",
    loader: Migrator.fromRecord(migrations),
  });
});

export const reconcileCodeslopMigrations = Effect.fn("reconcileCodeslopMigrations")(function* (
  manifest: ReadonlyArray<readonly [number, string]>,
) {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'
  `;
  if (tables.length === 0) return;
  const history = yield* sql<{
    readonly migration_id: number;
    readonly name: string;
    readonly created_at: string;
  }>`SELECT migration_id, name, created_at FROM effect_sql_migrations WHERE migration_id >= 41`;
  if (!history.some((row) => legacyNames[row.migration_id - 41] === row.name)) return;

  const upstreamNames = new Map(manifest);
  for (const row of history) {
    const expected =
      row.migration_id < 45
        ? legacyNames[row.migration_id - 41]
        : upstreamNames.get(row.migration_id - 4);
    if (expected !== row.name) {
      return yield* new Migrator.MigrationError({
        kind: "BadState",
        message: `Cannot consolidate codeslop migrations with unexpected history at ${row.migration_id}:${row.name}.`,
      });
    }
  }

  yield* sql`DELETE FROM effect_sql_migrations WHERE migration_id >= 41`;
  const upstream = history
    .filter((row) => row.migration_id >= 45)
    .map((row) => ({ ...row, migration_id: row.migration_id - 4 }));
  if (Arr.isArrayNonEmpty(upstream)) {
    yield* sql`INSERT INTO effect_sql_migrations ${sql.insert(upstream)}`;
  }
});
