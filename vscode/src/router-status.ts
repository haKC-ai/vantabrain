import * as vscode from 'vscode';
import * as api from './api';

const REFRESH_MS = 10_000;

let item: vscode.StatusBarItem | undefined;
let handle: NodeJS.Timeout | undefined;

export function registerRouterStatusBar(ctx: vscode.ExtensionContext) {
  item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 48);
  item.command = 'vantabrain.router.show';
  item.text = '$(symbol-event) router…';
  item.tooltip = 'VantaBrain Router — click for panel';
  item.show();
  ctx.subscriptions.push(item);

  const tick = async () => {
    if (!item) { return; }
    try {
      const txt = await api.getRouterStatus();
      const active = (txt.match(/active:\s*(\S+)/) || [])[1] ?? '?';
      const pctMatches = Array.from(txt.matchAll(/5h=([\d.]+)%/g)).map(m => Number(m[1]));
      const max5h = pctMatches.length > 0 ? Math.max(...pctMatches) : NaN;
      item.text = `$(symbol-event) ${active} · 5h ${isFinite(max5h) ? max5h.toFixed(0) : '?'}%`;
      item.tooltip = txt;
      item.backgroundColor = undefined;
    } catch {
      item.text = '$(warning) router offline';
      item.tooltip = 'Router endpoint unreachable';
    }
  };

  void tick();
  handle = setInterval(tick, REFRESH_MS);
  ctx.subscriptions.push({
    dispose: () => {
      if (handle) { clearInterval(handle); handle = undefined; }
      if (item) { item.dispose(); item = undefined; }
    },
  });
}
