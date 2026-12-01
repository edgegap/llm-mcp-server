/**
 * Edgegap's support agent, reached from the hosted Worker: docs search
 * (POST /docs/search) and a question to the agent itself (POST /a2a, the A2A
 * protocol's message/send).
 *
 * Hosted only. The support agent trusts a service key that this server holds
 * (SUPPORT_AGENT_KEY, a Worker secret), not the developer's credential:
 *
 *   - The developer's access token is never sent there. It was issued for this
 *     server, and the agent refuses it anyway (token passthrough).
 *   - The organization comes from the token this server verified (the `org`
 *     claim), sent as X-Edgegap-Org. It is never read from a tool argument, so
 *     a call can only reach its own organization's memory. Signed out, no
 *     organization is sent and the agent answers from product knowledge alone.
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
/** The longest context_id a caller may pass: the agent's id, a dot and the seal. */
export const CONTEXT_ID_MAX = 256;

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

/** Who the call is made for: both from the verified access token, never from a tool argument. */
export interface SupportCaller {
  org?: string;
  user?: string;
}

/** What registerTools needs to register the two tools. */
export interface SupportOptions extends SupportCaller {
  settings: SupportSettings;
  /** Tests only. */
  fetch?: typeof fetch;
}

// The agent answers 400 to a malformed header, so one that would not pass is left out.
const ORG_HEADER = /^[A-Za-z0-9_.:-]{1,128}$/;
const USER_HEADER = /^[A-Za-z0-9_.@:-]{1,128}$/;

/** The headers of a call to the agent: the service key, then who it is for. */
export function supportHeaders(settings: SupportSettings, caller: SupportCaller): Record<string, string> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${settings.key}`,
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'User-Agent': `edgegap-mcp/${VERSION}`,
  };
  const org = caller.org === undefined ? undefined : String(caller.org);
  if (org && ORG_HEADER.test(org)) {
    headers['X-Edgegap-Org'] = org;
    // Attribution only, and only next to the organization it belongs to.
    if (caller.user && USER_HEADER.test(caller.user)) headers['X-Edgegap-User'] = caller.user;
  }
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
// caller holds that id between calls (this server keeps no state), so it comes
// back as a tool argument. An argument must never widen what a call can reach:
// the id is handed out sealed to the organization it was issued for, and one
// that does not carry this server's seal for the caller's organization is
// refused before anything is sent.

const CONTEXT_ID = /^[A-Za-z0-9_.:-]{1,128}$/;
const SEAL_LENGTH = 32;

function base64url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function contextSeal(key: string, org: string | undefined, contextId: string): Promise<string> {
  const enc = new TextEncoder();
  // Derived from the service key by HMAC: the seal says nothing about the key.
  const k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', k, enc.encode(`edgegap-mcp/context/v1\n${org ?? ''}\n${contextId}`));
  return base64url(new Uint8Array(mac)).slice(0, SEAL_LENGTH);
}

const orgOf = (caller: SupportCaller): string | undefined => {
  const org = caller.org === undefined ? undefined : String(caller.org);
  return org && ORG_HEADER.test(org) ? org : undefined;
};

/** The context_id handed to the caller: the agent's contextId, sealed to the caller's organization. Undefined when the agent's id is not one this server can carry. */
export async function sealContextId(settings: SupportSettings, caller: SupportCaller, contextId: string): Promise<string | undefined> {
  if (!CONTEXT_ID.test(contextId)) return undefined;
  return `${contextId}.${await contextSeal(settings.key, orgOf(caller), contextId)}`;
}

/** The agent's contextId inside a context_id this server issued to this caller's organization, or undefined. */
export async function openContextId(settings: SupportSettings, caller: SupportCaller, sealed: string): Promise<string | undefined> {
  const dot = sealed.lastIndexOf('.');
  if (sealed.length > CONTEXT_ID_MAX || dot < 1) return undefined;
  const contextId = sealed.slice(0, dot);
  const seal = sealed.slice(dot + 1);
  if (!CONTEXT_ID.test(contextId) || seal.length !== SEAL_LENGTH) return undefined;
  const expected = await contextSeal(settings.key, orgOf(caller), contextId);
  let diff = 0;
  for (let i = 0; i < SEAL_LENGTH; i++) diff |= seal.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0 ? contextId : undefined;
}

export type SupportFailure = {
  ok: false;
  code: ErrorCode;
  message: string;
  status?: number;
  retryAfterSeconds?: number;
};

export type AskResult =
  | { ok: true; kind: string; answer: string; sources: SupportSource[]; contextId?: string }
  | SupportFailure;

export type SearchResult = { ok: true; results: DocsPassage[] } | SupportFailure;

function retryAfter(res: Response): number | undefined {
  const n = Number.parseInt(res.headers.get('Retry-After') ?? '', 10);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

const wait = (seconds: number | undefined) => (seconds === undefined ? 'later' : `in ${seconds} seconds`);

/** The failure for an HTTP status the agent answers before any JSON-RPC result. */
function httpFailure(res: Response, what: 'ask' | 'search'): SupportFailure {
  const retryAfterSeconds = retryAfter(res);
  const base = { ok: false as const, status: res.status, ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }) };
  if (res.status === 429) {
    return {
      ...base,
      code: 'RATE_LIMITED',
      message:
        what === 'ask'
          ? `Edgegap support has answered as many questions for this connection as it takes per hour. Try again ${wait(retryAfterSeconds)}; edgegap_search_docs still works.`
          : `Too many docs searches from this connection this hour. Try again ${wait(retryAfterSeconds)}.`,
    };
  }
  if (res.status === 503) {
    return {
      ...base,
      code: 'UPSTREAM_ERROR',
      message:
        what === 'ask'
          ? `Edgegap support is not taking questions right now. Try again ${wait(retryAfterSeconds)}; edgegap_search_docs and the skills (edgegap_get_skill) still work.`
          : `The docs index is unavailable right now. Try again ${wait(retryAfterSeconds)}; the skills (edgegap_get_skill) still work, and the docs are at https://docs.edgegap.com.`,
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

