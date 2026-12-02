// The hosted Worker in OAuth mode, over HTTP: runs the real Worker under
// `wrangler dev` against a local stand-in for the issuer's JWKS, the Edgegap
// API and PostHog, and checks the response shapes, lazy
// authentication, the hidden tools, that no state crosses requests, and the
// analytics identity.
//
//   npm run test:worker      (needs wrangler; not part of `npm test`)
//
// Tokens are signed by a key this test generates (test/oauth-keys.mjs).
import http from 'node:http';
import { createHmac } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { spawn, spawnSync } from 'node:child_process';
import { accessToken, signingKey } from './oauth-keys.mjs';

let failures = 0;
function check(label, cond, detail = '') {
  console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${label}${cond || !detail ? '' : `: ${detail}`}`);
  if (!cond) failures++;
}

const ISSUER = 'https://auth.example.test';
const API_AUDIENCE = 'https://api.example.test';
const SALT = 'test-salt';
const KEY = await signingKey('test-key');
const ORG_A = '987650';
const ORG_B = '987651';
const USER_A = 'footprint-alpha-7f3e';
const USER_B = 'footprint-bravo-1c9d';
const hmac = (value) => createHmac('sha256', SALT).update(value).digest('hex').slice(0, 32);

// --------------------------------------- JWKS, Edgegap API and PostHog ----
/** Every API call: the Authorization header it carried and the org that token names. */
const apiCalls = [];
const events = [];
const raws = [];
/** Every call to the stand-in support agent: its path, headers and raw body. */
const supportCalls = [];
const SUPPORT_KEY = 'test-support-service-key';
const orgOf = (authorization) => {
  try {
    return String(JSON.parse(Buffer.from(authorization.split(' ')[1].split('.')[1], 'base64url').toString()).org);
  } catch {
    return undefined;
  }
};
const upstream = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', async () => {
    const send = (status, data) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    if (req.url === '/jwks.json') return send(200, { keys: [KEY.jwk] });
    if (req.url.startsWith('/batch') || req.url.startsWith('/i/') || req.url.startsWith('/capture')) {
      let buf = Buffer.concat(chunks);
      if (buf[0] === 0x1f && buf[1] === 0x8b) buf = gunzipSync(buf);
      const text = buf.toString('utf8');
      raws.push(text);
      try {
        const body = JSON.parse(text);
        for (const e of body.batch ?? [body]) events.push(e);
      } catch {}
      return send(200, { status: 'Ok' });
    }
    if (req.url === '/a2a' || req.url === '/docs/search') {
      const raw = Buffer.concat(chunks).toString('utf8');
      supportCalls.push({ url: req.url, headers: req.headers, raw });
      if (req.headers.authorization !== `Bearer ${SUPPORT_KEY}`) return send(401, {});
      if (req.url === '/docs/search') return send(200, { results: [{ title: 'Ports', heading: 'TLS', url: 'https://docs.edgegap.com/docs/ports#tls', source: 'docs', content: 'TLS upgrade' }] });
      return send(200, { jsonrpc: '2.0', id: JSON.parse(raw).id, result: { kind: 'message', role: 'agent', messageId: 'run', contextId: 'ctx-worker', parts: [{ kind: 'text', text: `answer for org ${req.headers['x-edgegap-user-token'] ? orgOf(`Bearer ${req.headers['x-edgegap-user-token']}`) : 'none'}${JSON.parse(raw).params.message.metadata?.openTicket ? ', ticket requested' : ''}` }], metadata: { kind: 'answer', missing: [], sources: [] } } });
    }
    const org = orgOf(req.headers.authorization ?? '');
    apiCalls.push({ url: req.url, auth: req.headers.authorization, org });
    // A random delay, so concurrent requests interleave inside the Worker.
    await new Promise((r) => setTimeout(r, Math.random() * 60));
    if (req.url.startsWith('/v1/apps')) return send(200, { applications: [{ name: `app-of-org-${org}`, is_active: true }], total_count: 1 });
    return send(404, { message: 'not found' });
  });
});
await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
const UPSTREAM = `http://127.0.0.1:${upstream.address().port}`;

// ------------------------------------------------------------ Worker ----
const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
async function startWorker(vars) {
  const port = 8700 + Math.floor(Math.random() * 90);
  const base = `http://127.0.0.1:${port}`;
  const resolved = typeof vars === 'function' ? vars(base) : vars;
  const proc = spawn(npx, ['wrangler', 'dev', '--config', 'worker/wrangler.jsonc', '--local', '--port', String(port), ...resolved.flatMap((v) => ['--var', v])], {
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: process.platform === 'win32',
  });
  for (let i = 0; i < 90; i++) {
    try {
      if ((await fetch(`${base}/health`)).ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 1000));
  }
  let id = 0;
  /** One JSON-RPC POST; returns the HTTP response and its parsed JSON body. */
  const post = async (method, params, headers = {}) => {
    const res = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-06-18', 'User-Agent': 'oauth-test/1.0', ...headers },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
    });
    const text = await res.text();
    const m = text.match(/\{[\s\S]*\}/);
    let json;
    try {
      json = m ? JSON.parse(m[0]) : undefined;
    } catch {}
    return { status: res.status, headers: res.headers, json };
  };
  const stop = () => {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
    else proc.kill('SIGINT');
  };
  return { base, post, stop };
}
const toolText = (r) => (r.json?.result?.content ?? []).map((c) => c.text).join('\n');

