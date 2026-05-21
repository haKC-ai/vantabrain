import React, { useState, useEffect, useCallback } from 'react';
import { Box, Text, useApp, useInput } from 'ink';
import SelectInput from 'ink-select-input';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { BRAIN_HOME, readJSON, INVENTORY_PATH, LIVE_STATE, SESSION_REGISTRY } from '../lib/config.js';
import { run } from '../lib/exec.js';
import { Table, type Column } from '../components/Table.js';

// ── Constants ───────────────────────────────────────────────────────────────

const CLAUDE_DIR = path.join(os.homedir(), '.claude');

// Optional git identity. If both env vars are set, onboard will set the
// VantaBrain repo's local git user.name/user.email to these values. Otherwise
// the step is skipped — the user's existing git identity is left untouched.
const GIT_NAME = process.env.VB_GIT_NAME || '';
const GIT_EMAIL = process.env.VB_GIT_EMAIL || '';
const GIT_USERNAME = process.env.VB_GIT_USERNAME || '';

// VANTABRAIN SETUP ascii -- 3 lines, animated with theme colors
const LOGO_LINES = [
  '\u273B\u2591\u2588\u2591\u2588\u2591\u2588\u2580\u2588\u2591\u2588\u2580\u2588\u2591\u2580\u2588\u2580\u2591\u2588\u2580\u2588\u2591\u2588\u2580\u2584\u2591\u2588\u2580\u2584\u2591\u2588\u2580\u2588\u2591\u2580\u2588\u2580\u2591\u2588\u2580\u2588\u2591\u2591\u2591\u2588\u2580\u2580\u2591\u2588\u2580\u2580\u2591\u2580\u2588\u2580\u2591\u2588\u2591\u2588\u2591\u2588\u2580\u2588\u2591\u273B',
  '\u273B\u2591\u2580\u2584\u2580\u2591\u2588\u2580\u2588\u2591\u2588\u2591\u2588\u2591\u2591\u2588\u2591\u2591\u2588\u2580\u2588\u2591\u2588\u2580\u2584\u2591\u2588\u2580\u2584\u2591\u2588\u2580\u2588\u2591\u2591\u2588\u2591\u2591\u2588\u2591\u2588\u2591\u2591\u2591\u2580\u2580\u2588\u2591\u2588\u2580\u2580\u2591\u2591\u2588\u2591\u2591\u2588\u2591\u2588\u2591\u2588\u2580\u2580\u2591\u273B',
  '\u273B\u2591\u2591\u2580\u2591\u2591\u2580\u2591\u2580\u2591\u2580\u2591\u2580\u2591\u2591\u2580\u2591\u2591\u2580\u2591\u2580\u2591\u2580\u2580\u2591\u2591\u2580\u2591\u2580\u2591\u2580\u2591\u2580\u2591\u2580\u2580\u2580\u2591\u2580\u2591\u2580\u2591\u2591\u2591\u2580\u2580\u2580\u2591\u2580\u2580\u2580\u2591\u2591\u2580\u2591\u2591\u2580\u2580\u2580\u2591\u2580\u2591\u2591\u2591\u273B',
];

// VANTA banner -- 7 lines
const LOGO = `\
\u2591\u2588\u2588    \u2591\u2588\u2588  \u2591\u2588\u2588\u2588  \u2591\u2588\u2588\u2588    \u2591\u2588\u2591\u2588\u2588\u2588\u2588\u2588\u2588\u2588\u2588\u2588\u2591\u2588\u2588\u2588
\u2591\u2588\u2588    \u2591\u2588\u2588 \u2591\u2588\u2588\u2591\u2588\u2588 \u2591\u2588\u2588\u2588\u2588   \u2591\u2588\u2588   \u2591\u2588\u2588  \u2591\u2588\u2588\u2591\u2588\u2588
\u2591\u2588\u2588    \u2591\u2588\u2588\u2591\u2588\u2588  \u2591\u2588\u2588\u2591\u2588\u2588\u2591\u2588\u2588  \u2591\u2588\u2588   \u2591\u2588\u2588 \u2591\u2588\u2588  \u2591\u2588\u2588
\u2591\u2588\u2588    \u2591\u2588\u2591\u2588\u2588\u2588\u2588\u2588\u2588\u2588\u2588\u2591\u2588\u2588 \u2591\u2588\u2588 \u2591\u2588\u2588   \u2591\u2588\u2588\u2591\u2588\u2588\u2588\u2588\u2588\u2588\u2588\u2588\u2588
 \u2591\u2588\u2588  \u2591\u2588\u2588\u2591\u2588\u2588    \u2591\u2588\u2591\u2588\u2588  \u2591\u2588\u2588\u2591\u2588\u2588   \u2591\u2588\u2588\u2591\u2588\u2588    \u2591\u2588\u2588
  \u2591\u2588\u2588\u2591\u2588\u2588 \u2591\u2588\u2588    \u2591\u2588\u2591\u2588\u2588   \u2591\u2588\u2588\u2588\u2588   \u2591\u2588\u2588\u2591\u2588\u2588    \u2591\u2588\u2588
   \u2591\u2588\u2588\u2588  \u2591\u2588\u2588    \u2591\u2588\u2591\u2588\u2588    \u2591\u2588\u2588\u2588   \u2591\u2588\u2588\u2591\u2588\u2588    \u2591\u2588\u2588 `;

const CIPHER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*<>{}[]|/\\';

// Color themes for the logo animation
const THEMES: Record<string, string[][]> = {
  cyan: [
    ['\x1b[38;2;0;140;180m', '\x1b[38;2;0;180;220m', '\x1b[38;2;0;210;240m', '\x1b[38;2;80;235;255m', '\x1b[38;2;140;245;255m'],
  ],
  magenta: [
    ['\x1b[38;2;140;0;120m', '\x1b[38;2;180;0;160m', '\x1b[38;2;220;40;200m', '\x1b[38;2;240;80;220m', '\x1b[38;2;255;140;240m'],
  ],
  green: [
    ['\x1b[38;2;0;120;40m', '\x1b[38;2;0;170;60m', '\x1b[38;2;0;210;80m', '\x1b[38;2;80;240;100m', '\x1b[38;2;140;255;160m'],
  ],
  amber: [
    ['\x1b[38;2;160;100;0m', '\x1b[38;2;200;140;0m', '\x1b[38;2;230;170;0m', '\x1b[38;2;250;200;40m', '\x1b[38;2;255;230;100m'],
  ],
  red: [
    ['\x1b[38;2;140;0;0m', '\x1b[38;2;190;20;20m', '\x1b[38;2;220;50;30m', '\x1b[38;2;240;90;60m', '\x1b[38;2;255;140;100m'],
  ],
  purple: [
    ['\x1b[38;2;80;0;160m', '\x1b[38;2;120;40;200m', '\x1b[38;2;160;80;230m', '\x1b[38;2;190;120;245m', '\x1b[38;2;220;170;255m'],
  ],
  neon: [
    ['\x1b[38;2;0;255;100m', '\x1b[38;2;0;255;200m', '\x1b[38;2;100;255;255m', '\x1b[38;2;200;100;255m', '\x1b[38;2;255;0;200m'],
  ],
};

const THEME_NAMES = Object.keys(THEMES);
function pickTheme(): string[] {
  return THEMES[THEME_NAMES[Math.floor(Math.random() * THEME_NAMES.length)]]![0];
}
const LEFT_THEME = pickTheme();
let RIGHT_THEME = pickTheme();
while (RIGHT_THEME === LEFT_THEME && THEME_NAMES.length > 1) {
  RIGHT_THEME = pickTheme();
}
const RESET = '\x1b[0m';

// ── Contribution Grid (ported from grid.py) ─────────────────────────────────