/** What the JSON-RPC error codes of POST /a2a mean to the agent calling the tool. */
function rpcFailure(code: unknown, continued: boolean): SupportFailure {
  // A conversation the agent no longer has reads as one of these too.
  const restart = continued ? ' If this keeps failing, the conversation may have ended: call again without context_id and put the earlier exchange in the question.' : '';
  if (code === -32602 || code === -32600 || code === -32700 || code === -32005) {
    return { ok: false, code: 'VALIDATION_FAILED', message: `Edgegap support refused the question as malformed. Send plain text.${restart}` };
  }
  return { ok: false, code: 'UPSTREAM_ERROR', message: `Edgegap support could not answer this question. Try again, or rephrase it.${restart}` };
}

/**
 * One question to the support agent: A2A message/send, answered in one call.
 * `contextId` is the agent's own id of the conversation to continue (already
 * opened with openContextId); without it the agent starts a new one.
 */
export async function askSupport(
  settings: SupportSettings,
  caller: SupportCaller,
  question: string,
  fetchImpl: typeof fetch = fetch,
  contextId?: string
): Promise<AskResult> {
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
          message: { kind: 'message', role: 'user', messageId: id, ...(contextId ? { contextId } : {}), parts: [{ kind: 'text', text: question }] },
        },
      }),
      // Never follow a redirect with the service key. (Workers has no redirect: 'error'.)
      redirect: 'manual',
      signal: AbortSignal.timeout(ASK_TIMEOUT_MS),
    });
  } catch (err) {
    return networkFailure(err, ASK_TIMEOUT_MS);
  }
  if (!res.ok) return httpFailure(res, 'ask');

  let body: { result?: unknown; error?: { code?: unknown } } | undefined;
  try {
    body = (await res.json()) as typeof body;
  } catch {
    body = undefined;
  }
  if (body?.error) return rpcFailure(body.error.code, contextId !== undefined);
  const result = body?.result as
    | { parts?: unknown; contextId?: unknown; metadata?: { kind?: unknown; sources?: unknown } }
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
  if (!res.ok) return httpFailure(res, 'search');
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
    context_id: str,
    next_step: str,
  }),
  search: z.looseObject({
    query: str,
    total: z.number().optional(),
    results: z.array(z.looseObject({ title: str, heading: str, url: str, source: str, content: str })).optional(),
    next_step: str,
  }),
};

function failed(f: SupportFailure, key: string): Result {
  return {
    // The service key is never in an answer; this keeps it so if the agent ever echoes one.
    content: [{ type: 'text', text: f.message.split(key).join('[redacted]') }],
    isError: true,
    meta: { code: f.code, stage: f.code === 'VALIDATION_FAILED' && f.status === undefined ? 'pre_flight' : 'upstream', upstreamStatus: f.status ?? null },
  };
}

function done(payload: Record<string, unknown>, key: string, meta: CallMeta): Result {
  const body = JSON.stringify(payload, null, 2).split(key).join('[redacted]');
  return { content: [{ type: 'text', text: body }], structuredContent: JSON.parse(body) as Record<string, unknown>, meta };
}

/**
 * Registers edgegap_search_docs and edgegap_ask_support through the wrapper
 * registerTools gives every tool (host label, OAuth securitySchemes, analytics).
 */
