import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { encodeCwd, findActiveSessionFile, startWatcher, stopWatcher } from "../modules/usage.js";

test("encodeCwd matches Claude Code's project dir convention", () => {
  assert.equal(encodeCwd("/Users/x/Downloads/b-rain"), "-Users-x-Downloads-b-rain");
  assert.equal(encodeCwd("/tmp/proj"),                  "-tmp-proj");
});

test("findActiveSessionFile picks the newest non-agent .jsonl in the cwd dir", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vb-watcher-"));
  fs.writeFileSync(path.join(tmp, "agent-old.jsonl"), "");
  const newer = path.join(tmp, "newer.jsonl");
  fs.writeFileSync(newer, "");
  fs.utimesSync(newer, new Date(), new Date());
  const older = path.join(tmp, "older.jsonl");
  fs.writeFileSync(older, "");
  fs.utimesSync(older, new Date(Date.now() - 10000), new Date(Date.now() - 10000));
  const found = findActiveSessionFile(tmp);
  assert.equal(found, newer);
});

test("startWatcher emits parsed events for new lines appended to a file", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vb-watcher-"));
  const f = path.join(tmp, "session.jsonl");
  fs.writeFileSync(f, "");
  const events = [];
  const handle = await startWatcher(f, (ev) => events.push(ev));
  // append two assistant turns + one non-assistant
  const a1 = '{"type":"assistant","message":{"model":"claude-opus-4-6","usage":{"input_tokens":1,"cache_creation_input_tokens":2,"cache_read_input_tokens":3,"output_tokens":4}},"requestId":"r1","timestamp":"2026-04-08T10:00:00.000Z","sessionId":"s","cwd":"/tmp/p"}';
  const a2 = '{"type":"assistant","message":{"model":"claude-opus-4-6","usage":{"input_tokens":10,"cache_creation_input_tokens":0,"cache_read_input_tokens":0,"output_tokens":0}},"requestId":"r2","timestamp":"2026-04-08T10:00:01.000Z","sessionId":"s","cwd":"/tmp/p"}';
  const u  = '{"type":"user","message":{"role":"user"},"timestamp":"2026-04-08T10:00:02.000Z","sessionId":"s","cwd":"/tmp/p"}';
  fs.appendFileSync(f, a1 + "\n");
  fs.appendFileSync(f, a2 + "\n");
  fs.appendFileSync(f, u + "\n");
  await new Promise(r => setTimeout(r, 200));
  await stopWatcher(handle);
  assert.equal(events.length, 2);
  assert.equal(events[0].request_id, "r1");
  assert.equal(events[1].request_id, "r2");
});