const GRID_PALETTES: Record<string, number[]> = {
  green:  [236, 22,  28,  34,  40 ],
  blue:   [236, 17,  19,  27,  33 ],
  purple: [236, 53,  91,  128, 165],
  cyan:   [236, 23,  30,  37,  44 ],
  orange: [236, 130, 166, 172, 208],
  red:    [236, 52,  88,  124, 160],
  pink:   [236, 89,  126, 163, 200],
  amber:  [236, 94,  136, 178, 220],
  neon:   [236, 22,  46,  82,  118],
};

// Grid cipher chars for animation
const GRID_CIPHER = '▪▫◇◆●○□■△▽';
const GRID_DIM = '\x1b[2m\x1b[38;5;236m';

// Pre-generate the grid cells (raw structure) for animation
const GRID_RAW = (() => {
  const palNames = Object.keys(GRID_PALETTES);
  const pal = GRID_PALETTES[palNames[Math.floor(Math.random() * palNames.length)]];
  const SQ = '\u25AA';

  function cell(lvl: number): { ansi: string; plain: string } {
    return { ansi: `\x1b[38;5;${pal[lvl]}m${SQ}${RESET}`, plain: SQ };
  }

  const E = cell(0), L1 = cell(1), L2 = cell(2), L3 = cell(3), L4 = cell(4);

  const letters: Record<string, typeof E[][]> = {
    G: [[E,L3,L4,L4,E],[L4,L2,E,E,L1],[L3,E,E,E,E],[L4,E,E,L3,L4],[L3,E,E,E,L2],[L2,L1,E,E,L4],[E,L4,L3,L4,E]],
    R: [[L4,L3,L4,L2,E],[L3,E,E,L1,L4],[L4,E,E,E,L3],[L3,L4,L4,L4,E],[L4,E,L2,E,E],[L2,E,E,L4,E],[L4,E,E,L1,L3]],
    I: [[L2,L4,L3,L4,L1],[E,E,L4,E,E],[E,E,L3,E,E],[E,E,L4,E,E],[E,E,L2,E,E],[E,E,L4,E,E],[L1,L4,L3,L4,L2]],
    D: [[L4,L4,L3,E,E],[L3,E,L1,L4,E],[L4,E,E,L2,L3],[L2,E,E,E,L4],[L4,E,E,L1,L3],[L3,E,L2,L4,E],[L4,L4,L4,E,E]],
  };

  const word = 'GRID', spacing = 2, margin = 2;
  const totalCols = word.length * 5 + (word.length - 1) * spacing + margin * 2;

  function noiseCell(): typeof E {
    const r = Math.random();
    return r < 0.68 ? E : r < 0.80 ? L1 : r < 0.90 ? L2 : r < 0.96 ? L3 : L4;
  }
  function marginCell(): typeof E {
    const r = Math.random();
    return r < 0.72 ? E : r < 0.85 ? L1 : r < 0.93 ? L2 : L3;
  }

  const rows: typeof E[][] = [];

  // 2 noise rows above
  rows.push(Array.from({ length: totalCols }, noiseCell));
  rows.push(Array.from({ length: totalCols }, noiseCell));

  // 7 letter rows
  for (let row = 0; row < 7; row++) {
    const cells: typeof E[] = [];
    for (let m = 0; m < margin; m++) cells.push(marginCell());
    for (let i = 0; i < word.length; i++) {
      for (let col = 0; col < 5; col++) cells.push(letters[word[i]][row][col]);
      if (i < word.length - 1) for (let s = 0; s < spacing; s++) cells.push(marginCell());
    }
    for (let m = 0; m < margin; m++) cells.push(marginCell());
    rows.push(cells);
  }

  // 2 noise rows below
  rows.push(Array.from({ length: totalCols }, noiseCell));
  rows.push(Array.from({ length: totalCols }, noiseCell));

  return rows;
})();

// Fully rendered (final state) grid lines
const GRID_LINES = GRID_RAW.map(row => row.map(c => c.ansi).join(' '));

// ── Glyphs & Helpers ────────────────────────────────────────────────────────

const PL_LEFT = '\ue0b6';
const PL_RIGHT = '\ue0b4';
const G_CHECK = '\u2713';
const G_CROSS = '\u2717';
const G_RING  = '\u25CB';
const G_ARROW = '\u21B3';
const G_STAR  = '\u273B';

// Forward + reverse cycle for smooth continuous animation (Claude Code pattern)
const _SPIN_CHARS = ['\u00B7', '\u273B', '\u273D', '\u2736', '\u2733', '\u2722'];
const THINK_FRAMES = [..._SPIN_CHARS, ...[..._SPIN_CHARS].reverse()];

// Dynamic verbs for command execution (sampled randomly per action)
const SPINNER_VERBS = [
  'Processing', 'Working', 'Scanning', 'Analyzing', 'Computing',
  'Syncing', 'Resolving', 'Indexing', 'Configuring', 'Preparing',
  'Building', 'Checking', 'Verifying', 'Discovering', 'Collecting',
  'Evaluating', 'Bootstrapping', 'Assembling', 'Orchestrating',
];

function plPill(text: string, r: number, g: number, b: number): string {
  const fg = `\x1b[38;2;${r};${g};${b}m`;
  const bg = `\x1b[48;2;${r};${g};${b}m`;
  const black = '\x1b[38;2;20;20;20m';
  return `${fg}${PL_LEFT}${bg}${black} ${text} ${RESET}${fg}${PL_RIGHT}${RESET}`;
}

type Phase = 'banner' | 'setup' | 'summary' | 'menu';

interface Step {
  label: string;
  status: 'pending' | 'running' | 'done' | 'error';
  detail?: string;
  action: () => string;
}

interface MenuAction {
  label: string;
  value: string;
}

// ── Think Spinner ───────────────────────────────────────────────────────────

function ThinkSpinner({ color = 'cyan' }: { color?: string }) {
  const [frame, setFrame] = useState(0);
  useEffect(() => {
    const interval = setInterval(() => {
      setFrame(f => (f + 1) % THINK_FRAMES.length);
    }, 120);
    return () => clearInterval(interval);
  }, []);
  return <Text color={color}>{THINK_FRAMES[frame]}</Text>;
}

// ── Glimmer Text (shimmer sweep across text — Claude Code inspired) ────────

function GlimmerText({ text, color = 'cyan' }: { text: string; color?: string }) {
  const [tick, setTick] = useState(0);
  const chars = [...text];
  const len = chars.length;
  const window = 4;
  const cycle = len + window + 8;

  useEffect(() => {
    const iv = setInterval(() => setTick(t => (t + 1) % cycle), 50);
    return () => clearInterval(iv);
  }, [cycle]);

  const glimmerStart = tick - 4;

  return (
    <Text>
      {chars.map((ch, i) => {
        const dist = i - glimmerStart;
        if (dist >= 0 && dist < window) {
          return <Text key={i} color={color}>{ch}</Text>;
        }
        return <Text key={i} dimColor>{ch}</Text>;
      })}
    </Text>
  );
}

function pickVerb(): string {
  return SPINNER_VERBS[Math.floor(Math.random() * SPINNER_VERBS.length)];
}

// ── Styled Title ────────────────────────────────────────────────────────────

function StyledTitle({ title, color }: { title: string; color?: string }) {
  const c: [number, number, number] = color === 'green' ? [0, 180, 80] :
    color === 'red' ? [220, 50, 30] :
    color === 'magenta' ? [180, 0, 160] :
    [0, 160, 210];
  return <Text>{plPill(` ${G_STAR} ${title}`, c[0], c[1], c[2])}</Text>;
}

// ── Banner Animations (random pick per launch) ─────────────────────────────

type AnimFn = (grid: string[][], r: number, c: number, ch: string, tick: number, total: number, shade: string) => string;

