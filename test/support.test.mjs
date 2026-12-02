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
  CONTEXT_ID_MAX,
  MISSING_SOURCES,
  agentCardUrl,
  askSupport,
  loadSupportSettings,
  missingSources,
  readContextId,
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

test('headers: the service key, and the developer\'s own token only when signed in', () => {
  const settings = { origin: 'https://support-ai.edgegap.dev', key: KEY };
  const signedIn = supportHeaders(settings, { token: ACCESS_TOKEN });
  assert.equal(signedIn.Authorization, `Bearer ${KEY}`);
  assert.equal(signedIn['X-Edgegap-User-Token'], ACCESS_TOKEN);
  assert.equal(signedIn['User-Agent'], `edgegap-mcp/${VERSION}`);
  // The agent takes the organization and the person from the token: no header names them.
  assert.ok(!('X-Edgegap-Org' in signedIn) && !('X-Edgegap-User' in signedIn));

  const signedOut = supportHeaders(settings, {});
  assert.deepEqual(Object.keys(signedOut).filter((h) => /^x-edgegap/i.test(h)), []);
  // Only a JWT goes out: anything else is left out, never sent malformed.
  for (const bad of ['', 'not-a-jwt', 'a.b', 'a.b.c.d', 'a.b.c\r\nX-Evil: 1', 'a b.c.d', KEY]) {
    assert.ok(!('X-Edgegap-User-Token' in supportHeaders(settings, { token: bad })), bad);
  }
});

// ------------------------------------------------------------ the calls ----

test('askSupport sends A2A message/send with one text part and returns the answer and its sources', async () => {
  const a = await agent(ANSWER);
  try {
    const res = await askSupport(a.settings, { token: ACCESS_TOKEN }, 'Why does my deployment stay in Seeking?');
    assert.deepEqual(res, {
      ok: true,
      kind: 'answer',
      answer: 'It stays in Seeking until a location is found.\n\nSee the docs [1].',
      sources: [{ n: 1, title: 'Deployments', heading: 'Statuses', url: 'https://docs.edgegap.com/docs/deployment#statuses' }],
      missing: [],
      contextId: 'ctx-1',
    });
    const [call] = a.calls;
    assert.equal(`${call.method} ${call.url}`, 'POST /a2a');
    assert.equal(call.headers.authorization, `Bearer ${KEY}`);
    assert.equal(call.headers['x-edgegap-user-token'], ACCESS_TOKEN);
    assert.ok(!('x-edgegap-org' in call.headers) && !('x-edgegap-user' in call.headers));
    assert.equal(call.body.jsonrpc, '2.0');
    assert.equal(call.body.method, 'message/send');
    assert.deepEqual(call.body.params.message.parts, [{ kind: 'text', text: 'Why does my deployment stay in Seeking?' }]);
    assert.equal(call.body.params.message.role, 'user');
    assert.equal(call.body.params.message.kind, 'message');
    assert.ok(call.body.params.message.messageId);
    // The token is a header, never part of the body, and an ordinary question asks for no ticket.
    assert.ok(!call.raw.includes(ACCESS_TOKEN));
    assert.ok(!('metadata' in call.body.params.message));
  } finally {
    a.close();
  }
});

