import * as vscode from 'vscode';

let panel: vscode.WebviewPanel | undefined;

export function registerRouterPanel(ctx: vscode.ExtensionContext) {
  const open = vscode.commands.registerCommand('vantabrain.router.show', () => {
    if (panel) {
      panel.reveal(vscode.ViewColumn.Beside);
      return;
    }

    const base = vscode.workspace.getConfiguration('vantabrain').get('dashboardUrl', 'http://localhost:3300');
    panel = vscode.window.createWebviewPanel(
      'vantabrain.router',
      'VantaBrain · Router',
      vscode.ViewColumn.Beside,
      { enableScripts: true, retainContextWhenHidden: true },
    );

    panel.webview.html = renderHtml(base);
    panel.onDidDispose(() => { panel = undefined; });
  });

  ctx.subscriptions.push(open);
}

function renderHtml(base: string): string {
  return `<!doctype html>
<html>
<body style="font-family:-apple-system,system-ui,sans-serif;color:#e6e6e6;background:#0b0e14;padding:16px;margin:0">
  <h2 style="margin:0 0 12px;font-weight:600">Router</h2>
  <div style="background:#11151c;border:1px solid #1e2530;border-radius:8px;padding:12px;margin-bottom:12px">
    <strong>Usage</strong>
    <pre id="usage" style="margin:8px 0 0;white-space:pre-wrap">loading…</pre>
  </div>
  <div style="background:#11151c;border:1px solid #1e2530;border-radius:8px;padding:12px;margin-bottom:12px">
    <strong>Router state</strong>
    <pre id="status" style="margin:8px 0 0;white-space:pre-wrap">loading…</pre>
  </div>
  <button id="handoff" style="background:#1e2530;color:#e6e6e6;border:1px solid #2c3340;border-radius:4px;padding:6px 12px;cursor:pointer">Hand off now</button>
<script>
const BASE = ${JSON.stringify(base)};
async function refresh() {
  try {
    document.getElementById('usage').textContent  = await (await fetch(BASE + '/api/router/usage')).text();
    document.getElementById('status').textContent = await (await fetch(BASE + '/api/router/status')).text();
  } catch (e) {
    document.getElementById('status').textContent = 'error: ' + e.message;
  }
}
document.getElementById('handoff').addEventListener('click', async () => {
  await fetch(BASE + '/api/router/handoff', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ reason: 'vscode-button' }),
  });
  refresh();
});
refresh();
setInterval(refresh, 5000);
</script>
</body>
</html>`;
}
