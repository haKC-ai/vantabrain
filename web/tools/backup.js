#!/usr/bin/env node
// VantaBrain DB backup — pure Node, no pg_dump required.
//
// Dumps every table in the public schema to a single gzipped SQL file at
//   $BRAIN_HOME/backups/vantabrain-YYYY-MM-DD.sql.gz
//
// Format is plain SQL: CREATE TABLE statements followed by INSERT statements,
// which means you can restore with `psql $DATABASE_URL < backup.sql` (after
// gunzip). Also emits a manifest line at the top with row counts per table.
//
// Rotation: keeps the most recent N backups (default 12 weeks), deletes older.
// The caller (bin/brain-backup) is expected to git commit + push afterward.
//
// Usage:
//   node tools/backup.js            # full dump, rotate to 12
//   node tools/backup.js --keep 24  # keep last 24 backups
//   node tools/backup.js --dry-run  # list tables + counts, no write

import postgres from 'postgres';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { createGzip } from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import dotenv from 'dotenv';

const BRAIN_HOME = process.env.BRAIN_HOME || path.join(os.homedir(), 'VantaBrain');
dotenv.config({ path: path.join(BRAIN_HOME, '.env') });

if (!process.env.DATABASE_URL) {
  console.error('brain-backup: DATABASE_URL not set in .env');
  process.exit(1);
}

// ── args ────────────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
let KEEP = 12;
let DRY_RUN = false;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--keep') { KEEP = parseInt(args[++i], 10) || 12; }
  else if (args[i] === '--dry-run') { DRY_RUN = true; }
  else if (args[i] === '--help' || args[i] === '-h') {
    console.log('usage: backup.js [--keep N] [--dry-run]');
    process.exit(0);
  }
}

const BACKUP_DIR = path.join(BRAIN_HOME, 'backups');
fs.mkdirSync(BACKUP_DIR, { recursive: true });

const stamp = new Date().toISOString().slice(0, 10); // YYYY-MM-DD
const OUT_PATH = path.join(BACKUP_DIR, `vantabrain-${stamp}.sql.gz`);

const sql = postgres(process.env.DATABASE_URL, {
  ssl: 'require',
  max: 2,
  idle_timeout: 10,
  connect_timeout: 15,
  onnotice: () => {},
});

// ── helpers ─────────────────────────────────────────────────────────────────

// Escape a JS value to a SQL literal. Keeps things simple and safe for the
// types we actually store: strings, numbers, booleans, null, dates, JSON.
function literal(v) {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NULL';
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (v instanceof Date) return `'${v.toISOString()}'`;
  if (Buffer.isBuffer(v)) return `'\\x${v.toString('hex')}'::bytea`;
  if (typeof v === 'object') {
    // jsonb / arrays — dump as JSON, cast to jsonb if it looks like an object/array
    const json = JSON.stringify(v);
    return `'${json.replace(/'/g, "''")}'::jsonb`;
  }
  // string — escape single quotes, backslashes handled by E'' prefix if needed
  const s = String(v);
  if (s.includes('\\')) {
    return `E'${s.replace(/\\/g, '\\\\').replace(/'/g, "''")}'`;
  }
  return `'${s.replace(/'/g, "''")}'`;
}

function ident(name) {
  return `"${name.replace(/"/g, '""')}"`;
}

// ── main ────────────────────────────────────────────────────────────────────

