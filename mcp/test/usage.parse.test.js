import { test } from "node:test";
import assert from "node:assert/strict";
import { parseJsonlLine } from "../modules/usage.js";

test("parseJsonlLine returns null for non-assistant lines", () => {
  const summary = '{"type":"summary","operation":"start","timestamp":"2026-04-08T10:00:00.000Z","sessionId":"sess-A"}';
  const userTurn = '{"type":"user","message":{"role":"user","content":[]},"timestamp":"2026-04-08T10:00:10.000Z","sessionId":"sess-A","cwd":"/tmp/proj"}';
  assert.equal(parseJsonlLine(summary), null);
  assert.equal(parseJsonlLine(userTurn), null);
});

test("parseJsonlLine extracts a usage event from an assistant turn", () => {
  const line = '{"message":{"model":"claude-opus-4-6","usage":{"input_tokens":10,"cache_creation_input_tokens":1000,"cache_read_input_tokens":500,"output_tokens":200,"service_tier":"standard"}},"requestId":"req_01","type":"assistant","timestamp":"2026-04-08T10:00:05.000Z","cwd":"/tmp/proj","sessionId":"sess-A"}';
  const ev = parseJsonlLine(line);
  assert.equal(ev.model, "claude-opus-4-6");
  assert.equal(ev.input_tokens, 10);
  assert.equal(ev.cache_creation, 1000);
  assert.equal(ev.cache_read, 500);
  assert.equal(ev.output_tokens, 200);
  assert.equal(ev.service_tier, "standard");
  assert.equal(ev.request_id, "req_01");
  assert.equal(ev.session_id, "sess-A");
  assert.equal(ev.cwd, "/tmp/proj");
  assert.equal(ev.ts, "2026-04-08T10:00:05.000Z");
  assert.equal(ev.total, 1710);
});

test("parseJsonlLine returns null on malformed JSON", () => {
  assert.equal(parseJsonlLine("not json"), null);
  assert.equal(parseJsonlLine(""), null);
});

test("parseJsonlLine handles assistant turns with no usage", () => {
  const line = '{"type":"assistant","message":{"model":"claude-opus-4-6","content":[]},"timestamp":"2026-04-08T10:00:05.000Z","sessionId":"sess-A","cwd":"/tmp/proj"}';
  assert.equal(parseJsonlLine(line), null);
});
