import React, { useState, useEffect } from 'react';
import { Box, Text, useApp } from 'ink';
import Spinner from 'ink-spinner';
import { Header } from '../components/Header.js';
import { StatusBadge } from '../components/StatusBadge.js';
import { readJSON, LIVE_STATE, BRAIN_HOME } from '../lib/config.js';
import { run } from '../lib/exec.js';
import path from 'node:path';
import fs from 'node:fs';

interface LiveProps {
  action: 'start' | 'stop' | 'status';
  interval?: number;
}

interface LiveState {
  running: boolean;
  pid?: number;
  interval?: number;
  started?: string;
  last_sync?: string;
  sync_count?: number;
  last_patrol?: string;
}

export function LiveCommand({ action, interval }: LiveProps) {
  const { exit } = useApp();
  const [state, setState] = useState<LiveState>({ running: false });
  const [message, setMessage] = useState('');
  const [done, setDone] = useState(false);

  useEffect(() => {
    const script = path.join(BRAIN_HOME, 'bin', 'brain-live');
    if (!fs.existsSync(script)) {
      setMessage('brain-live not found. Run onboard.sh first.');
      setDone(true);
      return;
    }

    if (action === 'status') {
      setState(readJSON<LiveState>(LIVE_STATE, { running: false }));
      setDone(true);
      return;
    }

    const args = action === 'start' && interval ? `start --interval ${interval}` : action;
    const result = run('bash', [script, ...args.split(' ')], { cwd: BRAIN_HOME, timeout: 10000 });
    setMessage(result.ok ? result.stdout : result.stderr);

    // re-read state after action
    const timer = setTimeout(() => {
      setState(readJSON<LiveState>(LIVE_STATE, { running: false }));
      setDone(true);
    }, 1500);
    return () => clearTimeout(timer);
  }, [action, interval]);

  useEffect(() => {
    if (done) {
      const timer = setTimeout(() => exit(), 100);
      return () => clearTimeout(timer);
    }
  }, [done]);

  if (!done) {
    return <Text><Spinner type="dots" /> {action === 'start' ? 'Starting' : action === 'stop' ? 'Stopping' : 'Checking'} brain-live...</Text>;
  }

  return (
    <Box flexDirection="column">
      <Header title="Live Mode" />

      <Box gap={2}>
        <StatusBadge
          status={state.running ? 'active' : 'error'}
          label={state.running ? `RUNNING (pid ${state.pid})` : 'STOPPED'}
        />
      </Box>

      {state.running && (
        <Box flexDirection="column" marginLeft={2}>
          <Text dimColor>Interval:    {state.interval || '?'}s</Text>
          <Text dimColor>Started:     {state.started || '?'}</Text>
          <Text dimColor>Last sync:   {state.last_sync || 'never'}</Text>
          <Text dimColor>Sync count:  {state.sync_count || 0}</Text>
          <Text dimColor>Last patrol: {state.last_patrol || 'never'}</Text>
        </Box>
      )}

      {message && !state.running && action !== 'status' && (
        <Text dimColor>{message}</Text>
      )}

      {!state.running && action === 'status' && (
        <Text dimColor>Start with: vantabrain live start</Text>
      )}
    </Box>
  );
}
