import React, { useState, useEffect, useCallback } from 'react';
import { Box, Text, useApp } from 'ink';
import Spinner from 'ink-spinner';
import TextInput from 'ink-text-input';
import { Header } from '../components/Header.js';
import { StatusBadge } from '../components/StatusBadge.js';
import { readJSON, writeJSON, AUTH_FILE, ensureDir } from '../lib/config.js';
import fs from 'node:fs';
import path from 'node:path';
const AUTH_URL = process.env.BRAIN_AUTH_URL;

type Step = 'check' | 'no-auth' | 'email' | 'registering' | 'totp' | 'verifying' | 'done' | 'error' | 'already-enrolled';

interface AuthState {
  email?: string;
  jwt?: string;
  refresh?: string;
  enrolled?: boolean;
  expires?: string;
  user?: { id: string; email: string; plan: string };
}

export function AuthCommand() {
  const { exit } = useApp();
  const [step, setStep] = useState<Step>('check');
  const [auth, setAuth] = useState<AuthState>({});
  const [email, setEmail] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [totpSecret, setTotpSecret] = useState('');
  const [error, setError] = useState('');
  const [qrText, setQrText] = useState('');

  // Check existing auth state on mount
  useEffect(() => {
    if (!AUTH_URL) {
      setStep('no-auth');
      return;
    }

    const state = readJSON<AuthState>(AUTH_FILE, {});
    if (state.enrolled && state.jwt) {
      setAuth(state);
      setStep('already-enrolled');
    } else {
      setStep('email');
    }
  }, []);

  // Auto-exit for terminal states
  useEffect(() => {
    if (step === 'no-auth' || step === 'done' || step === 'already-enrolled') {
      const timer = setTimeout(() => exit(), 150);
      return () => clearTimeout(timer);
    }
  }, [step]);

  // Register email with auth service
  const handleEmailSubmit = useCallback(async (value: string) => {
    const trimmed = value.trim();
    if (!trimmed || !trimmed.includes('@')) return;

    setEmail(trimmed);
    setStep('registering');

    try {
      const resp = await fetch(`${AUTH_URL}/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: trimmed }),
      });

      if (!resp.ok) {
        const data = await resp.json().catch(() => ({ error: 'Registration failed' }));
        setError(data.error || `HTTP ${resp.status}`);
        setStep('error');
        return;
      }

      const data = await resp.json();
      setTotpSecret(data.totp_secret);

      // Generate terminal QR code
      try {
        const qrcode = await import('qrcode-terminal');
        // qrcode-terminal uses callback, wrap it
        const qr = await new Promise<string>((resolve) => {
          let output = '';
          const originalLog = console.log;
          console.log = (msg: string) => { output += msg + '\n'; };
          qrcode.default.generate(data.provisioning_uri, { small: true }, (qr: string) => {
            console.log = originalLog;
            resolve(qr || output);
          });
        });
        setQrText(qr);
      } catch {
        // QR display is nice-to-have, not critical
        setQrText('');
      }

      setStep('totp');
    } catch (err: any) {
      setError(err.message || 'Failed to reach auth service');
      setStep('error');
    }
  }, []);

  // Verify TOTP code
  const handleTotpSubmit = useCallback(async (value: string) => {
    const code = value.trim();
    if (code.length !== 6 || !/^\d{6}$/.test(code)) return;

    setTotpCode(code);
    setStep('verifying');

    try {
      const resp = await fetch(`${AUTH_URL}/auth/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, totp_code: code }),
      });

      if (!resp.ok) {
        const data = await resp.json().catch(() => ({ error: 'Verification failed' }));
        setError(data.error || `HTTP ${resp.status}`);
        setStep('error');
        return;
      }

      const data = await resp.json();

      // Store tokens with 0600 perms
      const authData: AuthState = {
        email: data.user.email,
        jwt: data.jwt,
        refresh: data.refresh_token,
        enrolled: true,
        expires: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        user: data.user,
      };

      const dir = path.dirname(AUTH_FILE);
      ensureDir(dir);
      fs.writeFileSync(AUTH_FILE, JSON.stringify(authData, null, 2), { mode: 0o600 });

      setAuth(authData);
      setStep('done');
    } catch (err: any) {
      setError(err.message || 'Failed to verify TOTP');
      setStep('error');
    }
  }, [email]);

  // ── Renders ─────────────────────────────────────────────────────────────

  if (step === 'no-auth') {
    return (
      <Box flexDirection="column">
        <Header title="Auth" subtitle="single-user mode" />
        <StatusBadge status="ok" label="Auth not configured (BRAIN_AUTH_URL not set)" />
        <Text dimColor>Running in single-user mode. All features work without auth.</Text>
        <Text dimColor>Set BRAIN_AUTH_URL to enable multi-user authentication.</Text>
      </Box>
    );
  }

  if (step === 'check') {
    return <Text><Spinner type="dots" /> Checking auth...</Text>;
  }

  if (step === 'already-enrolled') {
    return (
      <Box flexDirection="column">
        <Header title="Auth" subtitle={AUTH_URL || ''} />
        <StatusBadge status="ok" label={`Enrolled as ${auth.email}`} />
        {auth.expires && (
          <Text dimColor>  Token expires: {auth.expires}</Text>
        )}
        <Text dimColor>Auth file: {AUTH_FILE}</Text>
        <Text dimColor>To re-enroll: delete {AUTH_FILE} and re-run vantabrain auth</Text>
      </Box>
    );
  }

  if (step === 'email') {
    return (
      <Box flexDirection="column">
        <Header title="Auth" subtitle={AUTH_URL || ''} />
        <Text bold>Step 1: Enter your email</Text>
        <Box>
          <Text>Email: </Text>
          <TextInput value={email} onChange={setEmail} onSubmit={handleEmailSubmit} />
        </Box>
      </Box>
    );
  }

  if (step === 'registering') {
    return (
      <Box flexDirection="column">
        <Header title="Auth" subtitle={AUTH_URL || ''} />
        <Text><Spinner type="dots" /> Registering {email}...</Text>
      </Box>
    );
  }

  if (step === 'totp') {
    return (
      <Box flexDirection="column">
        <Header title="Auth" subtitle={AUTH_URL || ''} />
        <Text bold>Step 2: Set up your authenticator app</Text>
        <Text />
        {qrText ? (
          <Box flexDirection="column" marginBottom={1}>
            <Text>Scan this QR code with your authenticator app:</Text>
            <Text>{qrText}</Text>
          </Box>
        ) : (
          <Box flexDirection="column" marginBottom={1}>
            <Text>Add this secret to your authenticator app manually:</Text>
          </Box>
        )}
        <Text dimColor>Manual entry secret: {totpSecret}</Text>
        <Text />
        <Text bold>Step 3: Enter the 6-digit code</Text>
        <Box>
          <Text>Code: </Text>
          <TextInput value={totpCode} onChange={setTotpCode} onSubmit={handleTotpSubmit} />
        </Box>
      </Box>
    );
  }

  if (step === 'verifying') {
    return (
      <Box flexDirection="column">
        <Header title="Auth" subtitle={AUTH_URL || ''} />
        <Text><Spinner type="dots" /> Verifying code...</Text>
      </Box>
    );
  }

  if (step === 'done') {
    return (
      <Box flexDirection="column">
        <Header title="Auth" subtitle={AUTH_URL || ''} />
        <StatusBadge status="ok" label={`Enrolled as ${auth.email}`} />
        <Text dimColor>JWT and refresh token stored in {AUTH_FILE}</Text>
        <Text dimColor>Token expires: {auth.expires}</Text>
        <Text bold color="green">Authentication complete.</Text>
      </Box>
    );
  }

  if (step === 'error') {
    return (
      <Box flexDirection="column">
        <Header title="Auth" subtitle={AUTH_URL || ''} />
        <StatusBadge status="error" label="Authentication failed" />
        <Text color="red">{error}</Text>
        <Text dimColor>Try again: vantabrain auth</Text>
      </Box>
    );
  }

  return null;
}