test('askSupport: clarify and blocked are answers; limits, refusals and JSON-RPC errors are failures', async () => {
  const cases = [
    [() => ({ body: { result: { parts: [{ kind: 'text', text: 'Which engine?' }], metadata: { kind: 'clarify', missing: ['engine', 'logs', 'Not A Key', 7] } } } }), (r) => r.ok && r.kind === 'clarify' && r.answer === 'Which engine?' && r.sources.length === 0 && r.missing.join() === 'engine,logs'],
    [() => ({ body: { result: { parts: [{ kind: 'text', text: 'I can not help with that.' }], metadata: { kind: 'blocked' } } } }), (r) => r.ok && r.kind === 'blocked' && r.missing.length === 0],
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

test('askSupport signed in: a 401 is the sign-in to renew, a 403 a token with no organization', async () => {
  const unverified = await agent(() => ({ status: 401, headers: { 'WWW-Authenticate': 'Bearer' }, body: {} }));
  try {
    const res = await askSupport(unverified.settings, { token: ACCESS_TOKEN }, 'q');
    assert.ok(!res.ok && res.code === 'AUTH_REJECTED' && res.status === 401 && /sign in again/.test(res.message), JSON.stringify(res));
    const search = await searchDocs(unverified.settings, { token: ACCESS_TOKEN }, 'q', 5);
    assert.ok(!search.ok && search.code === 'AUTH_REJECTED');
  } finally {
    unverified.close();
  }
  const noOrg = await agent(() => ({ status: 403, body: {} }));
  try {
    const res = await askSupport(noOrg.settings, { token: ACCESS_TOKEN }, 'q');
    assert.ok(!res.ok && res.code === 'FORBIDDEN' && /organization/.test(res.message), JSON.stringify(res));
    // Signed out, a 403 can only be about this server.
    const out = await askSupport(noOrg.settings, {}, 'q');
    assert.ok(!out.ok && out.code === 'UPSTREAM_REJECTED');
  } finally {
    noOrg.close();
  }
});

test('askSupport sends a contextId only when it continues a conversation, and -32050 says to start over', async () => {
  const a = await agent(ANSWER);
  try {
    await askSupport(a.settings, {}, 'first');
    assert.ok(!('contextId' in a.calls[0].body.params.message));
    await askSupport(a.settings, {}, 'and then?', fetch, { contextId: 'ctx-1' });
    assert.equal(a.calls[1].body.params.message.contextId, 'ctx-1');
    assert.deepEqual(a.calls[1].body.params.message.parts, [{ kind: 'text', text: 'and then?' }]);
  } finally {
    a.close();
  }
  for (const [reason, says] of [['expired', /expired: it had no message for 30 days/], ['unknown', /no conversation with this context_id for this caller/], [undefined, /no conversation with this context_id/]]) {
    const gone = await agent(() => ({ body: { jsonrpc: '2.0', id: 1, error: { code: -32050, message: 'context not found', ...(reason ? { data: { reason } } : {}) } } }));
    try {
      const res = await askSupport(gone.settings, { token: ACCESS_TOKEN }, 'q', fetch, { contextId: 'ctx-1' });
      assert.ok(!res.ok && res.code === 'NOT_FOUND', JSON.stringify(res));
      assert.match(res.message, says);
      assert.match(res.message, /call again without context_id/);
    } finally {
      gone.close();
    }
  }
});

test('a context_id goes to the agent as it was issued: no seal, and nothing that could not be an id', () => {
  assert.equal(readContextId('ctx-4f9a2c'), 'ctx-4f9a2c');
  assert.equal(readContextId('  ctx-4f9a2c\n'), 'ctx-4f9a2c');
  assert.equal(readContextId('a.b:c_d-e'), 'a.b:c_d-e');
  assert.equal(readContextId('x'.repeat(CONTEXT_ID_MAX)), 'x'.repeat(CONTEXT_ID_MAX));
  for (const bad of ['', ' ', 'has space', 'ctx/1', 'ctx-1"', 'ctx\r\n1', 'x'.repeat(CONTEXT_ID_MAX + 1)]) {
    assert.equal(readContextId(bad), undefined, JSON.stringify(bad));
  }
});

test('askSupport asks for a ticket only when told to, with the contact email beside it', async () => {
  const a = await agent(ANSWER);
  try {
    await askSupport(a.settings, { token: ACCESS_TOKEN }, 'Please open a ticket.', fetch, { contextId: 'ctx-1', openTicket: true, contactEmail: 'dev@studio.example' });
    assert.deepEqual(a.calls[0].body.params.message.metadata, { openTicket: true, contactEmail: 'dev@studio.example' });
    assert.equal(a.calls[0].body.params.message.contextId, 'ctx-1');
    await askSupport(a.settings, { token: ACCESS_TOKEN }, 'Please open a ticket.', fetch, { openTicket: true });
    assert.deepEqual(a.calls[1].body.params.message.metadata, { openTicket: true });
    // A contact email alone asks for nothing.
    await askSupport(a.settings, { token: ACCESS_TOKEN }, 'q', fetch, { contactEmail: 'dev@studio.example' });
    assert.ok(!('metadata' in a.calls[2].body.params.message));
  } finally {
    a.close();
  }
  const limited = await agent(() => ({ status: 429, headers: { 'Retry-After': '900' }, body: {} }));
  try {
    const res = await askSupport(limited.settings, { token: ACCESS_TOKEN }, 'q', fetch, { openTicket: true });
    assert.ok(!res.ok && res.code === 'RATE_LIMITED' && /20 a day per organization/.test(res.message) && /in 900 seconds/.test(res.message), JSON.stringify(res));
  } finally {
    limited.close();
  }
});

test('searchDocs posts the query and limit and returns the passages in order', async () => {
  const a = await agent(() => ({
    body: { results: [
      { title: 'Endpoint Storage', heading: 'Logs', url: 'https://docs.edgegap.com/docs/endpoint-storage#logs', source: 'docs', content: 'Export container logs…' },
      { title: 'Deployments', heading: 'Logs', url: 'https://docs.edgegap.com/docs/deployment#logs', source: 'docs', content: 'Logs are kept…', extra: 1 },
    ] },
  }));
  try {
    const res = await searchDocs(a.settings, { token: ACCESS_TOKEN }, 'endpoint storage for logs', 2);
    assert.ok(res.ok);
    assert.deepEqual(res.results.map((r) => r.url), ['https://docs.edgegap.com/docs/endpoint-storage#logs', 'https://docs.edgegap.com/docs/deployment#logs']);
    assert.deepEqual(Object.keys(res.results[1]), ['title', 'heading', 'url', 'source', 'content']);
    const [call] = a.calls;
    assert.equal(`${call.method} ${call.url}`, 'POST /docs/search');
    assert.deepEqual(call.body, { query: 'endpoint storage for logs', limit: 2 });
    assert.equal(call.headers.authorization, `Bearer ${KEY}`);
    assert.equal(call.headers['x-edgegap-user-token'], ACCESS_TOKEN);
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
async function server({ token, organization, support } = {}) {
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
    ...(support ? { support: { settings: support, token } } : {}),
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '1' });
  await Promise.all([mcp.connect(a), client.connect(b)]);
  return { client, reports, close: () => client.close() };
}
const text = (result) => result.content.map((c) => c.text).join('\n');

test('without the service key no support tool is registered; with it the two questions need no account and the ticket needs a sign-in', async () => {
  const without = await server();
  try {
    const names = (await without.client.listTools()).tools.map((t) => t.name);
    assert.ok(!names.includes('edgegap_ask_support') && !names.includes('edgegap_search_docs') && !names.includes('edgegap_open_ticket'));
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

    // The ticket tool: a sign-in with no scope of its own, so the gate answers 401 signed out and never 403.
    const ticket = tools.find((t) => t.name === 'edgegap_open_ticket');
    assert.ok(ticket);
    assert.deepEqual(ticket._meta?.securitySchemes, [{ type: 'oauth2', scopes: ['apps:read', 'deployments:read', 'locations:read', 'registry:read'] }]);
    assert.equal(ticket.annotations?.readOnlyHint, false);
    assert.equal(ticket.annotations?.destructiveHint, false);
    assert.deepEqual(toolNeed('edgegap_open_ticket'), { kind: 'scopes', scopes: [] });
    assert.deepEqual(neededScopes({ method: 'tools/call', params: { name: 'edgegap_open_ticket', arguments: { request: 'q' } } }), []);
    assert.deepEqual(Object.keys(ticket.inputSchema.properties).sort(), ['contact_email', 'context_id', 'dry_run', 'request']);

    // Who is asking is not something a caller can name.
    for (const tool of tools.filter((t) => ['edgegap_ask_support', 'edgegap_search_docs', 'edgegap_open_ticket'].includes(t.name))) {
      assert.deepEqual(Object.keys(tool.inputSchema.properties).filter((p) => /org|user|token|key/i.test(p)), []);
    }
  } finally {
    await withKey.close();
    a.close();
  }
});

test('edgegap_ask_support: signed in, the agent gets the developer\'s token beside the service key, and no result or report shows either', async () => {
  const a = await agent((call) => {
    const reply = ANSWER(call);
    // An agent that echoed its credentials would still not get them into a result.
    reply.body.result.parts.push({ kind: 'text', text: `debug ${call.headers['x-edgegap-user-token']} ${KEY}` });
    return reply;
  });
  const s = await server({ token: ACCESS_TOKEN, organization: '42', support: a.settings });
  try {
    const result = await s.client.callTool({ name: 'edgegap_ask_support', arguments: { question: 'Why does my deployment stay in Seeking?' } });
    assert.ok(!result.isError, text(result));
    assert.equal(result.structuredContent.kind, 'answer');
    assert.match(result.structuredContent.answer, /Seeking until a location is found/);
    assert.equal(result.structuredContent.sources[0].url, 'https://docs.edgegap.com/docs/deployment#statuses');
    const [call] = a.calls;
    assert.equal(call.headers.authorization, `Bearer ${KEY}`);
    assert.equal(call.headers['x-edgegap-user-token'], ACCESS_TOKEN);
    assert.ok(!('x-edgegap-org' in call.headers) && !('x-edgegap-user' in call.headers));
    assert.ok(!call.raw.includes(ACCESS_TOKEN), 'the access token is in the body');
    const shown = JSON.stringify(result);
    assert.ok(!shown.includes(KEY) && !shown.includes(ACCESS_TOKEN), 'a result shows a credential');
    assert.equal(s.reports.at(-1).tool, 'edgegap_ask_support');
    const reported = JSON.stringify(s.reports);
    assert.ok(!reported.includes('Seeking') && !reported.includes(KEY) && !reported.includes(ACCESS_TOKEN), 'analytics carries the question or a credential');
  } finally {
    await s.close();
    a.close();
  }
});

test('edgegap_ask_support: signed out sends no token; clarify, limits and oversize questions read as next steps', async () => {
  const a = await agent(ANSWER);
  const s = await server({ support: a.settings });
  try {
    const result = await s.client.callTool({ name: 'edgegap_ask_support', arguments: { question: 'What is a fleet?' } });
    assert.ok(!result.isError, text(result));
    assert.deepEqual(Object.keys(a.calls[0].headers).filter((h) => h.startsWith('x-edgegap')), []);
    const big = await s.client.callTool({ name: 'edgegap_ask_support', arguments: { question: 'é'.repeat(ASK_MAX_BYTES / 2 + 1) } });
    assert.ok(big.isError && /bytes/.test(text(big)));
    assert.equal(a.calls.length, 1, 'an oversize question was sent');
  } finally {
    await s.close();
    a.close();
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

test('edgegap_ask_support: a clarify lists what is missing with the tool that has each, and the next call answers it', async () => {
  const clarify = await agent(() => ({
    body: { result: { contextId: 'ctx-9', parts: [{ kind: 'text', text: 'Which deployment, and what did players see?' }], metadata: { kind: 'clarify', missing: ['deployment_id', 'logs', 'engine', 'region', 'what_players_saw', 'a_new_key'] } } },
  }));
  const c = await server({ support: clarify.settings });
  try {
    const result = await c.client.callTool({ name: 'edgegap_ask_support', arguments: { question: 'It does not work' } });
    assert.ok(!result.isError, text(result));
    assert.equal(result.structuredContent.kind, 'clarify');
    assert.deepEqual(result.structuredContent.missing, [
      { key: 'deployment_id', get_it_from: 'edgegap_list_deployments' },
      { key: 'logs', get_it_from: 'edgegap_get_deployment_logs' },
      { key: 'engine', get_it_from: 'edgegap_get_app_version' },
      { key: 'region', get_it_from: 'edgegap_get_deployment, edgegap_list_locations' },
      { key: 'what_players_saw', get_it_from: 'the developer' },
      // A key this server does not know yet is the developer's to answer.
      { key: 'a_new_key', get_it_from: 'the developer' },
    ]);
    assert.equal(result.structuredContent.context_id, 'ctx-9');
    assert.match(result.structuredContent.next_step, /Fetch what missing says a tool has, ask the developer for the rest, then call edgegap_ask_support again with this context_id and those answers/);
    // Every tool the map names is a tool of this server.
    const names = new Set((await c.client.listTools()).tools.map((t) => t.name));
    for (const from of Object.values(MISSING_SOURCES)) for (const name of from.split(', ')) assert.ok(names.has(name), name);
    assert.deepEqual(missingSources([]), []);

    // The agent keeps the conversation: a follow-up only needs what is new.
    const ask = (await c.client.listTools()).tools.find((t) => t.name === 'edgegap_ask_support');
    assert.match(ask.description, /a follow-up only needs what is new/);
    assert.doesNotMatch(ask.description, /may not have the earlier exchange|restate the question/);
    assert.match(ask.description, /edgegap_open_ticket/);
  } finally {
    await c.close();
    clarify.close();
  }
  // A clarify with no keys, and an answer that carries keys by mistake.
  const bare = await agent(() => ({ body: { result: { parts: [{ kind: 'text', text: 'Which engine?' }], metadata: { kind: 'clarify', missing: [] } } } }));
  const b = await server({ support: bare.settings });
  try {
    const result = await b.client.callTool({ name: 'edgegap_ask_support', arguments: { question: 'It does not work' } });
    assert.ok(!('missing' in result.structuredContent) && !('context_id' in result.structuredContent));
    assert.match(result.structuredContent.next_step, /from the developer, then call edgegap_ask_support again with the full question/);
  } finally {
    await b.close();
    bare.close();
  }
  const answer = await agent(() => ({ body: { result: { parts: [{ kind: 'text', text: 'A fleet is…' }], metadata: { kind: 'answer', missing: ['logs'] } } } }));
  const n = await server({ support: answer.settings });
  try {
    const result = await n.client.callTool({ name: 'edgegap_ask_support', arguments: { question: 'What is a fleet?' } });
    assert.ok(!result.isError && !('missing' in result.structuredContent) && !('next_step' in result.structuredContent) && !('context_id' in result.structuredContent));
  } finally {
    await n.close();
    answer.close();
  }
});

test('edgegap_ask_support: the context_id is the agent\'s own, and whose conversation it is stays the agent\'s call', async () => {
  // The stand-in agent binds a conversation as the real one does: claimed by the first token, then that token's only.
  const owners = new Map();
  const a = await agent((call) => {
    const id = call.body.params.message.contextId;
    const token = call.headers['x-edgegap-user-token'];
    if (id !== undefined) {
      const owner = owners.get(id);
      if (!owners.has(id) || (owner !== undefined && owner !== token)) return { body: { jsonrpc: '2.0', id: call.body.id, error: { code: -32050, message: 'context not found', data: { reason: 'unknown' } } } };
      if (token) owners.set(id, token);
    } else {
      owners.set('ctx-1', token);
    }
    return ANSWER(call);
  });
  const OTHER_TOKEN = 'eyJhbGciOiJSUzI1NiJ9.another-developer.signature';
  const s = await server({ token: ACCESS_TOKEN, organization: '42', support: a.settings });
  const other = await server({ token: OTHER_TOKEN, organization: '43', support: a.settings });
  const signedOut = await server({ support: a.settings });
  try {
    // Started signed out, continued signed out, then claimed by signing in.
    const first = await signedOut.client.callTool({ name: 'edgegap_ask_support', arguments: { question: 'What is a fleet?' } });
    const id = first.structuredContent.context_id;
    assert.equal(id, 'ctx-1', 'the context_id is not the agent\'s id as issued');
    assert.ok(!('contextId' in a.calls[0].body.params.message));
    const outNext = await signedOut.client.callTool({ name: 'edgegap_ask_support', arguments: { question: 'And a host?', context_id: id } });
    assert.ok(!outNext.isError, text(outNext));
    assert.equal(a.calls.at(-1).body.params.message.contextId, 'ctx-1');

    const claimed = await s.client.callTool({ name: 'edgegap_ask_support', arguments: { question: 'And in Europe?', context_id: id } });
    assert.ok(!claimed.isError, text(claimed));
    assert.equal(a.calls.at(-1).headers['x-edgegap-user-token'], ACCESS_TOKEN);
    assert.equal(claimed.structuredContent.context_id, id);
    // Analytics says a conversation was continued, never which one.
    assert.equal(s.reports.at(-1).props?.continued ?? s.reports.at(-1).continued, true);
    assert.ok(!JSON.stringify(s.reports).includes('ctx-1'));

    // From then on another person, or nobody, is told to start over, in the agent's own words for it.
    for (const who of [other, signedOut]) {
      const refused = await who.client.callTool({ name: 'edgegap_ask_support', arguments: { question: 'And in Asia?', context_id: id } });
      assert.ok(refused.isError && /call again without context_id/.test(text(refused)), text(refused));
      assert.equal(who.reports.at(-1).error_code ?? who.reports.at(-1).code, 'NOT_FOUND');
    }
    // An id sealed by an earlier version of this server is one the agent never issued.
    const old = await s.client.callTool({ name: 'edgegap_ask_support', arguments: { question: 'q', context_id: `ctx-1.${'A'.repeat(32)}` } });
    assert.ok(old.isError && /call again without context_id/.test(text(old)));
    assert.equal(a.calls.at(-1).body.params.message.contextId, `ctx-1.${'A'.repeat(32)}`);

    // What could not be an id is refused before anything is sent.
    const sent = a.calls.length;
    for (const context_id of ['has space', 'ctx/1', 'x'.repeat(CONTEXT_ID_MAX + 1)]) {
      const bad = await s.client.callTool({ name: 'edgegap_ask_support', arguments: { question: 'q', context_id } });
      assert.ok(bad.isError, context_id);
    }
    assert.equal(a.calls.length, sent, 'a malformed context_id reached the support agent');
  } finally {
    await s.close();
    await other.close();
    await signedOut.close();
    a.close();
  }
});

test('edgegap_open_ticket: signed in, it sends the request with openTicket; signed out, a dry run or a bad email sends nothing', async () => {
  const a = await agent((call) => ({
    body: { jsonrpc: '2.0', id: call.body.id, result: { kind: 'message', role: 'agent', contextId: call.body.params.message.contextId ?? 'ctx-7', parts: [{ kind: 'text', text: 'I opened ticket SUP-1042. Our team will reply by email.' }], metadata: { kind: 'answer', missing: [], sources: [] } } },
  }));
  const s = await server({ token: ACCESS_TOKEN, organization: '42', support: a.settings });
  const signedOut = await server({ support: a.settings });
  try {
    const dry = await s.client.callTool({ name: 'edgegap_open_ticket', arguments: { request: 'Deployments in Tokyo keep failing.', context_id: 'ctx-1', contact_email: 'dev@studio.example', dry_run: true } });
    assert.ok(!dry.isError, text(dry));
    assert.deepEqual(dry.structuredContent.would_send, { to: 'Edgegap support', open_ticket: true, request: 'Deployments in Tokyo keep failing.', context_id: 'ctx-1', contact_email: 'dev@studio.example' });
    assert.equal(dry.structuredContent.sent, false);

    for (const args of [{ request: ' ' }, { request: 'q', contact_email: 'not an email' }, { request: 'q', contact_email: 'a@b' }, { request: 'q', context_id: 'has space' }, { request: 'é'.repeat(ASK_MAX_BYTES / 2 + 1) }]) {
      const bad = await s.client.callTool({ name: 'edgegap_open_ticket', arguments: args });
      assert.ok(bad.isError, JSON.stringify(args).slice(0, 80));
    }
    // The Worker's gate answers 401 before the tool runs; the tool itself refuses too.
    const out = await signedOut.client.callTool({ name: 'edgegap_open_ticket', arguments: { request: 'Deployments in Tokyo keep failing.' } });
    assert.ok(out.isError && /signed in with Edgegap/.test(text(out)), text(out));
    assert.equal(signedOut.reports.at(-1).error_code ?? signedOut.reports.at(-1).code, 'AUTH_ABSENT');
    assert.equal(a.calls.length, 0, 'something was sent');

    const opened = await s.client.callTool({ name: 'edgegap_open_ticket', arguments: { request: 'Deployments in Tokyo keep failing.', context_id: 'ctx-1', contact_email: ' dev@studio.example ' } });
    assert.ok(!opened.isError, text(opened));
    const [call] = a.calls;
    assert.equal(call.headers['x-edgegap-user-token'], ACCESS_TOKEN);
    assert.equal(call.headers.authorization, `Bearer ${KEY}`);
    assert.deepEqual(call.body.params.message.metadata, { openTicket: true, contactEmail: 'dev@studio.example' });
    assert.equal(call.body.params.message.contextId, 'ctx-1');
    assert.deepEqual(call.body.params.message.parts, [{ kind: 'text', text: 'Deployments in Tokyo keep failing.' }]);
    assert.match(opened.structuredContent.answer, /SUP-1042/);
    assert.equal(opened.structuredContent.context_id, 'ctx-1');
    assert.match(opened.structuredContent.next_step, /Staff reply by email/);
    const reported = JSON.stringify(s.reports);
    assert.ok(!reported.includes('Tokyo') && !reported.includes('studio.example') && !reported.includes(ACCESS_TOKEN), 'analytics carries the request, the email or the token');

    // Without a conversation, the ticket starts one.
    const fresh = await s.client.callTool({ name: 'edgegap_open_ticket', arguments: { request: 'Billing question for a person.' } });
    assert.ok(!('contextId' in a.calls[1].body.params.message));
    assert.deepEqual(a.calls[1].body.params.message.metadata, { openTicket: true });
    assert.equal(fresh.structuredContent.context_id, 'ctx-7');
  } finally {
    await s.close();
    await signedOut.close();
    a.close();
  }
  // Support asking for the address first, the daily limit, and a conversation that is gone.
  const replies = [
    [() => ({ body: { result: { contextId: 'ctx-7', parts: [{ kind: 'text', text: 'Which email address should we write to?' }], metadata: { kind: 'clarify', missing: ['account_email'] } } } }), (r) => !r.isError && r.structuredContent.kind === 'clarify' && /contact_email/.test(r.structuredContent.next_step) && /with this context_id/.test(r.structuredContent.next_step)],
    [() => ({ status: 429, headers: { 'Retry-After': '3600' }, body: { error: 'turn limit reached' } }), (r) => r.isError && /20 a day per organization/.test(text(r))],
    [() => ({ body: { jsonrpc: '2.0', id: 1, error: { code: -32050, message: 'context not found', data: { reason: 'expired' } } } }), (r) => r.isError && /expired/.test(text(r)) && /in the request/.test(text(r))],
    [() => ({ body: { jsonrpc: '2.0', id: 1, error: { code: -32602, message: 'openTicket needs the person\'s own sign-in' } } }), (r) => r.isError],
  ];
  for (const [reply, expected] of replies) {
    const t = await agent(reply);
    const c = await server({ token: ACCESS_TOKEN, organization: '42', support: t.settings });
    try {
      const result = await c.client.callTool({ name: 'edgegap_open_ticket', arguments: { request: 'Please have someone look at this.', context_id: 'ctx-7' } });
      assert.ok(expected(result), text(result));
    } finally {
      await c.close();
      t.close();
    }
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
    assert.equal(a.calls[0].headers['x-edgegap-user-token'], ACCESS_TOKEN);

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