// decrypt: cipher zone sweeps L→R
const animDecrypt: AnimFn = (grid, r, c, ch, tick, total, shade) => {
  const cols = Math.max(...grid.map(row => row.length));
  const idx = r * cols + c;
  const speed = Math.max(1, Math.floor(grid.length * cols / 30));
  const revealed = tick * speed;
  const zone = speed * 4;
  if (idx < revealed) return shade + ch + RESET;
  if (idx < revealed + zone) return '\x1b[2m' + shade + CIPHER[(r * 137 + c * 97 + tick * 31) % CIPHER.length] + RESET;
  return ' ';
};

// rain: characters fall from top into position
const animRain: AnimFn = (_grid, r, c, ch, tick, total, shade) => {
  const landTick = Math.floor((c * 7 + r * 3) % (total * 0.7));
  if (tick < landTick) {
    const rainRow = (tick * 2 + c * 5) % (r + 4);
    if (Math.abs(rainRow - r) < 2) return '\x1b[2m' + shade + CIPHER[(tick * 13 + c * 7) % CIPHER.length] + RESET;
    return ' ';
  }
  const fade = Math.min(1, (tick - landTick) / 5);
  return fade >= 0.5 ? shade + ch + RESET : '\x1b[2m' + shade + ch + RESET;
};

// typewriter: row by row, left to right with cursor
const animTypewriter: AnimFn = (grid, r, c, _ch, tick, _total, shade) => {
  const cols = Math.max(...grid.map(row => row.length));
  const charsPerTick = 3;
  const typed = tick * charsPerTick;
  const idx = r * cols + c;
  if (idx < typed) return shade + _ch + RESET;
  if (idx === typed || idx === typed + 1) return shade + '\u2588' + RESET; // cursor block
  return ' ';
};

// scatter: random positions fill in
const animScatter: AnimFn = (grid, r, c, ch, tick, total, shade) => {
  const cols = Math.max(...grid.map(row => row.length));
  const hash = ((r * 137 + c * 97 + 42) * 2654435761) >>> 0;
  const threshold = (hash % 100) / 100;
  const progress = tick / total;
  if (progress > threshold) return shade + ch + RESET;
  if (progress > threshold - 0.15) return '\x1b[2m' + shade + CIPHER[(hash + tick) % CIPHER.length] + RESET;
  return ' ';
};

// glow: whole logo fades in dim → bright
const animGlow: AnimFn = (_grid, r, c, ch, tick, total, shade) => {
  const progress = tick / total;
  const wave = Math.sin((progress * 3 - (r + c) * 0.05) * Math.PI);
  if (progress < 0.2) return ' ';
  if (wave > 0.3 || progress > 0.7) return shade + ch + RESET;
  return '\x1b[2m' + shade + ch + RESET;
};

// matrix: column rain solidifies into logo
const animMatrix: AnimFn = (grid, r, c, ch, tick, total, shade) => {
  const progress = tick / total;
  const colDelay = (c * 3 + 7) % 15;
  const solidAt = 0.3 + colDelay / 40;
  if (progress > solidAt) return shade + ch + RESET;
  const rainPos = (tick * 2 + colDelay) % (grid.length + 6);
  if (Math.abs(rainPos - r) < 2 && progress > 0.05) {
    return '\x1b[2m' + shade + CIPHER[(tick * 11 + c * 13 + r) % CIPHER.length] + RESET;
  }
  return ' ';
};

// wipe: horizontal reveal
const animWipe: AnimFn = (grid, r, _c, ch, tick, total, shade) => {
  const cols = Math.max(...grid.map(row => row.length));
  const progress = tick / total;
  const revealCol = Math.floor(progress * (cols + 10));
  if (_c < revealCol - 3) return shade + ch + RESET;
  if (_c < revealCol) return '\x1b[2m' + shade + ch + RESET;
  return ' ';
};

// sparkle: random chars flash bright then settle
const animSparkle: AnimFn = (_grid, r, c, ch, tick, total, shade) => {
  const hash = ((r * 97 + c * 137 + 31) * 2654435761) >>> 0;
  const flashTick = hash % Math.floor(total * 0.8);
  const dist = tick - flashTick;
  if (dist < 0) return ' ';
  if (dist < 3) return '\x1b[1m' + shade + CIPHER[(hash + tick) % CIPHER.length] + RESET;
  if (dist < 6) return '\x1b[1m' + shade + ch + RESET;
  return shade + ch + RESET;
};

const BANNER_ANIMS: AnimFn[] = [animDecrypt, animRain, animTypewriter, animScatter, animGlow, animMatrix, animWipe, animSparkle];
const GRID_ANIMS: AnimFn[] = [animDecrypt, animRain, animScatter, animGlow, animMatrix, animWipe, animSparkle];

// ── Banner + Grid Component ─────────────────────────────────────────────────

function Banner({ onComplete }: { onComplete: () => void }) {
  const [tick, setTick] = useState(0);
  const [bannerAnim] = useState(() => BANNER_ANIMS[Math.floor(Math.random() * BANNER_ANIMS.length)]);
  const [gridAnim] = useState(() => GRID_ANIMS[Math.floor(Math.random() * GRID_ANIMS.length)]);

  const logoGrid = LOGO.split('\n').map(line => [...line]);
  const logoRows = logoGrid.length;
  const logoCols = Math.max(...logoGrid.map(r => r.length));
  const totalChars = logoRows * logoCols;
  const revealSpeed = Math.max(1, Math.floor(totalChars / 30));
  const totalTicks = Math.ceil(totalChars / revealSpeed) + 5;

  useEffect(() => {
    const interval = setInterval(() => {
      setTick(t => {
        const next = t + 1;
        if (next >= totalTicks) {
          clearInterval(interval);
          setTimeout(onComplete, 800);
        }
        return next;
      });
    }, 50);
    return () => clearInterval(interval);
  }, []);

  const theme = LEFT_THEME;
  const bannerLines = logoGrid.map((row, r) => {
    const shadeIdx = Math.min(Math.floor((r / logoRows) * theme.length), theme.length - 1);
    const shade = theme[shadeIdx];
    return row.map((ch, c) => {
      if (ch === ' ') return ' ';
      return bannerAnim(logoGrid, r, c, ch, tick, totalTicks, shade);
    }).join('');
  });

  // Grid animation (starts at 20% of banner)
  const gridStart = Math.floor(totalTicks * 0.2);
  const gridTick = Math.max(0, tick - gridStart);
  const gridTotal = totalTicks - gridStart;

  const gridLines = GRID_RAW.map((row, r) => {
    return row.map((cell, c) => {
      if (gridTick <= 0) return ' ';
      const ch = cell.plain;
      // Use the cell's ANSI as "shade" for grid
      const shade = cell.ansi.replace(ch + RESET, '').replace(RESET, '');
      const result = gridAnim(GRID_RAW.map(row => row.map(c => c.plain)), r, c, ch, gridTick, gridTotal, shade);
      // If the anim returned the final char, use the pre-colored ansi version
      if (result.includes(ch) && !result.includes(CIPHER[0])) return cell.ansi;
      return result;
    }).join(' ');
  });

  return (
    <Box flexDirection="column" marginTop={1}>
      <Box flexDirection="row" marginTop={0}>
        <Box flexDirection="column" marginTop={2}>
          {bannerLines.map((line, i) => (
            <Text key={`l${i}`}>    {line}</Text>
          ))}
        </Box>
        <Box flexDirection="column" marginLeft={2}>
          {gridLines.map((line, i) => (
            <Text key={`g${i}`}>{line}</Text>
          ))}
        </Box>
      </Box>
    </Box>
  );
}

// ── Compact Setup (auto-run, single line, Ctrl+O to expand) ────────────────

