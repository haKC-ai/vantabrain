import React, { useEffect, useState } from 'react';
import { Box, Text } from 'ink';
import pg from 'pg';

const { Pool } = pg;

type AccountRow = {
  name: string;
  kind: string;
  state: string;
  config_dir: string | null;
  last_used_at: string | null;
};

const USER_ID = '00000000-0000-0000-0000-000000000001';

export function AccountCommand({ args }: { args: string[] }) {
  const [rows, setRows] = useState<AccountRow[] | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const subcmd = args[0] || 'list';
  const target = args[1];

  useEffect(() => {
    const url = process.env.BRAIN_DB_URL;
    if (!url) { setError('BRAIN_DB_URL not set'); return; }
    const pool = new Pool({ connectionString: url });
    (async () => {
      try {
        if (subcmd === 'use' && target) {
          // Validate target exists before setting active (prevents foreign-key-like
          // confusion where a typo silently sets active to a non-existent account).
          const exists = await pool.query(
            `SELECT 1 FROM accounts WHERE user_id = $1 AND name = $2`,
            [USER_ID, target]
          );
          if (exists.rows.length === 0) {
            setError(`unknown account: ${target}`);
            return;
          }
          await pool.query(
            `INSERT INTO active_account (user_id, account_name, set_at)
             VALUES ($1, $2, NOW())
             ON CONFLICT (user_id) DO UPDATE
               SET account_name = EXCLUDED.account_name, set_at = NOW()`,
            [USER_ID, target]
          );
          await pool.query(
            `UPDATE accounts SET last_used_at = NOW()
              WHERE user_id = $1 AND name = $2`,
            [USER_ID, target]
          );
        }
        const a = await pool.query(
          `SELECT name, kind, state, config_dir, last_used_at
             FROM accounts WHERE user_id = $1 ORDER BY name`,
          [USER_ID]
        );
        const ac = await pool.query(
          `SELECT account_name FROM active_account WHERE user_id = $1`,
          [USER_ID]
        );
        setRows(a.rows);
        setActive(ac.rows[0]?.account_name ?? null);
      } catch (e: any) {
        setError(e.message);
      } finally {
        pool.end();
      }
    })();
  }, []);

  if (error) return <Text color="red">error: {error}</Text>;
  if (!rows) return <Text>loading…</Text>;
  if (rows.length === 0) return <Text dimColor>(no accounts configured — run `brain-init` to seed)</Text>;

  return (
    <Box flexDirection="column">
      <Text bold>VantaBrain Router — Accounts</Text>
      <Text> </Text>
      {rows.map(r => (
        <Box key={r.name}>
          <Text color={r.name === active ? 'green' : undefined}>
            {r.name === active ? '● ' : '  '}{r.name.padEnd(14)}
          </Text>
          <Text>{r.kind.padEnd(14)}</Text>
          <Text>{r.state.padEnd(10)}</Text>
          <Text dimColor>{r.config_dir ?? ''}</Text>
        </Box>
      ))}
    </Box>
  );
}
