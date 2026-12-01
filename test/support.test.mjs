// The support agent tools (src/support.ts) and the discovery documents
// (src/servercard.ts), against the built dist/: what is sent to the support
// agent and what never is, how its answers and failures become tool results,
// when the tools are registered, and the Server Card's shape and HTTP headers.
// worker-oauth.mjs checks the same routes over HTTP under wrangler dev.
// Run with: node --test test/support.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { EdgegapClient } from '../dist/client.js';
import { OAuthTokenSource, oauthHiddenTool, securitySchemes, toolNeed, neededScopes } from '../dist/oauth.js';
import { registerTools, serverInstructions } from '../dist/tools.js';
import { VERSION } from '../dist/version.js';
import {
  ASK_MAX_BYTES,
  agentCardUrl,
  askSupport,
  loadSupportSettings,
  searchDocs,
  supportHeaders,
  supportOrigin,
} from '../dist/support.js';
import {
  AI_CATALOG_MEDIA_TYPE,
  SERVER_CARD_MEDIA_TYPE,
  SERVER_DESCRIPTION,
  aiCatalog,
  discoveryDocument,
  discoveryResponse,
  serverCard,
} from '../dist/servercard.js';

const KEY = 'service-key-3f9a7c';
const ACCESS_TOKEN = 'eyJhbGciOiJSUzI1NiJ9.developer-access-token.signature';

/** A stand-in support agent: records each request and answers what `reply` returns. */
async function agent(reply) {
  const calls = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const call = { method: req.method, url: req.url, headers: req.headers, raw, body: JSON.parse(raw || 'null') };
      calls.push(call);
      const { status = 200, headers = {}, body } = reply(call);
      res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
      res.end(JSON.stringify(body ?? {}));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  return { calls, settings: { origin, key: KEY }, close: () => server.close() };
}

const ANSWER = (call) => ({
  body: {
    jsonrpc: '2.0',
    id: call.body.id,
    result: {
      kind: 'message',
      role: 'agent',
      messageId: 'run-1',
      contextId: 'ctx-1',
      parts: [{ kind: 'text', text: 'It stays in Seeking until a location is found.' }, { kind: 'text', text: 'See the docs [1].' }],
      metadata: { kind: 'answer', sources: [{ n: 1, title: 'Deployments', heading: 'Statuses', url: 'https://docs.edgegap.com/docs/deployment#statuses' }] },
    },
  },
});

// ------------------------------------------------------------ settings ----

test('the tools need both the URL and the key; the URL alone is enough for the agent card redirect', () => {
  assert.equal(loadSupportSettings({}), undefined);
  assert.equal(loadSupportSettings({ SUPPORT_AGENT_URL: 'https://support-ai.edgegap.dev' }), undefined);
  assert.equal(loadSupportSettings({ SUPPORT_AGENT_KEY: KEY }), undefined);
  assert.deepEqual(loadSupportSettings({ SUPPORT_AGENT_URL: 'https://support-ai.edgegap.dev/', SUPPORT_AGENT_KEY: ` ${KEY} ` }), { origin: 'https://support-ai.edgegap.dev', key: KEY });
  assert.equal(supportOrigin({ SUPPORT_AGENT_URL: 'https://support-ai.edgegap.dev' }), 'https://support-ai.edgegap.dev');
  assert.equal(agentCardUrl('https://support-ai.edgegap.dev'), 'https://support-ai.edgegap.dev/.well-known/agent-card.json');
});

test('the service key is only ever sent over https, to a bare origin', () => {
  for (const bad of ['http://support-ai.edgegap.dev', 'support-ai.edgegap.dev', 'https://user:pw@support-ai.edgegap.dev', 'https://support-ai.edgegap.dev/a2a', 'https://support-ai.edgegap.dev/?x=1']) {
    assert.throws(() => supportOrigin({ SUPPORT_AGENT_URL: bad }), /SUPPORT_AGENT_URL/, bad);
  }
  assert.equal(supportOrigin({ SUPPORT_AGENT_URL: 'http://127.0.0.1:8123' }), 'http://127.0.0.1:8123');
});

