// Checks that a hosted Worker serves this checkout's version: GET /health
// answers "ok", and an MCP initialize (no token needed) reports the
// package.json version in serverInfo. Retries for up to two minutes, because a
// new deploy takes a few seconds to reach every Cloudflare location. CI runs it
// after each Worker deploy. Exit 1 if an origin never serves the version.
//
//   node scripts/check-hosted.mjs https://mcp-staging.edgegap.dev [more origins]
import { readFileSync } from 'node:fs';

const version = JSON.parse(readFileSync('package.json', 'utf8')).version;
const origins = process.argv.slice(2);
if (origins.length === 0) {
  console.error('Usage: node scripts/check-hosted.mjs <origin> [<origin>...]');
  process.exit(2);
}

const DEADLINE_MS = 120_000;
const RETRY_MS = 5_000;

// The version the origin serves, or what went wrong instead.
async function served(origin) {
  const health = await fetch(`${origin}/health`, { signal: AbortSignal.timeout(10_000) });
  const body = (await health.text()).trim();
  if (!health.ok || body !== 'ok') return `/health answered HTTP ${health.status}: ${body.slice(0, 80)}`;

  const res = await fetch(`${origin}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({
      jsonrpc: '2.0', id: 1, method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'check-hosted', version } },
    }),
    signal: AbortSignal.timeout(10_000),
  });
  const text = await res.text();
  return text.match(/"serverInfo":\{[^}]*"version":"([^"]+)"/)?.[1]
    ?? `initialize answered HTTP ${res.status} with no server version`;
}

let failed = false;
for (const origin of origins) {
  const deadline = Date.now() + DEADLINE_MS;
  let last;
  for (;;) {
    try {
      last = await served(origin);
    } catch (e) {
      last = e.cause?.code ?? e.message;
    }
    if (last === version) {
      console.log(`${origin}: serves ${version}`);
      break;
    }
    if (Date.now() >= deadline) {
      console.error(`${origin}: expected ${version}, got ${last}`);
      failed = true;
      break;
    }
    await new Promise((r) => setTimeout(r, RETRY_MS));
  }
}
process.exit(failed ? 1 : 0);
