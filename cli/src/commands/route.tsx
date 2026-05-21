import React, { useEffect, useState } from 'react';
import { Box, Text } from 'ink';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const POLICY_FILE = path.join(os.homedir(), 'VantaBrain', '.router-policy');

export function RouteCommand({ args }: { args: string[] }) {
  const [policy, setPolicy] = useState<string>('code');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    try {
      const sub = args[0];
      if (sub === 'code' || sub === 'plan' || sub === 'review') {
        fs.mkdirSync(path.dirname(POLICY_FILE), { recursive: true });
        fs.writeFileSync(POLICY_FILE, sub, { mode: 0o600 });
      }
      if (fs.existsSync(POLICY_FILE)) {
        setPolicy(fs.readFileSync(POLICY_FILE, 'utf8').trim());
      }
    } catch (e: any) {
      setError(e.message);
    }
  }, []);

  if (error) return <Text color="red">error: {error}</Text>;
  return (
    <Box flexDirection="column">
      <Text bold>VantaBrain Router — Policy</Text>
      <Text> </Text>
      <Text>policy:    <Text color="cyan">{policy}</Text></Text>
      <Text>threshold: <Text color="cyan">90%</Text></Text>
      <Text> </Text>
      <Text dimColor>change with: vantabrain route code|plan|review</Text>
    </Box>
  );
}