test('headers: the service key, the organization and user of the verified token, nothing malformed', () => {
  const settings = { origin: 'https://support-ai.edgegap.dev', key: KEY };
  const signedIn = supportHeaders(settings, { org: '12239', user: 'user_01H.x@edgegap:a-b' });
  assert.equal(signedIn.Authorization, `Bearer ${KEY}`);
  assert.equal(signedIn['X-Edgegap-Org'], '12239');
  assert.equal(signedIn['X-Edgegap-User'], 'user_01H.x@edgegap:a-b');
  assert.equal(signedIn['User-Agent'], `edgegap-mcp/${VERSION}`);

  const signedOut = supportHeaders(settings, {});
  assert.ok(!('X-Edgegap-Org' in signedOut) && !('X-Edgegap-User' in signedOut));
  // A user is attribution inside an organization: never sent without one.
  assert.ok(!('X-Edgegap-User' in supportHeaders(settings, { user: 'someone' })));
  // The agent answers 400 to a malformed header, so one is left out instead.
  assert.ok(!('X-Edgegap-Org' in supportHeaders(settings, { org: 'bad org\r\nX-Evil: 1' })));
  assert.ok(!('X-Edgegap-User' in supportHeaders(settings, { org: '1', user: 'a b' })));
  assert.ok(!('X-Edgegap-User' in supportHeaders(settings, { org: '1', user: 'x'.repeat(129) })));
  // An organization the issuer wrote as a number still goes out.
  assert.equal(supportHeaders(settings, { org: 987650 })['X-Edgegap-Org'], '987650');
});

// ------------------------------------------------------------ the calls ----

test('askSupport sends A2A message/send with one text part and returns the answer and its sources', async () => {
  const a = await agent(ANSWER);
  try {
    const res = await askSupport(a.settings, { org: 'org-under-test', user: 'u1' }, 'Why does my deployment stay in Seeking?');
    assert.deepEqual(res, {
      ok: true,
      kind: 'answer',
      answer: 'It stays in Seeking until a location is found.\n\nSee the docs [1].',
      sources: [{ n: 1, title: 'Deployments', heading: 'Statuses', url: 'https://docs.edgegap.com/docs/deployment#statuses' }],
      contextId: 'ctx-1',
    });
    const [call] = a.calls;
    assert.equal(`${call.method} ${call.url}`, 'POST /a2a');
    assert.equal(call.headers.authorization, `Bearer ${KEY}`);
    assert.equal(call.headers['x-edgegap-org'], 'org-under-test');
    assert.equal(call.headers['x-edgegap-user'], 'u1');
    assert.equal(call.body.jsonrpc, '2.0');
    assert.equal(call.body.method, 'message/send');
    assert.deepEqual(call.body.params.message.parts, [{ kind: 'text', text: 'Why does my deployment stay in Seeking?' }]);
    assert.equal(call.body.params.message.role, 'user');
    assert.equal(call.body.params.message.kind, 'message');
    assert.ok(call.body.params.message.messageId);
    // The organization is a header, never part of the body.
    assert.doesNotMatch(call.raw, /"org"|org-under-test/);
  } finally {
    a.close();
  }
});

