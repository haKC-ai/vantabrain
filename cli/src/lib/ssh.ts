import fs from 'node:fs';
import os from 'node:os';
import { SSH_CONFIG } from './config.js';

export interface SSHHost {
  alias: string;
  hostname: string;
  user: string;
}

export function parseSSHConfig(): SSHHost[] {
  if (!fs.existsSync(SSH_CONFIG)) return [];

  const content = fs.readFileSync(SSH_CONFIG, 'utf-8');
  const hosts: SSHHost[] = [];
  let current: Partial<SSHHost> = {};

  for (const rawLine of content.split('\n')) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) continue;

    const [key, ...rest] = line.split(/\s+/);
    const val = rest.join(' ');

    if (key.toLowerCase() === 'host') {
      if (current.alias && current.hostname) {
        if (!current.alias.includes('*') && !current.alias.startsWith('git.')) {
          hosts.push({
            alias: current.alias,
            hostname: current.hostname,
            user: current.user || os.userInfo().username,
          });
        }
      }
      current = { alias: val.split(/\s+/)[0] };
    } else if (key.toLowerCase() === 'hostname') {
      current.hostname = val;
    } else if (key.toLowerCase() === 'user') {
      current.user = val;
    }
  }

  // emit last entry
  if (current.alias && current.hostname) {
    if (!current.alias.includes('*') && !current.alias.startsWith('git.')) {
      hosts.push({
        alias: current.alias,
        hostname: current.hostname!,
        user: current.user || os.userInfo().username,
      });
    }
  }

  return hosts;
}