interface StepResult {
  label: string;
  status: 'pending' | 'running' | 'done' | 'error';
  detail: string;
}

function CompactSetup({ steps, onComplete }: { steps: Step[]; onComplete: () => void }) {
  const [results, setResults] = useState<StepResult[]>([]);
  const [cursor, setCursor] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const [done, setDone] = useState(false);

  // Ctrl+O toggles expanded view
  useInput((input, _key) => {
    if (input === '\x0F') setExpanded(e => !e);  // Ctrl+O
  });

  // Auto-run all steps sequentially
  useEffect(() => {
    if (cursor >= steps.length) {
      setDone(true);
      const timer = setTimeout(onComplete, 600);
      return () => clearTimeout(timer);
    }
    const step = steps[cursor];
    setResults(prev => [...prev, { label: step.label, status: 'running', detail: '' }]);
    const timer = setTimeout(() => {
      let detail = '';
      let status: 'done' | 'error' = 'done';
      try { detail = step.action(); }
      catch (e: any) { detail = e.message || 'Failed'; status = 'error'; }
      setResults(prev => prev.map((r, i) =>
        i === prev.length - 1 ? { ...r, status, detail } : r
      ));
      setCursor(c => c + 1);
    }, 120);
    return () => clearTimeout(timer);
  }, [cursor]);

  const doneCount = results.filter(r => r.status === 'done').length;
  const errCount = results.filter(r => r.status === 'error').length;
  const home = BRAIN_HOME.replace(os.homedir(), '~');

  return (
    <Box flexDirection="column" paddingLeft={2} marginTop={1}>
      {/* Compact progress line */}
      {!done ? (
        <Box gap={1}>
          <Text color="cyan"><ThinkSpinner /></Text>
          <GlimmerText text={`Setting up... ${doneCount}/${steps.length}`} color="cyan" />
        </Box>
      ) : (
        <Box gap={1}>
          <Text color={errCount > 0 ? 'yellow' : 'green'} bold>
            {errCount > 0 ? `${G_CHECK} Setup complete (${errCount} warning${errCount > 1 ? 's' : ''})` : `${G_CHECK} VantaBrain ready  v3.1.0`}
          </Text>
          <Text dimColor>{'\u00B7'}</Text>
          <Text dimColor>{home}</Text>
        </Box>
      )}

      {/* Expanded step details (Ctrl+O) */}
      {expanded && results.map((r, i) => (
        <Box key={i} paddingLeft={1}>
          {r.status === 'running' ? (
            <Text><Text color="cyan"><ThinkSpinner /></Text> <GlimmerText text={r.label} color="cyan" /></Text>
          ) : r.status === 'error' ? (
            <Text><Text color="red">{G_CROSS}</Text> {r.label} <Text dimColor>{G_ARROW} {r.detail}</Text></Text>
          ) : (
            <Text><Text color="green">{G_CHECK}</Text><Text dimColor> {r.detail || r.label}</Text></Text>
          )}
        </Box>
      ))}

      {/* Expand hint */}
      {done && !expanded && (
        <Text dimColor>  Ctrl+O to expand details</Text>
      )}
    </Box>
  );
}

// ── Menu ────────────────────────────────────────────────────────────────────

interface MenuItem {
  cmd: string;      // /vantabrain
  sub?: string;     // scan, enroll all, etc
  desc: string;     // description text
  value: string;
}

const MENU_ITEMS: MenuItem[] = [
  { cmd: '/vantabrain', sub: 'on', desc: 'Activate VantaBrain mode (auto-sync + daemon + web)', value: 'mode-on' },
  { cmd: '/vantabrain', sub: 'off', desc: 'Deactivate VantaBrain mode', value: 'mode-off' },
  { cmd: '/vantabrain', sub: 'status', desc: 'Full status report', value: 'mode-status' },
  { cmd: '/vantabrain', sub: '', desc: 'Dashboard', value: 'dashboard' },
  { cmd: '/vantabrain', sub: 'auto', desc: 'Auto-sync (scan → enroll → harvest → sync)', value: 'auto' },
  { cmd: '/vantabrain', sub: 'scan', desc: 'Discover Claude Code installs', value: 'scan' },
  { cmd: '/vantabrain', sub: 'enroll all', desc: 'Push config to all projects', value: 'enroll' },
  { cmd: '/vantabrain', sub: 'fleet', desc: 'Fleet enrollment status', value: 'fleet' },
  { cmd: '/vantabrain', sub: 'sessions', desc: 'List active sessions', value: 'sessions' },
  { cmd: '/vantabrain', sub: 'live start', desc: 'Start background sync', value: 'live-start' },
  { cmd: '/vantabrain', sub: 'live stop', desc: 'Stop background sync', value: 'live-stop' },
  { cmd: '/vantabrain', sub: 'live status', desc: 'Check daemon state', value: 'live-status' },
  { cmd: '/vantabrain', sub: 'harvest', desc: 'Collect configs from fleet', value: 'harvest' },
  { cmd: '/vantabrain', sub: 'web start', desc: 'Start web dashboard (localhost:3300)', value: 'web-start' },
  { cmd: '/vantabrain', sub: 'web stop', desc: 'Stop web dashboard', value: 'web-stop' },
  { cmd: '/vantabrain', sub: 'web status', desc: 'Check web dashboard state', value: 'web-status' },
  { cmd: '/vantabrain', sub: 'help', desc: 'Show help & keyboard shortcuts', value: 'help' },
  { cmd: '', sub: '', desc: 'Exit', value: 'exit' },
];

function Menu({ onAction }: { onAction: (value: string) => void }) {
  return (
    <Box flexDirection="column" marginTop={1} paddingLeft={2}>
      <StyledTitle title="What next?" color="magenta" />
      <Box flexDirection="column" paddingLeft={1}>
        <SelectInput
          items={MENU_ITEMS.map(item => ({
            label: item.value === 'exit'
              ? '\x1b[38;2;230;170;0mExit\x1b[0m'
              : `\x1b[38;2;0;180;220m${item.cmd}\x1b[0m \x1b[38;2;120;220;255m${item.sub || ''}\x1b[0m${item.sub ? '  ' : ''}  \x1b[2m${item.desc}\x1b[0m`,
            value: item.value,
          }))}
          onSelect={(item) => onAction(item.value)}
        />
      </Box>
    </Box>
  );
}

// ── Step Definitions ────────────────────────────────────────────────────────