test('askSupport: clarify and blocked are answers; limits, refusals and JSON-RPC errors are failures', async () => {
  const cases = [
    [() => ({ body: { result: { parts: [{ kind: 'text', text: 'Which engine?' }], metadata: { kind: 'clarify' } } } }), (r) => r.ok && r.kind === 'clarify' && r.answer === 'Which engine?' && r.sources.length === 0],
    [() => ({ body: { result: { parts: [{ kind: 'text', text: 'I can not help with that.' }], metadata: { kind: 'blocked' } } } }), (r) => r.ok && r.kind === 'blocked'],
    [() => ({ status: 429, headers: { 'Retry-After': '120' }, body: {} }), (r) => !r.ok && r.code === 'RATE_LIMITED' && r.retryAfterSeconds === 120 && /in 120 seconds/.test(r.message)],
    [() => ({ status: 503, headers: { 'Retry-After': '3600' }, body: {} }), (r) => !r.ok && r.code === 'UPSTREAM_ERROR' && r.status === 503 && /edgegap_search_docs/.test(r.message)],
    [() => ({ status: 401, headers: { 'WWW-Authenticate': 'Bearer' }, body: {} }), (r) => !r.ok && r.code === 'UPSTREAM_REJECTED' && /do not retry/.test(r.message)],
    [() => ({ status: 400, body: {} }), (r) => !r.ok && r.code === 'VALIDATION_FAILED'],
    [() => ({ body: { jsonrpc: '2.0', id: 1, error: { code: -32603, message: 'agent failed' } } }), (r) => !r.ok && r.code === 'UPSTREAM_ERROR'],
    [() => ({ body: { jsonrpc: '2.0', id: 1, error: { code: -32005, message: 'non-text part' } } }), (r) => !r.ok && r.code === 'VALIDATION_FAILED'],
    [() => ({ body: { result: { parts: [] } } }), (r) => !r.ok && r.code === 'UPSTREAM_ERROR'],
  ];
  for (const [reply, expected] of cases) {
    const a = await agent(reply);
    try {
      const res = await askSupport(a.settings, {}, 'q');
      assert.ok(expected(res), JSON.stringify(res));
      assert.doesNotMatch(JSON.stringify(res), new RegExp(KEY));
    } finally {
      a.close();
    }
  }
  const unreachable = await askSupport({ origin: 'http://127.0.0.1:1', key: KEY }, {}, 'q');
  assert.ok(!unreachable.ok && unreachable.code === 'NETWORK');
});

test('searchDocs posts the query and limit and returns the passages in order', async () => {
  const a = await agent(() => ({
    body: { results: [
      { title: 'Endpoint Storage', heading: 'Logs', url: 'https://docs.edgegap.com/docs/endpoint-storage#logs', source: 'docs', content: 'Export container logs…' },
      { title: 'Deployments', heading: 'Logs', url: 'https://docs.edgegap.com/docs/deployment#logs', source: 'docs', content: 'Logs are kept…', extra: 1 },
    ] },
  }));
  try {
    const res = await searchDocs(a.settings, { org: '42' }, 'endpoint storage for logs', 2);
    assert.ok(res.ok);
    assert.deepEqual(res.results.map((r) => r.url), ['https://docs.edgegap.com/docs/endpoint-storage#logs', 'https://docs.edgegap.com/docs/deployment#logs']);
    assert.deepEqual(Object.keys(res.results[1]), ['title', 'heading', 'url', 'source', 'content']);
    const [call] = a.calls;
    assert.equal(`${call.method} ${call.url}`, 'POST /docs/search');
    assert.deepEqual(call.body, { query: 'endpoint storage for logs', limit: 2 });
    assert.equal(call.headers.authorization, `Bearer ${KEY}`);
    assert.equal(call.headers['x-edgegap-org'], '42');
  } finally {
    a.close();
  }
  const limited = await agent(() => ({ status: 429, headers: { 'Retry-After': '30' }, body: {} }));
  try {
    const res = await searchDocs(limited.settings, {}, 'q', 5);
    assert.ok(!res.ok && res.code === 'RATE_LIMITED' && res.retryAfterSeconds === 30);
  } finally {
    limited.close();
  }
});

// ------------------------------------------------- the tools on a server ----

