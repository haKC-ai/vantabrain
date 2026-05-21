import React, { useEffect, useState } from 'react';
import { Box, Text } from 'ink';
import pg from 'pg';

const { Pool } = pg;

type WindowRow = {
  profile: string;
  window: string;
  total: number;
  cap: number;
  pct: number;
};

const USER_ID = '00000000-0000-0000-0000-000000000001';

function bar(pct: number, width = 24): string {
  const filled = Math.round((Math.min(pct, 100) / 100) * width);
  return '\u2588'.repeat(filled) + '\u2591'.repeat(width - filled);
}

function color(pct: number): 'green' | 'yellow' | 'red' {
  if (pct >= 90) return 'red';
  if (pct >= 70) return 'yellow';
  return 'green';
}

export function UsageCommand() {
  const [rows, setRows] = useState<WindowRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const url = process.env.BRAIN_DB_URL;
    if (!url) { setError('BRAIN_DB_URL not set'); return; }
    const pool = new Pool({ connectionString: url });
    pool.query(
      `SELECT profile, "window", total_tokens AS total, cap_tokens AS cap, pct
         FROM usage_windows
        WHERE user_id = $1
     ORDER BY profile, CASE "window" WHEN '5h' THEN 1 WHEN '24h' THEN 2 ELSE 3 END`,
      [USER_ID]
    ).then(r => {
      setRows(r.rows.map((row: any) => ({
        profile: row.profile,
        window:  row.window,
        total:   Number(row.total),
        cap:     Number(row.cap),
        pct:     Number(row.pct),
      })));
      pool.end();
    }).catch(e => { setError(e.message); pool.end(); });
  }, []);

  if (error) return <Text color="red">error: {error}</Text>;
  if (!rows) return <Text>loading...</Text>;
  if (rows.length === 0) return <Text dimColor>(no usage data yet — run a Claude session to populate windows)</Text>;

  return (
    <Box flexDirection="column">
      <Text bold>VantaBrain Router — Usage</Text>
      <Text> </Text>
      {rows.map((r, i) => (
        <Box key={i}>
          <Text>{r.profile.padEnd(14)}</Text>
          <Text>{r.window.padEnd(5)}</Text>
          <Text color={color(r.pct)}>{bar(r.pct)} </Text>
          <Text color={color(r.pct)}>{r.pct.toFixed(2).padStart(6)}%</Text>
          <Text dimColor> {r.total.toLocaleString()} / {r.cap.toLocaleString()}</Text>
        </Box>
      ))}
    </Box>
  );
}
