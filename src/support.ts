/**
 * Edgegap's support agent, reached from the hosted Worker: docs search
 * (POST /docs/search) and a question to the agent itself (POST /a2a, the A2A
 * protocol's message/send).
 *
 * Hosted only. The support agent admits this server by a service key it
 * holds (SUPPORT_AGENT_KEY, a Worker secret), and learns who is asking from
 * the developer's own access token:
 *
 *   - Signed in, the access token the developer called this server with goes
 *     along in X-Edgegap-User-Token, as received and already verified here.
 *     The agent checks it against auth.edgegap.com itself and takes the
 *     organization and the person from it; it calls nothing with it. Nothing
 *     else names the caller: no header, and no tool argument.
 *   - Signed out, no token is sent and the agent answers from product
 *     knowledge alone.
 *
 * A conversation is the agent's to keep: it issues the contextId, binds it to
 * the organization and person that continue it, and refuses anyone else's.
 *
 * The local server and the Docker image have no service key, so they do not
 * register these tools.
 */

import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ConfigError } from './config.js';
import { VERSION } from './version.js';
import type { CallMeta, ErrorCode } from './callreport.js';

/** A turn takes up to a minute; the agent's own brief says to allow 300 s. */
export const ASK_TIMEOUT_MS = 300_000;
export const SEARCH_TIMEOUT_MS = 25_000;
/** The agent's limit on a message's text (A2A_MAX_TEXT), in UTF-8 bytes. */
export const ASK_MAX_BYTES = 32 * 1024;
export const SEARCH_MAX_QUERY = 1000;
export const SEARCH_MAX_LIMIT = 10;
/** The longest context_id a caller may pass. */
export const CONTEXT_ID_MAX = 256;
export const TICKET_EMAIL_MAX = 254;

export const AGENT_CARD_PATH = '/.well-known/agent-card.json';

/** The wrangler vars. SUPPORT_AGENT_KEY is a secret (`wrangler secret put`). */
export interface SupportEnv {
  /** The support agent's public origin, e.g. https://support-ai.edgegap.dev. */
  SUPPORT_AGENT_URL?: string;
  /** The shared service key the agent admits this server with (its A2A_SERVICE_KEY). */
  SUPPORT_AGENT_KEY?: string;
}

/** Where the support agent is, read from SUPPORT_AGENT_URL. Undefined when unset. */
export function supportOrigin(env: SupportEnv): string | undefined {
  const raw = env.SUPPORT_AGENT_URL?.trim();
  if (!raw) return undefined;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ConfigError('SUPPORT_AGENT_URL is not a URL.');
  }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  // The service key goes there: https only, except a local stand-in in tests.
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw new ConfigError('SUPPORT_AGENT_URL must be an https URL.');
  }
  if (url.username || url.password || url.search || url.hash || (url.pathname !== '/' && url.pathname !== '')) {
    throw new ConfigError('SUPPORT_AGENT_URL must be an origin, with no path, query or credentials.');
  }
  return url.origin;
}

export interface SupportSettings {
  origin: string;
  key: string;
}

/** The settings the two tools need, or undefined when the URL or the key is unset: the tools are then not registered. */
export function loadSupportSettings(env: SupportEnv): SupportSettings | undefined {
  const origin = supportOrigin(env);
  const key = env.SUPPORT_AGENT_KEY?.trim();
  return origin && key ? { origin, key } : undefined;
}

/** Where /.well-known/agent-card.json on this server redirects to. */
export function agentCardUrl(origin: string): string {
  return `${origin}${AGENT_CARD_PATH}`;
}

/** Who the call is made for: the access token this server verified, never a tool argument. Absent when signed out. */
export interface SupportCaller {
  token?: string;
}

/** What registerTools needs to register the two tools. */
export interface SupportOptions extends SupportCaller {
  settings: SupportSettings;
  /** Tests only. */
  fetch?: typeof fetch;
}

