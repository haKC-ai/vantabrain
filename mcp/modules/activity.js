/**
 * Activity log — in-memory log + _status.md writer for Obsidian.
 */
import fs from "node:fs";
import path from "node:path";
import { allNotes, getVault } from "./vault.js";

const activityLog = [];
let firstWrite = true;
let statusWriteTimer = null;

function ts() {
  return new Date().toLocaleTimeString("en-US", { hour12: false });
}

function scheduleStatusWrite() {
  if (statusWriteTimer) return;
  statusWriteTimer = setTimeout(() => {
    statusWriteTimer = null;
    writeStatusFile();
  }, 2000);
}

export function logActivity(icon, tool, detail) {
  const entry = `${ts()}  ${icon} ${tool}  ${detail}`;
  activityLog.unshift(entry);
  if (activityLog.length > 50) activityLog.pop();
  if (firstWrite) {
    firstWrite = false;
    writeStatusFile();
  } else {
    scheduleStatusWrite();
  }
}

export function getActivityLog() {
  return activityLog;
}

function writeStatusFile() {
  const VAULT = getVault();
  const lines = [
    "---",
    `updated: ${new Date().toISOString()}`,
    'tags: ["status"]',
    "---",
    "# VantaBrain — Live Status",
    "",
    `**Vault**: \`${VAULT}\``,
    `**Server**: obsidian-brain v3.0`,
    `**Updated**: ${new Date().toLocaleString()}`,
    "",
    "## Recent Activity",
    "",
    ...activityLog.map((l) => `- ${l}`),
    "",
    "## Vault Stats",
    "",
  ];

  try {
    const notes = allNotes();
    const byDir = {};
    for (const n of notes) {
      const dir = n.split("/")[0];
      byDir[dir] = (byDir[dir] || 0) + 1;
    }
    lines.push(`| Directory | Notes |`);
    lines.push(`|-----------|-------|`);
    for (const [dir, count] of Object.entries(byDir).sort()) {
      lines.push(`| \`${dir}\` | ${count} |`);
    }
    lines.push(`| **total** | **${notes.length}** |`);
  } catch (err) {
    process.stderr.write(`[activity] vault stats error: ${err.message}\n`);
  }

  try {
    fs.writeFileSync(path.join(VAULT, "_status.md"), lines.join("\n"), "utf8");
  } catch (err) {
    process.stderr.write(`[activity] status write error: ${err.message}\n`);
  }
}
