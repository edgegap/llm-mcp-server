/**
 * Pre-connection discovery for the hosted server: the MCP Server Card
 * (https://github.com/modelcontextprotocol/ext-server-card, SEP-2127) and the
 * AI Catalog that points at it.
 *
 * Where the card is served, and why more than one place:
 *
 *   GET <mcp url>/server-card            the location the extension reserves
 *   GET /.well-known/mcp.json            what agent-readiness scanners look for
 *   GET /.well-known/mcp/server-card.json  the earlier draft's path (SEP-1649)
 *   GET /.well-known/ai-catalog.json     the AI Catalog, whose entry names the first
 *
 * All three card paths return the same document. It describes how to connect
 * and nothing else: no tools (clients list them at runtime), no credentials.
 * Sign-in is found the usual way, from the 401's resource_metadata (RFC 9728).
 */

import { VERSION } from './version.js';

export const SERVER_CARD_SCHEMA = 'https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json';
export const SERVER_CARD_MEDIA_TYPE = 'application/mcp-server-card+json';
export const AI_CATALOG_MEDIA_TYPE = 'application/ai-catalog+json';

/** The registry name (server.json, package.json mcpName). */
export const SERVER_NAME = 'com.edgegap/mcp';
/** Server Card descriptions are 100 characters at most. */
export const SERVER_DESCRIPTION = 'Deploy and operate multiplayer game servers on Edgegap\'s global edge network.';

export const SERVER_CARD_SUFFIX = '/server-card';
export const WELL_KNOWN_MCP_JSON = '/.well-known/mcp.json';
export const WELL_KNOWN_SERVER_CARD = '/.well-known/mcp/server-card.json';
export const WELL_KNOWN_AI_CATALOG = '/.well-known/ai-catalog.json';

/** The Server Card for the server whose Streamable HTTP endpoint is `mcpUrl`. */
export function serverCard(mcpUrl: string): Record<string, unknown> {
  return {
    $schema: SERVER_CARD_SCHEMA,
    name: SERVER_NAME,
    version: VERSION,
    description: SERVER_DESCRIPTION,
    title: 'Edgegap',
    websiteUrl: 'https://edgegap.com',
    repository: { url: 'https://github.com/edgegap/llm-mcp-server', source: 'github' },
    icons: [
      {
        src: 'https://raw.githubusercontent.com/edgegap/llm-mcp-server/main/icon.png',
        mimeType: 'image/png',
        sizes: ['256x256'],
      },
    ],
    remotes: [{ type: 'streamable-http', url: mcpUrl }],
  };
}

/** The AI Catalog advertising that one Server Card. */
export function aiCatalog(mcpUrl: string): Record<string, unknown> {
  return {
    specVersion: '1.0',
    entries: [
      {
        identifier: 'urn:air:edgegap.com:mcp:mcp',
        type: SERVER_CARD_MEDIA_TYPE,
        url: `${mcpUrl}${SERVER_CARD_SUFFIX}`,
      },
    ],
  };
}

export type Discovery = { body: Record<string, unknown>; contentType: string };

/** The discovery document served at `pathname`, or undefined when it is not one of them. */
export function discoveryDocument(pathname: string, mcpUrl: string): Discovery | undefined {
  const mcpPath = new URL(mcpUrl).pathname.replace(/\/$/, '');
  if (pathname === `${mcpPath}${SERVER_CARD_SUFFIX}`) return { body: serverCard(mcpUrl), contentType: SERVER_CARD_MEDIA_TYPE };
  // application/json here: scanners of these two paths check for exactly that.
  if (pathname === WELL_KNOWN_MCP_JSON || pathname === WELL_KNOWN_SERVER_CARD) return { body: serverCard(mcpUrl), contentType: 'application/json' };
  if (pathname === WELL_KNOWN_AI_CATALOG) return { body: aiCatalog(mcpUrl), contentType: AI_CATALOG_MEDIA_TYPE };
  return undefined;
}

/** The CORS headers the extension requires: public metadata, read-only. */
export const DISCOVERY_CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET',
  'Access-Control-Allow-Headers': 'Content-Type, If-None-Match',
  'Access-Control-Expose-Headers': 'ETag',
};

async function etagOf(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `"${hex.slice(0, 32)}"`;
}

/**
 * The response for a discovery document: GET and HEAD, the CORS preflight, an
 * hour of caching and an ETag that If-None-Match turns into 304.
 */
export async function discoveryResponse(method: string, ifNoneMatch: string | null, doc: Discovery): Promise<Response> {
  if (method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...DISCOVERY_CORS, 'Access-Control-Max-Age': '86400' } });
  if (method !== 'GET' && method !== 'HEAD') {
    return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, HEAD, OPTIONS', ...DISCOVERY_CORS } });
  }
  const text = JSON.stringify(doc.body, null, 2) + '\n';
  const etag = await etagOf(text);
  const headers = { ...DISCOVERY_CORS, 'Cache-Control': 'public, max-age=3600', ETag: etag, 'X-Content-Type-Options': 'nosniff' };
  const asked = (ifNoneMatch ?? '').split(',').map((t) => t.trim().replace(/^W\//, ''));
  if (asked.includes(etag) || asked.includes('*')) return new Response(null, { status: 304, headers });
  return new Response(method === 'HEAD' ? null : text, { status: 200, headers: { ...headers, 'Content-Type': doc.contentType } });
}
