import 'dotenv/config';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';

async function main(): Promise<void> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error('DATABASE_URL must be configured.');

  const pool = new Pool({ connectionString, max: 1 });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtext('sovereign-bet-migrations'))");
    const moduleDirectory = path.dirname(fileURLToPath(import.meta.url));
    const serverDirectory = path.basename(moduleDirectory) === 'dist'
      ? path.resolve(moduleDirectory, '../server')
      : moduleDirectory;
    const schemaPath = path.join(serverDirectory, 'db.sql');
    await client.query(await readFile(schemaPath, 'utf8'));
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    for (const version of [
      '001_feed_and_withdrawals',
      '002_league_directory',
      '003_virtual_football_2627',
      '004_football_event_history',
      '005_vfs_rounds',
      '006_multisport_feed',
      '007_account_profiles_kyc',
      '008_market_catalogs_cashout',
      '009_withdrawal_dispatch_queue',
      '010_vfs_matchday_schedule',
      '011_vfs_accumulators',
      '012_solana_withdrawal_dispatch',
      '013_vfs_multi_matchdays_markets',
      '014_admin_withdrawal_pwa',
      '015_aviator_bet_queue',
      '016_vfs_on_demand_matches',
      '017_normalized_sports_feed',
      '018_sports_accumulators',
      '019_casino_game_rounds',
      '020_international_vfs',
      '021_vfs_state_query_indexes'
    ]) {
      const applied = await client.query(
        'SELECT 1 FROM schema_migrations WHERE version = $1',
        [version]
      );
      if (applied.rowCount) {
        console.log(`Migration ${version} already applied.`);
        continue;
      }

      const migrationPath = path.join(
        serverDirectory,
        'migrations',
        `${version}.sql`
      );
      await client.query(await readFile(migrationPath, 'utf8'));
      await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [version]);
      console.log(`Applied migration ${version}.`);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

void main().catch((error: unknown) => {
  console.error('[MIGRATION] Failed to apply database migration.', error);
  process.exitCode = 1;
});
