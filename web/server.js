// VantaBrain Web Dashboard — localhost server
import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { initSchema, sql, pushSettings, pullSettings, getSettingsSnapshot, mergeSettings, LOCAL_MACHINE, BRAIN_HOME } from './db.js';
import fs from 'node:fs';
import os from 'node:os';
import api from './api/routes.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Initialize Postgres schema (no data import — fresh sync only)
await initSchema();
console.log('  ✻ Neon Postgres connected and schema ready');

// Seed settings: on first boot, push local settings.json to DB.
// On subsequent boots, merge local with DB (DB wins for global keys).
try {
  const settingsPath = path.join(os.homedir(), '.claude', 'settings.json');
  if (fs.existsSync(settingsPath)) {
    const local = JSON.parse(fs.readFileSync(settingsPath, 'utf-8'));
    const snapshot = await getSettingsSnapshot();
    if (!snapshot) {
      // First time: seed DB from local settings
      await pushSettings(local);
      console.log('  ✻ Settings seeded to DB (first run)');
    } else {
      // Merge: DB wins for global, local wins for paths
      const result = await mergeSettings(local);
      if (result.changes.length > 0) {
        fs.writeFileSync(settingsPath, JSON.stringify(result.merged, null, 2));
        console.log(`  ✻ Settings synced (${result.changes.length} changes merged)`);
      } else {
        console.log('  ✻ Settings in sync');
      }
    }
  }
} catch (e) {
  console.error('  ! Settings sync failed:', e.message);
}

const app = new Hono();

// Inject sql into every request context
app.use('*', async (c, next) => {
  c.set('sql', sql);
  await next();
});

// API routes
app.route('/api', api);

// ── Installer endpoint ────────────────────────────────────────────────
// Serves ../install.sh as plain text so users can curl-pipe-bash from this
// host if they choose to self-host the installer. Read fresh per request so
// the served script always matches the repo on disk.
const INSTALLER_PATH = path.join(__dirname, '..', 'install.sh');

function readInstaller() {
  try {
    return fs.readFileSync(INSTALLER_PATH, 'utf-8');
  } catch (e) {
    return null;
  }
}

function installerResponse() {
  const script = readInstaller();
  if (script == null) {
    return new Response('installer not found\n', {
      status: 500,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }
  return new Response(script, {
    status: 200,
    headers: {
      'Content-Type': 'text/x-shellscript; charset=utf-8',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

// Explicit paths — work regardless of user-agent
app.get('/install.sh', () => installerResponse());
app.get('/install', () => installerResponse());

// Root: if a shell client (curl/wget) hits `/`, return the installer;
// browsers still get the dashboard via the static handler below.
app.get('/', (c, next) => {
  const ua = (c.req.header('user-agent') || '').toLowerCase();
  if (ua.startsWith('curl/') || ua.startsWith('wget/') || ua.includes('libfetch')) {
    return installerResponse();
  }
  return next();
});

// Static files (no cache in dev)
app.use('/*', async (c, next) => {
  await next();
  c.header('Cache-Control', 'no-cache, no-store, must-revalidate');
});
app.use('/*', serveStatic({ root: path.join(__dirname, 'public') }));

// SPA fallback
app.get('*', (c) => c.redirect('/'));

const PREFERRED_PORT = parseInt(process.env.DASHBOARD_PORT || '3300', 10);
const MAX_PORT_TRIES = 10;

function checkPort(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => { srv.close(); resolve(true); });
    srv.listen(port, '127.0.0.1');
  });
}

async function findPort(start, tries) {
  for (let p = start; p < start + tries; p++) {
    if (await checkPort(p)) return p;
  }
  return null;
}

(async () => {
  const port = await findPort(PREFERRED_PORT, MAX_PORT_TRIES);
  if (!port) {
    console.error(`  ✗ No available port in range ${PREFERRED_PORT}-${PREFERRED_PORT + MAX_PORT_TRIES - 1}`);
    process.exit(1);
  }
  if (port !== PREFERRED_PORT) {
    console.log(`  ! Port ${PREFERRED_PORT} in use, using ${port}`);
  }

  serve({ fetch: app.fetch, port, hostname: '127.0.0.1' }, (info) => {
    console.log(`\n  ✻ VantaBrain Dashboard`);
    console.log(`  → http://localhost:${info.port}\n`);
  });

  // ── Filesystem Watchers ──────────────────────────────────────────────
  // Watch for new projects and settings changes in real-time.

  const claudeProjectsDir = path.join(os.homedir(), '.claude', 'projects');
  const settingsPath = path.join(os.homedir(), '.claude', 'settings.json');

  // Debounce helper
  const debounceTimers = {};
  function debounce(key, fn, ms = 3000) {
    if (debounceTimers[key]) clearTimeout(debounceTimers[key]);
    debounceTimers[key] = setTimeout(fn, ms);
  }

  // Watch ~/.claude/projects/ for new project directories
  try {
    if (fs.existsSync(claudeProjectsDir)) {
      fs.watch(claudeProjectsDir, { persistent: false }, (eventType, filename) => {
        if (!filename) return;
        debounce('projects-' + filename, async () => {
          try {
            const dirPath = path.join(claudeProjectsDir, filename);
            if (!fs.existsSync(dirPath) || !fs.statSync(dirPath).isDirectory()) return;
            // New project directory appeared — trigger harvest
            const resp = await fetch(`http://localhost:${port}/api/harvest-sessions`, { method: 'POST' });
            if (resp.ok) console.log(`  ✻ Watcher: harvested sessions (new activity in ${filename})`);
          } catch {}
        });
      });
      console.log('  ✻ Watching ~/.claude/projects/ for new sessions');

      // Also watch each project's memory/ dir for new auto-memory files
      for (const dir of fs.readdirSync(claudeProjectsDir)) {
        const memDir = path.join(claudeProjectsDir, dir, 'memory');
        if (fs.existsSync(memDir) && fs.statSync(memDir).isDirectory()) {
          try {
            fs.watch(memDir, { persistent: false }, (eventType, filename) => {
              if (!filename || !filename.endsWith('.md')) return;
              debounce('memory-' + dir + '-' + filename, () => {
                try {
                  const src = path.join(memDir, filename);
                  if (!fs.existsSync(src) || filename === 'MEMORY.md') return;
                  // Extract project name from mangled dir name
                  const projName = dir.split('-').pop();
                  const target = path.join(BRAIN_HOME, 'learnings', `claude-memory_${projName}_${filename}`);
                  fs.copyFileSync(src, target);
                  console.log(`  ✻ Watcher: harvested memory ${projName}/${filename}`);
                } catch {}
              }, 2000);
            });
          } catch {}
        }
      }
      console.log('  ✻ Watching ~/.claude/projects/*/memory/ for auto-memories');
    }
  } catch (e) {
    console.error('  ! Projects watcher failed:', e.message);
  }

  // Watch settings.json for external changes
  try {
    if (fs.existsSync(settingsPath)) {
      fs.watch(settingsPath, { persistent: false }, () => {
        debounce('settings', async () => {
          try {
            const local = JSON.parse(fs.readFileSync(settingsPath, 'utf-8'));
            const result = await mergeSettings(local);
            if (result.changes.length > 0) {
              fs.writeFileSync(settingsPath, JSON.stringify(result.merged, null, 2));
              console.log(`  ✻ Watcher: settings.json changed externally, merged ${result.changes.length} changes`);
            }
          } catch {}
        });
      });
      console.log('  ✻ Watching ~/.claude/settings.json for changes');
    }
  } catch (e) {
    console.error('  ! Settings watcher failed:', e.message);
  }
})();