function buildSteps(): Step[] {
  return [
    {
      label: 'Checking dependencies...',
      status: 'pending',
      action: () => {
        const deps: string[] = [];
        try { execFileSync('git', ['--version'], { encoding: 'utf-8', stdio: 'pipe' }); deps.push('git'); } catch {}
        try { execFileSync('node', ['--version'], { encoding: 'utf-8', stdio: 'pipe' }); deps.push('node'); } catch {}
        try { execFileSync('gh', ['--version'], { encoding: 'utf-8', stdio: 'pipe' }); deps.push('gh'); } catch {}
        if (!deps.includes('git')) throw new Error('git not found');
        if (!deps.includes('node')) throw new Error('node not found');
        return `Dependencies verified (${deps.join(', ')})`;
      },
    },
    {
      label: 'Configuring Claude Code settings...',
      status: 'pending',
      action: () => {
        fs.mkdirSync(CLAUDE_DIR, { recursive: true });
        const templatePath = path.join(BRAIN_HOME, '_claude/settings.template.json');
        if (!fs.existsSync(templatePath)) return 'Settings template not found -- skipped';
        const hostname = os.hostname();
        let templateRaw = fs.readFileSync(templatePath, 'utf-8');
        templateRaw = templateRaw.replace(/\{\{BRAIN_HOME\}\}/g, BRAIN_HOME).replace(/\{\{HOSTNAME\}\}/g, hostname);
        const template = JSON.parse(templateRaw);
        const settingsPath = path.join(CLAUDE_DIR, 'settings.json');
        if (fs.existsSync(settingsPath)) {
          fs.copyFileSync(settingsPath, settingsPath + '.bak');
          const existing = JSON.parse(fs.readFileSync(settingsPath, 'utf-8'));

          // Deep merge MCP servers — add new, update VantaBrain's own entry, preserve all others
          if (template.mcpServers) {
            existing.mcpServers = existing.mcpServers || {};
            for (const [k, v] of Object.entries(template.mcpServers)) {
              if (k === 'obsidian-brain' || k === 'vantabrain') {
                // Always update VantaBrain's own MCP server (path may have changed)
                existing.mcpServers[k] = v;
              } else if (!(k in existing.mcpServers)) {
                existing.mcpServers[k] = v;
              }
            }
          }

          // Deep merge env — update BRAIN_HOME/BRAIN_VAULT (may have moved), add new, preserve rest
          if (template.env) {
            existing.env = existing.env || {};
            const brainKeys = ['BRAIN_HOME', 'BRAIN_VAULT'];
            for (const [k, v] of Object.entries(template.env)) {
              if (brainKeys.includes(k)) {
                // Always keep BRAIN paths current
                existing.env[k] = v;
              } else if (!(k in existing.env)) {
                existing.env[k] = v;
              }
            }
          }

          // Collect MCP servers from enrolled projects' .claude/settings.local.json
          try {
            const inv = readJSON<{ projects?: { path: string }[] }>(INVENTORY_PATH, { projects: [] });
            for (const proj of inv.projects || []) {
              const localSettings = path.join(proj.path, '.claude', 'settings.local.json');
              if (fs.existsSync(localSettings)) {
                try {
                  const local = JSON.parse(fs.readFileSync(localSettings, 'utf-8'));
                  if (local.mcpServers) {
                    for (const [k, v] of Object.entries(local.mcpServers)) {
                      if (!(k in existing.mcpServers)) existing.mcpServers[k] = v;
                    }
                  }
                } catch { /* skip malformed */ }
              }
            }
          } catch { /* no inventory yet */ }

          // Add other top-level keys that don't exist yet (never overwrite)
          for (const k of Object.keys(template)) {
            if (k !== 'mcpServers' && k !== 'env' && !(k in existing)) existing[k] = template[k];
          }
          fs.writeFileSync(settingsPath, JSON.stringify(existing, null, 2));
          return 'Settings merged (preserved existing, collected from projects)';
        } else {
          fs.writeFileSync(settingsPath, JSON.stringify(template, null, 2));
          return 'Settings written';
        }
      },
    },
    {
      label: 'Linking CLAUDE.md...',
      status: 'pending',
      action: () => {
        const src = path.join(BRAIN_HOME, '_claude/CLAUDE.md');
        const dst = path.join(CLAUDE_DIR, 'CLAUDE.md');
        if (!fs.existsSync(src)) return 'Source CLAUDE.md not found -- skipped';
        if (fs.existsSync(dst)) {
          const stat = fs.lstatSync(dst);
          if (!stat.isSymbolicLink()) fs.renameSync(dst, dst + '.bak');
        }
        try { fs.unlinkSync(dst); } catch {}
        fs.symlinkSync(src, dst);
        return 'CLAUDE.md linked';
      },
    },
    {
      label: 'Installing agents...',
      status: 'pending',
      action: () => {
        const agentSrc = path.join(BRAIN_HOME, '_claude/agents');
        const agentDst = path.join(CLAUDE_DIR, 'agents');
        fs.mkdirSync(agentDst, { recursive: true });
        if (!fs.existsSync(agentSrc)) return 'No agents directory -- skipped';
        const files = fs.readdirSync(agentSrc).filter(f => f.endsWith('.md'));
        for (const f of files) fs.copyFileSync(path.join(agentSrc, f), path.join(agentDst, f));
        return `${files.length} agents installed`;
      },
    },
    {
      label: 'Installing skills...',
      status: 'pending',
      action: () => {
        const skillsSrc = path.join(BRAIN_HOME, '_claude/skills');
        const skillsDst = path.join(CLAUDE_DIR, 'skills');
        fs.mkdirSync(skillsDst, { recursive: true });
        if (!fs.existsSync(skillsSrc)) return 'No skills directory -- skipped';
        const skillDirs = fs.readdirSync(skillsSrc).filter(d =>
          fs.statSync(path.join(skillsSrc, d)).isDirectory()
        );
        for (const dir of skillDirs) {
          const dst = path.join(skillsDst, dir);
          fs.mkdirSync(dst, { recursive: true });
          const files = fs.readdirSync(path.join(skillsSrc, dir));
          for (const f of files) {
            const srcFile = path.join(skillsSrc, dir, f);
            if (fs.statSync(srcFile).isFile()) fs.copyFileSync(srcFile, path.join(dst, f));
          }
        }
        return `${skillDirs.length} skill(s) installed`;
      },
    },
    {
      label: 'Setting up git identity...',
      status: 'pending',
      action: () => {
        if (!GIT_NAME || !GIT_EMAIL) {
          return 'Skipped — set VB_GIT_NAME and VB_GIT_EMAIL to configure local repo identity';
        }
        try { execFileSync('git', ['config', 'user.name', GIT_NAME], { cwd: BRAIN_HOME, stdio: 'pipe' }); } catch {}
        try { execFileSync('git', ['config', 'user.email', GIT_EMAIL], { cwd: BRAIN_HOME, stdio: 'pipe' }); } catch {}
        if (GIT_USERNAME) {
          try { execFileSync('git', ['config', '--global', 'github.user', GIT_USERNAME], { stdio: 'pipe' }); } catch {}
        }
        return `Git identity set on VantaBrain repo: ${GIT_NAME} <${GIT_EMAIL}>`;
      },
    },
    {
      label: 'Installing post-merge hook...',
      status: 'pending',
      action: () => {
        const hooksDir = path.join(BRAIN_HOME, '.git/hooks');
        if (!fs.existsSync(path.join(BRAIN_HOME, '.git'))) return 'Not a git repo -- skipped hooks';
        fs.mkdirSync(hooksDir, { recursive: true });
        const postMerge = `#!/usr/bin/env bash
# Installed by VantaBrain onboard TUI
BRAIN_HOME="${BRAIN_HOME}"
CLAUDE_DIR="$HOME/.claude"
if [ -d "$BRAIN_HOME/_claude/agents" ]; then
  mkdir -p "$CLAUDE_DIR/agents"
  cp "$BRAIN_HOME/_claude/agents/"*.md "$CLAUDE_DIR/agents/" 2>/dev/null || true
fi
if [ -d "$BRAIN_HOME/_claude/skills" ]; then
  mkdir -p "$CLAUDE_DIR/skills"
  cp -r "$BRAIN_HOME/_claude/skills/"* "$CLAUDE_DIR/skills/" 2>/dev/null || true
fi
`;
        fs.writeFileSync(path.join(hooksDir, 'post-merge'), postMerge, { mode: 0o755 });
        return 'post-merge hook installed (auto-syncs agents/skills on pull)';
      },
    },
    {
      label: 'Configuring shell...',
      status: 'pending',
      action: () => {
        const shell = path.basename(process.env.SHELL || '/bin/sh');
        let profilePath: string;
        let marker: string;
        let block: string;

        if (shell === 'fish') {
          profilePath = path.join(os.homedir(), '.config/fish/config.fish');
          marker = '# VantaBrain';
          block = `\n${marker}\nset -gx BRAIN_HOME "${BRAIN_HOME}"\nfish_add_path "$BRAIN_HOME/bin"\n`;
        } else if (shell === 'zsh') {
          profilePath = path.join(os.homedir(), '.zshrc');
          marker = '# VantaBrain';
          block = `\n${marker}\nexport BRAIN_HOME="${BRAIN_HOME}"\nexport PATH="$BRAIN_HOME/bin:$PATH"\n`;
        } else {
          // bash, sh, dash, etc.
          profilePath = fs.existsSync(path.join(os.homedir(), '.bashrc'))
            ? path.join(os.homedir(), '.bashrc')
            : path.join(os.homedir(), '.profile');
          marker = '# VantaBrain';
          block = `\n${marker}\nexport BRAIN_HOME="${BRAIN_HOME}"\nexport PATH="$BRAIN_HOME/bin:$PATH"\n`;
        }

        const correctPath = `$BRAIN_HOME/bin`;

        if (fs.existsSync(profilePath)) {
          const content = fs.readFileSync(profilePath, 'utf-8');
          if (content.includes(correctPath)) return `Shell already configured (${path.basename(profilePath)})`;
          // Remove old VantaBrain blocks that may have wrong paths
          const cleaned = content.replace(/\n# VantaBrain\n[^\n]*\n[^\n]*\n?/g, '');
          fs.writeFileSync(profilePath, cleaned + block);
        } else {
          fs.mkdirSync(path.dirname(profilePath), { recursive: true });
          fs.writeFileSync(profilePath, block);
        }
        return `Shell helpers added to ${path.basename(profilePath)}`;
      },
    },
  ];
}

// ── Inline Dashboard ────────────────────────────────────────────────────────

function InlineDashboard() {
  const liveState = readJSON<{ running: boolean; pid?: number; interval?: number; last_sync?: string; sync_count?: number }>(LIVE_STATE, { running: false });
  const sessions = readJSON<{ id: string; project?: string; machine?: string; status: string; started?: string }[]>(SESSION_REGISTRY, []);
  const inventory = readJSON<{ last_scan?: string; local: { name: string; path: string; has_claude_md: boolean; claude_md_current?: boolean; has_hook: boolean }[]; remote: { host: string; reachable: boolean }[] } | null>(INVENTORY_PATH, null);
  const gitResult = run('git', ['-C', BRAIN_HOME, 'status', '--porcelain']);
  const uncommitted = gitResult.ok ? gitResult.stdout.trim().split('\n').filter(Boolean).length : 0;

  // Transform sessions → table rows
  const sessionRows = sessions.slice(0, 8).map(s => ({
    id: s.id.slice(0, 8),
    project: s.project || '?',
    machine: s.machine || '?',
    status: s.status,
    since: s.started?.slice(0, 10) || '\u2014',
  }));

  // Transform fleet → table rows
  const localProjects = inventory?.local || [];
  const fleetRows = localProjects.map(p => ({
    name: p.name,
    enrolled: p.has_claude_md ? G_CHECK : G_CROSS,
    hook: p.has_hook ? G_CHECK : G_CROSS,
    status: !p.has_claude_md ? '\u2014' : p.claude_md_current ? 'current' : 'stale',
  }));

  const remoteHosts = inventory?.remote || [];
  const reachable = remoteHosts.filter(h => h.reachable);

  return (
    <Box flexDirection="column">
      {/* Daemon + Git: compact key-value rows */}
      <Box gap={2}>
        <Text dimColor>Daemon</Text>
        <Text color={liveState.running ? 'green' : 'red'}>
          {liveState.running ? `${G_CHECK} RUNNING` : `${G_CROSS} STOPPED`}
        </Text>
        {liveState.running && <Text dimColor>pid {liveState.pid} | {liveState.sync_count || 0} syncs</Text>}
      </Box>
      <Box gap={2}>
        <Text dimColor>Git</Text>
        <Text color={uncommitted > 0 ? 'yellow' : 'green'}>
          {uncommitted > 0 ? `! ${uncommitted} uncommitted` : `${G_CHECK} clean`}
        </Text>
      </Box>
      {/* Remote hosts — verbose */}
      {remoteHosts.length > 0 && (
        <Box flexDirection="column">
          <Text bold dimColor>{'\n'}Remote Hosts <Text>{reachable.length}/{remoteHosts.length} reachable</Text></Text>
          {remoteHosts.slice(0, 6).map((h: any, i: number) => (
            <Box key={i} paddingLeft={1}>
              <Text color={h.reachable ? 'green' : 'red'}>{h.reachable ? G_CHECK : G_CROSS}</Text>
              <Text> {h.host}</Text>
              {h.hostname && h.hostname !== h.host && <Text dimColor> ({h.hostname})</Text>}
              <Text dimColor>  {h.reachable ? (h.projects?.length ? `${h.projects.length} project${h.projects.length > 1 ? 's' : ''}` : 'reachable') : 'unreachable'}</Text>
            </Box>
          ))}
          {remoteHosts.length > 6 && <Text dimColor>  ... {remoteHosts.length - 6} more</Text>}
        </Box>
      )}

      {/* Sessions */}
      <Text bold dimColor>{'\n'}Sessions</Text>
      <Table
        columns={[
          { key: 'id', label: 'ID' },
          { key: 'project', label: 'PROJECT' },
          { key: 'machine', label: 'MACHINE' },
          { key: 'status', label: 'STATUS', color: ((v: unknown) => v === 'active' ? 'green' : v === 'stale' ? 'yellow' : undefined) as Column<Record<string, unknown>>['color'] },
          { key: 'since', label: 'SINCE' },
        ]}
        data={sessionRows}
        maxRows={6}
        emptyText="No sessions tracked yet."
      />

      {/* Fleet */}
      <Text bold dimColor>{'\n'}Fleet</Text>
      <Table
        columns={[
          { key: 'name', label: 'PROJECT', color: 'white' },
          { key: 'enrolled', label: 'ENROLL', color: ((v: unknown) => v === G_CHECK ? 'green' : 'red') as Column<Record<string, unknown>>['color'] },
          { key: 'hook', label: 'HOOK', color: ((v: unknown) => v === G_CHECK ? 'green' : 'yellow') as Column<Record<string, unknown>>['color'] },
          { key: 'status', label: 'STATUS', color: ((v: unknown) => v === 'current' ? 'green' : v === 'stale' ? 'yellow' : undefined) as Column<Record<string, unknown>>['color'] },
        ]}
        data={fleetRows}
        maxRows={8}
        emptyText="No fleet data. Run scan first."
      />
    </Box>
  );
}

// ── Command Result Panel ────────────────────────────────────────────────────

type CmdResultStatus = 'running' | 'ok' | 'error';

interface TableData {
  columns: Column<Record<string, unknown>>[];
  rows: Record<string, unknown>[];
}

interface CmdResult {
  label: string;
  status: CmdResultStatus;
  lines: string[];
  inline?: React.ReactNode;
  table?: TableData;
}

function ResultPanel({ result }: { result: CmdResult }) {
  const titleColor = result.status === 'error' ? 'red' : result.status === 'ok' ? 'green' : undefined;
  const [verb] = useState(() => pickVerb());

  return (
    <Box flexDirection="column" marginTop={1} paddingLeft={2}>
      <StyledTitle title={result.label} color={titleColor} />
      {result.status === 'running' ? (
        <Box paddingLeft={1}>
          <Text color="cyan"><ThinkSpinner /></Text>
          <Text> </Text>
          <GlimmerText text={`${verb}...`} color="cyan" />
        </Box>
      ) : result.table ? (
        <Box paddingLeft={1}><Table columns={result.table.columns} data={result.table.rows} maxRows={12} /></Box>
      ) : result.inline ? (
        <Box paddingLeft={1}>{result.inline}</Box>
      ) : (
        result.lines.slice(0, 12).map((line, i) => (
          <Text key={i} dimColor> {line}</Text>
        ))
      )}
      {!result.table && !result.inline && result.lines.length > 12 && result.status !== 'running' && (
        <Text dimColor> {G_ARROW} {result.lines.length - 12} more lines</Text>
      )}
    </Box>
  );
}

// ── Main Component ──────────────────────────────────────────────────────────

// ── First-time detection ───────────────────────────────────────────────────

function isFirstTimeUser(): boolean {
  const settingsPath = path.join(CLAUDE_DIR, 'settings.json');
  if (!fs.existsSync(settingsPath)) return true;
  try {
    const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf-8'));
    return !settings.mcpServers?.['obsidian-brain'] && !settings.mcpServers?.vantabrain;
  } catch { return true; }
}

export function OnboardCommand() {
  const { exit } = useApp();
  const [phase, setPhase] = useState<Phase>('banner');
  const [cmdResult, setCmdResult] = useState<CmdResult | null>(null);
  const [firstTime] = useState(() => isFirstTimeUser());

  const handleBannerComplete = useCallback(() => setPhase('setup'), []);
  const handleSetupComplete = useCallback(() => {
    if (firstTime) {
      // Auto-scan for first-time users
      setPhase('summary');
      setTimeout(() => setPhase('menu'), 800);
    } else {
      setPhase('summary');
      setTimeout(() => setPhase('menu'), 800);
    }
  }, [firstTime]);

  const fleet = path.join(BRAIN_HOME, 'bin', 'brain-fleet');
  const live = path.join(BRAIN_HOME, 'bin', 'brain-live');

  // Build table data from inventory.json (called after scan/enroll updates it)
  const buildFleetTable = useCallback((): TableData => {
    const inv = readJSON<{ local: { name: string; has_claude_md: boolean; claude_md_current?: boolean; has_hook: boolean; has_settings?: boolean }[] }>(INVENTORY_PATH, { local: [] });
    const rows = (inv.local || []).map(p => ({
      name: p.name,
      enrolled: p.has_claude_md ? G_CHECK : G_CROSS,
      hook: p.has_hook ? G_CHECK : G_CROSS,
      status: !p.has_claude_md ? '\u2014' : p.claude_md_current ? 'current' : 'stale',
    }));
    return {
      columns: [
        { key: 'name', label: 'PROJECT', color: 'white' },
        { key: 'enrolled', label: 'ENROLL', color: ((v: unknown) => v === G_CHECK ? 'green' : 'red') as Column<Record<string, unknown>>['color'] },
        { key: 'hook', label: 'HOOK', color: ((v: unknown) => v === G_CHECK ? 'green' : 'yellow') as Column<Record<string, unknown>>['color'] },
        { key: 'status', label: 'STATUS', color: ((v: unknown) => v === 'current' ? 'green' : v === 'stale' ? 'yellow' : undefined) as Column<Record<string, unknown>>['color'] },
      ],
      rows,
    };
  }, []);

  const buildSessionsTable = useCallback((): TableData => {
    const ss = readJSON<{ id: string; project?: string; machine?: string; status: string; started?: string }[]>(SESSION_REGISTRY, []);
    const rows = ss.slice(0, 10).map(s => ({
      id: s.id.slice(0, 8),
      project: s.project || '?',
      machine: s.machine || '?',
      status: s.status,
      since: s.started?.slice(0, 10) || '\u2014',
    }));
    return {
      columns: [
        { key: 'id', label: 'ID' },
        { key: 'project', label: 'PROJECT' },
        { key: 'machine', label: 'MACHINE' },
        { key: 'status', label: 'STATUS', color: ((v: unknown) => v === 'active' ? 'green' : v === 'stale' ? 'yellow' : undefined) as Column<Record<string, unknown>>['color'] },
        { key: 'since', label: 'SINCE' },
      ],
      rows,
    };
  }, []);

  const handleMenuAction = useCallback((value: string) => {
    if (value === 'exit') { exit(); return; }

    if (value === 'help') {
      setCmdResult({ label: 'Help', status: 'ok', lines: [
        'VantaBrain — Claude Code fleet management',
        '',
        'Commands:',
        '  vantabrain on             Activate VantaBrain mode (set and forget)',
        '  vantabrain off            Deactivate VantaBrain mode',
        '  vantabrain status         Full status report',
        '  vantabrain auto           Auto-sync (scan → enroll → harvest → sync)',
        '  vantabrain                Dashboard (TUI)',
        '  vantabrain scan           Discover Claude Code installs',
        '  vantabrain enroll <path>  Enroll a single project',
        '  vantabrain enroll all     Enroll all discovered projects',
        '  vantabrain unenroll <p>   Remove enrollment from project',
        '  vantabrain fleet          Fleet enrollment status',
        '  vantabrain sessions       List active sessions',
        '  vantabrain live start     Start background sync daemon',
        '  vantabrain live stop      Stop background sync daemon',
        '  vantabrain live status    Check daemon state',
        '  vantabrain harvest        Collect configs from fleet',
        '  vantabrain web start      Start web dashboard (localhost:3300)',
        '  vantabrain web stop       Stop web dashboard',
        '  vantabrain web status     Check web dashboard state',
        '  vantabrain auth           TOTP MFA status',
        '  vantabrain onboard        Re-run onboard TUI',
        '',
        'Keyboard:',
        '  Ctrl+O       Toggle expanded details',
        '  Enter        Select menu item',
        '  Up/Down      Navigate menu',
        '',
        'Paths:',
        `  Brain home    ${BRAIN_HOME}`,
        `  Config        ~/.claude/settings.json`,
        `  Inventory     fleet/inventory.json`,
        `  Sessions      .live/sessions.json`,
        '',
        'Docs: https://github.com/haKC-ai/vantabrain',
      ]});
      return;
    }

    // VantaBrain mode on/off/status
    const vantabrainBin = path.join(BRAIN_HOME, 'bin', 'vantabrain');

    if (value === 'mode-on') {
      setCmdResult({ label: 'VantaBrain Mode', status: 'running', lines: ['Activating...'] });
      setTimeout(() => {
        const result = run('bash', [vantabrainBin, 'on']);
        const lines = result.ok
          ? (result.stdout || '').trim().split('\n').filter(Boolean)
          : ['Failed to activate', ...(result.stderr || '').split('\n').filter(Boolean)];
        setCmdResult({ label: 'VantaBrain Mode', status: result.ok ? 'ok' : 'error', lines });
      }, 50);
      return;
    }

    if (value === 'mode-off') {
      setCmdResult({ label: 'VantaBrain Mode', status: 'running', lines: ['Deactivating...'] });
      setTimeout(() => {
        const result = run('bash', [vantabrainBin, 'off']);
        const lines = result.ok
          ? (result.stdout || '').trim().split('\n').filter(Boolean)
          : ['Failed to deactivate', ...(result.stderr || '').split('\n').filter(Boolean)];
        setCmdResult({ label: 'VantaBrain Mode', status: result.ok ? 'ok' : 'error', lines });
      }, 50);
      return;
    }

    if (value === 'mode-status') {
      setCmdResult({ label: 'VantaBrain Status', status: 'running', lines: ['Checking...'] });
      setTimeout(() => {
        const result = run('bash', [vantabrainBin, 'status']);
        const lines = (result.stdout || '').trim().split('\n').filter(Boolean);
        setCmdResult({ label: 'VantaBrain Status', status: 'ok', lines });
      }, 50);
      return;
    }

    if (value === 'auto') {
      setCmdResult({ label: 'Auto Sync', status: 'running', lines: ['Running scan → enroll → harvest → sync...'] });
      setTimeout(() => {
        const result = run('bash', [vantabrainBin, 'auto']);
        const lines = (result.stdout || '').trim().split('\n').filter(Boolean);
        setCmdResult({ label: 'Auto Sync', status: result.ok ? 'ok' : 'error', lines });
      }, 50);
      return;
    }

    // Inline-rendered commands (Ink components, not shelled out)
    if (value === 'dashboard') {
      setCmdResult({ label: 'Dashboard', status: 'ok', lines: [], inline: <InlineDashboard /> });
      return;
    }

    // Table-rendered from JSON (no stdout parsing)
    if (value === 'sessions') {
      setCmdResult({ label: 'Sessions', status: 'ok', lines: [], table: buildSessionsTable() });
      return;
    }
    if (value === 'fleet') {
      setCmdResult({ label: 'Fleet Status', status: 'ok', lines: [], table: buildFleetTable() });
      return;
    }

    // Shell commands that update state, then render structured result
    const runCmd = (bin: string, args: string[], label: string) => {
      setCmdResult({ label, status: 'running', lines: [] });
      setTimeout(() => {
        const result = run(bin, args);
        if (!result.ok) {
          const lines = (result.stderr || 'Failed').split('\n').filter(Boolean);
          setCmdResult({ label, status: 'error', lines });
          return;
        }
        const lines = result.stdout.trim().split('\n').filter(Boolean);
        setCmdResult({ label, status: 'ok', lines: lines.length ? lines : ['Done'] });
      }, 50);
    };

    // Commands that run a script then show table from refreshed JSON
    const runThenTable = (bin: string, args: string[], label: string, tableFn: () => TableData) => {
      setCmdResult({ label, status: 'running', lines: [] });
      setTimeout(() => {
        const result = run(bin, args);
        if (!result.ok) {
          setCmdResult({ label, status: 'error', lines: (result.stderr || 'Failed').split('\n').filter(Boolean) });
          return;
        }
        setCmdResult({ label, status: 'ok', lines: [], table: tableFn() });
      }, 50);
    };

    // Web dashboard start/stop/status — off by default, uses PID file
    const WEB_PID_FILE = path.join(BRAIN_HOME, '.live', 'web.pid');
    const WEB_LOG_FILE = path.join(BRAIN_HOME, '.live', 'web.log');
    const WEB_PORT = process.env.DASHBOARD_PORT || '3300';

    const getActualPort = (): string => {
      try {
        const log = fs.readFileSync(WEB_LOG_FILE, 'utf-8');
        const match = log.match(/localhost:(\d+)/g);
        if (match) {
          const last = match[match.length - 1];
          return last.replace('localhost:', '');
        }
      } catch {}
      return WEB_PORT;
    };

    const isWebRunning = (): { running: boolean; pid?: number; port?: string } => {
      try {
        const pid = parseInt(fs.readFileSync(WEB_PID_FILE, 'utf-8').trim(), 10);
        process.kill(pid, 0); // test if alive
        return { running: true, pid, port: getActualPort() };
      } catch {
        try { fs.unlinkSync(WEB_PID_FILE); } catch {}
        return { running: false };
      }
    };

    if (value === 'web-status') {
      const ws = isWebRunning();
      if (ws.running) {
        setCmdResult({ label: 'Web Dashboard', status: 'ok', lines: [
          `Running at http://localhost:${ws.port}`,
          `PID: ${ws.pid}`,
        ]});
      } else {
        setCmdResult({ label: 'Web Dashboard', status: 'ok', lines: ['Not running. Use "web start" to launch.'] });
      }
      return;
    }

    if (value === 'web-stop') {
      const ws = isWebRunning();
      if (ws.running && ws.pid) {
        try { process.kill(ws.pid); } catch {}
        try { fs.unlinkSync(WEB_PID_FILE); } catch {}
        setCmdResult({ label: 'Web Dashboard', status: 'ok', lines: [`Stopped (was PID ${ws.pid} on port ${ws.port})`] });
      } else {
        setCmdResult({ label: 'Web Dashboard', status: 'ok', lines: ['Not running.'] });
      }
      return;
    }

    if (value === 'web-start') {
      const ws = isWebRunning();
      if (ws.running) {
        setCmdResult({ label: 'Web Dashboard', status: 'ok', lines: [
          `Already running at http://localhost:${ws.port}`,
          `PID: ${ws.pid}`,
        ]});
        try { execFileSync('open', [`http://localhost:${ws.port}`], { stdio: 'ignore' }); } catch {}
        return;
      }
      setCmdResult({ label: 'Web Dashboard', status: 'running', lines: ['Starting...'] });
      const webDir = path.join(BRAIN_HOME, 'web');
      if (!fs.existsSync(path.join(webDir, 'node_modules'))) {
        try { execFileSync('npm', ['install', '--silent'], { cwd: webDir, stdio: 'pipe' }); } catch {}
      }
      fs.mkdirSync(path.join(BRAIN_HOME, '.live'), { recursive: true });
      // Truncate log so we read fresh port
      fs.writeFileSync(WEB_LOG_FILE, '');
      const logFd = fs.openSync(WEB_LOG_FILE, 'a');
      const child = spawn('node', [path.join(webDir, 'server.js')], {
        detached: true,
        stdio: ['ignore', logFd, logFd],
        env: { ...process.env, DASHBOARD_PORT: WEB_PORT },
      });
      child.unref();
      fs.writeFileSync(WEB_PID_FILE, String(child.pid));
      fs.closeSync(logFd);
      setTimeout(() => {
        const check = isWebRunning();
        if (check.running) {
          const actualPort = getActualPort();
          setCmdResult({ label: 'Web Dashboard', status: 'ok', lines: [
            `Started at http://localhost:${actualPort}`,
            `PID: ${check.pid}`,
            actualPort !== WEB_PORT ? `(port ${WEB_PORT} was in use)` : '',
          ].filter(Boolean)});
          try { execFileSync('open', [`http://localhost:${actualPort}`], { stdio: 'ignore' }); } catch {}
        } else {
          const logTail = (() => { try { return fs.readFileSync(WEB_LOG_FILE, 'utf-8').trim().split('\n').slice(-3); } catch { return []; } })();
          setCmdResult({ label: 'Web Dashboard', status: 'error', lines: ['Failed to start.', ...logTail] });
        }
      }, 2000);
      return;
    }

    switch (value) {
      case 'scan': runThenTable(fleet, ['scan', '--all'], 'Fleet Scan', buildFleetTable); break;
      case 'enroll': runThenTable(fleet, ['enroll', 'all', '--yes'], 'Enroll All', buildFleetTable); break;
      case 'live-start': runCmd(live, ['start'], 'Live Start'); break;
      case 'live-stop': runCmd(live, ['stop'], 'Live Stop'); break;
      case 'live-status': runCmd(live, ['status'], 'Live Status'); break;
      case 'harvest': runCmd(fleet, ['harvest', '--all'], 'Harvest'); break;
    }
  }, [exit, buildFleetTable, buildSessionsTable]);

  const steps = React.useMemo(() => buildSteps(), []);

  return (
    <Box flexDirection="column">
      <Banner onComplete={handleBannerComplete} />

      {/* Compact auto-run setup — Ctrl+O to expand */}
      {(phase === 'setup' || phase === 'summary' || phase === 'menu') && (
        <CompactSetup steps={steps} onComplete={handleSetupComplete} />
      )}

      {/* Post-setup: usage hint + results + menu */}
      {(phase === 'summary' || phase === 'menu') && (
        <Box flexDirection="column" paddingLeft={2}>
          <Text dimColor>Run <Text bold color="white">vantabrain</Text> from any terminal, or <Text bold color="white">/vantabrain</Text> inside Claude Code</Text>
          {cmdResult && <ResultPanel result={cmdResult} />}
          {phase === 'menu' && <Menu onAction={handleMenuAction} />}
        </Box>
      )}
    </Box>
  );
}