// A verified token is a JWT: three base64url parts. Anything else is not sent.
const TOKEN_HEADER = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

/** The token to forward, or undefined when signed out. */
const tokenOf = (caller: SupportCaller): string | undefined =>
  caller.token && TOKEN_HEADER.test(caller.token) ? caller.token : undefined;

/** The headers of a call to the agent: the service key, then the developer's own token when signed in. */
export function supportHeaders(settings: SupportSettings, caller: SupportCaller): Record<string, string> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${settings.key}`,
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'User-Agent': `edgegap-mcp/${VERSION}`,
  };
  const token = tokenOf(caller);
  if (token) headers['X-Edgegap-User-Token'] = token;
  return headers;
}

export interface SupportSource {
  n?: number;
  title?: string;
  heading?: string;
  url?: string;
}

export interface DocsPassage {
  title?: string;
  heading?: string;
  url?: string;
  source?: string;
  content?: string;
}

// ------------------------------------------------------------ context ids ----
//
// A follow-up names the conversation it continues with the A2A contextId. The
// agent issues the id and binds the conversation to the organization and
// person of the token that continues it; an id from anyone else is "not
// found" there. This server keeps no state and adds nothing to the id: it
// only refuses one that could not be an id before sending it.

const CONTEXT_ID = /^[A-Za-z0-9_.:-]{1,256}$/;

/** The context_id as the agent takes it, or undefined when it cannot be one. */
export function readContextId(value: string): string | undefined {
  const id = value.trim();
  return CONTEXT_ID.test(id) ? id : undefined;
}

export type SupportFailure = {
  ok: false;
  code: ErrorCode;
  message: string;
  status?: number;
  retryAfterSeconds?: number;
};

export type AskResult =
  | { ok: true; kind: string; answer: string; sources: SupportSource[]; missing: string[]; contextId?: string }
  | SupportFailure;

export type SearchResult = { ok: true; results: DocsPassage[] } | SupportFailure;

function retryAfter(res: Response): number | undefined {
  const n = Number.parseInt(res.headers.get('Retry-After') ?? '', 10);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

const wait = (seconds: number | undefined) => (seconds === undefined ? 'later' : `in ${seconds} seconds`);

/** The failure for an HTTP status the agent answers before any JSON-RPC result. */
function httpFailure(res: Response, what: 'ask' | 'ticket' | 'search', signedIn: boolean): SupportFailure {
  const retryAfterSeconds = retryAfter(res);
  const base = { ok: false as const, status: res.status, ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }) };
  if (res.status === 429) {
    return {
      ...base,
      code: 'RATE_LIMITED',
      message:
        what === 'ticket'
          ? `Edgegap support is not taking another ticket request right now: it takes 20 a day per organization, and 60 messages an hour per person. Try again ${wait(retryAfterSeconds)}.`
          : what === 'ask'
          ? `Edgegap support has answered as many questions for this connection as it takes per hour. Try again ${wait(retryAfterSeconds)}; edgegap_search_docs still works.`
          : `Too many docs searches from this connection this hour. Try again ${wait(retryAfterSeconds)}.`,
    };
  }
  if (res.status === 503) {
    return {
      ...base,
      code: 'UPSTREAM_ERROR',
      message:
        what !== 'search'
          ? `Edgegap support is not taking questions right now. Try again ${wait(retryAfterSeconds)}; edgegap_search_docs and the skills (edgegap_get_skill) still work.`
          : `The docs index is unavailable right now. Try again ${wait(retryAfterSeconds)}; the skills (edgegap_get_skill) still work, and the docs are at https://docs.edgegap.com.`,
    };
  }
  if (res.status === 401 && signedIn) {
    return {
      ...base,
      code: 'AUTH_REJECTED',
      message:
        'Edgegap support could not verify this sign-in. Reconnect the Edgegap server in the MCP client to sign in again, then retry. If it fails again after that, the problem is on Edgegap\'s side: use https://docs.edgegap.com meanwhile.',
    };
  }
  if (res.status === 403 && signedIn) {
    return {
      ...base,
      code: 'FORBIDDEN',
      message:
        'This sign-in is not tied to an Edgegap organization, so Edgegap support cannot take it. Sign in with an account that belongs to an organization, then retry.',
    };
  }
  if (res.status === 401 || res.status === 403) {
    return {
      ...base,
      code: 'UPSTREAM_REJECTED',
      message: 'Edgegap support did not accept this server. This is a problem on Edgegap\'s side, not with the developer\'s account: do not retry, and use https://docs.edgegap.com meanwhile.',
    };
  }
  if (res.status === 400) {
    return { ...base, code: 'VALIDATION_FAILED', message: 'Edgegap support refused the request as malformed.' };
  }
  return { ...base, code: 'UPSTREAM_ERROR', message: `Edgegap support answered HTTP ${res.status}. Try again shortly.` };
}

