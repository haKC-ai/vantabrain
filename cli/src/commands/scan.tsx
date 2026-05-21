import React, { useState, useEffect } from 'react';
import { Box, Text, useApp } from 'ink';
import Spinner from 'ink-spinner';
import { Header } from '../components/Header.js';
import { StatusBadge } from '../components/StatusBadge.js';
import { BRAIN_HOME, FLEET_DIR, INVENTORY_PATH, ensureDir, writeJSON } from '../lib/config.js';
import { sshExec } from '../lib/exec.js';
import { parseSSHConfig, SSHHost } from '../lib/ssh.js';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

interface ScanProps {
  scope: 'local' | 'remote' | 'all';
}

interface LocalProject {
  name: string;
  path: string;
  type: 'local';
  has_claude_md: boolean;
  claude_md_current: boolean;
  is_git: boolean;
  has_hook: boolean;
  has_settings: boolean;
  has_local_settings: boolean;
}

interface RemoteResult {
  host: string;
  hostname: string;
  user: string;
  reachable: boolean;
  scanning?: boolean;
  claude_version?: string;
  has_claude_md?: boolean;
  has_brain_mcp?: boolean;
  projects?: number;
  error?: string;
}

const PRUNE = new Set([
  'node_modules', '.vscode', '.vscode-server', 'venv', '.venv',
  '__pycache__', '.cache', '.npm', '.cargo', '.rustup', 'Library',
  '.Trash', '.local', '.gradle', 'vendor', 'site-packages', '.git',
  'dist', 'build', '.next', '.nuxt',
]);

function scanLocalSync(): LocalProject[] {
  const home = os.homedir();
  const scanDirs = [home];
  for (const d of ['Projects', 'projects', 'repos', 'src', 'code', 'dev', 'work', 'Desktop', 'Documents', 'Downloads', 'Repositories']) {
    const full = path.join(home, d);
    if (fs.existsSync(full)) scanDirs.push(full);
  }

  const seen = new Set<string>();
  const results: LocalProject[] = [];
  const brainClaude = path.join(BRAIN_HOME, '_claude', 'CLAUDE.md');

  function walk(dir: string, depth: number) {
    if (depth > 5) return;
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (PRUNE.has(entry.name)) continue;
      const full = path.join(dir, entry.name);

      if (entry.name === '.claude') {
        const projDir = dir;
        if (seen.has(projDir) || projDir === BRAIN_HOME) continue;
        seen.add(projDir);

        const hasMd = fs.existsSync(path.join(projDir, 'CLAUDE.md'));
        let current = false;
        if (hasMd && fs.existsSync(brainClaude)) {
          try {
            const a = fs.readFileSync(path.join(projDir, 'CLAUDE.md'), 'utf-8');
            const b = fs.readFileSync(brainClaude, 'utf-8');
            current = a === b || a.startsWith(b);
          } catch { /* skip */ }
        }

        results.push({
          name: path.basename(projDir),
          path: projDir,
          type: 'local',
          has_claude_md: hasMd,
          claude_md_current: current,
          is_git: fs.existsSync(path.join(projDir, '.git')),
          has_hook: fs.existsSync(path.join(projDir, '.git', 'hooks', 'pre-commit')),
          has_settings: fs.existsSync(path.join(projDir, '.claude', 'settings.json')) || fs.existsSync(path.join(projDir, '.claude', 'settings.local.json')),
          has_local_settings: fs.existsSync(path.join(projDir, '.claude', 'settings.local.json')),
        });
      } else {
        walk(full, depth + 1);
      }
    }
  }

  for (const dir of scanDirs) walk(dir, 0);
  return results;
}

