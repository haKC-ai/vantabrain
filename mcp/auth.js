/**
 * VantaBrain Auth — JWT validation + token refresh
 *
 * If BRAIN_AUTH_URL is not set, auth is disabled (single-user / local mode).
 * Tokens stored at ~/.vantabrain/auth.json with 0600 perms.
 */

import fs from 'node:fs';
import path from 'node:path';

const AUTH_URL = process.env.BRAIN_AUTH_URL; // e.g. https://auth.example.com
const AUTH_FILE = path.join(process.env.HOME, '.vantabrain', 'auth.json');

let cachedUser = null;

export function isAuthEnabled() {
  return !!AUTH_URL;
}

export async function getUser() {
  if (!isAuthEnabled()) return { id: 'local', email: 'local' };
  if (cachedUser) return cachedUser;

  const tokens = readTokens();
  if (!tokens?.jwt) throw new Error('Not authenticated. Run: vantabrain auth');

  try {
    const resp = await fetch(`${AUTH_URL}/auth/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: tokens.jwt }),
    });

    if (resp.status === 401 && tokens.refresh) {
      // Try refresh
      const refreshResp = await fetch(`${AUTH_URL}/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: tokens.refresh }),
      });
      if (refreshResp.ok) {
        const newTokens = await refreshResp.json();
        writeTokens({ ...tokens, jwt: newTokens.jwt });
        cachedUser = newTokens.user;
        return cachedUser;
      }
      throw new Error('Session expired. Run: vantabrain auth');
    }

    if (!resp.ok) throw new Error('Auth failed');
    cachedUser = (await resp.json()).user;
    return cachedUser;
  } catch (err) {
    if (err.message.includes('fetch failed')) {
      // Auth service unreachable, fall back to local
      return { id: 'local', email: 'local' };
    }
    throw err;
  }
}

function readTokens() {
  try {
    return JSON.parse(fs.readFileSync(AUTH_FILE, 'utf8'));
  } catch { return null; }
}

function writeTokens(tokens) {
  const dir = path.dirname(AUTH_FILE);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(AUTH_FILE, JSON.stringify(tokens, null, 2), { mode: 0o600 });
}

export { readTokens, writeTokens, AUTH_URL, AUTH_FILE };
