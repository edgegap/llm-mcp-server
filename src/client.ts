/**
 * Thin client over the Edgegap REST API.
 *
 * Deliberately not generated from the OpenAPI spec: the generated surface is
 * ~60 operations, which is more than an agent can hold in context without
 * picking the wrong one. This wraps only what the golden path needs.
 */

import { Config, authScheme, redact } from './config.js';
import { TokenSource } from './auth.js';
import { VERSION } from './version.js';
import type { UpstreamResult } from './callreport.js';

/** A request a dry run would have sent, with every secret masked. */
export interface FleetHost {
  host_id: string;
  status?: string;
  ip_address?: string | null;
  city?: string | null;
  country?: string | null;
  continent?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  [key: string]: unknown;
}

export interface EndpointStorage {
  name: string;
  endpoint?: string;
  bucket?: string;
  access_key_id?: string;
  container_log_version?: string;
  output_format?: string;
  create_time?: string;
  last_updated?: string;
}

export interface PullProfile {
  name: string;
  source?: string;
  source_type?: string;
  destination?: string;
}

export interface PlannedRequest {
  method: Method;
  host: string;
  path: string;
  headers: Record<string, string>;
  body?: unknown;
}

export interface ClientOptions {
  /** The connected MCP client's name, for the User-Agent. Read per request,
   *  since the client only announces it during the handshake. */
  clientName?: () => string | undefined;
  /** Set on a dry-run client: requests are recorded here and never sent. */
  recorder?: (request: PlannedRequest) => void;
}

const SECRET_KEYS = /^(private_token|registry_token|token|password|secret|api_key|secret_access_key)$/i;

/**
 * Deep copy of a request body with secrets masked: registry tokens and the
 * like by key name, every environment variable value (we never echo those),
 * and the API token anywhere it appears.
 */
export function maskSecrets(value: unknown, apiToken?: string): unknown {
  if (typeof value === 'string') {
    return apiToken && value.includes(apiToken) ? value.split(apiToken).join('***') : value;
  }
  if (Array.isArray(value)) return value.map((v) => maskSecrets(v, apiToken));
  if (!value || typeof value !== 'object') return value;
  const obj = value as Record<string, unknown>;
  const isEnvVar = typeof obj.key === 'string' && 'value' in obj;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    out[k] = (SECRET_KEYS.test(k) && v != null) || (isEnvVar && k === 'value') ? '***' : maskSecrets(v, apiToken);
  }
  return out;
}

export class EdgegapApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly apiMessage: string,
    public readonly details: unknown,
    /** The body's `error` code, e.g. `insufficient_scope`, when the API sent one. */
    public readonly errorCode: string | undefined
  ) {
    super(`Edgegap API ${status}: ${apiMessage}`);
    this.name = 'EdgegapApiError';
  }

  /** From the response's Retry-After header, when it had one. */
  retryAfterMs?: number;
}

const RETRY_STATUSES = new Set([429, 502, 503, 504]);
const RETRY_DELAY_MS = 1000;
const MAX_RETRY_DELAY_MS = 5000;

function transient(err: Error): Error {
  return Object.assign(err, { transient: true });
}

function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const at = Date.parse(value);
  return Number.isNaN(at) ? undefined : Math.max(0, at - Date.now());
}

/** How long to wait before retrying a failed read, or undefined when it should not be retried. */
export function retryDelayMs(err: unknown): number | undefined {
  if (err instanceof EdgegapApiError) {
    if (!RETRY_STATUSES.has(err.status)) return undefined;
    return Math.min(err.retryAfterMs ?? RETRY_DELAY_MS, MAX_RETRY_DELAY_MS);
  }
  if (err instanceof Error && (err as { transient?: boolean }).transient) return RETRY_DELAY_MS;
  return undefined;
}

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
type ApiVersion = 'v1' | 'v2' | 'v3';

export class EdgegapClient {
  /**
   * Every Edgegap API response this client has seen, in order: the HTTP
   * status, or "timeout"/"network". The tool wrapper reads the entries a call
   * added to report what the API said. Statuses only, never bodies.
   */
  readonly upstream: UpstreamResult[] = [];

  constructor(
    private readonly config: Config,
    private readonly auth: TokenSource,
    private readonly options: ClientOptions = {}
  ) {}