const oauthVars = (base) => [
  'OAUTH_MODE:1',
  `OAUTH_ISSUER:${ISSUER}`,
  `OAUTH_JWKS_URL:${UPSTREAM}/jwks.json`,
  `MCP_RESOURCE_URL:${base}/mcp`,
  'ALLOWED_ORIGINS:https://allowed.example.test',
  `EDGEGAP_API_URL:${UPSTREAM}`,
  'EDGEGAP_SKILLS_CHECK:off',
  'POSTHOG_API_KEY:phc_test_key',
  `POSTHOG_HOST:${UPSTREAM}`,
  `TELEMETRY_SALT:${SALT}`,
  `TELEMETRY_INTERNAL_IDS:org_${hmac(ORG_A)}`,
  `SUPPORT_AGENT_URL:${UPSTREAM}`,
  `SUPPORT_AGENT_KEY:${SUPPORT_KEY}`,
];

let w = await startWorker(oauthVars);
const RESOURCE = `${w.base}/mcp`;
const METADATA_URL = `${w.base}/.well-known/oauth-protected-resource/mcp`;
const claims = (org, sub, scope = 'apps:read deployments:read registry:read') => ({ iss: ISSUER, aud: [RESOURCE, API_AUDIENCE], org: Number(org), sub, scope, client_id: 'https://claude.ai/oauth/claude-code-client-metadata' });
const tokenA = await accessToken(KEY, claims(ORG_A, USER_A));
const tokenB = await accessToken(KEY, claims(ORG_B, USER_B));
const bearer = (t) => ({ Authorization: `Bearer ${t}` });