export function registerSupportTools(tool: McpServer['registerTool'], support: SupportOptions): void {
  const { settings } = support;
  const caller: SupportCaller = { org: support.org, user: support.user };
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
      if (!q) return failed({ ok: false, code: 'VALIDATION_FAILED', message: 'Pass query: what to look for in the Edgegap documentation.' }, settings.key);
      const res = await searchDocs(settings, caller, q, limit ?? 5, doFetch);
      if (!res.ok) return failed(res, settings.key);
      return done(
        {
          query: q,
          total: res.results.length,
          results: res.results,
          ...(res.results.length === 0
            ? { next_step: 'No passage matched. Try other words, or ask the question with edgegap_ask_support.' }
            : {}),
        },
        settings.key,
        { props: { result_count: res.results.length, signed_in: caller.org !== undefined } }
      );
    }) as never
  );

  tool(
    'edgegap_ask_support',
    {
      title: 'Ask Edgegap support',
      description:
        'Ask Edgegap\'s support agent a question and get its answer with the documentation pages it relied on. Use it when ' +
        'the skills and edgegap_search_docs do not settle the question: why something behaves the way it does, which ' +
        'approach fits, what an error or a deployment status means. ' +
        scope +
        ' It answers and does not act: it reads no deployment, opens no ticket and changes nothing, and where the answer ' +
        'needs an action it names the tool to use. Put everything it needs in the question (engine and netcode, what ' +
        'was done, the exact error or status, request ids, relevant log lines). The result carries a context_id: pass ' +
        'it back when following up on that answer or giving the details it asked for, so support can tie the calls ' +
        'together. A follow-up still carries its own context: restate the question and quote the part of the earlier ' +
        'answer it is about, since support may not have the earlier exchange in front of it. Leave context_id out for ' +
        'an unrelated question. Never include tokens, passwords or other secrets. The result\'s kind is "answer", ' +
        '"clarify" (the text is what it needs to know: ask the developer, then call again with the full question, ' +
        'those details and the context_id) or "blocked" (it could not answer). An ' +
        'answer can take up to a minute. Questions are kept by Edgegap support with the organization they came from.',
      inputSchema: {
        question: z
          .string()
          .min(1)
          .describe('The whole question in plain text or Markdown, with the context needed to answer it. Up to 32 KB.'),
        context_id: z
          .string()
          .min(1)
          .max(CONTEXT_ID_MAX)
          .optional()
          .describe(
            'Continues an earlier conversation: the context_id of a previous edgegap_ask_support result, exactly as returned. ' +
              'Only valid for the organization it was issued to. Omit to start a new conversation.'
          ),
      },
      outputSchema: SUPPORT_OUTPUT.ask,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    (async ({ question, context_id }: { question: string; context_id?: string }): Promise<Result> => {
      const q = question.trim();
      if (!q) return failed({ ok: false, code: 'VALIDATION_FAILED', message: 'Pass question: what to ask Edgegap support.' }, settings.key);
      const bytes = new TextEncoder().encode(q).length;
      if (bytes > ASK_MAX_BYTES) {
        return failed(
          { ok: false, code: 'VALIDATION_FAILED', message: `The question is ${bytes} bytes; Edgegap support takes up to ${ASK_MAX_BYTES}. Shorten it: keep the error and the few log lines around it.` },
          settings.key
        );
      }
      let contextId: string | undefined;
      if (context_id !== undefined) {
        contextId = await openContextId(settings, caller, context_id.trim());
        if (!contextId) {
          return failed(
            {
              ok: false,
              code: 'VALIDATION_FAILED',
              message:
                'This context_id is not one edgegap_ask_support returned to this organization (a conversation started signed out, or under another organization, cannot be continued here). Call again without context_id and put the earlier exchange in the question.',
            },
            settings.key
          );
        }
      }
      const res = await askSupport(settings, caller, q, doFetch, contextId);
      if (!res.ok) return failed(res, settings.key);
      const sealed = res.contextId ? await sealContextId(settings, caller, res.contextId) : undefined;
      return done(
        {
          kind: res.kind,
          answer: res.answer,
          sources: res.sources,
          ...(sealed ? { context_id: sealed } : {}),
          ...(res.kind === 'clarify'
            ? {
                next_step: sealed
                  ? 'Support needs more before it can answer. Get the missing details from the developer, then call edgegap_ask_support again with the full question, those details and this context_id.'
                  : 'Support needs more before it can answer. Get the missing details from the developer, then call edgegap_ask_support again with the full question and those details.',
              }
            : res.kind === 'blocked'
              ? { next_step: 'Support could not answer this. Try edgegap_search_docs, or the developer can reach Edgegap support from the dashboard.' }
              : {}),
        },
        settings.key,
        { props: { answer_kind: res.kind.slice(0, 20), source_count: res.sources.length, signed_in: caller.org !== undefined, continued: contextId !== undefined } }
      );
    }) as never
  );
}
