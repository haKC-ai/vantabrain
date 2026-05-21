import React, { useState, useEffect } from 'react';
import { Box, Text, useApp } from 'ink';
import Spinner from 'ink-spinner';
import { Header } from '../components/Header.js';
import { StatusBadge } from '../components/StatusBadge.js';
import { readJSON, INVENTORY_PATH, BRAIN_HOME } from '../lib/config.js';
import { run, sshExec } from '../lib/exec.js';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

interface EnrollProps {
  target: string; // host alias, path, or 'all'
  yes?: boolean;
}

interface EnrollResult {
  name: string;
  status: 'enrolled' | 'skipped' | 'failed' | 'pending';
  message?: string;
}

function enrollLocalProject(projDir: string, brainClaude: string): EnrollResult {
  const name = path.basename(projDir);

  if (!fs.existsSync(path.join(projDir, '.claude'))) {
    return { name, status: 'skipped', message: 'no .claude/ directory' };
  }

  try {
    const targetMd = path.join(projDir, 'CLAUDE.md');
    const sourceContent = fs.readFileSync(brainClaude, 'utf-8');

    if (!fs.existsSync(targetMd)) {
      // No CLAUDE.md yet - create it
      fs.writeFileSync(targetMd, sourceContent + `\n# Project: ${name}\n`);
    } else {
      // CLAUDE.md exists - check if stale and overwrite if content differs
      const existingContent = fs.readFileSync(targetMd, 'utf-8');
      const expectedContent = sourceContent + `\n# Project: ${name}\n`;
      if (existingContent !== expectedContent && !existingContent.startsWith(sourceContent)) {
        fs.writeFileSync(targetMd, expectedContent);
      }
    }

    // pre-commit hook
    const hookSrc = path.join(os.homedir(), '.git-templates', 'hooks', 'pre-commit');
    if (fs.existsSync(path.join(projDir, '.git')) && fs.existsSync(hookSrc)) {
      const hookDir = path.join(projDir, '.git', 'hooks');
      fs.mkdirSync(hookDir, { recursive: true });
      fs.copyFileSync(hookSrc, path.join(hookDir, 'pre-commit'));
      fs.chmodSync(path.join(hookDir, 'pre-commit'), 0o755);
    }

    return { name, status: 'enrolled' };
  } catch (err: any) {
    return { name, status: 'failed', message: err.message };
  }
}

export function EnrollCommand({ target, yes }: EnrollProps) {
  const { exit } = useApp();
  const [results, setResults] = useState<EnrollResult[]>([]);
  const [phase, setPhase] = useState<'enrolling' | 'done'>('enrolling');
  const [error, setError] = useState('');

  useEffect(() => {
    const brainClaude = path.join(BRAIN_HOME, '_claude', 'CLAUDE.md');

    if (!fs.existsSync(brainClaude)) {
      setError(`Source CLAUDE.md not found at ${brainClaude}. Run onboard.sh first.`);
      setPhase('done');
      return;
    }

    async function doEnroll() {
      const batch: EnrollResult[] = [];

      if (target === 'all') {
        const inv = readJSON<any>(INVENTORY_PATH, { local: [], remote: [] });

        // enroll all local projects that need it
        for (const proj of inv.local || []) {
          if (!proj.has_claude_md || !proj.claude_md_current) {
            batch.push(enrollLocalProject(proj.path, brainClaude));
          }
        }

        // enroll remote hosts
        for (const host of inv.remote || []) {
          if (host.reachable && !host.has_brain_mcp) {
            const result = run('scp', ['-q', brainClaude, `${host.host}:~/.claude/CLAUDE.md`]);
            if (result.ok) {
              batch.push({ name: host.host, status: 'enrolled', message: 'pushed CLAUDE.md' });
            } else {
              batch.push({ name: host.host, status: 'failed', message: result.stderr });
            }
          }
        }
      } else if (fs.existsSync(target)) {
        batch.push(enrollLocalProject(target, brainClaude));
      } else {
        // try as SSH host
        const result = run('scp', ['-q', brainClaude, `${target}:~/.claude/CLAUDE.md`]);
        if (result.ok) {
          batch.push({ name: target, status: 'enrolled', message: 'pushed CLAUDE.md' });
        } else {
          batch.push({ name: target, status: 'failed', message: 'not a path or reachable host' });
        }
      }

      setResults(batch);
      setPhase('done');
    }

    doEnroll();
  }, [target, yes]);

  useEffect(() => {
    if (phase === 'done') {
      const timer = setTimeout(() => exit(), 100);
      return () => clearTimeout(timer);
    }
  }, [phase]);

  if (phase === 'enrolling') {
    return <Text><Spinner type="dots" /> Enrolling {target}...</Text>;
  }

  if (error) {
    return (
      <Box flexDirection="column">
        <Header title="Enroll" subtitle={target} />
        <StatusBadge status="error" label={error} />
      </Box>
    );
  }

  const enrolled = results.filter(r => r.status === 'enrolled');
  const failed = results.filter(r => r.status === 'failed');
  const skipped = results.filter(r => r.status === 'skipped');

  return (
    <Box flexDirection="column">
      <Header title="Enroll" subtitle={target} />

      {results.map(r => (
        <Box key={r.name} gap={1}>
          <Text>  </Text>
          <StatusBadge
            status={r.status === 'enrolled' ? 'ok' : r.status === 'failed' ? 'error' : 'warn'}
            label={r.name}
          />
          {r.message && <Text dimColor>{r.message}</Text>}
        </Box>
      ))}

      <Box marginTop={1}>
        <Text>
          <Text color="green">{enrolled.length} enrolled</Text>
          {'  '}
          <Text color="red">{failed.length} failed</Text>
          {'  '}
          <Text color="yellow">{skipped.length} skipped</Text>
        </Text>
      </Box>
    </Box>
  );
}