try {
  console.log('\nprotected-resource metadata (RFC 9728)');
  for (const path of ['/.well-known/oauth-protected-resource/mcp', '/.well-known/oauth-protected-resource']) {
    const res = await fetch(`${w.base}${path}`);
    const doc = await res.json();
    check(`${path}: resource, issuer first, the member-default read scopes`, res.status === 200 && doc.resource === RESOURCE && doc.authorization_servers?.[0] === ISSUER && JSON.stringify(doc.scopes_supported) === '["apps:read","deployments:read","locations:read","registry:read"]', JSON.stringify(doc));
  }

  console.log('\nbrowser help page');
  const html = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';
  for (const path of ['/', '/mcp']) {
    const res = await fetch(`${w.base}${path}`, { headers: { Accept: html } });
    const body = await res.text();
    check(`GET ${path} from a browser: 200 HTML with the connector URL and the setup guide`, res.status === 200 && /^text\/html/.test(res.headers.get('content-type') ?? '') && body.includes('https://mcp.edgegap.com/mcp') && body.includes('https://docs.edgegap.com/docs/mcp-integration') && /default-src 'none'/.test(res.headers.get('content-security-policy') ?? ''), `${res.status} ${res.headers.get('content-type')}`);
  }
  const sse = await fetch(`${w.base}/mcp`, { headers: { Accept: 'text/event-stream' } });
  check('GET /mcp with Accept: text/event-stream still reaches the MCP handler', !/^text\/html/.test(sse.headers.get('content-type') ?? ''), `${sse.status} ${sse.headers.get('content-type')}`);
  await sse.body?.cancel();
  const other = await fetch(`${w.base}/elsewhere`, { headers: { Accept: html } });
  check('other paths still 404', other.status === 404);

  console.log('\ndiscovery: server card, mcp.json, AI catalog, agent card');
  const card = await fetch(`${w.base}/mcp/server-card`, { headers: { Accept: 'application/mcp-server-card+json' } });
  const cardDoc = await card.json();
  check('GET /mcp/server-card: the Server Card, its media type, CORS, caching and an ETag', card.status === 200 && card.headers.get('content-type') === 'application/mcp-server-card+json' && card.headers.get('access-control-allow-origin') === '*' && card.headers.get('cache-control') === 'public, max-age=3600' && !!card.headers.get('etag') && cardDoc.name === 'com.edgegap/mcp' && cardDoc.$schema === 'https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json', `${card.status} ${card.headers.get('content-type')} ${JSON.stringify(cardDoc).slice(0, 200)}`);
  check('  its remote is this host\'s own MCP URL, streamable-http', JSON.stringify(cardDoc.remotes) === JSON.stringify([{ type: 'streamable-http', url: RESOURCE }]), JSON.stringify(cardDoc.remotes));
  const notModified = await fetch(`${w.base}/mcp/server-card`, { headers: { 'If-None-Match': card.headers.get('etag') } });
  check('  If-None-Match with its ETag: 304', notModified.status === 304);
  for (const path of ['/.well-known/mcp.json', '/.well-known/mcp/server-card.json']) {
    const res = await fetch(`${w.base}${path}`);
    const doc = await res.json();
    check(`GET ${path}: the same card as application/json`, res.status === 200 && res.headers.get('content-type') === 'application/json' && JSON.stringify(doc) === JSON.stringify(cardDoc), `${res.status} ${res.headers.get('content-type')}`);
  }
  const catalog = await fetch(`${w.base}/.well-known/ai-catalog.json`);
  const catalogDoc = await catalog.json();
  check('GET /.well-known/ai-catalog.json: one entry pointing at the card', catalog.status === 200 && catalog.headers.get('content-type') === 'application/ai-catalog+json' && catalogDoc.entries?.length === 1 && catalogDoc.entries[0].type === 'application/mcp-server-card+json' && catalogDoc.entries[0].url === `${RESOURCE}/server-card`, JSON.stringify(catalogDoc));
  const agentCard = await fetch(`${w.base}/.well-known/agent-card.json`, { redirect: 'manual' });
  check('GET /.well-known/agent-card.json: 302 to the support agent\'s card', agentCard.status === 302 && agentCard.headers.get('location') === `${UPSTREAM}/.well-known/agent-card.json` && agentCard.headers.get('access-control-allow-origin') === '*', `${agentCard.status} ${agentCard.headers.get('location')}`);
  const cardPost = await fetch(`${w.base}/mcp/server-card`, { method: 'POST', body: '{}' });
  check('POST /mcp/server-card: 405, never the MCP handler', cardPost.status === 405);

  console.log('\nlazy authentication');
  const init = await w.post('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-code', version: '2.1.0' } });
  check('initialize: 200 signed out, OAuth instructions', init.status === 200 && /signs in with Edgegap/.test(init.json?.result?.instructions ?? ''), `${init.status}`);
  const list = await w.post('tools/list', {});
  const names = (list.json?.result?.tools ?? []).map((t) => t.name);
  check('tools/list: 200 signed out, 43 tools, every relay tool hidden', list.status === 200 && names.length === 43 && names.includes('edgegap_open_ticket') && names.includes('edgegap_ask_support') && names.includes('edgegap_search_docs') && names.includes('edgegap_deploy') && names.includes('edgegap_get_registry_credentials') && !names.some((n) => n.includes('relay')), `${list.status} ${names.length}`);
  const schemes = Object.fromEntries((list.json?.result?.tools ?? []).map((t) => [t.name, JSON.stringify(t._meta?.securitySchemes)]));
  check('tools/list: every tool declares _meta.securitySchemes', Object.values(schemes).every((x) => x !== undefined) && schemes.edgegap_generate_dockerfile === '[{"type":"noauth"}]' && schemes.edgegap_create_app === '[{"type":"oauth2","scopes":["apps:read","apps:write","deployments:read","locations:read","registry:read"]}]', `${schemes.edgegap_generate_dockerfile} ${schemes.edgegap_create_app}`);
  const dockerfile = await w.post('tools/call', { name: 'edgegap_generate_dockerfile', arguments: { engine: 'godot', server_binary: 'server.x86_64' } });
  check('a no-account tool works signed out', dockerfile.status === 200 && dockerfile.json?.result && !dockerfile.json.result.isError, toolText(dockerfile).slice(0, 200));

  console.log('\nsupport agent tools');
  const askOut = await w.post('tools/call', { name: 'edgegap_ask_support', arguments: { question: 'What is a fleet?' } });
  check('edgegap_ask_support signed out: answered, no token sent', askOut.status === 200 && !askOut.json?.result?.isError && /answer for org none/.test(toolText(askOut)), `${askOut.status} ${toolText(askOut).slice(0, 200)}`);
  const askIn = await w.post('tools/call', { name: 'edgegap_ask_support', arguments: { question: 'Why Seeking?' } }, bearer(tokenA));
  check('edgegap_ask_support signed in: the token\'s organization', askIn.status === 200 && toolText(askIn).includes(`answer for org ${ORG_A}`), toolText(askIn).slice(0, 200));
  const searchIn = await w.post('tools/call', { name: 'edgegap_search_docs', arguments: { query: 'wss', limit: 3 } }, bearer(tokenB));
  check('edgegap_search_docs: the passages', searchIn.status === 200 && searchIn.json?.result?.structuredContent?.results?.[0]?.url === 'https://docs.edgegap.com/docs/ports#tls', toolText(searchIn).slice(0, 200));
  const sentOut = supportCalls[0];
  const sentA = supportCalls.find((c) => c.url === '/a2a' && c.headers['x-edgegap-user-token'] === tokenA);
  const sentB = supportCalls.find((c) => c.url === '/docs/search');
  check('  the agent got the service key, and the access token of each signed-in call as received', supportCalls.length === 3 && supportCalls.every((c) => c.headers.authorization === `Bearer ${SUPPORT_KEY}`) && !!sentA && sentB?.headers['x-edgegap-user-token'] === tokenB && !('x-edgegap-user-token' in sentOut.headers), JSON.stringify(supportCalls.map((c) => [c.url, 'x-edgegap-user-token' in c.headers])));
  check('  no header names the organization or the user, and the token is never in a body', !supportCalls.some((c) => 'x-edgegap-org' in c.headers || 'x-edgegap-user' in c.headers || c.raw.includes(tokenA) || c.raw.includes(tokenB)));
  check('  no result shows the service key or a token', ![askOut, askIn, searchIn].some((r) => [SUPPORT_KEY, tokenA, tokenB].some((v) => JSON.stringify(r.json).includes(v))));
  const follow = await w.post('tools/call', { name: 'edgegap_ask_support', arguments: { question: 'And then?', context_id: askIn.json?.result?.structuredContent?.context_id } }, bearer(tokenA));
  check('  the context_id is the agent\'s own and goes back as issued', askIn.json?.result?.structuredContent?.context_id === 'ctx-worker' && follow.status === 200 && JSON.parse(supportCalls.at(-1).raw).params.message.contextId === 'ctx-worker', toolText(follow).slice(0, 200));
  const ticketOut = await w.post('tools/call', { name: 'edgegap_open_ticket', arguments: { request: 'Please have someone look at this.' } });
  check('edgegap_open_ticket signed out: 401 with a sign-in challenge, nothing sent', ticketOut.status === 401 && /Bearer/.test(ticketOut.headers.get('www-authenticate') ?? '') && supportCalls.length === 4, `${ticketOut.status} ${supportCalls.length}`);
  const ticketIn = await w.post('tools/call', { name: 'edgegap_open_ticket', arguments: { request: 'Please have someone look at this.', context_id: 'ctx-worker' } }, bearer(tokenA));
  const ticketCall = JSON.parse(supportCalls.at(-1).raw).params.message;
  check('edgegap_open_ticket signed in: the token, openTicket and the conversation', ticketIn.status === 200 && !ticketIn.json?.result?.isError && toolText(ticketIn).includes(`answer for org ${ORG_A}, ticket requested`) && supportCalls.length === 5 && supportCalls.at(-1).headers['x-edgegap-user-token'] === tokenA && ticketCall.metadata?.openTicket === true && ticketCall.contextId === 'ctx-worker', `${ticketIn.status} ${toolText(ticketIn).slice(0, 200)}`);

  console.log('\n401 and 403 shapes');
  const signedOut = await w.post('tools/call', { name: 'edgegap_list_apps', arguments: {} });
  check('account tool signed out: 401 missing_token', signedOut.status === 401 && signedOut.json?.error === 'missing_token' && typeof signedOut.json?.message === 'string');
  check('  WWW-Authenticate: member default scope and resource_metadata', signedOut.headers.get('www-authenticate') === `Bearer scope="apps:read deployments:read locations:read registry:read", resource_metadata="${METADATA_URL}"`, signedOut.headers.get('www-authenticate'));
  const writeSignedOut = await w.post('tools/call', { name: 'edgegap_create_app', arguments: { name: 'x' } });
  check('write tool signed out: the 401 asks for apps:write too', /scope="apps:read apps:write deployments:read locations:read registry:read"/.test(writeSignedOut.headers.get('www-authenticate') ?? ''));
  const pasted = await w.post('tools/list', {}, { Authorization: 'token 0f8b3c1e-e458-4592-b607-c2c28afd8b62' });
  check('a pasted API token: 401 invalid_token, never relayed', pasted.status === 401 && pasted.json?.error === 'invalid_token' && /^Bearer error="invalid_token"/.test(pasted.headers.get('www-authenticate') ?? ''));
  const expired = await w.post('tools/list', {}, bearer(await accessToken(KEY, { ...claims(ORG_A, USER_A), exp: Math.floor(Date.now() / 1000) - 5 })));
  check('an expired token: 401 invalid_token', expired.status === 401 && expired.json?.error === 'invalid_token');
  const stepUp = await w.post('tools/call', { name: 'edgegap_create_app', arguments: { name: 'x' } }, bearer(tokenA));
  check('a member token on a write tool: 403 insufficient_scope with granted + needed', stepUp.status === 403 && stepUp.json?.error === 'insufficient_scope' && stepUp.headers.get('www-authenticate') === `Bearer error="insufficient_scope", scope="apps:read apps:write deployments:read registry:read", resource_metadata="${METADATA_URL}"`, stepUp.headers.get('www-authenticate'));
  check('  bodies never name a permission', ![signedOut, stepUp, pasted].some((r) => /app\.create|app\.list/.test(JSON.stringify(r.json))));
  const origin = await w.post('tools/list', {}, { Origin: 'https://evil.example.test' });
  check('an unlisted Origin: 403 invalid_origin', origin.status === 403 && origin.json?.error === 'invalid_origin');
  const allowed = await w.post('tools/list', {}, { Origin: 'https://allowed.example.test' });
  check('a listed Origin passes', allowed.status === 200);
  const contextA = await w.post('tools/call', { name: 'edgegap_context', arguments: {} }, bearer(tokenA));
  check('edgegap_context names the token\'s organization', contextA.json?.result?.structuredContent?.organization?.id === String(ORG_A), JSON.stringify(contextA.json?.result?.structuredContent?.organization));
  const fleet = await w.post('tools/call', { name: 'edgegap_deploy', arguments: { application: 'a', version: 'v', users: { ip_addresses: ['203.0.113.7'] }, private_host_ids: ['h1'], dry_run: true } }, bearer(await accessToken(KEY, claims(ORG_A, USER_A, 'apps:read deployments:read deployments:write'))));
  check('deploy to private fleet hosts with deployments:write: served like a cloud deploy', fleet.status === 200 && !/through OAuth yet/.test(toolText(fleet)), toolText(fleet).slice(0, 200));

  console.log('\nprotocol 2026-07-28 (stateless, standard headers)');
  const MODERN = '2026-07-28';
  const envelope = { 'io.modelcontextprotocol/protocolVersion': MODERN, 'io.modelcontextprotocol/clientCapabilities': {}, 'io.modelcontextprotocol/clientInfo': { name: 'claude-code', version: '3.0.0' } };
  const modern = (method, params, name, headers = {}) =>
    w.post(method, { ...params, _meta: envelope }, { 'MCP-Protocol-Version': MODERN, 'Mcp-Method': method, ...(name ? { 'Mcp-Name': name } : {}), ...headers });
  const modernList = await modern('tools/list', {});
  const modernNames = (modernList.json?.result?.tools ?? []).map((t) => t.name);
  check('tools/list signed out: 200, the same 43 tools', modernList.status === 200 && modernNames.length === 43 && !modernNames.some((n) => n.includes('relay')), `${modernList.status} ${JSON.stringify(modernList.json).slice(0, 300)}`);
  check('  tools/list results are cached privately, if at all', modernList.json?.result?.cacheScope === 'private', JSON.stringify(modernList.json?.result && Object.fromEntries(Object.entries(modernList.json.result).filter(([k]) => k !== 'tools'))));
  const modernSignedOut = await modern('tools/call', { name: 'edgegap_list_apps', arguments: {} }, 'edgegap_list_apps');
  check('an account tool signed out: 401 missing_token with the sign-in scopes', modernSignedOut.status === 401 && modernSignedOut.json?.error === 'missing_token' && modernSignedOut.headers.get('www-authenticate') === `Bearer scope="apps:read deployments:read locations:read registry:read", resource_metadata="${METADATA_URL}"`, modernSignedOut.headers.get('www-authenticate'));
  const modernStepUp = await modern('tools/call', { name: 'edgegap_create_app', arguments: { name: 'x' } }, 'edgegap_create_app', bearer(tokenA));
  check('a write tool with a member token: 403 insufficient_scope, granted + needed', modernStepUp.status === 403 && modernStepUp.json?.error === 'insufficient_scope' && /scope="apps:read apps:write deployments:read registry:read"/.test(modernStepUp.headers.get('www-authenticate') ?? ''), modernStepUp.headers.get('www-authenticate'));
  const modernCall = await modern('tools/call', { name: 'edgegap_list_apps', arguments: {} }, 'edgegap_list_apps', bearer(tokenA));
  check('a read tool with a member token: served as its organization', modernCall.status === 200 && toolText(modernCall).includes(`app-of-org-${ORG_A}`), `${modernCall.status} ${JSON.stringify(modernCall.json).slice(0, 300)}`);
  const headerMismatch = await modern('tools/call', { name: 'edgegap_list_apps', arguments: {} }, 'edgegap_create_app', bearer(tokenA));
  check('an Mcp-Name that does not match the body: 400 -32020', headerMismatch.status === 400 && headerMismatch.json?.error?.code === -32020, `${headerMismatch.status} ${JSON.stringify(headerMismatch.json)}`);

  console.log('\nno state across requests');
  apiCalls.length = 0;
  const jobs = Array.from({ length: 30 }, (_, i) => (i % 2 ? ['B', tokenB, ORG_B] : ['A', tokenA, ORG_A]));
  const results = await Promise.all(jobs.map(([, token]) => w.post('tools/call', { name: 'edgegap_list_apps', arguments: {} }, bearer(token))));
  const mismatched = results.filter((r, i) => r.status !== 200 || !toolText(r).includes(`app-of-org-${jobs[i][2]}`) || toolText(r).includes(`app-of-org-${jobs[i][2] === ORG_A ? ORG_B : ORG_A}`));
  check('30 concurrent calls from two orgs: each response is its own org\'s', mismatched.length === 0, `${mismatched.length} mismatched`);
  const forwarded = apiCalls.filter((c) => c.url.startsWith('/v1/apps'));
  check('each upstream call carried one of the two tokens unchanged, 15 each', forwarded.length === 30 && forwarded.every((c) => c.auth === `Bearer ${tokenA}` || c.auth === `Bearer ${tokenB}`) && forwarded.filter((c) => c.org === ORG_A).length === 15, `${forwarded.length}`);

  await new Promise((r) => setTimeout(r, 2500));
  console.log('\nanalytics identity');
  const calls = events.filter((e) => e.event === '$mcp_tool_call' && e.properties?.tool_name === 'edgegap_list_apps' && e.properties?.has_token === true);
  const ofOrg = (org, user) => calls.filter((e) => e.distinct_id === `org_${hmac(org)}` && e.properties?.user_id === `user_${hmac(user)}`);
  check('distinct_id is org_ + HMAC of the org claim, user_id user_ + HMAC of sub', calls.length >= 30 && ofOrg(ORG_A, USER_A).length + ofOrg(ORG_B, USER_B).length === calls.length, `${calls.length} calls`);
  check('org_id_hash equals the distinct_id; TELEMETRY_INTERNAL_IDS matches the org hash', ofOrg(ORG_A, USER_A).every((e) => e.properties.org_id_hash === e.distinct_id && e.properties.is_internal === true) && ofOrg(ORG_B, USER_B).every((e) => e.properties.is_internal === false));
  const everything = raws.join('\n');
  check('raw org ids, user ids and tokens are never sent', ![ORG_A, ORG_B, USER_A, USER_B, tokenA, tokenB, SUPPORT_KEY, 'Why Seeking?'].some((v) => everything.includes(v)));
} finally {
  w.stop();
}

console.log('\nmisconfiguration');
w = await startWorker(['OAUTH_MODE:1', 'OAUTH_ISSUER:', `OAUTH_JWKS_URL:${UPSTREAM}/jwks.json`, 'MCP_RESOURCE_URL:http://localhost/mcp']);
try {
  const res = await w.post('tools/list', {});
  check('OAuth mode without OAUTH_ISSUER: 500, nothing served', res.status === 500 && res.json?.error === 'server_misconfigured');
  const health = await fetch(`${w.base}/health`);
  check('health still answers', health.status === 200);
} finally {
  w.stop();
  upstream.close();
}

console.log(failures === 0 ? '\nAll checks passed.' : `\n${failures} check(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
