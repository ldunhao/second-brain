import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { loadConfig } from "./env.js";

const { Pool } = pg;

export async function runMigrations(options: {
  databaseUrl: string;
  embeddingDimensions: number;
  migrationsDir?: string;
}): Promise<string[]> {
  const migrationsDir =
    options.migrationsDir ??
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../migrations");

  const pool = new Pool({ connectionString: options.databaseUrl });
  const applied: string[] = [];

  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename   TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);

    const files = (await readdir(migrationsDir))
      .filter((f) => f.endsWith(".sql"))
      .sort((a, b) => a.localeCompare(b));

    for (const filename of files) {
      const existing = await pool.query(
        "SELECT 1 FROM schema_migrations WHERE filename = $1",
        [filename],
      );
      if (existing.rowCount && existing.rowCount > 0) {
        continue;
      }

      const rawSql = await readFile(path.join(migrationsDir, filename), "utf8");
      const sql = rawSql.replaceAll(
        "__EMBEDDING_DIMENSIONS__",
        String(options.embeddingDimensions),
      );

      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations (filename) VALUES ($1)", [
          filename,
        ]);
        await client.query("COMMIT");
        applied.push(filename);
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }
    }
  } finally {
    await pool.end();
  }

  return applied;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const config = loadConfig();
  runMigrations({
    databaseUrl: config.DATABASE_URL,
    embeddingDimensions: config.EMBEDDING_DIMENSIONS,
  })
    .then((applied) => {
      if (applied.length === 0) {
        console.error("[migrate] Database schema is already up to date.");
      } else {
        console.error(`[migrate] Applied migrations: ${applied.join(", ")}`);
      }
    })
    .catch((err) => {
      console.error("[migrate] Migration failed:", err);
      process.exitCode = 1;
    });
}