/** The MCP server as the Worker builds it in OAuth mode, with or without the support agent. */
async function server({ token, organization, user, support } = {}) {
  const config = {
    envToken: undefined, baseUrlV1: 'http://127.0.0.1:1', baseUrlV2: 'http://127.0.0.1:1/v2', readOnly: false, appAllowlist: [], maxDurationCeiling: 60,
    maxAgentDeployments: 5, stopOwnOnly: false, requestTimeoutMs: 5000, transport: 'hosted', credential: 'oauth',
  };
  const auth = new OAuthTokenSource(token);
  const mcp = new McpServer({ name: 'edgegap', version: 'test' }, { instructions: serverInstructions('oauth') });
  const reports = [];
  registerTools(mcp, new EdgegapClient(config, auth), config, auth, {
    hidden: oauthHiddenTool,
    securitySchemes,
    organization,
    skillsCheck: { enabled: false, rawBase: 'http://127.0.0.1:1' },
    onToolCall: (r) => reports.push(r),
    ...(support ? { support: { settings: support, org: organization, user } } : {}),
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '1' });
  await Promise.all([mcp.connect(a), client.connect(b)]);
  return { client, reports, close: () => client.close() };
}
const text = (result) => result.content.map((c) => c.text).join('\n');

test('without the service key neither tool is registered; with it both are, as no-account tools', async () => {
  const without = await server();
  try {
    const names = (await without.client.listTools()).tools.map((t) => t.name);
    assert.ok(!names.includes('edgegap_ask_support') && !names.includes('edgegap_search_docs'));
  } finally {
    await without.close();
  }
  const a = await agent(ANSWER);
  const withKey = await server({ support: a.settings });
  try {
    const { tools } = await withKey.client.listTools();
    for (const name of ['edgegap_ask_support', 'edgegap_search_docs']) {
      const tool = tools.find((t) => t.name === name);
      assert.ok(tool, name);
      assert.deepEqual(tool._meta?.securitySchemes, [{ type: 'noauth' }]);
      assert.equal(tool.annotations?.readOnlyHint, true);
      assert.equal(tool.annotations?.title, tool.title);
      assert.ok(tool.outputSchema);
      assert.deepEqual(toolNeed(name), { kind: 'none' });
    }
    assert.equal(neededScopes({ method: 'tools/call', params: { name: 'edgegap_ask_support', arguments: { question: 'q' } } }), undefined);
    // The organization is not something a caller can name.
    for (const tool of tools.filter((t) => t.name === 'edgegap_ask_support' || t.name === 'edgegap_search_docs')) {
      assert.deepEqual(Object.keys(tool.inputSchema.properties).filter((p) => /org|user|token|key/i.test(p)), []);
    }
  } finally {
    await withKey.close();
    a.close();
  }
});

test('edgegap_ask_support: signed in, the agent gets the token\'s organization and user and never the token', async () => {
  const a = await agent(ANSWER);
  const s = await server({ token: ACCESS_TOKEN, organization: '42', user: 'user-7', support: a.settings });
  try {
    const result = await s.client.callTool({ name: 'edgegap_ask_support', arguments: { question: 'Why does my deployment stay in Seeking?' } });
    assert.ok(!result.isError, text(result));
    assert.equal(result.structuredContent.kind, 'answer');
    assert.match(result.structuredContent.answer, /Seeking until a location is found/);
    assert.equal(result.structuredContent.sources[0].url, 'https://docs.edgegap.com/docs/deployment#statuses');
    const [call] = a.calls;
    assert.equal(call.headers.authorization, `Bearer ${KEY}`);
    assert.equal(call.headers['x-edgegap-org'], '42');
    assert.equal(call.headers['x-edgegap-user'], 'user-7');
    assert.ok(!JSON.stringify(call.headers).includes(ACCESS_TOKEN) && !call.raw.includes(ACCESS_TOKEN), 'the access token reached the support agent');
    assert.ok(!text(result).includes(KEY));
    assert.equal(s.reports.at(-1).tool, 'edgegap_ask_support');
    assert.ok(!JSON.stringify(s.reports).includes('Seeking') && !JSON.stringify(s.reports).includes(KEY), 'analytics carries the question or the key');
  } finally {
    await s.close();
    a.close();
  }
});

