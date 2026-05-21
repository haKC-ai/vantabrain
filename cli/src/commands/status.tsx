import React, { useState, useEffect } from 'react';
import { Box, Text, useApp } from 'ink';
import Spinner from 'ink-spinner';
import { Header } from '../components/Header.js';
import { StatusBadge } from '../components/StatusBadge.js';
import { readJSON, INVENTORY_PATH, LIVE_STATE, SESSION_REGISTRY, BRAIN_HOME } from '../lib/config.js';
import { gitExec } from '../lib/exec.js';

interface LiveState {
  running: boolean;
  pid?: number;
  interval?: number;
  last_sync?: string;
  sync_count?: number;
}

interface Session {
  id: string;
  project?: string;
  machine?: string;
  status: string;
  started?: string;
  last_seen?: string;
}

interface FleetProject {
  name: string;
  path: string;
  has_claude_md: boolean;
  claude_md_current?: boolean;
  is_git: boolean;
  has_hook: boolean;
}

interface FleetHost {
  host: string;
  reachable: boolean;
  claude_bin?: string;
  claude_version?: string;
  has_claude_md?: boolean;
  has_brain_mcp?: boolean;
}

interface Inventory {
  last_scan?: string;
  machine?: string;
  local: FleetProject[];
  remote: FleetHost[];
}

export function StatusCommand() {
  const { exit } = useApp();
  const [loading, setLoading] = useState(true);
  const [live, setLive] = useState<LiveState>({ running: false });
  const [sessions, setSessions] = useState<Session[]>([]);
  const [inventory, setInventory] = useState<Inventory | null>(null);
  const [gitStatus, setGitStatus] = useState('');

  useEffect(() => {
    setLive(readJSON<LiveState>(LIVE_STATE, { running: false }));
    setSessions(readJSON<Session[]>(SESSION_REGISTRY, []));
    setInventory(readJSON<Inventory | null>(INVENTORY_PATH, null));
    const result = gitExec(['status', '--porcelain']);
    setGitStatus(result.ok ? result.stdout : '');
    setLoading(false);
  }, []);

  useEffect(() => {
    if (!loading) {
      const timer = setTimeout(() => exit(), 100);
      return () => clearTimeout(timer);
    }
  }, [loading]);

  if (loading) {
    return <Text><Spinner type="dots" /> Loading...</Text>;
  }

  const activeSessions = sessions.filter(s => s.status === 'active');
  const staleSessions = sessions.filter(s => s.status === 'stale');
  const localProjects = inventory?.local || [];
  const enrolled = localProjects.filter(p => p.has_claude_md);
  const staleProjects = enrolled.filter(p => !p.claude_md_current);
  const remoteHosts = inventory?.remote || [];
  const reachable = remoteHosts.filter(h => h.reachable);
  const uncommitted = gitStatus ? gitStatus.trim().split('\n').filter(Boolean).length : 0;

  return (
    <Box flexDirection="column">
      <Header title="VantaBrain" subtitle={BRAIN_HOME} />

      <Box flexDirection="column" marginBottom={1}>
        <Text bold>Daemon</Text>
        <Box gap={2}>
          <StatusBadge
            status={live.running ? 'active' : 'error'}
            label={live.running ? `RUNNING (pid ${live.pid}, ${live.interval}s interval)` : 'STOPPED'}
          />
        </Box>
        {live.running && (
          <Text dimColor>  Last sync: {live.last_sync || 'never'} | Syncs: {live.sync_count || 0}</Text>
        )}
      </Box>

      <Box flexDirection="column" marginBottom={1}>
        <Text bold>Sessions</Text>
        <Text>
          <Text color="green">{activeSessions.length} active</Text>
          {'  '}
          <Text color="yellow">{staleSessions.length} stale</Text>
          {'  '}
          <Text dimColor>{sessions.filter(s => s.status === 'completed').length} completed</Text>
        </Text>
        {activeSessions.map(s => (
          <Text key={s.id}>
            {'  '}
            <Text color="green">{'\u25cf'}</Text>
            {' '}
            <Text>{s.id.slice(0, 8)}</Text>
            {' '}
            <Text dimColor>{s.project || '?'} on {s.machine || '?'}</Text>
          </Text>
        ))}
      </Box>

      <Box flexDirection="column" marginBottom={1}>
        <Text bold>Fleet</Text>
        <Text>
          Local: <Text color="green">{enrolled.length}</Text>/{localProjects.length} enrolled
          {staleProjects.length > 0 && <Text color="yellow"> ({staleProjects.length} stale)</Text>}
          {'  '}
          Remote: <Text color="cyan">{reachable.length}</Text>/{remoteHosts.length} reachable
        </Text>
        {inventory?.last_scan && (
          <Text dimColor>  Last scan: {inventory.last_scan}</Text>
        )}
      </Box>

      <Box flexDirection="column">
        <Text bold>Git</Text>
        <StatusBadge
          status={uncommitted > 0 ? 'warn' : 'ok'}
          label={uncommitted > 0 ? `${uncommitted} uncommitted change(s)` : 'clean'}
        />
      </Box>
    </Box>
  );
}