  /**
   * A client that records requests instead of sending them, for dry runs.
   * Tools call it exactly as they call the real one, so the request shown is
   * the request that would be sent — not a second copy of the path logic.
   */
  dryRun(): { client: EdgegapClient; requests: PlannedRequest[] } {
    const requests: PlannedRequest[] = [];
    const client = new EdgegapClient(this.config, this.auth, {
      ...this.options,
      recorder: (r) => requests.push(r),
    });
    return { client, requests };
  }

  /** "edgegap-mcp/<version> (<client>)". Nothing else identifying is sent. */
  private userAgent(): string {
    const client = this.options.clientName?.();
    return `edgegap-mcp/${VERSION}${client ? ` (${client.replace(/[^\w .\-/]/g, '')})` : ''}`;
  }

  /**
   * Reads (GET) are retried once after a timeout, a network error, 429 or a
   * 502/503/504: the hosted relay saw single GETs time out or get rate
   * limited mid-session, and failing the tool call there sends agents into
   * their own retry loops. Writes are never retried: a POST that timed out
   * may have created the deployment or version anyway.
   */
  private async request<T>(
    method: Method,
    version: ApiVersion,
    path: string,
    options: { body?: unknown; query?: Record<string, string | number | undefined> } = {}
  ): Promise<T> {
    if (method !== 'GET' || this.options.recorder) return this.send<T>(method, version, path, options);
    try {
      return await this.send<T>(method, version, path, options);
    } catch (err) {
      const delay = retryDelayMs(err);
      if (delay === undefined) throw err;
      await new Promise((r) => setTimeout(r, delay));
      return this.send<T>(method, version, path, options);
    }
  }

