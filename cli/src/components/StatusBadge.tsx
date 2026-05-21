import React from 'react';
import { Text } from 'ink';

type Status = 'ok' | 'warn' | 'error' | 'info' | 'active' | 'stale';

const STATUS_CONFIG: Record<Status, { icon: string; color: string }> = {
  ok:     { icon: '\u2713', color: 'green' },
  warn:   { icon: '!', color: 'yellow' },
  error:  { icon: '\u2717', color: 'red' },
  info:   { icon: '>', color: 'cyan' },
  active: { icon: '\u25cf', color: 'green' },
  stale:  { icon: '\u25cb', color: 'yellow' },
};

export function StatusBadge({ status, label }: { status: Status; label: string }) {
  const cfg = STATUS_CONFIG[status];
  return (
    <Text>
      <Text color={cfg.color}>{cfg.icon}</Text>
      {' '}
      {label}
    </Text>
  );
}