test('edgegap_ask_support: signed out sends no organization; clarify, limits and oversize questions read as next steps', async () => {
  const a = await agent(ANSWER);
  const s = await server({ support: a.settings });
  try {
    const result = await s.client.callTool({ name: 'edgegap_ask_support', arguments: { question: 'What is a fleet?' } });
    assert.ok(!result.isError, text(result));
    assert.ok(!('x-edgegap-org' in a.calls[0].headers) && !('x-edgegap-user' in a.calls[0].headers));
    const big = await s.client.callTool({ name: 'edgegap_ask_support', arguments: { question: 'é'.repeat(ASK_MAX_BYTES / 2 + 1) } });
    assert.ok(big.isError && /bytes/.test(text(big)));
    assert.equal(a.calls.length, 1, 'an oversize question was sent');
  } finally {
    await s.close();
    a.close();
  }
  const clarify = await agent(() => ({ body: { result: { parts: [{ kind: 'text', text: 'Which engine?' }], metadata: { kind: 'clarify' } } } }));
  const c = await server({ support: clarify.settings });
  try {
    const result = await c.client.callTool({ name: 'edgegap_ask_support', arguments: { question: 'It does not work' } });
    assert.ok(!result.isError);
    assert.equal(result.structuredContent.kind, 'clarify');
    assert.match(result.structuredContent.next_step, /call edgegap_ask_support again/);
  } finally {
    await c.close();
    clarify.close();
  }
  const limited = await agent(() => ({ status: 429, headers: { 'Retry-After': '600' }, body: {} }));
  const l = await server({ support: limited.settings });
  try {
    const result = await l.client.callTool({ name: 'edgegap_ask_support', arguments: { question: 'q' } });
    assert.ok(result.isError && /in 600 seconds/.test(text(result)));
    assert.equal(l.reports.at(-1).error_code ?? l.reports.at(-1).errorCode ?? l.reports.at(-1).code, 'RATE_LIMITED');
  } finally {
    await l.close();
    limited.close();
  }
});

test('edgegap_search_docs returns the passages, defaults to 5, and refuses an out-of-range limit before any call', async () => {
  const a = await agent((call) => ({ body: { results: call.body.query === 'nothing' ? [] : [{ title: 'Ports', heading: 'TLS', url: 'https://docs.edgegap.com/docs/ports#tls', source: 'docs', content: 'TLS upgrade…' }] } }));
  const s = await server({ token: ACCESS_TOKEN, organization: '42', support: a.settings });
  try {
    const result = await s.client.callTool({ name: 'edgegap_search_docs', arguments: { query: 'wss for webgl' } });
    assert.ok(!result.isError, text(result));
    assert.equal(result.structuredContent.total, 1);
    assert.equal(result.structuredContent.results[0].url, 'https://docs.edgegap.com/docs/ports#tls');
    assert.deepEqual(a.calls[0].body, { query: 'wss for webgl', limit: 5 });
    assert.ok(!JSON.stringify(a.calls[0].headers).includes(ACCESS_TOKEN));

    const empty = await s.client.callTool({ name: 'edgegap_search_docs', arguments: { query: 'nothing', limit: 3 } });
    assert.ok(!empty.isError && empty.structuredContent.total === 0 && /edgegap_ask_support/.test(empty.structuredContent.next_step));

    const sent = a.calls.length;
    const bad = await s.client.callTool({ name: 'edgegap_search_docs', arguments: { query: 'x', limit: 50 } });
    assert.ok(bad.isError);
    assert.equal(a.calls.length, sent);
  } finally {
    await s.close();
    a.close();
  }
});

// ------------------------------------------------------- server card ----

