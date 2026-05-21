#!/usr/bin/env node
import React from 'react';
import { render } from 'ink';
import meow from 'meow';
import { StatusCommand } from './commands/status.js';
import { ScanCommand } from './commands/scan.js';
import { SessionsCommand } from './commands/sessions.js';
import { LiveCommand } from './commands/live.js';
import { EnrollCommand } from './commands/enroll.js';
import { AuthCommand } from './commands/auth.js';
import { OnboardCommand } from './commands/onboard.js';
import { UsageCommand } from './commands/usage.js';
import { AccountCommand } from './commands/account.js';
import { RouteCommand } from './commands/route.js';
import { Box, Text } from 'ink';

const cli = meow(`
  Usage
    $ vantabrain [command] [options]

  Commands
    (none)          Dashboard - quick health overview
    scan            Discover Claude Code installs (local + remote)
    fleet           Fleet enrollment status table
    sessions        List active and recent sessions
    usage           Router usage: 5h/24h/7d windows per Claude profile
    account         Router accounts: list / use <name>
    route           Router policy: show / set code|plan|review
    live            Daemon control (start/stop/status)
    enroll          Push VantaBrain config to targets
    unenroll        Remove VantaBrain config from targets
    harvest         Collect configs from enrolled fleet
    web             Web dashboard control (start/stop/status)
    auth            TOTP MFA enrollment and status
    onboard         Interactive setup menu (post-install)
    help            Show this help

  Scan options
    --local         Scan local filesystem only
    --remote        Scan remote SSH hosts only

  Live options
    start           Start brain-live daemon
    stop            Stop brain-live daemon
    status          Check daemon state (default)
    --interval N    Sync interval in seconds (default: 30)

  Enroll options
    <target>        Host alias, local path, or 'all'
    --yes           Skip confirmation prompts

  Web options
    start           Start web dashboard (default port 3300)
    stop            Stop web dashboard
    status          Check if web dashboard is running (default)
    --port N        Custom port (env: DASHBOARD_PORT)

  Examples
    $ vantabrain                    Quick status
    $ vantabrain scan               Full fleet scan
    $ vantabrain scan --local       Local only
    $ vantabrain fleet              Enrollment status
    $ vantabrain sessions           Who's connected
    $ vantabrain usage              Per-profile usage + bars
    $ vantabrain account            List accounts with active marker
    $ vantabrain account use <name> Switch the active account
    $ vantabrain route              Show current router policy
    $ vantabrain route plan         Switch router policy to plan
    $ vantabrain live start         Start live mode
    $ vantabrain enroll all --yes   Enroll everything
    $ vantabrain enroll ~/myproj    Enroll single project
    $ vantabrain unenroll ~/myproj  Remove from project
    $ vantabrain web start          Start web dashboard
    $ vantabrain web stop           Stop web dashboard
    $ vantabrain harvest            Collect fleet configs
    $ vantabrain auth               Check/setup auth
    $ vantabrain onboard            Interactive setup menu
`, {
  importMeta: import.meta,
  flags: {
    local: { type: 'boolean', default: false },
    remote: { type: 'boolean', default: false },
    yes: { type: 'boolean', shortFlag: 'y', default: false },
    interval: { type: 'number' },
  },
});

const [command, ...args] = cli.input;

function App() {
  switch (command) {
    case undefined:
    case 'status':
      return <StatusCommand />;

    case 'scan':
      return <ScanCommand scope={cli.flags.local ? 'local' : cli.flags.remote ? 'remote' : 'all'} />;

    case 'sessions':
      return <SessionsCommand />;

    case 'usage':
      return <UsageCommand />;

    case 'account':
      return <AccountCommand args={args} />;

    case 'route':
      return <RouteCommand args={args} />;

    case 'live': {
      const validActions = ['start', 'stop', 'status'] as const;
      const action = args[0] as typeof validActions[number];
      if (args[0] && !validActions.includes(args[0] as any)) {
        return (
          <Box flexDirection="column">
            <Text color="red">Unknown live action: {args[0]}</Text>
            <Text dimColor>Valid actions: start, stop, status</Text>
          </Box>
        );
      }
      return <LiveCommand action={action || 'status'} interval={cli.flags.interval} />;
    }

    case 'enroll':
      return <EnrollCommand target={args[0] || 'all'} yes={cli.flags.yes} />;

    case 'auth':
      return <AuthCommand />;

    case 'onboard':
    case 'setup':
      return <OnboardCommand />;

    case 'fleet':
    case 'harvest':
    case 'unenroll':
    case 'web':
    case 'help':
      // These are handled by the bin/vantabrain bash wrapper before reaching here.
      // If we somehow get here, show help.
      cli.showHelp();
      return null;

    default:
      return (
        <Box flexDirection="column">
          <Text color="red">Unknown command: {command}</Text>
          <Text dimColor>Run vantabrain --help for usage.</Text>
        </Box>
      );
  }
}

render(<App />);