  private async send<T>(
    method: Method,
    version: ApiVersion,
    path: string,
    options: { body?: unknown; query?: Record<string, string | number | undefined> } = {}
  ): Promise<T> {
    // v1 and v3 paths carry their own prefix; v2 paths don't.
    const base = version === 'v2' ? this.config.baseUrlV2 : this.config.baseUrlV1;
    const url = new URL(base + path);

    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined && value !== null) {
        url.searchParams.set(key, String(value));
      }
    }

    if (this.options.recorder) {
      // Dry run: record and stop. Never ask for or read the token here — the
      // header is shown masked, and a dry run must not trigger the prompt.
      this.options.recorder({
        method,
        host: url.host,
        path: url.pathname + url.search,
        headers: { Authorization: `${authScheme(this.config)} ***`, 'Content-Type': 'application/json', 'User-Agent': this.userAgent() },
        ...(options.body === undefined ? {} : { body: maskSecrets(options.body, this.auth.current) }),
      });
      return {} as T;
    }

    // Resolved per request rather than at construction: the developer may not
    // have been asked for a token yet.
    const token = await this.auth.get();

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.requestTimeoutMs);

    let response: Response;
    try {
      response = await fetch(url.toString(), {
        method,
        headers: {
          // An API token needs the literal word "token" before the value; an
          // OAuth access token is forwarded unchanged as a Bearer token.
          Authorization: `${authScheme(this.config)} ${token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'User-Agent': this.userAgent(),
        },
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        signal: controller.signal,
      });
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        this.upstream.push('timeout');
        throw transient(
          new Error(`Request to ${method} ${path} timed out after ${this.config.requestTimeoutMs}ms.`)
        );
      }
      this.upstream.push('network');
      throw transient(
        new Error(redact(`Network error calling ${method} ${path}: ${(err as Error).message}`, token))
      );
    } finally {
      clearTimeout(timer);
    }

    this.upstream.push(response.status);
    const raw = await response.text();
    let parsed: unknown = undefined;
    if (raw) {
      try {
        parsed = JSON.parse(raw);
      } catch {
        parsed = { message: raw.slice(0, 500) };
      }
    }

    if (!response.ok) {
      // A rejected token is worth forgetting immediately, so the next call
      // re-prompts instead of failing repeatedly against a revoked credential.
      if (response.status === 401) this.auth.invalidate();

      // v1 and v2 name the code `error`; v3 names it `code` and lists
      // validation issues in `errors`.
      const body = (parsed ?? {}) as { message?: string; details?: unknown; error?: unknown; code?: unknown; errors?: unknown };
      const code = typeof body.error === 'string' ? body.error : typeof body.code === 'string' ? body.code : undefined;
      const apiError = new EdgegapApiError(
        response.status,
        redact(body.message ?? response.statusText, token),
        body.details ?? body.errors,
        code
      );
      apiError.retryAfterMs = parseRetryAfter(response.headers.get('retry-after'));
      throw apiError;
    }

    return (parsed ?? {}) as T;
  }

  // --- Applications and versions (v1) ------------------------------------

  listApps(query: { page?: number; limit?: number } = {}) {
    return this.request<ListAppsResponse>('GET', 'v1', '/v1/apps', { query });
  }

  createApp(body: { name: string; is_active: boolean; image: string }) {
    return this.request<AppRecord>('POST', 'v1', '/v1/app', { body });
  }

  updateApp(appName: string, body: Record<string, unknown>) {
    return this.request<AppRecord>('PATCH', 'v1', `/v1/app/${encodeURIComponent(appName)}`, { body });
  }

  listAppVersions(appName: string) {
    return this.request<ListVersionsResponse>(
      'GET',
      'v1',
      `/v1/app/${encodeURIComponent(appName)}/versions`
    );
  }

  /** One version. The response is the version itself, not wrapped. */
  getAppVersion(appName: string, versionName: string) {
    return this.request<AppVersionRecord>(
      'GET',
      'v1',
      `/v1/app/${encodeURIComponent(appName)}/version/${encodeURIComponent(versionName)}`
    );
  }

  updateAppVersion(appName: string, versionName: string, body: Record<string, unknown>) {
    return this.request<{ success: boolean; version: AppVersionRecord }>(
      'PATCH',
      'v1',
      `/v1/app/${encodeURIComponent(appName)}/version/${encodeURIComponent(versionName)}`,
      { body }
    );
  }

  createAppVersion(appName: string, body: Record<string, unknown>) {
    return this.request<{ success: boolean; version: AppVersionRecord }>(
      'POST',
      'v1',
      `/v1/app/${encodeURIComponent(appName)}/version`,
      { body }
    );
  }

  /** Deletes one version. The API refuses nothing here, so callers check first. */
  deleteAppVersion(appName: string, versionName: string) {
    return this.request<{ success?: boolean; message?: string }>(
      'DELETE',
      'v1',
      `/v1/app/${encodeURIComponent(appName)}/version/${encodeURIComponent(versionName)}`
    );
  }

  /** Deletes an application and every version under it. */
  deleteApp(appName: string) {
    return this.request<Record<string, unknown>>('DELETE', 'v1', `/v1/app/${encodeURIComponent(appName)}`);
  }

  // --- Deployments --------------------------------------------------------

  /** v2 deploy. Returns only a request_id; the deployment is still starting. */
  deploy(body: Record<string, unknown>) {
    return this.request<{ request_id: string }>('POST', 'v2', '/deployments', { body });
  }

  /** v2 deploy onto a private fleet: the same body plus private_host_ids. */
  deployToFleet(body: Record<string, unknown>) {
    return this.request<{ request_id: string }>('POST', 'v2', '/private-fleets/deployments', { body });
  }

  listFleetHosts(fleetName: string) {
    return this.request<{ data?: FleetHost[] }>('GET', 'v2', `/private-fleets/${encodeURIComponent(fleetName)}/hosts`);
  }

  listDeploymentTags(requestId: string) {
    return this.request<{ tags?: Array<{ name: string }>; total_count?: number }>(
      'GET',
      'v1',
      `/v1/deployments/${encodeURIComponent(requestId)}/tags`,
      { query: { limit: 100 } }
    );
  }

  addDeploymentTag(requestId: string, name: string) {
    return this.request<{ name: string }>('POST', 'v1', `/v1/deployments/${encodeURIComponent(requestId)}/tags`, {
      body: { name },
    });
  }

  removeDeploymentTag(requestId: string, name: string) {
    return this.request<Record<string, unknown>>(
      'DELETE',
      'v1',
      `/v1/deployments/${encodeURIComponent(requestId)}/tags/${encodeURIComponent(name)}`
    );
  }

  reportDeployment(requestId: string, body: { reason: string; metadata?: Record<string, string> }) {
    return this.request<Record<string, unknown>>(
      'POST',
      'v1',
      `/v1/deployments/${encodeURIComponent(requestId)}:report`,
      { body }
    );
  }

  // --- Endpoint storage (S3 log export and pull profiles, v1) -------------

  listEndpointStorage() {
    return this.request<{ endpoints?: EndpointStorage[]; total_count?: number }>('GET', 'v1', '/v1/storage/endpoints', {
      query: { limit: 100 },
    });
  }

  createEndpointStorage(body: Record<string, unknown>) {
    return this.request<EndpointStorage>('POST', 'v1', '/v1/storage/endpoint', { body });
  }

  listPullProfiles(endpointName: string) {
    return this.request<{ pull_profiles?: PullProfile[]; total_count?: number }>(
      'GET',
      'v1',
      `/v1/storage/endpoint/${encodeURIComponent(endpointName)}/pull-profiles`,
      { query: { limit: 100 } }
    );
  }

  createPullProfile(endpointName: string, body: Record<string, unknown>) {
    return this.request<PullProfile>(
      'POST',
      'v1',
      `/v1/storage/endpoint/${encodeURIComponent(endpointName)}/pull-profile`,
      { body }
    );
  }

  deleteEndpointStorage(endpointName: string) {
    return this.request<void>('DELETE', 'v1', `/v1/storage/endpoint/${encodeURIComponent(endpointName)}`);
  }

  deletePullProfile(endpointName: string, profileName: string) {
    return this.request<void>(
      'DELETE',
      'v1',
      `/v1/storage/endpoint/${encodeURIComponent(endpointName)}/pull-profile/${encodeURIComponent(profileName)}`
    );
  }

  /** PUT links, DELETE unlinks; the path is the same. */
  linkPullProfile(method: 'PUT' | 'DELETE', endpointName: string, profileName: string, appName: string, versionName: string) {
    return this.request<Record<string, unknown>>(
      method,
      'v1',
      `/v1/storage/endpoint/${encodeURIComponent(endpointName)}/pull-profile/${encodeURIComponent(profileName)}` +
        `/app/${encodeURIComponent(appName)}/version/${encodeURIComponent(versionName)}`
    );
  }

  async getDeployment(requestId: string) {
    const status = await this.request<DeploymentStatus>(
      'GET',
      'v1',
      `/v1/status/${encodeURIComponent(requestId)}`
    );
    // The API answers "Status.READY", "Status.TERMINATED"... (a Python enum's
    // repr). Agents and people read "READY".
    if (typeof status.current_status === 'string') {
      status.current_status = status.current_status.replace(/^Status\./, '');
    }
    return status;
  }

  listDeployments(query: { query?: string; page?: number; limit?: number } = {}) {
    return this.request<ListDeploymentsResponse>('GET', 'v1', '/v1/deployments', { query });
  }

  stopDeployment(requestId: string) {
    return this.request<{ message: string; deployment_summary?: DeploymentStatus }>(
      'DELETE',
      'v1',
      `/v1/stop/${encodeURIComponent(requestId)}`
    );
  }

  getDeploymentMetrics(
    requestId: string,
    query: { start_time?: string; end_time?: string; steps?: string } = {}
  ) {
    return this.request<DeploymentMetrics>(
      'GET',
      'v1',
      `/v1/metrics/deployment/${encodeURIComponent(requestId)}`,
      { query }
    );
  }

  // --- Locations ----------------------------------------------------------

  /** With app and version, only locations with capacity for it right now. */
  listLocations(query: { app?: string; version?: string; page?: number; limit?: number } = {}) {
    return this.request<LocationsResponse>('GET', 'v1', '/v1/locations', { query });
  }

  listBeacons(query: { page?: number; limit?: number } = {}) {
    return this.request<BeaconsResponse>('GET', 'v1', '/v1/locations/beacons', { query });
  }

  getDeploymentLogs(requestId: string, format: 'text' | 'ndjson' = 'text') {
    return this.request<DeploymentLogs>(
      'GET',
      'v1',
      `/v1/deployment/${encodeURIComponent(requestId)}/container-logs`,
      { query: { format } }
    );
  }

  // --- Container registry -------------------------------------------------

  /** The organization's Edgegap registry: host, project and quota. 404 when it has none. */
  getContainerRegistry() {
    return this.request<ContainerRegistry>('GET', 'v3', '/v3/container-registry');
  }

  /** Creates the organization's registry: 201 when created, 200 with the same body when it already exists. */
  createContainerRegistry() {
    return this.request<ContainerRegistry>('POST', 'v3', '/v3/container-registry');
  }

  /** Push and pull credentials that the registry refuses 24 hours after they are issued. The secret is only in this response. */
  issueRegistryCredentials(label: string) {
    return this.request<IssuedRegistryCredentials>('POST', 'v3', '/v3/container-registry/short-lived-credentials', {
      body: { label },
    });
  }

  /** The organization's short-lived registry credentials that have not expired, without their secrets. */
  listRegistryCredentials() {
    return this.request<RegistryCredentialsList>('GET', 'v3', '/v3/container-registry/short-lived-credentials');
  }

  /** Revokes short-lived registry credentials. 204, or 404 when they are already gone. */
  deleteRegistryCredentials(id: string) {
    return this.request<unknown>(
      'DELETE',
      'v3',
      `/v3/container-registry/short-lived-credentials/${encodeURIComponent(id)}`
    );
  }

  /**
   * imageName is the image name only, e.g. "my-game-server": the API takes the
   * project from the token, and "<project>/<image>" is a 404. The route is
   * <path:image_name>, so a nested name keeps its slashes unencoded.
   */
  listRegistryTags(imageName: string, query: { page?: number; limit?: number } = {}) {
    const path = imageName.split('/').map(encodeURIComponent).join('/');
    return this.request<RegistryTagsResponse>(
      'GET',
      'v1',
      `/v1/container-registry/images/${path}/tags`,
      { query }
    );
  }

  /** Deletes one tag and, per the spec, the image it points to. Same
   *  image-name rules as listRegistryTags. */
  deleteRegistryTag(imageName: string, tag: string) {
    const path = imageName.split('/').map(encodeURIComponent).join('/');
    return this.request<RegistryTagDeleted>(
      'DELETE',
      'v1',
      `/v1/container-registry/images/${path}/tags/${encodeURIComponent(tag)}`
    );
  }

  // --- Relays -------------------------------------------------------------

  listRelaySessions() {
    return this.request<{ sessions?: RelaySession[]; total_count?: number }>('GET', 'v1', '/v1/relays/sessions');
  }

  revokeRelayUser(body: { session_id: string; authorization_token: number }) {
    return this.request<RelaySession>('POST', 'v1', '/v1/relays/sessions:revoke-user', { body });
  }

  createRelaySession(body: { users: Array<{ ip: string }>; webhook_url?: string }) {
    return this.request<RelaySession>('POST', 'v1', '/v1/relays/sessions', { body });
  }

  getRelaySession(sessionId: string) {
    return this.request<RelaySession>(
      'GET',
      'v1',
      `/v1/relays/sessions/${encodeURIComponent(sessionId)}`
    );
  }

  authorizeRelayUser(body: { session_id: string; user_ip: string }) {
    return this.request<RelaySession & { session_user?: RelaySessionUser }>(
      'POST',
      'v1',
      '/v1/relays/sessions:authorize-user',
      { body }
    );
  }

  deleteRelaySession(sessionId: string) {
    return this.request<unknown>(
      'DELETE',
      'v1',
      `/v1/relays/sessions/${encodeURIComponent(sessionId)}`
    );
  }

  // --- Matchmakers (v3) -------------------------------------------------

  listMatchmakers(query: ManagedInstanceQuery = {}) {
    return this.request<ManagedPage>('GET', 'v3', '/v3/managed-services/matchmaking/instances', { query });
  }

  getMatchmaker(id: string) {
    return this.request<ManagedInstance>('GET', 'v3', `/v3/managed-services/matchmaking/instances/${encodeURIComponent(id)}`);
  }

  createMatchmaker(body: ManagedInstanceBody, dryRun?: boolean) {
    return this.request<ManagedWriteResult>('POST', 'v3', '/v3/managed-services/matchmaking/instances', { body, query: dryRunQuery(dryRun) });
  }

  updateMatchmaker(id: string, body: Partial<ManagedInstanceBody>, dryRun?: boolean) {
    return this.request<ManagedWriteResult>('PATCH', 'v3', `/v3/managed-services/matchmaking/instances/${encodeURIComponent(id)}`, {
      body,
      query: dryRunQuery(dryRun),
    });
  }

  deleteMatchmaker(id: string, dryRun?: boolean) {
    return this.request<ManagedWriteResult>('DELETE', 'v3', `/v3/managed-services/matchmaking/instances/${encodeURIComponent(id)}`, {
      query: dryRunQuery(dryRun),
    });
  }

  startMatchmaker(id: string, dryRun?: boolean) {
    return this.request<ManagedWriteResult>('POST', 'v3', `/v3/managed-services/matchmaking/instances/${encodeURIComponent(id)}/start`, {
      query: dryRunQuery(dryRun),
    });
  }

  stopMatchmaker(id: string, dryRun?: boolean) {
    return this.request<ManagedWriteResult>('POST', 'v3', `/v3/managed-services/matchmaking/instances/${encodeURIComponent(id)}/stop`, {
      query: dryRunQuery(dryRun),
    });
  }

  restartMatchmaker(id: string, body: { config?: Record<string, unknown> }, dryRun?: boolean) {
    return this.request<ManagedWriteResult>('POST', 'v3', `/v3/managed-services/matchmaking/instances/${encodeURIComponent(id)}/restart`, {
      body,
      query: dryRunQuery(dryRun),
    });
  }

  regenerateMatchmakerTokens(id: string, dryRun?: boolean) {
    return this.request<ManagedWriteResult>('POST', 'v3', `/v3/managed-services/matchmaking/instances/${encodeURIComponent(id)}/regenerate-tokens`, {
      query: dryRunQuery(dryRun),
    });
  }

  /** The instance's URL and tokens. Secrets: the tool hands them to the developer only. */
  getMatchmakerAccess(id: string) {
    return this.request<Record<string, unknown>>('GET', 'v3', `/v3/managed-services/matchmaking/instances/${encodeURIComponent(id)}/access`);
  }

  /** The running instance's own OpenAPI document. */
  getMatchmakerOpenApi(id: string) {
    return this.request<unknown>('GET', 'v3', `/v3/managed-services/matchmaking/instances/${encodeURIComponent(id)}/openapi`);
  }

  listMatchmakerLocations() {
    return this.request<{ data?: ManagedLocation[] }>('GET', 'v3', '/v3/managed-services/matchmaking/locations');
  }

  listMatchmakerTemplates() {
    return this.request<{ data?: ManagedTemplateSummary[] }>('GET', 'v3', '/v3/managed-services/matchmaking/templates');
  }

  getMatchmakerTemplate(templateId: string) {
    return this.request<Record<string, unknown>>('GET', 'v3', `/v3/managed-services/matchmaking/templates/${encodeURIComponent(templateId)}`);
  }

  // --- Server browsers (v3) ---------------------------------------------

  listServerBrowsers(query: ManagedInstanceQuery = {}) {
    return this.request<ManagedPage>('GET', 'v3', '/v3/managed-services/server-browser/instances', { query });
  }

  getServerBrowser(id: string) {
    return this.request<ManagedInstance>('GET', 'v3', `/v3/managed-services/server-browser/instances/${encodeURIComponent(id)}`);
  }

  createServerBrowser(body: ManagedInstanceBody, dryRun?: boolean) {
    return this.request<ManagedWriteResult>('POST', 'v3', '/v3/managed-services/server-browser/instances', { body, query: dryRunQuery(dryRun) });
  }

  updateServerBrowser(id: string, body: Partial<ManagedInstanceBody>, dryRun?: boolean) {
    return this.request<ManagedWriteResult>('PATCH', 'v3', `/v3/managed-services/server-browser/instances/${encodeURIComponent(id)}`, {
      body,
      query: dryRunQuery(dryRun),
    });
  }

  deleteServerBrowser(id: string, dryRun?: boolean) {
    return this.request<ManagedWriteResult>('DELETE', 'v3', `/v3/managed-services/server-browser/instances/${encodeURIComponent(id)}`, {
      query: dryRunQuery(dryRun),
    });
  }

  startServerBrowser(id: string, dryRun?: boolean) {
    return this.request<ManagedWriteResult>('POST', 'v3', `/v3/managed-services/server-browser/instances/${encodeURIComponent(id)}/start`, {
      query: dryRunQuery(dryRun),
    });
  }

  stopServerBrowser(id: string, dryRun?: boolean) {
    return this.request<ManagedWriteResult>('POST', 'v3', `/v3/managed-services/server-browser/instances/${encodeURIComponent(id)}/stop`, {
      query: dryRunQuery(dryRun),
    });
  }

  /** Restarts with the current configuration: a server browser restart takes no new one. */
  restartServerBrowser(id: string, dryRun?: boolean) {
    return this.request<ManagedWriteResult>('POST', 'v3', `/v3/managed-services/server-browser/instances/${encodeURIComponent(id)}/restart`, {
      query: dryRunQuery(dryRun),
    });
  }

  regenerateServerBrowserTokens(id: string, dryRun?: boolean) {
    return this.request<ManagedWriteResult>('POST', 'v3', `/v3/managed-services/server-browser/instances/${encodeURIComponent(id)}/regenerate-tokens`, {
      query: dryRunQuery(dryRun),
    });
  }

  /** The instance's URL and tokens. Secrets: the tool hands them to the developer only. */
  getServerBrowserAccess(id: string) {
    return this.request<Record<string, unknown>>('GET', 'v3', `/v3/managed-services/server-browser/instances/${encodeURIComponent(id)}/access`);
  }

  /** The running instance's own OpenAPI document. */
  getServerBrowserOpenApi(id: string) {
    return this.request<unknown>('GET', 'v3', `/v3/managed-services/server-browser/instances/${encodeURIComponent(id)}/openapi`);
  }

  listServerBrowserLocations() {
    return this.request<{ data?: ManagedLocation[] }>('GET', 'v3', '/v3/managed-services/server-browser/locations');
  }

  listServerBrowserTemplates() {
    return this.request<{ data?: ManagedTemplateSummary[] }>('GET', 'v3', '/v3/managed-services/server-browser/templates');
  }

  getServerBrowserTemplate(templateId: string) {
    return this.request<Record<string, unknown>>('GET', 'v3', `/v3/managed-services/server-browser/templates/${encodeURIComponent(templateId)}`);
  }
}

// --- Managed services (v3): matchmakers and server browsers ----------------

/** `?dry_run=true` when set: the API checks the write and changes nothing. */
function dryRunQuery(dryRun: boolean | undefined): Record<string, string | undefined> {
  return { dry_run: dryRun ? 'true' : undefined };
}

export type ManagedInstanceQuery = {
  page?: number;
  limit?: number;
  /** Comma-separated statuses, e.g. "running,error". */
  status?: string;
  search?: string;
};

export interface ManagedInstanceBody {
  name: string;
  description: string;
  config: Record<string, unknown>;
  tier: string;
  location: { id: string } | null;
  service_version: string;
}

export interface ManagedInstance {
  id: string;
  name: string;
  status: string;
  desired_state?: string;
  [key: string]: unknown;
}

export interface ManagedPage {
  data?: ManagedInstance[];
  pagination?: { page: number; limit: number; total_items: number; total_pages: number };
}

/** A write's result: the instance, or with dry_run the transition it would make. */
export interface ManagedWriteResult {
  warnings?: Array<{ category?: string; path?: string | null; code?: string; message?: string }>;
  [key: string]: unknown;
}

export interface ManagedLocation {
  id: string;
  city?: string;
  country?: string;
  continent?: string;
}

export interface ManagedTemplateSummary {
  id: string;
  title?: string;
  description?: string;
}

// --- Response shapes (only the fields the tools actually surface) ----------

export interface AppRecord {
  name: string;
  is_active: boolean;
  create_time?: string;
  last_updated?: string;
}

export interface ListAppsResponse {
  applications?: AppRecord[];
  total_count?: number;
}

export interface AppVersionRecord {
  name: string;
  is_active?: boolean;
  req_cpu?: number;
  req_memory?: number;
  docker_repository?: string;
  docker_image?: string;
  docker_tag?: string;
  max_duration?: number;
  caching_percent?: number;
  force_cache?: boolean;
  verify_image?: boolean;
  time_to_deploy?: number;
  restart_policy?: string;
  termination_grace_period_seconds?: number;
  endpoint_storage?: string | null;
  /** Values are not surfaced; names only. */
  envs?: Array<{ key: string; value?: string; is_hidden?: boolean; is_secret?: boolean }>;
  ports?: Array<{ port: number; protocol: string; name?: string; tls_upgrade?: boolean }>;
  /** Registry login for pulling the image. The API returns the token in
   *  plain text here: read it for presence only, never pass it on. */
  private_username?: string | null;
  private_token?: string | null;
}

export interface ListVersionsResponse {
  versions?: AppVersionRecord[];
  total_count?: number;
}

export interface DeploymentPort {
  name: string;
  link: string;
  internal: number;
  external: number;
  protocol: string;
}

export interface DeploymentStatus {
  request_id: string;
  fqdn: string;
  public_ip: string;
  app_name: string;
  app_version: string;
  current_status: string;
  running: boolean;
  error: boolean;
  error_detail?: string;
  elapsed_time?: number;
  max_duration?: number;
  ports?: Record<string, DeploymentPort>;
  location?: { city?: string; country?: string; continent?: string };
  tags?: string[];
}

export interface ListDeploymentsResponse {
  data?: Array<{
    request_id: string;
    fqdn: string;
    public_ip: string;
    ready: boolean;
    start_time: string;
    ports?: Record<string, DeploymentPort>;
    tags?: string[];
  }>;
  total_count?: number;
}

export interface ContainerRegistry {
  project: string;
  /** Host, with its port if any and no scheme, as docker login takes it. */
  registry_host: string;
  quota_bytes: number;
}

export interface IssuedRegistryCredentials {
  /** 16 lower-case hex digits, to delete them with. */
  id: string;
  username: string;
  secret: string;
  project: string;
  registry_host: string;
  expires_at: string;
  label: string | null;
}

export interface RegistryCredentialsList {
  data: Array<{
    id: string;
    username: string;
    created_at: string | null;
    expires_at: string;
    label: string | null;
  }>;
}

export interface RegistryTagsResponse {
  data?: Array<{
    tag: string;
    last_push_at: string;
    artifact?: { image_hash?: string; size_mb?: number; deleted?: boolean };
  }>;
  count?: number;
  pagination?: { number?: number; has_next?: boolean; next_page_number?: number | null };
}

export interface RelayPort {
  port?: number;
  protocol?: string;
  link?: string;
}

export interface RelaySessionUser {
  ip_address?: string;
  latitude?: number;
  longitude?: number;
  authorization_token?: number;
}

export interface RelaySession {
  session_id: string;
  authorization_token?: number;
  status?: string;
  ready?: boolean;
  linked?: boolean;
  error?: string | null;
  session_users?: RelaySessionUser[];
  relay?: {
    ip?: string;
    host?: string;
    ports?: { server?: RelayPort; client?: RelayPort };
  } | null;
  webhook_url?: string | null;
}

/** One series: parallel arrays of labels, values and timestamps. */
export interface MetricSeries {
  labels?: string[];
  datasets?: number[];
  timestamps?: string[];
}

export interface DeploymentMetrics {
  cpu?: MetricSeries;
  cpu_throttle_rate?: MetricSeries;
  cpu_throttle_total?: MetricSeries;
  mem?: MetricSeries;
  network?: { receive?: MetricSeries; transmit?: MetricSeries };
  total?: {
    receive_total?: MetricSeries;
    transmit_total?: MetricSeries;
    disk_read_total?: MetricSeries;
    disk_write_total?: MetricSeries;
  };
}

export interface LocationRecord {
  city?: string;
  country?: string;
  continent?: string;
  administrative_division?: string;
  timezone?: string;
  latitude?: number;
  longitude?: number;
}

export interface LocationsResponse {
  locations?: LocationRecord[];
  messages?: string[];
  total_count?: number;
  pagination?: { number?: number; has_next?: boolean };
}

export interface BeaconsResponse {
  locations?: Array<{ host?: string; fqdn?: string; udp_port?: number; tcp_port?: number; location?: LocationRecord }>;
  count?: number;
}

export interface RegistryTagDeleted {
  deleted_tag?: string;
  artifact?: { artifact_deleted?: boolean; size_mb?: number; remaining_tags?: string[]; image_hash?: string };
}

export interface DeploymentLogs {
  logs?: string;
  crash_logs?: string | null;
  crash_data?: { exit_code?: number; message?: string; restart_count?: number } | null;
  logs_link?: string | null;
}