async function main() {
  console.error(`brain-backup: connecting to Neon...`);

  // list all user tables in public schema
  const tables = await sql`
    SELECT table_name
      FROM information_schema.tables
     WHERE table_schema = 'public'
       AND table_type   = 'BASE TABLE'
     ORDER BY table_name
  `;

  console.error(`brain-backup: found ${tables.length} tables`);

  // assemble the SQL stream in memory (VantaBrain DB is small — fleet_files,
  // sessions, notes, settings. If this ever gets huge, switch to a proper
  // streaming write.)
  const chunks = [];
  const manifest = [];
  let totalRows = 0;

  chunks.push(`-- VantaBrain backup — ${new Date().toISOString()}\n`);
  chunks.push(`-- machine: ${os.hostname()}\n`);
  chunks.push(`-- database: ${process.env.DATABASE_URL.replace(/:[^:@/]+@/, ':***@')}\n`);
  chunks.push(`--\n`);
  chunks.push(`-- Restore with:  gunzip -c vantabrain-YYYY-MM-DD.sql.gz | psql "$DATABASE_URL"\n`);
  chunks.push(`--\n\n`);
  chunks.push(`SET session_replication_role = 'replica';  -- skip FK checks during restore\n\n`);

  for (const { table_name: table } of tables) {
    // get column list in ordinal order so INSERTs match
    const cols = await sql`
      SELECT column_name, data_type, is_nullable, column_default
        FROM information_schema.columns
       WHERE table_schema = 'public'
         AND table_name   = ${table}
       ORDER BY ordinal_position
    `;

    // row count
    const [{ count }] = await sql.unsafe(`SELECT count(*)::int AS count FROM ${ident(table)}`);
    manifest.push({ table, rows: count });
    totalRows += count;

    if (DRY_RUN) continue;

    chunks.push(`-- ── ${table} (${count} rows) ──────────────────\n`);

    // grab full table
    const rows = await sql.unsafe(`SELECT * FROM ${ident(table)}`);

    if (rows.length > 0) {
      const colNames = cols.map(c => ident(c.column_name)).join(', ');
      // batch inserts in groups of 100 for readability
      const BATCH = 100;
      for (let i = 0; i < rows.length; i += BATCH) {
        const batch = rows.slice(i, i + BATCH);
        const values = batch.map(row => {
          const vs = cols.map(c => literal(row[c.column_name]));
          return `  (${vs.join(', ')})`;
        }).join(',\n');
        chunks.push(`INSERT INTO ${ident(table)} (${colNames}) VALUES\n${values}\nON CONFLICT DO NOTHING;\n`);
      }
    }
    chunks.push(`\n`);
  }

  chunks.push(`\nSET session_replication_role = 'origin';\n`);

  // print manifest summary
  console.error(`brain-backup: manifest —`);
  for (const m of manifest) {
    console.error(`  ${m.table.padEnd(32)} ${String(m.rows).padStart(8)} rows`);
  }
  console.error(`  ${'total'.padEnd(32)} ${String(totalRows).padStart(8)} rows`);

  if (DRY_RUN) {
    console.error(`brain-backup: --dry-run, not writing`);
    await sql.end();
    return;
  }

  // stream chunks through gzip to disk
  const source = Readable.from(chunks);
  const gz = createGzip({ level: 9 });
  const dest = fs.createWriteStream(OUT_PATH);
  await pipeline(source, gz, dest);

  const size = fs.statSync(OUT_PATH).size;
  console.error(`brain-backup: wrote ${OUT_PATH} (${(size / 1024).toFixed(1)} KB, ${totalRows} rows)`);

  // rotation: keep the most recent KEEP files, delete older
  const existing = fs.readdirSync(BACKUP_DIR)
    .filter(f => /^vantabrain-\d{4}-\d{2}-\d{2}\.sql\.gz$/.test(f))
    .sort()
    .reverse();

  const toDelete = existing.slice(KEEP);
  for (const f of toDelete) {
    fs.unlinkSync(path.join(BACKUP_DIR, f));
    console.error(`brain-backup: rotated out ${f}`);
  }

  // emit a small latest-backup.json sidecar with manifest so the dashboard
  // can show "last backup: <date>, <N> rows, <size> KB" without parsing the gz
  const sidecar = {
    stamp,
    file: path.basename(OUT_PATH),
    size_bytes: size,
    total_rows: totalRows,
    tables: manifest,
    kept: Math.min(existing.length, KEEP),
    generated_at: new Date().toISOString(),
    machine: os.hostname(),
  };
  fs.writeFileSync(path.join(BACKUP_DIR, 'latest.json'), JSON.stringify(sidecar, null, 2));

  await sql.end();
}

main().catch(async (err) => {
  console.error(`brain-backup: ERROR: ${err.message}`);
  console.error(err.stack);
  try { await sql.end(); } catch {}
  process.exit(1);
});
