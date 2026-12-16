#!/usr/bin/env node
/**
 * Edgegap MCP server.
 *
 * Exposes curated tools covering the path from "I have a headless server
 * build" to "players are connected to it" — Dockerfile checks, registry push,
 * deploy, relays for peer-to-peer games, matchmakers and server browsers —
 * so a coding agent can take a developer through it without reading the API
 * reference.
 *
 * Transport is stdio, which is what Claude Code, Cursor, Codex and VS Code use
 * for locally configured servers.
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { loadConfig, ConfigError } from './config.js';
import { EdgegapClient } from './client.js';
import { registerTools, serverInstructions } from './tools.js';
import { VERSION } from './version.js';
import { TokenProvider, warnIfTokenInArgv } from './auth.js';
import { skillsCheckFromEnv } from './skillsversion.js';
import { defaultSkillsEnv, findRetiredSkillCopies, findSkillsInstalls, replaceFromBundle, updateCommands } from './skillsinstall.js';

async function main(): Promise<void> {
  let config;
  try {
    config = loadConfig();
  } catch (err) {
    if (err instanceof ConfigError) {
      // stderr only: stdout is the MCP protocol channel and must stay clean.
      process.stderr.write(`[edgegap-mcp] ${err.message}\n`);
      process.exit(1);
    }
    throw err;
  }

  const server = new McpServer(
    { name: 'edgegap', version: VERSION },
    { instructions: serverInstructions('local') }
  );

  warnIfTokenInArgv();

  const auth = new TokenProvider(config);
  auth.attach(server.server);
  auth.installExitHandlers();

  const client = new EdgegapClient(config, auth, {
    clientName: () => server.server.getClientVersion()?.name,
  });
  registerTools(server, client, config, auth, {
    skillsCheck: skillsCheckFromEnv(process.env),
    // Only this local server looks at the developer's installed skills.
    localSkills: { env: defaultSkillsEnv(), findSkillsInstalls, updateCommands, replaceFromBundle, findRetiredSkillCopies },
  });

  if (!config.envToken) {
    process.stderr.write(
      '[edgegap-mcp] no token configured: you will be asked for one at first ' +
        'use. It stays in memory on this machine and is never written to disk ' +
        'or sent to Edgegap.\n'
    );
  }

  if (config.readOnly) {
    process.stderr.write('[edgegap-mcp] read-only mode: mutating tools are not registered\n');
  }

  await server.connect(new StdioServerTransport());
}

// `--http` runs the self-hosted Streamable HTTP server (src/http.ts) instead of
// stdio. It is a flag rather than a second `bin` entry on purpose: with two
// commands and neither named `mcp`, `npx @edgegap/mcp` cannot pick one and
// fails outright, which is what broke 0.3.0. Keep `bin` to one command.
if (process.argv.slice(2).includes('--http')) {
  import('./http.js').catch((err) => {
    process.stderr.write(`[edgegap-mcp] fatal: ${(err as Error).message}\n`);
    process.exit(1);
  });
} else {
  main().catch((err) => {
    process.stderr.write(`[edgegap-mcp] fatal: ${(err as Error).message}\n`);
    process.exit(1);
  });
}