function networkFailure(err: unknown, timeoutMs: number): SupportFailure {
  const name = (err as { name?: string } | null)?.name;
  if (name === 'TimeoutError' || name === 'AbortError') {
    return { ok: false, code: 'TIMEOUT', message: `Edgegap support did not answer within ${Math.round(timeoutMs / 1000)} seconds. Try again, or with a shorter question.` };
  }
  return { ok: false, code: 'NETWORK', message: 'Edgegap support could not be reached. Try again shortly.' };
}

const text = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v : undefined);

export const CONTEXT_NOT_FOUND = -32050;

/** What the JSON-RPC error codes of POST /a2a mean to the agent calling the tool. */
function rpcFailure(error: { code?: unknown; data?: unknown }, ticket: boolean): SupportFailure {
  const code = error.code;
  if (code === CONTEXT_NOT_FOUND) {
    const reason = (error.data as { reason?: unknown } | null | undefined)?.reason;
    const why =
      reason === 'expired'
        ? 'This conversation expired: it had no message for 30 days.'
        : 'Edgegap support has no conversation with this context_id for this caller: it was not issued by Edgegap support, it belongs to another person or organization, it was continued signed in and this call is signed out, or it dates from before 2026-12-02.';
    return {
      ok: false,
      code: 'NOT_FOUND',
      message: `${why} Start over: call again without context_id and put what matters from the earlier exchange in the ${ticket ? 'request' : 'question'}.`,
    };
  }
  if (code === -32602 || code === -32600 || code === -32700 || code === -32005) {
    return { ok: false, code: 'VALIDATION_FAILED', message: `Edgegap support refused the ${ticket ? 'request' : 'question'} as malformed. Send plain text.` };
  }
  return { ok: false, code: 'UPSTREAM_ERROR', message: `Edgegap support could not answer this ${ticket ? 'request' : 'question'}. Try again, or rephrase it.` };
}

/** What a call to the agent asks for beyond an answer. */
export interface AskOptions {
  /** The agent's id of the conversation to continue; without it the agent starts a new one. */
  contextId?: string;
  /** Sent only by the ticket tool: asks the agent to open or update a ticket on the conversation's case. */
  openTicket?: boolean;
  /** Where ticket updates go when the token carries no email. */
  contactEmail?: string;
}

/**
 * One question to the support agent: A2A message/send, answered in one call.
 */
