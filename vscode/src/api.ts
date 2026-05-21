import * as vscode from 'vscode';
import * as http from 'http';

function getBaseUrl(): string {
  return vscode.workspace.getConfiguration('vantabrain').get('dashboardUrl', 'http://localhost:3300');
}

function request(method: string, path: string, body?: object): Promise<any> {
  const url = new URL(path, getBaseUrl());
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : undefined;
    const req = http.request(url, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}),
      },
      timeout: 10000,
    }, (res) => {
      let chunks = '';
      res.on('data', (c) => chunks += c);
      res.on('end', () => {
        try {
          resolve(JSON.parse(chunks));
        } catch {
          resolve(chunks);
        }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('timeout')); });
    if (data) { req.write(data); }
    req.end();
  });
}

export async function ping(): Promise<boolean> {
  try {
    await request('GET', '/api/status');
    return true;
  } catch {
    return false;
  }
}

export async function getStatus(): Promise<any> {
  return request('GET', '/api/status');
}

export async function getFleet(): Promise<any> {
  return request('GET', '/api/fleet');
}

export async function getMachines(): Promise<any[]> {
  return request('GET', '/api/machines');
}

export async function getStats(): Promise<any> {
  return request('GET', '/api/stats');
}

export async function getSessions(): Promise<any[]> {
  return request('GET', '/api/sessions');
}

export async function getBrain(): Promise<any> {
  return request('GET', '/api/brain');
}

export async function getSettings(): Promise<any> {
  return request('GET', '/api/settings');
}

export async function autoSync(): Promise<any> {
  return request('POST', '/api/auto-sync');
}

export async function scanFleet(): Promise<any> {
  return request('POST', '/api/fleet/scan');
}

export async function enrollProject(name: string): Promise<any> {
  return request('POST', `/api/fleet/enroll/${encodeURIComponent(name)}`);
}

export async function pushSettingsToDb(settings: object): Promise<any> {
  return request('POST', '/api/settings', { settings });
}

export async function setSingleKey(key: string, value: any, scope?: string): Promise<any> {
  return request('POST', '/api/settings/key', { key, value, scope });
}

export async function getActivityLog(): Promise<any[]> {
  return request('GET', '/api/activity-log');
}

export async function getStatusFull(): Promise<any> {
  return request('GET', '/api/status');
}

export async function getInsults(): Promise<any> {
  return request('GET', '/api/insults');
}

export async function getPlugins(): Promise<any> {
  return request('GET', '/api/plugins');
}

export async function togglePlugin(plugin: string, enabled: boolean): Promise<any> {
  return request('POST', '/api/plugins/toggle', { plugin, enabled });
}

export async function sessionPrepCheck(cwd: string): Promise<any> {
  return request('POST', '/api/session/prep', { cwd });
}

export async function refreshStubByPath(projPath: string): Promise<any> {
  return request('POST', '/api/fleet/refresh-stub', { path: projPath });
}

export async function refreshAllStubs(): Promise<any> {
  return request('POST', '/api/fleet/refresh-stub', { all: true });
}

export async function getRouterUsage(): Promise<string> {
  return request('GET', '/api/router/usage');
}

export async function getRouterStatus(): Promise<string> {
  return request('GET', '/api/router/status');
}

export async function forceRouterHandoff(reason: string): Promise<any> {
  return request('POST', '/api/router/handoff', { reason });
}
