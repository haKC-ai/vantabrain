#!/usr/bin/env node

/**
 * VantaBrain Auth Service
 *
 * Standalone auth API: TOTP enrollment, JWT issuance, token refresh.
 * Reads DATABASE_URL and JWT_SECRET from env. Port from PORT (default 3200).
 *
 * Endpoints:
 *   POST /auth/register  — start TOTP enrollment
 *   POST /auth/verify    — verify TOTP code, issue JWT + refresh token
 *   POST /auth/validate  — validate an existing JWT
 *   POST /auth/refresh   — exchange refresh token for new JWT
 */

import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import { SignJWT, jwtVerify, generateKeyPair, exportJWK, importJWK } from 'jose';
import { TOTP, Secret } from 'otpauth';
import crypto from 'node:crypto';
import pg from 'pg';
import QRCode from 'qrcode';

const app = new Hono();

// ── config ──────────────────────────────────────────────────────────────────

const PORT = parseInt(process.env.PORT || '3200', 10);
const DATABASE_URL = process.env.DATABASE_URL;
const JWT_ISSUER = 'vantabrain';
const JWT_AUDIENCE = 'vantabrain';
const JWT_EXPIRY = '1h';
const REFRESH_EXPIRY_DAYS = 30;

if (!DATABASE_URL) {
  console.error('[auth] DATABASE_URL is required');
  process.exit(1);
}

// ── database ────────────────────────────────────────────────────────────────

const pool = new pg.Pool({ connectionString: DATABASE_URL });

