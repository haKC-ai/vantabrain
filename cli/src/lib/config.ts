import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';

export const BRAIN_HOME = process.env.BRAIN_HOME || path.join(os.homedir(), 'VantaBrain');
export const FLEET_DIR = path.join(BRAIN_HOME, 'fleet');
export const LIVE_DIR = path.join(BRAIN_HOME, '.live');
export const INVENTORY_PATH = path.join(FLEET_DIR, 'inventory.json');
export const SESSION_REGISTRY = path.join(LIVE_DIR, 'sessions.json');
export const LIVE_STATE = path.join(LIVE_DIR, 'state.json');
export const SSH_CONFIG = process.env.SSH_CONFIG || path.join(os.homedir(), '.ssh', 'config');
export const AUTH_FILE = path.join(os.homedir(), '.vantabrain', 'auth.json');

export function ensureDir(dir: string) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

export function readJSON<T>(filepath: string, fallback: T): T {
  try {
    return JSON.parse(fs.readFileSync(filepath, 'utf-8'));
  } catch {
    return fallback;
  }
}

export function writeJSON(filepath: string, data: unknown) {
  ensureDir(path.dirname(filepath));
  fs.writeFileSync(filepath, JSON.stringify(data, null, 2));
}