export async function askSupport(
  settings: SupportSettings,
  caller: SupportCaller,
  question: string,
  fetchImpl: typeof fetch = fetch,
  options: AskOptions = {}
): Promise<AskResult> {
  const { contextId } = options;
  const ticket = options.openTicket === true;
  const metadata = ticket ? { openTicket: true, ...(options.contactEmail ? { contactEmail: options.contactEmail } : {}) } : undefined;
  const signedIn = tokenOf(caller) !== undefined;
  const id = crypto.randomUUID();
  let res: Response;
  try {
    res = await fetchImpl(`${settings.origin}/a2a`, {
      method: 'POST',
      headers: supportHeaders(settings, caller),
      body: JSON.stringify({
        jsonrpc: '2.0',
        id,
        method: 'message/send',
        params: {
          message: {
            kind: 'message',
            role: 'user',
            messageId: id,
            ...(contextId ? { contextId } : {}),
            parts: [{ kind: 'text', text: question }],
            ...(metadata ? { metadata } : {}),
          },
        },
      }),
      // Never follow a redirect with the service key. (Workers has no redirect: 'error'.)
      redirect: 'manual',
      signal: AbortSignal.timeout(ASK_TIMEOUT_MS),
    });
  } catch (err) {
    return networkFailure(err, ASK_TIMEOUT_MS);
  }
  if (!res.ok) return httpFailure(res, ticket ? 'ticket' : 'ask', signedIn);

  let body: { result?: unknown; error?: { code?: unknown; data?: unknown } } | undefined;
  try {
    body = (await res.json()) as typeof body;
  } catch {
    body = undefined;
  }
  if (body?.error) return rpcFailure(body.error, ticket);
  const result = body?.result as
    | { parts?: unknown; contextId?: unknown; metadata?: { kind?: unknown; sources?: unknown; missing?: unknown } }
    | undefined;
  const parts = Array.isArray(result?.parts) ? result.parts : [];
  const answer = parts
    .map((p) => (p && typeof p === 'object' && (p as { kind?: unknown }).kind === 'text' ? text((p as { text?: unknown }).text) : undefined))
    .filter((t): t is string => t !== undefined)
    .join('\n\n');
  if (!answer) return { ok: false, code: 'UPSTREAM_ERROR', message: 'Edgegap support returned no answer. Try again, or rephrase the question.' };

  const sources = (Array.isArray(result?.metadata?.sources) ? result.metadata.sources : [])
    .filter((s): s is Record<string, unknown> => !!s && typeof s === 'object')
    .map((s) => ({
      ...(typeof s.n === 'number' ? { n: s.n } : {}),
      ...(text(s.title) ? { title: text(s.title) } : {}),
      ...(text(s.heading) ? { heading: text(s.heading) } : {}),
      ...(text(s.url) ? { url: text(s.url) } : {}),
    }));
  return {
    ok: true,
    kind: text(result?.metadata?.kind) ?? 'answer',
    answer,
    sources,
    missing: (Array.isArray(result?.metadata?.missing) ? result.metadata.missing : [])
      .filter((k): k is string => typeof k === 'string' && /^[a-z0-9_]{1,64}$/.test(k))
      .slice(0, 32),
    ...(text(result?.contextId) ? { contextId: text(result?.contextId) } : {}),
  };
}

/** The docs index's passages for a query. No model call on the agent's side. */
export async function searchDocs(
  settings: SupportSettings,
  caller: SupportCaller,
  query: string,
  limit: number,
  fetchImpl: typeof fetch = fetch
): Promise<SearchResult> {
  let res: Response;
  try {
    res = await fetchImpl(`${settings.origin}/docs/search`, {
      method: 'POST',
      headers: supportHeaders(settings, caller),
      body: JSON.stringify({ query, limit }),
      // Never follow a redirect with the service key. (Workers has no redirect: 'error'.)
      redirect: 'manual',
      signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
    });
  } catch (err) {
    return networkFailure(err, SEARCH_TIMEOUT_MS);
  }
  if (!res.ok) return httpFailure(res, 'search', tokenOf(caller) !== undefined);
  let body: { results?: unknown } | undefined;
  try {
    body = (await res.json()) as typeof body;
  } catch {
    body = undefined;
  }
  if (!Array.isArray(body?.results)) return { ok: false, code: 'UPSTREAM_ERROR', message: 'The docs search returned nothing readable. Try again shortly.' };
  const results = body.results
    .filter((r): r is Record<string, unknown> => !!r && typeof r === 'object')
    .map((r) => ({
      ...(text(r.title) ? { title: text(r.title) } : {}),
      ...(text(r.heading) ? { heading: text(r.heading) } : {}),
      ...(text(r.url) ? { url: text(r.url) } : {}),
      ...(text(r.source) ? { source: text(r.source) } : {}),
      ...(text(r.content) ? { content: text(r.content) } : {}),
    }));
  return { ok: true, results };
}