async function initDB() {
  const client = await pool.connect();
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS users (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        email TEXT UNIQUE NOT NULL,
        totp_secret TEXT,
        totp_verified BOOLEAN DEFAULT false,
        plan TEXT DEFAULT 'free',
        created_at TIMESTAMPTZ DEFAULT now(),
        updated_at TIMESTAMPTZ DEFAULT now()
      );
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS api_tokens (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID REFERENCES users(id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL,
        token_type TEXT NOT NULL DEFAULT 'refresh',
        expires_at TIMESTAMPTZ NOT NULL,
        created_at TIMESTAMPTZ DEFAULT now()
      );
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS jwt_keys (
        id SERIAL PRIMARY KEY,
        private_key JSONB NOT NULL,
        public_key JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT now()
      );
    `);
    console.log('[auth] Database tables ready');
  } finally {
    client.release();
  }
}

// ── JWT keypair ─────────────────────────────────────────────────────────────

let privateKey;
let publicKey;

async function initKeys() {
  const client = await pool.connect();
  try {
    const res = await client.query('SELECT private_key, public_key FROM jwt_keys ORDER BY id DESC LIMIT 1');
    if (res.rows.length > 0) {
      privateKey = await importJWK(res.rows[0].private_key, 'ES256');
      publicKey = await importJWK(res.rows[0].public_key, 'ES256');
      console.log('[auth] Loaded existing ES256 keypair');
    } else {
      const pair = await generateKeyPair('ES256');
      privateKey = pair.privateKey;
      publicKey = pair.publicKey;
      const privJwk = await exportJWK(privateKey);
      const pubJwk = await exportJWK(publicKey);
      await client.query(
        'INSERT INTO jwt_keys (private_key, public_key) VALUES ($1, $2)',
        [JSON.stringify(privJwk), JSON.stringify(pubJwk)]
      );
      console.log('[auth] Generated and stored new ES256 keypair');
    }
  } finally {
    client.release();
  }
}

// ── helpers ─────────────────────────────────────────────────────────────────

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

async function signJWT(user) {
  return new SignJWT({ sub: user.id, email: user.email, plan: user.plan })
    .setProtectedHeader({ alg: 'ES256' })
    .setIssuer(JWT_ISSUER)
    .setAudience(JWT_AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(JWT_EXPIRY)
    .sign(privateKey);
}

async function verifyJWT(token) {
  const { payload } = await jwtVerify(token, publicKey, {
    issuer: JWT_ISSUER,
    audience: JWT_AUDIENCE,
  });
  return payload;
}

// ── routes ──────────────────────────────────────────────────────────────────

// Health check
app.get('/health', (c) => c.json({ status: 'ok', service: 'vantabrain-auth' }));

// POST /auth/register — start TOTP enrollment
app.post('/auth/register', async (c) => {
  const { email } = await c.req.json();
  if (!email || typeof email !== 'string') {
    return c.json({ error: 'email is required' }, 400);
  }

  const normalizedEmail = email.toLowerCase().trim();

  const client = await pool.connect();
  try {
    // Upsert user — if already exists and verified, reject
    let res = await client.query('SELECT id, totp_verified FROM users WHERE email = $1', [normalizedEmail]);
    let userId;

    if (res.rows.length > 0) {
      if (res.rows[0].totp_verified) {
        return c.json({ error: 'User already enrolled. Use verify endpoint or delete account to re-enroll.' }, 409);
      }
      userId = res.rows[0].id;
    } else {
      const ins = await client.query(
        'INSERT INTO users (email) VALUES ($1) RETURNING id',
        [normalizedEmail]
      );
      userId = ins.rows[0].id;
    }

    // Generate TOTP secret
    const secret = new Secret({ size: 20 });
    const totp = new TOTP({
      issuer: 'VantaBrain',
      label: normalizedEmail,
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      secret,
    });

    const totpSecret = secret.base32;
    const provisioningUri = totp.toString();

    // Store secret (plain for now — encrypt in follow-up)
    await client.query(
      'UPDATE users SET totp_secret = $1, totp_verified = false, updated_at = now() WHERE id = $2',
      [totpSecret, userId]
    );

    // Generate QR code as SVG
    const qrSvg = await QRCode.toString(provisioningUri, { type: 'svg' });

    return c.json({
      totp_secret: totpSecret,
      provisioning_uri: provisioningUri,
      qr_svg: qrSvg,
    });
  } finally {
    client.release();
  }
});

// POST /auth/verify — verify TOTP code, issue tokens
app.post('/auth/verify', async (c) => {
  const { email, totp_code } = await c.req.json();
  if (!email || !totp_code) {
    return c.json({ error: 'email and totp_code are required' }, 400);
  }

  const normalizedEmail = email.toLowerCase().trim();

  const client = await pool.connect();
  try {
    const res = await client.query(
      'SELECT id, email, totp_secret, plan FROM users WHERE email = $1',
      [normalizedEmail]
    );
    if (res.rows.length === 0) {
      return c.json({ error: 'User not found. Run register first.' }, 404);
    }

    const user = res.rows[0];
    if (!user.totp_secret) {
      return c.json({ error: 'No TOTP secret. Run register first.' }, 400);
    }

    // Validate TOTP
    const totp = new TOTP({
      issuer: 'VantaBrain',
      label: normalizedEmail,
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      secret: Secret.fromBase32(user.totp_secret),
    });

    const delta = totp.validate({ token: totp_code, window: 1 });
    if (delta === null) {
      return c.json({ error: 'Invalid TOTP code' }, 401);
    }

    // Mark as verified
    await client.query(
      'UPDATE users SET totp_verified = true, updated_at = now() WHERE id = $1',
      [user.id]
    );

    // Issue JWT
    const jwt = await signJWT(user);

    // Issue refresh token
    const refreshToken = crypto.randomBytes(64).toString('hex');
    const refreshHash = hashToken(refreshToken);
    const expiresAt = new Date(Date.now() + REFRESH_EXPIRY_DAYS * 24 * 60 * 60 * 1000);

    await client.query(
      'INSERT INTO api_tokens (user_id, token_hash, token_type, expires_at) VALUES ($1, $2, $3, $4)',
      [user.id, refreshHash, 'refresh', expiresAt.toISOString()]
    );

    return c.json({
      jwt,
      refresh_token: refreshToken,
      user: { id: user.id, email: user.email, plan: user.plan },
    });
  } finally {
    client.release();
  }
});

// POST /auth/validate — validate JWT
app.post('/auth/validate', async (c) => {
  const { token } = await c.req.json();
  if (!token) {
    return c.json({ error: 'token is required' }, 400);
  }

  try {
    const payload = await verifyJWT(token);

    // Fetch current plan from DB
    const res = await pool.query('SELECT plan FROM users WHERE id = $1', [payload.sub]);
    const plan = res.rows.length > 0 ? res.rows[0].plan : 'free';

    return c.json({
      valid: true,
      user: { id: payload.sub, email: payload.email, plan },
    });
  } catch (err) {
    return c.json({ error: 'Invalid or expired token' }, 401);
  }
});

// POST /auth/refresh — exchange refresh token for new JWT
app.post('/auth/refresh', async (c) => {
  const { refresh_token } = await c.req.json();
  if (!refresh_token) {
    return c.json({ error: 'refresh_token is required' }, 400);
  }

  const tokenHash = hashToken(refresh_token);

  const client = await pool.connect();
  try {
    // Find valid refresh token
    const res = await client.query(
      `SELECT t.user_id, u.id, u.email, u.plan
       FROM api_tokens t
       JOIN users u ON u.id = t.user_id
       WHERE t.token_hash = $1
         AND t.token_type = 'refresh'
         AND t.expires_at > now()`,
      [tokenHash]
    );

    if (res.rows.length === 0) {
      return c.json({ error: 'Invalid or expired refresh token' }, 401);
    }

    const user = res.rows[0];

    // Rotate: delete old, issue new refresh token
    await client.query(
      "DELETE FROM api_tokens WHERE token_hash = $1 AND token_type = 'refresh'",
      [tokenHash]
    );

    const newRefreshToken = crypto.randomBytes(64).toString('hex');
    const newRefreshHash = hashToken(newRefreshToken);
    const expiresAt = new Date(Date.now() + REFRESH_EXPIRY_DAYS * 24 * 60 * 60 * 1000);

    await client.query(
      'INSERT INTO api_tokens (user_id, token_hash, token_type, expires_at) VALUES ($1, $2, $3, $4)',
      [user.id, newRefreshHash, 'refresh', expiresAt.toISOString()]
    );

    const jwt = await signJWT(user);

    return c.json({
      jwt,
      refresh_token: newRefreshToken,
      user: { id: user.id, email: user.email, plan: user.plan },
    });
  } finally {
    client.release();
  }
});

// ── startup ─────────────────────────────────────────────────────────────────

async function main() {
  await initDB();
  await initKeys();

  serve({ fetch: app.fetch, port: PORT }, (info) => {
    console.log(`[auth] VantaBrain Auth listening on http://localhost:${info.port}`);
  });
}

main().catch((err) => {
  console.error('[auth] Fatal:', err);
  process.exit(1);
});
