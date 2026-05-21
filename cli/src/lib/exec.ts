import { execFileSync, execFile } from 'node:child_process';
import { BRAIN_HOME } from './config.js';

export type RunResult = { ok: true; stdout: string } | { ok: false; stderr: string };

export function run(cmd: string, args: string[], opts?: { cwd?: string; timeout?: number }): RunResult {
  try {
    const result = execFileSync(cmd, args, {
      cwd: opts?.cwd || BRAIN_HOME,
      timeout: opts?.timeout || 30000,
      encoding: 'utf-8',
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    return { ok: true, stdout: result.trim() };
  } catch (err: any) {
    return { ok: false, stderr: err.stderr?.trim() || err.message };
  }
}

export function runAsync(cmd: string, args: string[], opts?: { cwd?: string; timeout?: number }): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, {
      cwd: opts?.cwd || BRAIN_HOME,
      timeout: opts?.timeout || 15000,
      encoding: 'utf-8',
    }, (err, stdout, stderr) => {
      if (err) {
        reject(new Error(stderr?.trim() || err.message));
        return;
      }
      resolve(stdout?.trim() || '');
    });
  });
}

export function gitExec(args: string[]): RunResult {
  return run('git', args, { cwd: BRAIN_HOME });
}

export function sshExec(host: string, command: string, timeout = 5000): Promise<string> {
  return runAsync('ssh', [
    '-o', 'ConnectTimeout=5',
    '-o', 'BatchMode=yes',
    '-o', 'StrictHostKeyChecking=accept-new',
    host,
    command,
  ], { timeout });
}
