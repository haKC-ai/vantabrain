import React, { useState, useEffect } from 'react';
import { Box, Text, useApp } from 'ink';
import Spinner from 'ink-spinner';
import { Header } from '../components/Header.js';
import { StatusBadge } from '../components/StatusBadge.js';
import { readJSON, SESSION_REGISTRY, BRAIN_HOME } from '../lib/config.js';
import fs from 'node:fs';
import path from 'node:path';

interface Session {
  id: string;
  project?: string;
  machine?: string;
  status: string;
  started?: string;
  last_seen?: string;
  ended?: string;
}

export function SessionsCommand() {
  const { exit } = useApp();
  const [loading, setLoading] = useState(true);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [logFiles, setLogFiles] = useState<string[]>([]);

  useEffect(() => {
    setSessions(readJSON<Session[]>(SESSION_REGISTRY, []));

    const sessDir = path.join(BRAIN_HOME, 'sessions');
    if (fs.existsSync(sessDir)) {
      const files = fs.readdirSync(sessDir)
        .filter(f => f.endsWith('.md'))
        .sort()
        .reverse()
        .slice(0, 10);
      setLogFiles(files);
    }

    setLoading(false);
  }, []);

  useEffect(() => {
    if (!loading) {
      const timer = setTimeout(() => exit(), 100);
      return () => clearTimeout(timer);
    }
  }, [loading]);

  if (loading) {
    return <Text><Spinner type="dots" /> Loading sessions...</Text>;
  }

  const active = sessions.filter(s => s.status === 'active');
  const stale = sessions.filter(s => s.status === 'stale');
  const completed = sessions.filter(s => s.status === 'completed').slice(-10);

  return (
    <Box flexDirection="column">
      <Header title="Sessions" />

      {active.length > 0 && (
        <Box flexDirection="column" marginBottom={1}>
          <Text bold color="green">Active ({active.length})</Text>
          {active.map(s => (
            <Box key={s.id} gap={1}>
              <Text>  </Text>
              <StatusBadge status="active" label={s.id.slice(0, 8)} />
              <Text>{s.project || '?'}</Text>
              <Text dimColor>on {s.machine || '?'}</Text>
              <Text dimColor>since {s.started?.slice(0, 16) || '?'}</Text>
            </Box>
          ))}
        </Box>
      )}

      {stale.length > 0 && (
        <Box flexDirection="column" marginBottom={1}>
          <Text bold color="yellow">Stale ({stale.length})</Text>
          {stale.map(s => (
            <Box key={s.id} gap={1}>
              <Text>  </Text>
              <StatusBadge status="stale" label={s.id.slice(0, 8)} />
              <Text>{s.project || '?'}</Text>
              <Text dimColor>last seen {s.last_seen?.slice(0, 16) || '?'}</Text>
            </Box>
          ))}
        </Box>
      )}

      {completed.length > 0 && (
        <Box flexDirection="column" marginBottom={1}>
          <Text bold dimColor>Recent ({completed.length})</Text>
          {completed.map(s => (
            <Box key={s.id} gap={1}>
              <Text>  </Text>
              <Text dimColor>{s.id.slice(0, 8)}</Text>
              <Text dimColor>{s.project || '?'}</Text>
              <Text dimColor>{s.started?.slice(0, 10)} {'\u2192'} {s.ended?.slice(0, 10) || '?'}</Text>
            </Box>
          ))}
        </Box>
      )}

      {active.length === 0 && stale.length === 0 && completed.length === 0 && (
        <Text dimColor>No sessions tracked yet. Start a Claude Code session - it'll register automatically.</Text>
      )}

      {logFiles.length > 0 && (
        <Box flexDirection="column" marginTop={1}>
          <Text bold>Session Logs</Text>
          {logFiles.map(f => (
            <Text key={f} dimColor>  {f}</Text>
          ))}
          <Text dimColor>  Resume with: vantabrain sessions (then use MCP session_resume tool)</Text>
        </Box>
      )}
    </Box>
  );
}