export function ScanCommand({ scope }: ScanProps) {
  const { exit } = useApp();
  const [phase, setPhase] = useState<'local' | 'remote' | 'done'>('local');
  const [localResults, setLocalResults] = useState<LocalProject[]>([]);
  const [remoteResults, setRemoteResults] = useState<RemoteResult[]>([]);
  const [remoteHosts, setRemoteHosts] = useState<SSHHost[]>([]);
  const [scanningCount, setScanningCount] = useState(0);

  useEffect(() => {
    async function doScan() {
      ensureDir(FLEET_DIR);

      // local scan
      let local: LocalProject[] = [];
      if (scope === 'local' || scope === 'all') {
        local = scanLocalSync();
        setLocalResults(local);
      }

      // remote scan
      let remote: RemoteResult[] = [];
      if (scope === 'remote' || scope === 'all') {
        setPhase('remote');
        const hosts = parseSSHConfig();
        setRemoteHosts(hosts);
        setScanningCount(hosts.length);

        const promises = hosts.map(async (h) => {
          try {
            const out = await sshExec(h.alias, 'echo "REACHABLE" && command -v claude 2>/dev/null && cat ~/.claude/settings.json 2>/dev/null | grep -c brain || echo 0', 8000);
            const lines = out.split('\n');
            const reachable = lines[0] === 'REACHABLE';
            return {
              host: h.alias,
              hostname: h.hostname,
              user: h.user,
              reachable,
              claude_version: lines[1] || 'none',
              has_brain_mcp: parseInt(lines[2] || '0') > 0,
            } as RemoteResult;
          } catch {
            return { host: h.alias, hostname: h.hostname, user: h.user, reachable: false } as RemoteResult;
          }
        });

        remote = await Promise.all(promises);
        setRemoteResults(remote);
      }

      // write inventory
      const inv = {
        version: 1,
        last_scan: new Date().toISOString(),
        machine: os.hostname(),
        local,
        remote,
      };
      writeJSON(INVENTORY_PATH, inv);

      setPhase('done');
    }

    doScan();
  }, [scope]);

  useEffect(() => {
    if (phase === 'done') {
      const timer = setTimeout(() => exit(), 100);
      return () => clearTimeout(timer);
    }
  }, [phase]);

  const enrolled = localResults.filter(p => p.has_claude_md);
  const stale = enrolled.filter(p => !p.claude_md_current);
  const needs = localResults.filter(p => !p.has_claude_md);

  return (
    <Box flexDirection="column">
      <Header title="Fleet Scan" subtitle={`scope: ${scope}`} />

      {phase === 'local' && scope !== 'remote' && (
        <Text><Spinner type="dots" /> Scanning local filesystem...</Text>
      )}

      {localResults.length > 0 && (
        <Box flexDirection="column" marginBottom={1}>
          <Text bold>Local Projects ({localResults.length})</Text>
          <Text>
            <Text color="green">{enrolled.length} enrolled</Text>
            {'  '}
            <Text color="yellow">{stale.length} stale</Text>
            {'  '}
            <Text color="red">{needs.length} need enrollment</Text>
          </Text>
          {localResults.map(p => (
            <Box key={p.path} gap={1}>
              <Text>  </Text>
              <StatusBadge
                status={p.has_claude_md ? (p.claude_md_current ? 'ok' : 'warn') : 'error'}
                label={p.name}
              />
              <Text dimColor>
                git={p.is_git ? 'yes' : 'no'} hook={p.has_hook ? 'yes' : 'no'} settings={p.has_settings ? 'yes' : 'no'}
              </Text>
              {p.has_claude_md && !p.claude_md_current && <Text color="yellow">(stale)</Text>}
            </Box>
          ))}
        </Box>
      )}

      {phase === 'remote' && (
        <Text><Spinner type="dots" /> Scanning {scanningCount} hosts...</Text>
      )}

      {remoteResults.length > 0 && (
        <Box flexDirection="column" marginBottom={1}>
          <Text bold>Remote Hosts ({remoteResults.length})</Text>
          {remoteResults.map(r => (
            <Box key={r.host} gap={1}>
              <Text>  </Text>
              <StatusBadge
                status={r.reachable ? 'ok' : 'error'}
                label={r.host}
              />
              <Text dimColor>
                {r.reachable
                  ? `claude=${r.claude_version || 'none'} mcp=${r.has_brain_mcp ? 'yes' : 'no'}`
                  : 'unreachable'}
              </Text>
            </Box>
          ))}
        </Box>
      )}

      {phase === 'done' && (
        <StatusBadge status="ok" label={`Inventory saved to fleet/inventory.json`} />
      )}
    </Box>
  );
}
