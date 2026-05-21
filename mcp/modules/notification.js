/**
 * notification.js — Receive Claude Code Notification hook events and use
 * them to (a) recalibrate usage caps and (b) re-evaluate the router.
 */
import { recalibrateCap, getWindows, persistEvent } from "./usage.js";
import { evaluateAndAct } from "./router.js";
import { getActiveAccount } from "./accounts.js";
import { isAvailable, query } from "../db.js";

const PCT_RX = /(\d{1,3})\s*%/;

/**
 * Pull a percentage value out of a Claude Code notification message.
 *
 * @param {string} text
 * @param {{ withWindow?: boolean }} [opts]
 * @returns {?number | { pct: number, window: ?string }}
 */
export function extractPctFromMessage(text, opts = {}) {
  if (!text || typeof text !== "string") return null;
  const m = text.match(PCT_RX);
  if (!m) return null;
  const pct = Number(m[1]);
  if (!opts.withWindow) return pct;

  let window = null;
  const t = text.toLowerCase();
  if (t.includes("5-hour") || t.includes("5h"))                     window = "5h";
  else if (t.includes("week"))                                       window = "7d";
  else if (t.includes("daily") || t.includes("24h") || t.includes("day")) window = "24h";
  return { pct, window };
}

/**
 * Process one Notification hook payload. Updates the cap (if recalibratable),
 * re-evaluates the router.
 *
 * @param {{ message: string, sessionId?: string, cwd?: string }} payload
 * @param {string} userId
 */
export async function handleNotification(payload, userId = "00000000-0000-0000-0000-000000000001") {
  if (!isAvailable()) return { ok: false, reason: "no db" };
  const text = payload?.message ?? "";
  const parsed = extractPctFromMessage(text, { withWindow: true });
  if (!parsed || !parsed.window) return { ok: false, reason: "no pct/window" };

  const active = await getActiveAccount(userId);
  if (!active) return { ok: false, reason: "no active account" };

  const windows = await getWindows(userId, active.name);
  const total = windows[parsed.window]?.total ?? 0;
  const newCap = recalibrateCap(total, parsed.pct);
  if (newCap) {
    await query(
      `UPDATE usage_windows SET cap_tokens = $1, pct = $2, updated_at = NOW()
        WHERE user_id = $3 AND profile = $4 AND "window" = $5`,
      [newCap, parsed.pct, userId, active.name, parsed.window]
    );
  }

  // Synthetic event so the audit trail captures this calibration moment.
  await persistEvent(userId, active.name, {
    ts: new Date().toISOString(),
    model: "notification",
    input_tokens: 0, cache_creation: 0, cache_read: 0, output_tokens: 0,
    service_tier: null,
    request_id: `notify-${Date.now()}`,
    session_id: payload?.sessionId ?? "unknown",
    cwd: payload?.cwd ?? process.cwd(),
  }, "notification");

  const decision = await evaluateAndAct(userId, {
    priorSessionId: payload?.sessionId ?? "unknown",
    cwd: payload?.cwd ?? process.cwd(),
  });
  return { ok: true, calibrated: !!newCap, decision };
}