test('the Server Card matches the extension\'s schema and the registry entry', async () => {
  const card = serverCard('https://mcp.edgegap.com/mcp');
  assert.equal(card.$schema, 'https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json');
  assert.match(card.name, /^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/);
  assert.equal(card.version, VERSION);
  assert.ok(card.description.length >= 1 && card.description.length <= 100, `${card.description.length} characters`);
  assert.ok(card.title.length <= 100);
  assert.deepEqual(card.remotes, [{ type: 'streamable-http', url: 'https://mcp.edgegap.com/mcp' }]);
  // Connection details only: no tool listing, nothing secret.
  assert.deepEqual(Object.keys(card).sort(), ['$schema', 'description', 'icons', 'name', 'remotes', 'repository', 'title', 'version', 'websiteUrl']);

  const { readFileSync } = await import('node:fs');
  const registry = JSON.parse(readFileSync(new URL('../server.json', import.meta.url), 'utf8'));
  for (const field of ['name', 'title', 'version', 'websiteUrl', 'repository', 'icons']) assert.deepEqual(card[field], registry[field], field);
  assert.equal(registry.description, SERVER_DESCRIPTION);
  assert.deepEqual(card.remotes, registry.remotes);
});

test('discovery paths: the reserved /server-card, the two well-known card paths, and the AI Catalog', async () => {
  const mcp = 'https://mcp.edgegap.com/mcp';
  assert.equal(discoveryDocument('/mcp/server-card', mcp).contentType, SERVER_CARD_MEDIA_TYPE);
  for (const path of ['/.well-known/mcp.json', '/.well-known/mcp/server-card.json']) {
    const doc = discoveryDocument(path, mcp);
    assert.equal(doc.contentType, 'application/json');
    assert.deepEqual(doc.body, serverCard(mcp));
  }
  const catalog = discoveryDocument('/.well-known/ai-catalog.json', mcp);
  assert.equal(catalog.contentType, AI_CATALOG_MEDIA_TYPE);
  assert.deepEqual(catalog.body, aiCatalog(mcp));
  assert.deepEqual(catalog.body.entries, [{ identifier: 'urn:air:edgegap.com:mcp:mcp', type: SERVER_CARD_MEDIA_TYPE, url: 'https://mcp.edgegap.com/mcp/server-card' }]);
  for (const path of ['/mcp', '/mcp/', '/server-card', '/mcp/server-card/x', '/.well-known/agent-card.json', '/']) assert.equal(discoveryDocument(path, mcp), undefined, path);
  // Each hostname advertises itself.
  assert.equal(discoveryDocument('/mcp/server-card', 'https://mcp-staging.edgegap.dev/mcp').body.remotes[0].url, 'https://mcp-staging.edgegap.dev/mcp');
});

test('discovery responses: CORS, an hour of caching, ETag and 304, HEAD and the preflight', async () => {
  const doc = discoveryDocument('/mcp/server-card', 'https://mcp.edgegap.com/mcp');
  const res = await discoveryResponse('GET', null, doc);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), SERVER_CARD_MEDIA_TYPE);
  assert.equal(res.headers.get('access-control-allow-origin'), '*');
  assert.equal(res.headers.get('access-control-allow-methods'), 'GET');
  assert.equal(res.headers.get('access-control-allow-headers'), 'Content-Type, If-None-Match');
  assert.equal(res.headers.get('access-control-expose-headers'), 'ETag');
  assert.equal(res.headers.get('cache-control'), 'public, max-age=3600');
  const etag = res.headers.get('etag');
  assert.match(etag, /^"[0-9a-f]{32}"$/);
  assert.deepEqual(await res.json(), serverCard('https://mcp.edgegap.com/mcp'));

  const fresh = await discoveryResponse('GET', etag, doc);
  assert.equal(fresh.status, 304);
  assert.equal(fresh.headers.get('etag'), etag);
  assert.equal(await fresh.text(), '');
  assert.equal((await discoveryResponse('GET', `W/${etag}, "other"`, doc)).status, 304);
  assert.equal((await discoveryResponse('GET', '"stale"', doc)).status, 200);

  const head = await discoveryResponse('HEAD', null, doc);
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
  const preflight = await discoveryResponse('OPTIONS', null, doc);
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), '*');
  assert.equal((await discoveryResponse('POST', null, doc)).status, 405);
});