// ------------------------------------------------------------------ tools ----

type Result = {
  content: Array<{ type: 'text'; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
  meta?: CallMeta;
};

const str = z.string().optional();

/** Loose, like src/outputs.ts: the fields agents use, not a gate on the agent's answers. */
export const SUPPORT_OUTPUT = {
  ask: z.looseObject({
    kind: str,
    answer: str,
    sources: z.array(z.looseObject({ n: z.number().optional(), title: str, heading: str, url: str })).optional(),
    missing: z.array(z.looseObject({ key: str, get_it_from: str })).optional(),
    context_id: str,
    next_step: str,
  }),
  ticket: z.looseObject({
    kind: str,
    answer: str,
    context_id: str,
    dry_run: z.boolean().optional(),
    sent: z.boolean().optional(),
    next_step: str,
  }),
  search: z.looseObject({
    query: str,
    total: z.number().optional(),
    results: z.array(z.looseObject({ title: str, heading: str, url: str, source: str, content: str })).optional(),
    next_step: str,
  }),
};

/** Where each key of a clarify's `missing` usually comes from: a tool of this server, or the developer. */
export const MISSING_SOURCES: Record<string, string> = {
  deployment_id: 'edgegap_list_deployments',
  deployment_status: 'edgegap_get_deployment',
  logs: 'edgegap_get_deployment_logs',
  app_version: 'edgegap_get_app_version',
  engine: 'edgegap_get_app_version',
  engine_version: 'edgegap_get_app_version',
  region: 'edgegap_get_deployment, edgegap_list_locations',
};
const FROM_DEVELOPER = 'the developer';

export function missingSources(keys: string[]): Array<{ key: string; get_it_from: string }> {
  return keys.map((key) => ({ key, get_it_from: Object.hasOwn(MISSING_SOURCES, key) ? MISSING_SOURCES[key] : FROM_DEVELOPER }));
}

/** Neither the service key nor the developer's token is ever in an answer; this keeps it so if the agent ever echoes one. */
function redact(value: string, secrets: Array<string | undefined>): string {
  let out = value;
  for (const secret of secrets) if (secret) out = out.split(secret).join('[redacted]');
  return out;
}

function failed(f: SupportFailure, secrets: Array<string | undefined>): Result {
  return {
    content: [{ type: 'text', text: redact(f.message, secrets) }],
    isError: true,
    meta: { code: f.code, stage: f.status === undefined && (f.code === 'VALIDATION_FAILED' || f.code === 'AUTH_ABSENT') ? 'pre_flight' : 'upstream', upstreamStatus: f.status ?? null },
  };
}

function done(payload: Record<string, unknown>, secrets: Array<string | undefined>, meta: CallMeta): Result {
  const body = redact(JSON.stringify(payload, null, 2), secrets);
  return { content: [{ type: 'text', text: body }], structuredContent: JSON.parse(body) as Record<string, unknown>, meta };
}

const invalid = (message: string): SupportFailure => ({ ok: false, code: 'VALIDATION_FAILED', message });

const BAD_CONTEXT_ID =
  'This context_id is not one Edgegap support returned. Pass the context_id of an earlier result exactly as returned, or leave it out to start a new conversation.';

const EMAIL = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/;

/**
 * Registers edgegap_search_docs, edgegap_ask_support and edgegap_open_ticket
 * through the wrapper registerTools gives every tool (host label, OAuth
 * securitySchemes, analytics).
 */
export function registerSupportTools(tool: McpServer['registerTool'], support: SupportOptions): void {
  const { settings } = support;
  const caller: SupportCaller = { token: support.token };
  const signedIn = tokenOf(caller) !== undefined;
  const secrets = [settings.key, caller.token];
  const doFetch = support.fetch ?? fetch;
  const scope =
    'Signed out, it answers from Edgegap\'s product knowledge; signed in, it also draws on what Edgegap support ' +
    'knows about the developer\'s organization.';

  tool(
    'edgegap_search_docs',
    {
      title: 'Search the Edgegap documentation',
      description:
        'Search Edgegap\'s documentation and return the passages that match, each with its page title, section heading and a ' +
        'link to that section. Use it for how Edgegap works or how to set something up (deployments, ports, networking, ' +
        'matchmaking, fleets, storage, engine plugins and SDKs) when the skills do not cover it, and to quote or link the ' +
        'docs. Fast and exact: it returns the documentation\'s own text and runs no model. For a question that needs ' +
        'reasoning over several pages, or a diagnosis, use edgegap_ask_support. Reads no account data and needs no sign-in.',
      inputSchema: {
        query: z
          .string()
          .min(1)
          .max(SEARCH_MAX_QUERY)
          .describe('What to look for, in plain words, e.g. "endpoint storage for container logs". 1 to 1000 characters.'),
        limit: z.number().int().min(1).max(SEARCH_MAX_LIMIT).optional().describe('How many passages to return, 1 to 10. Default 5.'),
      },
      outputSchema: SUPPORT_OUTPUT.search,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    (async ({ query, limit }: { query: string; limit?: number }): Promise<Result> => {
      const q = query.trim();
      if (!q) return failed(invalid('Pass query: what to look for in the Edgegap documentation.'), secrets);
      const res = await searchDocs(settings, caller, q, limit ?? 5, doFetch);
      if (!res.ok) return failed(res, secrets);
      return done(
        {
          query: q,
          total: res.results.length,
          results: res.results,
          ...(res.results.length === 0
            ? { next_step: 'No passage matched. Try other words, or ask the question with edgegap_ask_support.' }
            : {}),
        },
        secrets,
        { props: { result_count: res.results.length, signed_in: signedIn } }
      );
    }) as never
  );

  tool(
    'edgegap_ask_support',
    {
      title: 'Ask Edgegap support',
      description:
        'Ask Edgegap\'s support agent a question and get its answer with the documentation pages the answer links to. Use it when ' +
        'the skills and edgegap_search_docs do not settle the question: why something behaves the way it does, which ' +
        'approach fits, what an error or a deployment status means. ' +
        scope +
        ' It answers and does not act: it reads no deployment, opens no ticket and changes nothing, and where the answer ' +
        'needs an action it names the tool to use (edgegap_open_ticket when the developer wants a person to look at it). ' +
        'Put everything it needs in the first question (engine and netcode, what was done, the exact error or status, ' +
        'request ids, relevant log lines). The result carries a context_id: pass it back to continue that conversation. ' +
        'Support then has the earlier exchange in front of it (its last 12 turns), so a follow-up only needs what is new. ' +
        'Leave context_id out for an unrelated question. Never include tokens, passwords or other secrets. The result\'s ' +
        'kind is "answer", "clarify" (the text is its questions, and missing lists what it needs with the tool that ' +
        'usually has each: fetch what a tool has, ask the developer for the rest, then call again with the context_id ' +
        'and only those answers) or "blocked" (it could not answer). A conversation started signed out can be continued ' +
        'after signing in; from then on it belongs to that person and organization. An answer can take up to a minute. ' +
        'Conversations are kept by Edgegap support, with the organization they came from when signed in, and its staff can read them.',
      inputSchema: {
        question: z
          .string()
          .min(1)
          .describe(
            'The question in plain text or Markdown. Up to 32 KB. With context_id: only what is new, or the answers to a clarify\'s questions.'
          ),
        context_id: z
          .string()
          .min(1)
          .max(CONTEXT_ID_MAX)
          .optional()
          .describe(
            'Continues an earlier conversation: the context_id of a previous edgegap_ask_support or edgegap_open_ticket result, ' +
              'exactly as returned. Omit to start a new conversation.'
          ),
      },
      outputSchema: SUPPORT_OUTPUT.ask,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    (async ({ question, context_id }: { question: string; context_id?: string }): Promise<Result> => {
      const q = question.trim();
      if (!q) return failed(invalid('Pass question: what to ask Edgegap support.'), secrets);
      const bytes = new TextEncoder().encode(q).length;
      if (bytes > ASK_MAX_BYTES) {
        return failed(
          invalid(`The question is ${bytes} bytes; Edgegap support takes up to ${ASK_MAX_BYTES}. Shorten it: keep the error and the few log lines around it.`),
          secrets
        );
      }
      let contextId: string | undefined;
      if (context_id !== undefined) {
        contextId = readContextId(context_id);
        if (!contextId) return failed(invalid(BAD_CONTEXT_ID), secrets);
      }
      const res = await askSupport(settings, caller, q, doFetch, { contextId });
      if (!res.ok) return failed(res, secrets);
      const id = res.contextId ? readContextId(res.contextId) : undefined;
      const missing = res.kind === 'clarify' ? missingSources(res.missing) : [];
      const fetchable = missing.some((m) => m.get_it_from !== FROM_DEVELOPER);
      const clarify =
        (fetchable
          ? 'Support needs more before it can answer. Fetch what missing says a tool has, ask the developer for the rest, '
          : 'Support needs more before it can answer. Get the answers to its questions from the developer, ') +
        (id
          ? 'then call edgegap_ask_support again with this context_id and those answers: it reads them as the reply to its questions.'
          : 'then call edgegap_ask_support again with the full question and those answers.');
      return done(
        {
          kind: res.kind,
          answer: res.answer,
          sources: res.sources,
          ...(missing.length ? { missing } : {}),
          ...(id ? { context_id: id } : {}),
          ...(res.kind === 'clarify'
            ? { next_step: clarify }
            : res.kind === 'blocked'
              ? {
                  next_step:
                    'Support could not answer this. Try edgegap_search_docs; if the developer wants a person to look at it, edgegap_open_ticket' +
                    (id ? ' with this context_id' : '') +
                    ' opens a ticket.',
                }
              : {}),
        },
        secrets,
        {
          props: {
            answer_kind: res.kind.slice(0, 20),
            source_count: res.sources.length,
            missing_count: missing.length,
            signed_in: signedIn,
            continued: contextId !== undefined,
          },
        }
      );
    }) as never
  );

  tool(
    'edgegap_open_ticket',
    {
      title: 'Open an Edgegap support ticket',
      description:
        'Ask Edgegap support to open a ticket so its staff look at a problem, or to add to the ticket of a conversation ' +
        'that already has one. Use it only when the developer asks for a ticket or for a person: an ordinary question goes ' +
        'to edgegap_ask_support, which never opens one. Needs the developer signed in with Edgegap. Pass the context_id of ' +
        'the edgegap_ask_support conversation where the problem was discussed, so staff see that exchange; without it, ' +
        'put the whole problem in request (what was done, the exact error or status, request ids, relevant log lines). ' +
        'Staff reply by email, to the address of the signed-in account or to contact_email. The result\'s answer says ' +
        'whether a ticket was opened and its key; kind "clarify" means support needs something first (often the email ' +
        'address to write to): get it from the developer and call again with the context_id. It pages nobody: for a ' +
        'live-game emergency the developer uses their usual urgent channel. An organization can make 20 ticket requests ' +
        'a day. Never include tokens, passwords or other secrets.',
      inputSchema: {
        request: z
          .string()
          .min(1)
          .describe('What the developer wants a person at Edgegap to look at, in plain text or Markdown. Up to 32 KB.'),
        context_id: z
          .string()
          .min(1)
          .max(CONTEXT_ID_MAX)
          .optional()
          .describe(
            'The conversation the problem was discussed in: the context_id of a previous edgegap_ask_support or ' +
              'edgegap_open_ticket result, exactly as returned. Omit to open a ticket on a new conversation.'
          ),
        contact_email: z
          .string()
          .min(3)
          .max(TICKET_EMAIL_MAX)
          .optional()
          .describe('Where Edgegap support writes about this ticket when the signed-in account has no email address. Ask the developer; never guess one.'),
        dry_run: z
          .boolean()
          .optional()
          .describe('Show what would be sent to Edgegap support, and send nothing. Use it to confirm the ticket request with the developer.'),
      },
      outputSchema: SUPPORT_OUTPUT.ticket,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    (async ({ request, context_id, contact_email, dry_run }: { request: string; context_id?: string; contact_email?: string; dry_run?: boolean }): Promise<Result> => {
      const q = request.trim();
      if (!q) return failed(invalid('Pass request: what the developer wants a person at Edgegap to look at.'), secrets);
      const bytes = new TextEncoder().encode(q).length;
      if (bytes > ASK_MAX_BYTES) {
        return failed(
          invalid(`The request is ${bytes} bytes; Edgegap support takes up to ${ASK_MAX_BYTES}. Shorten it: keep the error and the few log lines around it.`),
          secrets
        );
      }
      let contextId: string | undefined;
      if (context_id !== undefined) {
        contextId = readContextId(context_id);
        if (!contextId) return failed(invalid(BAD_CONTEXT_ID), secrets);
      }
      const contactEmail = contact_email?.trim();
      if (contactEmail !== undefined && !EMAIL.test(contactEmail)) {
        return failed(invalid('contact_email is not an email address. Ask the developer where Edgegap support should write.'), secrets);
      }
      if (!signedIn) {
        return failed({ ok: false, code: 'AUTH_ABSENT', message: 'Opening a ticket needs the developer signed in with Edgegap. Sign in, then call again.' }, secrets);
      }
      if (dry_run === true) {
        return done(
          {
            dry_run: true,
            sent: false,
            would_send: {
              to: 'Edgegap support',
              open_ticket: true,
              request: q,
              ...(contextId ? { context_id: contextId } : {}),
              ...(contactEmail ? { contact_email: contactEmail } : {}),
            },
            next_step: 'Nothing was sent. Call again without dry_run to make the ticket request.',
          },
          secrets,
          { props: { signed_in: true, continued: contextId !== undefined } }
        );
      }
      const res = await askSupport(settings, caller, q, doFetch, { contextId, openTicket: true, contactEmail });
      if (!res.ok) return failed(res, secrets);
      const id = res.contextId ? readContextId(res.contextId) : undefined;
      return done(
        {
          kind: res.kind,
          answer: res.answer,
          ...(id ? { context_id: id } : {}),
          next_step:
            res.kind === 'clarify'
              ? 'Support needs something before it opens the ticket. Get it from the developer (an email address goes in contact_email), then call edgegap_open_ticket again' +
                (id ? ' with this context_id.' : '.')
              : res.kind === 'blocked'
                ? 'Support could not take this request. The developer can reach Edgegap support from the dashboard.'
                : 'Tell the developer what the answer says about the ticket. Staff reply by email' +
                  (id ? '; to add to this ticket, call edgegap_open_ticket again with this context_id.' : '.'),
        },
        secrets,
        { props: { answer_kind: res.kind.slice(0, 20), signed_in: true, continued: contextId !== undefined, contact_email: contactEmail !== undefined } }
      );
    }) as never
  );
}
