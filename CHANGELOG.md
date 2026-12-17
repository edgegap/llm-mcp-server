# Changelog

Published versions of `@edgegap/mcp`, which also run on the hosted endpoint at `mcp.edgegap.com`. Dates are npm publish dates. Versions merged but never published (0.5.8, 0.6.0, 0.8.0) shipped as part of the next release. Older entries are summarised from the commit history.

## 0.26.1

- API v3 audit: registry, matchmaker and server browser tools already call `/v3/container-registry` (short-lived credentials, `secret`), `/v3/managed-services/matchmaking/...` and `/v3/managed-services/server-browser/...` (instances, start, stop, restart, access, regenerate-tokens, templates, locations), and take `service_version` from the templates (matchmaker 3.3.3, server browser 1.3.1 today). Registry tags stay on `/v1/container-registry/images/...`, which has no v3 route.
- `edgegap_update_app_version` (registry login refused) and `edgegap_wait_for_deployment` (image pull failed) no longer send registry.edgegap.com images to the dashboard for a registry login: they say to create a new version with `edgegap_create_app_version`, which pulls with the organization's own registry login. An update cannot switch an existing version to that login. Other registries keep the dashboard step. Covered by `test/errorreview.mjs`.

## 0.26.0

- `edgegap_get_registry_credentials` issues short-lived push credentials for every API token and for Edgegap sign-in, through the API's container registry routes. It used to work only with the Unity/Unreal plugins' quick-start token and answered everyone else with steps to copy the login from the dashboard. Each call issues a new set that the registry refuses 24 hours later; the result adds `credentials_id`, `expires_at` and `label`, and its `next_step` has the agent delete the set once `edgegap_list_registry_tags` confirms the push. New optional `label` names the set (the agent's session or machine; default: the MCP client name and the time), checked locally (1 to 64 printable characters) before anything is sent. New `dry_run`. No registry, the limit of 100 active sets, a refused label and the rate limit each get their own explanation.
- New tools: `edgegap_get_registry` (the registry's host, project and quota, or `not_configured`), `edgegap_create_registry` (safe to repeat), `edgegap_list_registry_credentials` (active sets by label, never their secrets) and `edgegap_delete_registry_credentials` (by id; an expired or deleted set is `not_found`, not an error).
- Hosted server, Edgegap sign-in: `edgegap_get_registry_credentials` needs a sign-in with `registry:write`, as do creating the registry and deleting credentials; the two reads need `registry:read`. A sign-in without it is asked to approve it (step-up). The tool no longer works signed out, and `edgegap_context` no longer lists it among the tools that need no account.
- A 429 from the registry routes gives the API's `Retry-After` and says to call once, not in a loop.
- `npm run sync-scope-catalogue` takes `--service` for each service that serves the public API and keeps only their routes: the API's catalogue export also lists internal services' routes, which no tool calls.
- `edgegap_create_app_version` and `edgegap_update_app_version` say never to use the short-lived push credentials as a version's registry login. Texts that sent agents to the dashboard for the Edgegap registry login now say images on registry.edgegap.com need none.

## 0.25.1

- Server instructions: the golden path says the Edgegap Unity plugin does steps 1-3 (build, Dockerfile, push) for Unity projects, as `edgegap-unity` already does, so an agent that skips the skill no longer hand-writes a Unity Dockerfile.
- `edgegap_generate_dockerfile` for Unreal now runs the packaged server binary directly (`<Project>/Binaries/Linux/<Module>Server` from `Packaged/LinuxServer`) with the project name, `-log`, `-port`, `-stdout` and `-FullStdOutLogOutput`, matching the `edgegap-unreal` skill and the Unreal SDK's build panel. Flags already in `launch_args` are not repeated. A `.sh` executable still gets the CRLF fix, with a note that a script that doesn't `exec` swallows the SIGTERM Edgegap sends on stop. `executable` takes a relative path inside `build_path`; `..` and absolute paths are refused.
- The validator's CRLF hint no longer names `StartServer.sh`.
- Covered by `test/newtools.mjs` (Unreal defaults, no duplicated launch args, `.sh` warning, path escape refused) and the tool snapshot.

## 0.25.0

Skills pack 0.51.0: four skills now live inside the skill that covers them (33 skills become 29), with nothing removed.

- `edgegap-server-design` and `edgegap-local-testing` are guides in `edgegap-containerize`, `edgegap-fusion-simplefps` in `edgegap-fusion`, `edgegap-eos-voice` in `edgegap-unreal` (`guides/<name>/GUIDE.md`).
- The old names keep working: `edgegap_get_skill` with an old name, and `edgegap-skill://<old name>/...` URIs, serve the guide and its files from the new skill, with a note naming the skill to load next time.
- A guide served by `edgegap_get_skill` lists its own files, relative to its folder.
- `edgegap_update_skills` reports hand-copied folders of a merged skill (and merged names in `installed_versions`) as `retired_skills`, with what holds them now: updating cannot fix them, so the developer deletes the folder and installs the new skill.
- Server instructions: Simple FPS routes to `edgegap-fusion` and EOS voice chat to `edgegap-unreal`. One prompt per skill, so the four old prompts are gone.

## 0.24.0

Matchmakers and server browsers, on the local and hosted servers.

- 26 new tools, 13 per service: `edgegap_list_matchmakers`, `edgegap_get_matchmaker`, `edgegap_list_matchmaker_templates`, `edgegap_list_matchmaker_locations`, `edgegap_get_matchmaker_openapi`, `edgegap_create_matchmaker`, `edgegap_update_matchmaker`, `edgegap_start_matchmaker`, `edgegap_stop_matchmaker`, `edgegap_restart_matchmaker`, `edgegap_delete_matchmaker`, `edgegap_regenerate_matchmaker_tokens` and `edgegap_get_matchmaker_access`, and the same with `server_browser` for server browsers.
- On these tools, `dry_run: true` has Edgegap check the call: it runs the same validation as the real write, changes nothing, and returns the request with what it would do (`transition`) and any `warnings`. Stop, restart, delete and token replacement need `confirm: true`; without it they return that check as a preview.
- Signed in, they need the new `matchmaker:read`/`matchmaker:write` and `server_browser:read`/`server_browser:write` scopes; the URL and tokens need the write scope. With `EDGEGAP_READ_ONLY=1`, the writes and the access tools are hidden.
- With `EDGEGAP_APP_ALLOWLIST` set, matchmaker create, update and restart refuse a configuration whose profiles deploy an application outside the list, before anything is sent.
- `edgegap_build_matchmaker_config` is removed. Start from `edgegap_list_matchmaker_templates`, then `edgegap_create_matchmaker` with `dry_run: true`.
- Validation errors list every refused field (up to 3000 characters, was 600).
- The instructions point to the templates tools instead of the removed builder.

## 0.23.0

Hosted server (`mcp.edgegap.com`) only, following the support agent's new contract of 2026-12-02.

- The support tools now tell the support agent who is asking with the developer's own access token, sent in `X-Edgegap-User-Token` beside the service key and verified by the support agent against `auth.edgegap.com`. `X-Edgegap-Org` and `X-Edgegap-User` are no longer sent (the support agent ignores them, so since its 2026-12-02 deploy a signed-in question was answered as signed out). Signed out, no token is sent. The token is never in a request body, a log or a result.
- New tool `edgegap_open_ticket`: asks Edgegap support to open a ticket for its staff, or to add to the ticket of a conversation that has one (`request`, optional `context_id`, `contact_email` and `dry_run`). It needs a sign-in. `edgegap_ask_support` never opens a ticket.
- `edgegap_ask_support` conversations have memory: with a `context_id`, support has the earlier exchange (its last 12 turns), so a follow-up only needs what is new, and after a "clarify" the next call is read as the answer to its questions. The description and next steps say so, replacing 0.22.1's "restate the question".
- The `context_id` is now the support agent's own id, with no seal from this server: the support agent decides whose conversation it is. A conversation started signed out can be continued after signing in, and from then on belongs to that person and organization.
- A `context_id` the support agent does not have for the caller (error `-32050`) reads as "start over without context_id", saying when it expired after 30 idle days. A `context_id` returned before 2026-12-02 gets that answer.
- A "clarify" result has `missing`: what support needs, each with the tool that usually has it (`edgegap_list_deployments`, `edgegap_get_deployment`, `edgegap_get_deployment_logs`, `edgegap_get_app_version`, `edgegap_list_locations`) or "the developer".
- Signed in, a 401 from the support agent now reads as "sign in again" and a 403 as a sign-in with no organization, instead of a problem on Edgegap's side.
- No change to the local server's tools or instructions.

## 0.22.1

- `edgegap_ask_support`: the description and the "clarify" next step no longer say a follow-up with a `context_id` only needs what is new. A follow-up restates the question and quotes the part of the earlier answer it is about; the `context_id` ties the calls to one conversation.
- No change to the local server's tools or instructions.

## 0.22.0

- `edgegap_ask_support` keeps a conversation going: its result has a `context_id`, and passing it back as the new optional `context_id` parameter continues that conversation with the support agent (the A2A `contextId`), so a follow-up or the answer to a "clarify" only needs what is new. Without it a call starts a new conversation, as before.
- A `context_id` only works for the organization it was returned to (or signed out, for a conversation started signed out): it carries a seal this server checks before anything is sent, and one from elsewhere is refused with a message saying to start again without it.
- No change to the local server's tools or instructions.

## 0.21.0

- New on the hosted server (`mcp.edgegap.com`): `edgegap_search_docs` searches the Edgegap documentation and returns the matching passages with links to their sections, and `edgegap_ask_support` asks Edgegap's support agent a question (A2A `message/send`) and returns its answer with its sources. Both work signed out; signed in, the support agent also draws on what it knows about the organization. The server calls the support agent with its own service key and the organization and user of the verified token; the developer's access token is never sent there. Registered only when the Worker has the `SUPPORT_AGENT_KEY` secret. The local server and the Docker image do not have them.
- The hosted server publishes its [MCP Server Card](https://github.com/modelcontextprotocol/ext-server-card) at `/mcp/server-card`, the same card at `/.well-known/mcp.json` and `/.well-known/mcp/server-card.json`, and an AI Catalog pointing at it at `/.well-known/ai-catalog.json`, so clients and scanners can find how to connect before connecting.
- `/.well-known/agent-card.json` on the hosted server redirects (302) to the support agent's A2A agent card.
- Dependencies: `cross-spawn` 7.1.2, `hono` 4.13.23 and `@hono/node-server` 2.1.11 (transitive, through the MCP SDK), for the advisories `npm audit` reported on 2026-12-01.
- No change to the local server's tools or instructions.

## 0.20.12

- Skills pack 0.50.1 (llm-agent-skills ed41ad7, edgegap/llm-agent-skills#89): `edgegap-grok` 0.1.1 records the verified matchmaker run for Crown Keeper (end-to-end test PASS, two browser tabs with Find match on one deployment) and how to add a profile to a shared matchmaker.
- No tool or instruction changes.

## 0.20.11

- Skills pack 0.50.0 (llm-agent-skills fd6b7b9, edgegap/llm-agent-skills#88): new skill `edgegap-grok` for browser games written by Grok on grok.com (one HTML file that plays in Grok's Preview pane) made online multiplayer, one server per match, verified on Edgegap with [netcode-sample-grok-crown-keeper](https://github.com/edgegap/netcode-sample-grok-crown-keeper). Routing updated in `edgegap`, `edgegap-chat-canvas`, `edgegap-vibe-coded` and `edgegap-samples`.
- Server instructions route "Grok game" to `edgegap-grok` (test/skills.mjs checks it).

## 0.20.10

- Skills pack 0.49.0 (llm-agent-skills 2fd489c, edgegap/llm-agent-skills#87): fixes from the 2026-11-27 end-to-end review of every public Edgegap sample (#78-#86): FishNet SDK 3.5.6 + plugin 3.2.2, NGO and PurrNet pinned versions, Nakama Godot direct-test join, `@edgegap/sdk` 1.2.0 in the browser templates, PlayFab MPS sample on main, new Fusion references for Tanknarok (Fusion 1) and Asteroids Simple (Fusion 2).
- No tool or instruction changes.

## 0.20.9

- Hosted server: opening `mcp.edgegap.com` or `mcp.edgegap.com/mcp` in a web browser now shows a short help page (the connector URL to paste into Claude, ChatGPT, Cursor or another MCP client, and a link to the setup guide) instead of "Not found" or 405. Only GET/HEAD to `/` or `/mcp` that ask for `text/html` and not `text/event-stream` get it; MCP clients are unchanged.
- Covered by a unit test (`wantsHelpPage`) and `test/worker-oauth.mjs` (HTML on `/` and `/mcp`, SSE GET still reaches the MCP handler, other paths still 404).

## 0.20.8

- Skills pack 0.48.0 (llm-agent-skills 6ffd7da):
  - 0.47.0 (edgegap/llm-agent-skills#69): `edgegap-nakama` 0.3.0 follows the Edgegap Fleet Manager for Nakama to Nakama 3.42.0 and its `EdgegapConfig` constructor; the template built for the previous plugin no longer compiled.
  - 0.48.0 (edgegap/llm-agent-skills#70): new `edgegap-html5` skill for HTML5 2D games (Phaser, canvas), from netcode-sample-html5-phaser.
- Server instructions route HTML5/Phaser 2D games to `edgegap-html5`, with shorter wording elsewhere to stay under 4096 characters.
- `scripts/sync-skills.mjs` bundles `.ps1` text files.
- Covered by the skills tests (the new link resolves, instructions under the limit) and the tool snapshot.

## 0.20.7

The MCP registry entry is now `com.edgegap/mcp`, matching the hosted endpoint `https://mcp.edgegap.com/mcp`; `package.json` `mcpName` follows. Versions up to 0.20.6 stay under `dev.edgegap/mcp`. Checked in `test/package.mjs`.

## 0.20.6

The hosted endpoint is `https://mcp.edgegap.com/mcp`. The README, analytics notes, Worker install notes and bug-report form no longer mention the retired `mcp.edgegap.dev`, so MCP directories that copy them pick up the current URL. Checked in `test/package.mjs`.

## 0.20.5

Skills pack 0.46.0 (llm-agent-skills #77): every skill and both skills plugins (Claude Code, Codex) connect to the hosted server with Edgegap sign-in instead of an API token; the token stays for the local server, backends and CI. README: the Codex section leads with the Edgegap Codex plugin (`codex plugin add edgegap@edgegap`, then `codex mcp login edgegap`), checked with Codex CLI 0.172.0 on 2026-11-26.

## 0.20.4

- Every tool repeats its title in `annotations.title`. Anthropic's connector directory portal reads the display name from there and flagged all tools as missing a title. Checked in `test/snapshot.mjs`.

## 0.20.3

- Tools that change or remove existing data now say so: `edgegap_update_app`, `edgegap_update_app_version`, `edgegap_tag_deployment` and `edgegap_link_pull_profile` carry `destructiveHint: true`, as Anthropic's connector directory asks, so clients can ask before running them.
- Tool descriptions describe what each tool does and nothing more: prices and "recommended" wording are gone from `edgegap_context`, `edgegap_deploy`, `edgegap_list_fleet_hosts` and `edgegap_build_matchmaker_config`, and the skill tools no longer tell the agent when to load a skill. The egress terms are still in `edgegap_context`'s result.
- `test/snapshot.mjs` checks both rules.

## 0.20.2

- `edgegap_generate_dockerfile` no longer pins the non-root user to uid 1000 (`RUN id -u server >/dev/null 2>&1 || useradd -m server`). Official `node` images already use uid 1000, so the generated Dockerfile failed to build on them (exit code 4). Covered in `test/newtools.mjs`.
- `edgegap_validate_server_config`'s fix for a root Unreal container no longer suggests a fixed uid.

## 0.20.1

- The hosted Worker on `mcp.edgegap.com` and `mcp.edgegap.dev` switches to OAuth mode: developers sign in with Edgegap, and an API token sent in the `Authorization` header gets a 401 saying to remove it and connect again, or to use the local server.
- One Worker serves OAuth on several hostnames: `MCP_RESOURCE_URL` takes a comma-separated list, one URL per custom domain, and each request uses the one on its own origin for its RFC 9728 metadata, its `WWW-Authenticate` challenge and the token's `aud` check. A request on any other origin gets the first. Covered in `test/oauth.test.mjs`.
- README install instructions sign in instead of pasting a token (Claude Code, Codex, claude.ai and Claude Desktop connectors, Cursor, VS Code, `mcp.json`, and the install buttons), with API tokens kept for the local server and the Docker image. The MCP registry entry (`server.json`) no longer declares an `Authorization` header for the remote.

## 0.20.0

- Hosted Worker: OAuth mode, for Edgegap's OAuth sign-in. With `OAUTH_MODE` `"1"` the Worker is an OAuth resource server: it serves RFC 9728 metadata (`/.well-known/oauth-protected-resource/mcp`, scopes `apps:read deployments:read locations:read registry:read`, the member defaults), verifies access tokens against the issuer's JWKS (RS256 and `typ: at+jwt` only, a `kid` from the JWKS, `iss`, `aud` containing its own MCP URL, `exp`, `nbf`; the JWKS is cached 10 minutes, refetched on an unknown `kid` at most once a minute, fetched with a 5-second timeout, and not refetched for 10 seconds after a failure), and forwards the token unchanged to the API as `Authorization: Bearer`. Discovery and the no-account tools work signed out; an account tool signed out gets 401 with `resource_metadata` and the scopes to ask for, a token without the tool's scopes gets 403 `insufficient_scope` with the scopes held plus the ones needed, and an invalid token gets 401 `invalid_token`; an API token left in the client's config is told to remove the header and sign in, or to use the local server. Browser requests must come from an origin in `ALLOWED_ORIGINS`. The per-connection limit headers (`X-Edgegap-Read-Only`, `X-Edgegap-App-Allowlist`) narrow OAuth connections too.
- Scopes, one read and one write per resource (a `*:write` comes with its `*:read`): `apps:read` (list apps and versions, `edgegap_compare_versions` with `deployments:read`), `apps:write` (create, update and delete apps and versions; `edgegap_delete_app` and `edgegap_delete_app_version` also need `deployments:read` for their checks), `deployments:read` (list, status, metrics, container logs: `edgegap_get_deployment_logs`, `edgegap_search_deployment_logs`, `edgegap_fleet_health`), `deployments:write` (deploy, including to private fleet hosts, stop, tag, report), `locations:read` (locations, ping beacons), `fleets:read` (fleet hosts), `registry:read` (list tags), `registry:write` (delete tags), `storage:read`, `storage:write` (endpoint storage and pull profiles).
- Hidden in OAuth mode, because their API routes take no OAuth token: the six relay tools (relay profile auth). The OAuth instructions say relays need the local server and an API token. `edgegap_get_registry_credentials` needs no sign-in in OAuth mode: Edgegap sign-in hands out no registry credentials, so it answers the dashboard steps (Container Registry page, `docker login`, build, push) without calling the API. 40 tools are listed, each with `_meta.securitySchemes` (`noauth`, `oauth2` with the scopes its 401 asks for, or both) for clients that offer sign-in per tool.
- Errors in OAuth mode follow the API's error code: a 401 says to reconnect the server in the MCP client, `insufficient_scope` names the developer's role and the connection's approved access, `scoped_token_not_accepted` says the operation isn't available through sign-in, and `temporarily_unavailable` says to retry shortly. `edgegap_context` names the connection's organization and how to work in another one.
- Every tool states both `readOnlyHint` and `destructiveHint`; the snapshot test checks it.
- New wrangler environments `staging` (`mcp-staging.edgegap.dev`) and `beta` (`mcp-beta.edgegap.dev`), both in OAuth mode. `mcp.edgegap.dev` stays in token mode. The Edgegap API base URL is now a var, `EDGEGAP_API_URL`, defaulting to `https://api.edgegap.com`. Deploy runbook in the README.
- Analytics in OAuth mode: the distinct_id is the salted hash of the organization id from the token, and a `user_id` property holds the salted hash of its user, so users can be counted per organization. The raw ids are never sent.
- `npm run test:worker` now runs in CI.
- `worker/DECISION.md` explains why forwarding the access token to the API is a co-audience design, not token passthrough.
- `test/scope-contract.test.mjs` (in `npm test`) checks the tool-to-scope table against the API's scope catalogue (`spec/scope-catalogue.json`, refreshed with `npm run sync-scope-catalogue`): every route a tool's code calls requires a permission its scopes grant at their current versions, no-account tools call no route that needs a sign-in, each tool hidden in OAuth mode calls a route no OAuth token can call, and every scope the Worker names exists.
- Covered by `test/oauth.test.mjs` (in `npm test`) and `test/worker-oauth.mjs` (in `npm run test:worker`, on protocols 2025-06-18 and 2026-07-28).

## 0.19.17

Skills pack 0.45.1 (llm-agent-skills #75): `edgegap` no longer tells agents that a `token ` prefix in Codex's `EDGEGAP_API_TOKEN` is rejected. The hosted server accepts `Bearer token <uuid>` as well as `Bearer <uuid>` (checked 2026-11-25).

## 0.19.16

The hosted endpoint moves to `https://mcp.edgegap.com/mcp`. `https://mcp.edgegap.dev/mcp` keeps serving the same Worker with no redirect (MCP clients drop the POST or the `Authorization` header on a cross-host redirect), so existing configurations keep working.

- `worker/wrangler.jsonc` lists both custom domains, so a deploy attaches `mcp.edgegap.com` and never detaches `mcp.edgegap.dev`.
- README (install commands, Cursor and VS Code buttons), `server.json` (MCP registry remote; the registry name stays `dev.edgegap/mcp`), DESIGN, SECURITY, `worker/INSTALL.md` and `docs/analytics.md` use the `.com` URL.
- Hosted analytics: new `endpoint_host` property (the hostname the client connected to), to follow the move off the `.dev` URL. Covered in `test/worker-telemetry.mjs`.

## 0.19.15

Skills pack 0.45.0: Codex.

- llm-agent-skills #71 (0.44.0): the skills repo is a Codex plugin marketplace (`codex plugin marketplace add edgegap/llm-agent-skills`, `codex plugin add edgegap@edgegap`), with the hosted MCP server reading the token from `EDGEGAP_API_TOKEN`; `agents/openai.yaml` in every skill; `edgegap/assets/AGENTS.md`; `edgegap-chat-canvas` 0.3.1 loads in Codex again (a lone apostrophe in its description broke strict YAML parsers).
- llm-agent-skills #73 (0.45.0): the Codex worked example [netcode-sample-codex-slime-sumo](https://github.com/edgegap/netcode-sample-codex-slime-sumo) in `edgegap-vibe-coded` and the samples catalog; `EDGEGAP_API_TOKEN` holds the UUID only.

## 0.19.14

Backend guidance reaches every agent, not only those that load a skill. Tool descriptions were written for an agent operating Edgegap; an agent asked to write backend code (an allocator polling `/v1/status` for thousands of deployments) could skip `edgegap-deployments-api` and ship code that gets constant 429s.

- Server instructions: a backend paragraph (track deployments with webhooks, not status polling; Status and Context share 20 req/s for the whole organization, deploy 40/s, list 10/s; webhooks are not retried or signed, so polling stays a fallback and the URL carries a per-match secret; Ready is not "players can connect"; the token stays in the backend), and a route to `edgegap-deployments-api`. To stay under 4096 characters, the skill list gives the URI pattern once (`edgegap-skill://<name>/SKILL.md`) and routes by skill name.
- `edgegap_deploy` (and its `webhook_on_*` parameters), `edgegap_get_deployment`, `edgegap_wait_for_deployment` and `edgegap_list_deployments` state the limits and webhook rules; ready results say clients retry for up to a minute while the engine loads.
- `edgegap_context` returns `api_limits` (rate limits per organization and the webhook rules).
- Skills pack 0.44.1 (llm-agent-skills #72): the `edgegap` router and `edgegap-deployments-api` description route backend status polling to that skill.

Covered in `test/skills.mjs` (instructions carry the limits and the route, every routed name is bundled) and `test/newtools.mjs` (descriptions, `api_limits`).

## 0.19.13

`edgegap_create_app_version` and `edgegap_update_app_version` send secret-looking env vars with `is_hidden` only, the API's field for an encrypted value. The extra `is_secret` field added in 0.15.9 is no longer sent. `edgegap_get_app_version` still reports an env var as hidden when the API returns `is_hidden`, `is_secret` or the encrypted placeholder. Covered in `test/newtools.mjs`.

README: new "What Your Agent Can Build" section (engines, netcodes, game backends, AI game makers and hosting services covered by the bundled skills, each linked to its skill), and the Skills table now lists all 31 bundled skills. No code changes.

## 0.19.12

Skills pack 0.43.0 (llm-agent-skills #67): `edgegap-chat-canvas` 0.3.0 covers Gemini Canvas games, verified on Edgegap with https://github.com/edgegap/netcode-sample-gemini-bomb-tag, and recommends the prompt that worked first time there. The server instructions route "Claude/ChatGPT/Gemini chat game" to it. No tool changes.

## 0.19.11

Skills pack 0.42.0 (llm-agent-skills #66): `edgegap-chat-canvas` 0.2.0 covers ChatGPT games (one HTML file written on chatgpt.com), verified on Edgegap with https://github.com/edgegap/netcode-sample-chatgpt-turf-painters: the check and fix prompt for what the chat gets wrong, getting the exact file out, a server adapter for rules whose `step()` doesn't drive bots. The server instructions route "Claude artifact or ChatGPT game" to it ("Unity Matchmaker (UGS)" became "UGS Matchmaker" to stay under 4096 characters). No tool changes.

## 0.19.10

Skills pack 0.41.0 (llm-agent-skills #65): new skill `edgegap-chat-canvas` for games written in a chat as one HTML file, starting with Claude artifacts on claude.ai: the prompt that keeps the rules between `/* RULES:BEGIN */` and `/* RULES:END */`, the split script that copies them into the server's module, the online page, a direct `?server=` path and the optional matchmaker, verified on Edgegap with https://github.com/edgegap/netcode-sample-claude-star-snatch. The server instructions route "Claude artifact game" to it (a few routing labels got shorter to keep the instructions under 4096 characters); `edgegap`, `edgegap-vibe-coded` and `edgegap-samples` route there too. No tool changes.

## 0.19.9

Skills pack 0.40.0 (llm-agent-skills #64): wording across 23 skills, which state what was verified on Edgegap and give each check as a step to take. No tool changes.

## 0.19.8

Skills pack 0.39.1 (llm-agent-skills #63): wording only in `edgegap-manus` 0.2.2.

## 0.19.7

Skills pack 0.39.0 (llm-agent-skills #62): `edgegap-manus` 0.2.1 adds the optional Edgegap matchmaker (Find Match) to the Manus self-hosted path, verified end to end on Edgegap, with the public sample https://github.com/edgegap/netcode-sample-manus-orb-arena; `edgegap-samples` lists it.

## 0.19.6

Skills pack 0.38.0 (llm-agent-skills #61): `edgegap-manus` 0.2.0 adds path A for Manus Game Dev, which asks the user for a Manus Cloud Computer before it writes a multiplayer game. Manus can build a self-hostable Node.js server instead, and that server runs on Edgegap (verified 2026-11-20: Manus-built server and client, two browser tabs in one match, self-stop). The server instructions now route "Manus asking for a Cloud Computer" to `edgegap-manus`. The skills sync accepts `.cjs` files.

## 0.19.5

Fixes for the errors real agents hit on the hosted server (PostHog, 2026-10-20 to 11-19):

- `edgegap_update_app_version`: Edgegap's 400 "Image validation unsuccessful ... Unable to login" now says nothing was changed and how to fix it (`verify_image: false` plus the dashboard, or a registry login), as `edgegap_create_app_version` already did. Three organizations hit the raw 400.
- `edgegap_wait_for_deployment`: "Unable to pull image from registry" fails as `IMAGE_PULL_FAILED` and names the image reference and the version's registry login, without a log lookup that cannot succeed.
- `edgegap_get_deployment_metrics`: an ended deployment ("Deployment is terminated") is a normal `expired` result, a deployment too new for the API's default window is `not_ready`, and a `start_time` in the future is refused before sending (`end_time` in the future is dropped). These 422s no longer get the deploy capacity hint.
- `edgegap_get_deployment_logs`: a logs read that times out is a `not_ready` result that says to retry in 30 seconds.
- A 429 says how many seconds to wait. Edgegap's "Your plan allows you to create only 1 active deployments" is `QUOTA_REACHED` with the stop-a-deployment hint, not "this organization may not use this feature".
- Called without their required names, `edgegap_list_app_versions`, `edgegap_get_app_version` and `edgegap_get_skill` return what to pick from (`status: "needs_input"`) instead of an argument error. `limit` above 200 on `edgegap_list_locations` and `edgegap_list_ping_beacons` is clamped instead of refused.
- Hosted analytics: `qamcp`, `GlintbaseResearch` and `dollardollardollar-signals` are flagged `probe`; a failed call reports the status that failed it as `upstream_status`; this server's "Invalid arguments for edgegap_x" counts as `error_cause: validation`.
- Covered by `test/errorreview.mjs` (new, mock API), unit tests for the codes and `upstream_status`, the Worker telemetry test, and the tool snapshot.

## 0.19.4

- Skills pack 0.37.0 (llm-agent-skills d0a1df7, edgegap/llm-agent-skills#60): new skill `edgegap-browser-wasm` 0.1.0 for browser and WebAssembly games: the same WASM physics (Rapier) on an authoritative Node.js server and in the browser for client-side prediction, `wss://` with TLS Upgrade, the client on a CDN and a slim server image, and the exact Chrome/Edge messages for mixed content, certificate, TLS and port errors. From netcode-sample-threejs-rapier, verified locally 2026-11-18. `edgegap` 0.37.0, `edgegap-threejs` 0.3.7, `edgegap-samples` 0.1.7.
- The server instructions list the new skill. No tool changes. Covered by the skills tests and the tool snapshot.

## 0.19.3

- Skills pack 0.36.1 (llm-agent-skills c88b952, edgegap/llm-agent-skills#59): `edgegap-godot` 0.2.5. The GodotSteam Server reference now builds with the Edgegap Godot plugin's dock, as the sample does since 2026-11-18, with three Steam-specific settings: the export preset's exclude filter, the dock's Dockerfile path set to the project's Dockerfile, and a `.dockerignore` that sends only `build/`.
- No tool changes. Covered by the skills tests and the tool snapshot.

## 0.19.2

- Skills pack 0.36.0 (llm-agent-skills 707ae0a, edgegap/llm-agent-skills#58): `edgegap-fal` 0.2.0 leads with the way most fal.ai game makers work, a coding agent for the code and fal for the assets (fal MCP or the `genmedia` CLI), and keeps the fal Agent path. New references for the fal asset pipeline (concept image to rigged GLB, clips, sizes, Three.js loader pitfalls, no asset in the server image) and the Relic Rumble walkthrough; verified on Edgegap 2026-11-17 with netcode-sample-fal-relic-rumble. `edgegap` 0.36.0, `edgegap-vibe-coded` 0.1.4, `edgegap-samples` 0.1.6.
- No tool or instruction changes. Covered by the skills tests and the tool snapshot.

## 0.19.1

- Skills pack 0.35.1 (llm-agent-skills aa30540):
  - 0.35.0 (edgegap/llm-agent-skills#53): new `edgegap-fal` skill for games written by fal Agent (fal.ai), verified on Edgegap 2026-11-09 with netcode-sample-fal-orb-arena. CI templates build images without provenance/SBOM attestations, which failed image pulls (`edgegap-threejs` 0.3.6, `edgegap-manus` 0.1.9, `edgegap-troubleshoot` 0.2.4).
  - 0.35.1 (edgegap/llm-agent-skills#57): `edgegap-godot` 0.2.4 covers GodotSteam Server; Cocos extension links use `buildtool-cocos-plugin`; the samples catalog is rechecked.
- Server instructions route fal.ai games to `edgegap-fal`.
- Covered by the skills tests (the link resolves, instructions under 4096 characters) and the tool snapshot.

## 0.19.0

Operating a live game, not only shipping one:

- New `edgegap_fleet_health`: one call for "is anything wrong right now?" across running deployments (all, one application or one version): counts by status, deployments in error with their error detail, ones stuck starting for over 10 minutes, and totals per location and per version with unhealthy ones flagged. `check_crashes: true` adds restart counts and exit codes.
- New `edgegap_search_deployment_logs`: searches the container and crash logs of many running deployments at once and groups matching lines by error (timestamps, IDs and numbers stripped), with counts, the deployments that printed them and exit codes. Default pattern finds errors, exceptions, fatal signals and out-of-memory kills; `started_after` limits it to recent deployments; a regex is opt-in and refused with nested quantifiers.
- New `edgegap_compare_versions`: compares two versions of an application from their running deployments (errors, crash restarts, exit codes, and CPU and memory average/p95/peak against each version's requested resources) and spells out the differences, for a rollback decision.
- `edgegap_get_deployment_metrics` adds p95 per series and anomaly flags (spikes above mean + 3 sd, a rising trend such as a memory leak, CPU throttling), collected in a top-level `anomalies` list.
- `confirm` on destructive tools: `edgegap_delete_app`, `edgegap_delete_app_version`, `edgegap_delete_registry_tag`, and `edgegap_stop_deployment` on a running deployment without the `edgegap-mcp` tag, now send nothing unless `confirm: true`; without it they return `status: "confirmation_required"` with a preview to show the developer. **Behavior change** for agents that called these tools directly: they get the preview first. Stopping the agent's own deployments is unchanged.
- `EDGEGAP_APP_ALLOWLIST` now also covers `edgegap_stop_deployment`, `edgegap_tag_deployment` and `edgegap_report_deployment`: a deployment of an application outside the list is refused.
- Hosted endpoint and Docker image: the headers `X-Edgegap-Read-Only: 1` and `X-Edgegap-App-Allowlist: a,b` give a connection the local server's read-only mode and allowlist. They can only narrow the server's settings. The token stays organization-wide.
- Covered by `test/ops.mjs` (new), `test/newtools.mjs` (deletes pass `confirm: true`) and the tool snapshot. The new tools are mock-tested only.

## 0.18.0

- `edgegap_context` returns `pricing`: the egress terms, dated and with their source (edgegap.com/pricing.md). Private Fleet hosts include 6 TB of free egress per host per month (about 18 Mbps sustained), above which the Edge Cloud rate applies; Edge Cloud egress, and cloud overflow from a fleet, cost $0.10 per GB. Agents comparing hosting options get the terms without crawling the website.
- `edgegap_list_fleet_hosts` says each host includes 6 TB of free egress per month and overflow pays cloud egress.
- Skills pack 0.34.3 (edgegap/llm-agent-skills#56, 3295d15): `edgegap` and `edgegap-launch` state the egress terms and when a Private Fleet baseline removes most of the egress bill.
- Covered by `test/newtools.mjs` (context returns the egress terms) and the tool snapshot.

## 0.17.2

- Skills pack 0.34.2 (edgegap/llm-agent-skills#55, fd510ba): the LightNet relay sample (edgegap/server-sample-lightnet-relay) now runs in Unity WebGL builds over `wss://` (relay `relay-ws` port 7778, TLS Upgrade), verified on Edgegap 2026-11-09 for Mirror, FishNet, PurrNet and NGO. `edgegap-relays` 0.1.1 documents the WebGL build and its limits and scopes "WebGL can't open UDP sockets" to the managed relays; `edgegap-unity`, `edgegap-fishnet`, `edgegap-purrnet`, `edgegap-ngo` and the `edgegap-samples` catalog say the sample covers WebGL.
- Covered by the skills tests and the tool snapshot.

## 0.17.1

- Skills pack 0.34.1 (edgegap/llm-agent-skills#54, 05a0a74): fixes lines 0.34.0 missed that still had the developer add the registry login to a version for `registry.edgegap.com`. `edgegap-ngo` no longer says `edgegap_create_app_version` needs the registry username and token; `edgegap-playfab` and `edgegap-manus` no longer have the developer paste the login onto the version; `edgegap-unity` no longer claims the tool warns in `notes` about a missing login; seven hand-off lists drop "registry credentials on the app version"; the Unity plugin form step and the "Unable to pull image" troubleshooting rows (fishnet, godot, ngo, purrnet) point at a new version created without a login. 13 skills get a patch bump.
- Covered by the skills tests and the tool snapshot.

## 0.17.0

- `edgegap_create_app_version` sends `registry_profile: "Edgegap"` when the image is on `registry.edgegap.com` (or a staging `*-registry.edgegap.dev`) and no `registry_username`/`registry_token` is given. Edgegap then attaches the organization's own registry login, so versions no longer need the developer to paste the Container Registry login, and `verify_image: true` works without one. A login you pass still wins; other registries are unchanged. The result says which login the version got (`registry_login`), and the old "no registry login, pulls will fail (424)" note is gone. Verified on Edgegap 2026-11-04: without the field `verify_image` fails with `Unable to login with the given credentials`; with it the version verifies, deploys and serves traffic. The API takes the field on create only, so `edgegap_update_app_version` says to create a new version instead.
- `edgegap_get_registry_credentials` no longer puts the registry login in `for_create_app_version`, and its manual steps say to leave it out of `edgegap_create_app_version`.
- Skills pack 0.34.0 (edgegap/llm-agent-skills#52, b153756): 21 skills stop asking the developer to add the registry login to each version; `edgegap-deployments-api` documents the field and its errors.
- Covered by `test/newtools.mjs` (profile sent / not sent per registry and login, `verify_image`, credentials result) and `test/spec.mjs` (allowlisted until the field is in the published spec).

## 0.16.3

- Skills pack 0.33.1 (llm-agent-skills 37e976c, edgegap/llm-agent-skills#51): `edgegap-threejs` 0.3.3 fixes the idle timeout from 0.32.1, which dropped players who had only switched tabs (a hidden tab sends no input). If the other player then left, the whole server stopped. `net.js` sends a heartbeat every 5 s from a timer, `room.js` pings sockets and drops dead ones, and the recommended `IDLE_TIMEOUT_S` is 75 s. `edgegap-vibe-coded` 0.1.1 has the same recommendation. Verified on Edgegap 2026-11-04.
- Covered by the skills tests.

## 0.16.2

- Skills pack 0.33.0 (edgegap/llm-agent-skills#50, 9da8ecb): new `edgegap-vibe-coded` skill for single-player browser games made with an AI tool that should get online matches while solo play keeps working (game fit for network delay, getting the code out of Lovable, Bolt or v0, one shared rules file, a public demo with an always-on matchmaker). Worked example: Thin Ice Tussle, verified on Edgegap 2026-11-04. `edgegap-threejs` 0.3.2 and `edgegap-samples` 0.1.2 point to it.
- Server instructions route vibe-coded games to the new skill.
- Covered by the skills tests (the instructions link and resolve `edgegap-vibe-coded`) and the instructions-length test.

## 0.16.1

- Skills pack 0.32.1 (llm-agent-skills a56ace2):
  - 0.32.0 (edgegap/llm-agent-skills#48): `edgegap-unreal` on Edgegap's Unreal SDK, and new `edgegap-ugs-matchmaker`, `edgegap-cocos` and `edgegap-samples` skills.
  - 0.32.1 (edgegap/llm-agent-skills#49): `edgegap-threejs` 0.3.1. `IDLE_TIMEOUT_S` drops players who send nothing, so matches left open in closed or backgrounded tabs still stop. There's a quick-stop env set for matchmakers that stay up, and `tools/e2e.mjs` only counts a deployment as stopped after three failed requests in a row. Verified on Edgegap 2026-11-04 with Thin Ice Tussle.
- Server instructions route Cocos Creator, Unity Matchmaker (UGS) and sample-project questions to the new skills.
- Covered by the skills tests and the instructions-length test.

## 0.16.0

Lessons from turning a vibe-coded single-player Three.js game into online multiplayer through the MCP (edgegap/netcode-sample-threejs-vibe-coded, 2026-11-03).

- `edgegap_create_app_version` and `edgegap_update_app_version` take `restart_policy` (`never`, `on_failure`, `always`). The skills tell agents to set `never` on match servers, and no tool could. Creating a version without it now says so in `notes`. `edgegap_list_app_versions` and `edgegap_get_app_version` show the version's policy.
- Reads (GET) are retried once after a timeout, a network error, 429 or 502/503/504, waiting for `Retry-After` (at most 5 s, else 1 s). The hosted relay saw single `edgegap_list_app_versions` and `edgegap_get_deployment_logs` calls fail that way mid-session. Writes are never retried.
- Deployment statuses read `READY`, `TERMINATED`... instead of the API's `Status.READY`. The telemetry property `final_status` of `edgegap_wait_for_deployment` loses the prefix too.
- `edgegap_build_matchmaker_config` points browser and Node.js clients at the Edgegap JS SDK's `GroupAgent` and the engine skills' ready clients.
- Skills pack 0.31.0 (llm-agent-skills eaffdbf, edgegap/llm-agent-skills#47): `edgegap-threejs` 0.3.0 (keep a single-player game's solo mode by sharing one rules file with the server; e2e direct mode; CI image build and GitHub Pages templates; restart policy never; troubleshooting for idle test clients, hidden automated tabs, Pages on private repos), `edgegap-local-testing` 0.3.0 (`assets/parity.sh`, the whole local battery in one command), `edgegap-server-design` 0.2.1 and `edgegap-containerize` 0.2.3 (`restart_policy` through the MCP).
- Covered in `test/retries.mjs` (mock API).

## 0.15.9

- `edgegap_create_app_version` and `edgegap_update_app_version` now really hide secret-looking env vars (names with SECRET, TOKEN, PASSWORD, API_KEY...). They sent only `is_hidden`, which the API accepts but does not store, so the values stayed readable in the dashboard and the API. They now also send `is_secret`, the field the dashboard's Secret toggle writes, which encrypts the value. Checked against the live API on 2026-11-03. Covered in `test/newtools.mjs`. Versions created earlier keep their visible values: mark them Secret in the dashboard, or update the version's env through the MCP.

## 0.15.8

- Skills pack 0.30.0 (llm-agent-skills 7f8064c, edgegap/llm-agent-skills#46): new `edgegap-supabase` 0.1.0, Supabase as the game backend (anonymous sign-in, profiles behind RLS, a matchmaking Edge Function that holds the matchmaker token, game servers that verify Supabase access tokens with JWKS, results recorded through an Edge Function, Realtime leaderboard, cancel on page exit), verified on Edgegap 2026-11-03 with edgegap/netcode-sample-threejs-supabase. `edgegap-threejs` 0.2.1 points sign-in cases at it.
- Server instructions route Supabase backends to `edgegap-supabase`.
- Skill bundles may hold `.sql`, `.patch` and `.snippet` text files (`application/sql`, `text/x-diff`).
- Covered by the skills tests.

## 0.15.7

- Skills pack 0.29.0 (llm-agent-skills b16e040, edgegap/llm-agent-skills#44): the browser and Node.js templates use Edgegap's official JS SDK, `@edgegap/sdk` 1.1.0. `edgegap-threejs` 0.2.0 (Find Match through the SDK's `GroupAgent`, SDK loaded with an SRI hash, `ARBITRIUM_*`/`MM_*` parsing and self-stop through the SDK; verified on Edgegap 2026-11-02), `edgegap-colyseus` 0.4.0 (`Matchmaker.ts` wraps `GroupAgent`), `edgegap-matchmaking` 0.2.0 (names the Unity and JS SDKs, `ServerAgent` for Node backfill).

## 0.15.6

- `edgegap_get_app_version` reported `hidden: false` for env vars the dashboard marks Secret: the API can return that flag as `is_secret` (the spec's own example) with `is_hidden` false. An env var now counts as hidden when `is_hidden` or `is_secret` is set, or its value is the encrypted placeholder. Covered in `test/newtools.mjs`.
- Server instructions: the dedicated-vs-relay paragraph is shortened (relay results still carry the full trade-offs), bringing them from 3,964 to about 3,550 characters under the 4,096 limit, and they route host/client games to the new `edgegap-relays` skill.
- Skills pack 0.28.0 (llm-agent-skills 6669915, edgegap/llm-agent-skills#43): Lyra (`edgegap-unreal` 0.3.0), new `edgegap-relays` 0.1.0 (not yet run on a live Edgegap relay; points to the verified LightNet relay deployment), MpsSamples in `edgegap-playfab`, Unity Matchmaker's `EdgegapAllocator` in `edgegap-unity`/`edgegap-ngo`, the BR200 kit repo in `edgegap-fusion`.

## 0.15.5

- Skills pack 0.27.0 (llm-agent-skills 865ff95), which also brings 0.25.0 and 0.26.0:
  - `edgegap-colyseus` 0.3.0: Cocos Creator projects build, upload and test-deploy with the Edgegap Cocos extension 2.0 (edgegap/llm-agent-skills#41).
  - `edgegap-playfab` 0.3.0: join tokens so only matched players can join, Windows test clients after a plugin server build (edgegap/llm-agent-skills#39).
  - Unity plugin 3.2.2 no longer prints the environment (self-stop token) to deployment logs; `edgegap-nakama` 0.2.0 on Nakama 3.41.0; host/client Unity games pointed at the LightNet relay sample; `edgegap-unreal` 0.2.0 builds the server in Epic's container image without a source engine, with UE 5.8 and EOS-session pitfalls (edgegap/llm-agent-skills#42).
- Dev dependencies and docker/setup-buildx-action bumped (#60, #61).
- Covered by the skills tests.

## 0.15.4

- Skills pack 0.24.0 (llm-agent-skills 0476c49): `edgegap-colyseus` 0.2.0 covers Cocos Creator clients (SDK bundle for a 0.17 server, matchmaker wiring, porting 0.14 state callbacks, array `onChange` passing `(index, value)`), verified on edgegap/backend-game-sample-cocos-colyseus-tictactoe; `edgegap` routes Cocos + Colyseus games to it (edgegap/llm-agent-skills#40).
- Covered by the skills tests.

## 0.15.3

- Skills pack 0.23.1 (llm-agent-skills c8ffc2f), which also brings 0.23.0:
  - 0.23.0: the Unity skills build, push and deploy with the Edgegap Unity plugin (edgegap/llm-agent-skills#37).
  - 0.23.1: `edgegap-godot` 0.2.1 requires Edgegap Godot plugin 1.0.10, whose Dockerfile no longer prints the environment (`ARBITRIUM_DELETE_TOKEN` was in deployment logs) and runs Godot under tini (edgegap/llm-agent-skills#38).
- Covered by `test/tools.snapshot.json` and the skills tests.

## 0.15.2

- Server instructions fit in 4,096 characters (3,964 local, 3,954 hosted; were 4,998). Claude Code keeps only the first 4,096, so 0.15.1 agents there never saw the cost and cleanup rule, the guardrails (`dry_run`, no token in env vars, tags or URLs) or the credential rules. Those now come right after the skills line, before the dedicated server vs relay guidance and the golden path, and the wording is shorter (same rules; the relay guidance in `edgegap_create_relay_session` is shortened the same way). `test/skills.mjs` fails if either mode goes over the limit or loses those rules.
- Skills pack 0.22.2 (llm-agent-skills 5605908): every link points at the current repository names (llm-agent-skills, llm-mcp-server, the renamed samples and plugins), so none relies on a GitHub redirect; the private `open-match-demo` link is gone. The Nakama Go module path stays `github.com/edgegap/nakama-edgegap`.

## 0.15.1

- Skills pack 0.22.0 (llm-agent-skills 88e6db9): `edgegap-godot` 0.2.0 builds the server with the Edgegap Godot plugin (buildtool-godot-plugin) instead of a hand-written preset, Dockerfile and registry login, and its settings template class is now `EdgegapGameSettings` (the plugin declares `EdgegapSettings`). Covered by `test/tools.snapshot.json` and the skills tests.

## 0.15.0

- New `edgegap_delete_pull_profile` and `edgegap_delete_endpoint_storage`, so a test pull profile or storage can be cleaned up without the dashboard. One exact name per call, wildcards refused, `dry_run` supported. An Endpoint Storage with pull profiles is refused unless `max_pull_profiles` covers them, like `edgegap_delete_app` with `max_versions`. Neither touches the bucket. Covered by `test/newtools.mjs` and the spec parity check in `test/spec.mjs`.
- First release published to npm by the `Publish to npm` workflow (trusted publishing, with provenance).

## 0.14.2

Fixes from running the 0.14.0 tools against the live API (2026-10-28). Covered by `test/newtools.mjs`.

- `edgegap_deploy`: when the API refuses a deploy but leaves a deployment behind, the result no longer names deployments of the same version started in the minute before (it named a healthy one live). It notes the recent ones before sending and leaves them out.
- `edgegap_deploy` with `dry_run` now reads the version and runs the same checks as a real deploy (the `latest` tag, `max_duration` above the ceiling without `allow_long_running`, the agent deployment cap), and its notes give the auto-stop. Without a token in the session yet, it skips them and says so.
- `edgegap_deploy`: a 422 for `require_cached_locations` on a version without image caching now says to turn on `force_cache` (or drop the option) instead of blaming server allocation. The parameter's description says it needs `force_cache`.
- `edgegap_create_pull_profile`: `source` must start with `/` and have no trailing `/` (the API's pattern); the description's `"maps/"` example was wrong. Bad paths are refused before sending, with the corrected path.
- Version tools show the image as `repository/image:tag` instead of `repository/image/tag`.
- `edgegap_get_app_version` shows the version's `endpoint_storage`.

## 0.14.1

- `edgegap_build_matchmaker_config` leaves `expansions` out of the profile when there are no expansion stages, instead of emitting `"expansions": {}`. The key is optional, and the empty object read as a slot to fill in (review feedback on the NGO Boss Room sample). Covered by `test/unit.test.mjs`.
- Skills pack 0.21.1: the same empty `expansions` object is gone from every matchmaker template without an expansion stage.

## 0.14.0

Gameye parity (gameye-mcp 0.4.0, 2026-10-25) for everything that needs no Edgegap platform change, and CPU and memory on versions. Every new endpoint and body field is in the public API spec ([edgegap/openapi-specification](https://github.com/edgegap/openapi-specification) 966ccc3, identical to `spec/`), checked by `test/spec.mjs`. New tools are tested against a mock API only.

**Behaviour changes**

- `edgegap_deploy` refuses a version whose `max_duration` is unlimited or above `EDGEGAP_MAX_DURATION_MINUTES` (default 60), unless the agent passes the new `allow_long_running: true`; the description tells it to ask the developer first. Versions made outside the agent default to 1440 minutes, so deploying them now needs that flag.
- `edgegap_update_skills` with `apply: true` runs the skills CLI or `claude plugin update` only when the server was started with `EDGEGAP_ENABLE_SKILLS_UPDATE=1`; otherwise it lists the commands. Hand copies are still rewritten from the bundle.

**Security**

- The updaters `edgegap_update_skills` starts no longer inherit the server's whole environment, which included `EDGEGAP_API_TOKEN`. They get an allowlist (path, home, temp, locale, proxy, CA and npm settings), minus `EDGEGAP_*` and anything named like a token, secret, password, key or credential.
- The skills CLI is pinned: `npx -y skills@1.7.4 update …` instead of whatever is newest on npm.

**Limits**

- `EDGEGAP_MAX_DEPLOYS_PER_RUN` (default 20, local server only): deploys one process may send, failed ones included.
- `EDGEGAP_STOP_OWN_ONLY=1` (local, self-hosted and Worker): `edgegap_stop_deployment` refuses deployments without the `edgegap-mcp` tag.
- When the API refuses a deploy but still creates a deployment (seen live: a 422 "Not enough space on locations" left an ERROR deployment, 2026-10-28), the error names it so the agent can stop it.
- `edgegap_context` reports the new limits.

**New on `edgegap_deploy`**: `webhook_on_ready`, `webhook_on_error`, `webhook_on_terminated` (https only, no credentials, refused if they hold the token), `require_cached_locations`, and `private_host_ids`, which sends the same body to `POST /v2/private-fleets/deployments`.

**New tools** (10): `edgegap_tag_deployment` (the `edgegap-mcp` tag cannot be removed), `edgegap_report_deployment`, `edgegap_delete_app_version` and `edgegap_delete_app` (one exact name, refused while deployments run; an app with versions needs `max_versions`), `edgegap_list_fleet_hosts`, `edgegap_list_endpoint_storage`, `edgegap_create_endpoint_storage` (secret key masked in dry runs, never echoed), `edgegap_create_pull_profile`, `edgegap_link_pull_profile`. `edgegap_create_app_version` and `edgegap_update_app_version` take `endpoint_storage`. DESIGN.md's Scope and allowlist sections are updated.

**Skills pack 0.21.0** (llm-agent-skills 02f2b96, PR #32): agents check the installed skills once per conversation with `edgegap_update_skills`, and get guidance for every tool above.

**Repository**

- CI: actions pinned by commit SHA, a Windows job (build and the stdio tests), and an `npm audit --omit=dev --audit-level=high` job. Dependabot proposes npm and Actions updates weekly (the MCP SDK is left out: `agents` pins it).
- `npm run build` no longer calls `chmod` (`scripts/chmod-bin.mjs`), so it runs under cmd.exe.
- `.github/workflows/publish-npm.yml`: npm trusted publishing with provenance and an SBOM, run by hand for a tag. Unused until npmjs.com lists it as a trusted publisher; releases still go through `release.sh`.
- README: Windows notes, the new variables, tools and guardrails, Docker settings.

**CPU and memory on versions**

- `edgegap_update_app_version` takes `cpu_units` and `memory_mb` (sent as `req_cpu`/`req_memory`, which the public spec's `PATCH /v1/app/{app}/version/{version}` accepts). Both or neither, and memory at most twice the CPU units, as on `edgegap_deploy`; otherwise refused with nothing sent. The description no longer says resources cannot be changed on a version.
- `edgegap_deploy`'s per-deployment override is unchanged: `resources: {cpu_units, memory_mib}` per `DeploymentV2.resources`. Checked live 2026-10-28: a 512/1024 override on a 256/512 version deployed READY, and a 1024-vCPU override got 422 "Not enough space on locations", so the API reads the field rather than ignoring it.
- The 422 hint ("could not allocate a server") names the tool parameters `cpu_units`/`memory_mb` instead of the API's `req_cpu`/`req_memory`.
- Tests: `test/newtools.mjs` (PATCH body, both-or-neither and ratio refusals, description), `test/spec.mjs` (the new body fields are in the public spec).

## 0.13.3

- `edgegap_build_matchmaker_config`: an expansion that only repeats the initial `min_team_size` is left out, with a caution. Partial matches need no expansion: `min_team_size` below `max_team_size` allows them, and a short `ticket_expiration` (30s) keeps the wait short, while every expansion costs the matchmaker performance. The `expansions` parameter description says so. Covered in `test/unit.test.mjs`.
- Skills pack 0.20.0 (llm-agent-skills 5661d8b, PR #31): the `casual` templates drop the `15` s expansion that only repeated `min_team_size`, the guidance says partial matches come from min < max plus the 30 s expiration, and `edgegap-purrnet` 0.2.0 listens on 7777 instead of 5000.

## 0.13.2

- Instructions: after the golden path, suggest Edgegap's GitHub Action [edgegap/deploy-action](https://github.com/edgegap/deploy-action) for every later build (create the version from an existing one, smoke-test, promote), instead of repeating the steps by hand or writing Deploy API code for CI. Covered in `test/skills.mjs`.
- Skills pack 0.19.0 (llm-agent-skills 162d8ae): `edgegap-launch` 0.3.0 documents the action; the router, `edgegap-deployments-api`, `edgegap-containerize` and the Manus deploy guide send CI deploys there.

## 0.13.1

Hosted analytics fixes, found in the first day of 0.12.0 data. No tool behavior changes.

- Refusals (a token in an env var, the `latest` tag, the encrypted-secret placeholder, a wildcard stop) are recorded as `error_code: GUARDRAIL_REFUSED`. They were recorded as `VALIDATION_FAILED`, because the check looked for "Refused" at the start of the result, which begins with the `[api.edgegap.com]` host label.
- `client_name` and `client_version` are set on every event. The hosted server is stateless, so the SDK only knew the MCP client on the `initialize` request and most tool calls had no client name. Later requests now name the client from their `User-Agent` (`claude-code/2.1.310 (cli)` → `claude-code` 2.1.310); the new `client_name_source` says which: `client_info` or `user_agent`.
- Tests: `test/unit.test.mjs` (refusals after the host label), `test/reports.mjs` and `test/worker-telemetry.mjs` require `GUARDRAIL_REFUSED` exactly, and check the User-Agent fallback.

## 0.13.0

The Edgegap API never returns stored secrets: reading a version gives the literal string "This value is set and encrypted" for `private_username`, `private_token` and every secret env value (found 2026-10-26). An agent that copied a version's settings sent the placeholder back, it replaced the real login, and image pulls failed with "Unable to login".

- `edgegap_create_app_version`, `edgegap_update_app_version` and `edgegap_deploy` refuse a registry login or env value equal to that placeholder (any case, surrounding spaces ignored), with nothing sent. The error says where the real value comes from (the dashboard's Container Registry page, or the developer) and, for updates, to leave the registry fields or `env` out to keep the current ones.
- `edgegap_list_app_versions`' description no longer says to "copy settings from a working version": only non-secret settings. The create and update descriptions mention the placeholder too.
- Skills pack 0.18.0 (llm-agent-skills 85321a2): agent rules, the API reference and the Colyseus and Manus deploy references say to copy only non-secret settings.
- Tests: `test/newtools.mjs` (refusals on all three tools, dry run included, and a value merely containing the text still sent) and `test/unit.test.mjs` (`isEncryptedPlaceholder`).

## 0.12.0

From a review of the first 12 days of hosted traffic: empty organizations should get a next step instead of an error, and analytics should say why a call failed instead of leaving it to guesswork.

**Empty and "not set up" states are results, not errors.** Each comes back with `status` and a `next_step`:
- `edgegap_list_apps`, `edgegap_list_app_versions`, `edgegap_list_deployments`, `edgegap_list_relay_sessions`: `status: "empty"` with what to do next (create an application, register a version, nothing left to stop...).
- `edgegap_list_relay_sessions` for an organization without relays (403): `status: "not_configured"`, no sessions, nothing billing.
- `edgegap_list_registry_tags`: an image never pushed is `status: "not_found"` with the push steps and the Docker Hub/GHCR path (was an error); one with no tags is `"empty"`; a token that cannot read the registry (403) is `"not_configured"`.
- `edgegap_get_deployment_logs` asks the status endpoint why there are no logs: the deployment does not exist in this organization (still an error, `DEPLOYMENT_NOT_FOUND`), has not started yet (`"not_ready"`, wait first), or has stopped and its logs went with it (`"expired"`, with the `error_detail` Edgegap kept).
- `edgegap_get_registry_credentials`' manual steps carry a `next_step` too: ask for the dashboard login or use another registry, and do not call it again. Its description and `edgegap_list_registry_tags`' say that Docker Hub, GHCR and other registries work with `edgegap_create_app_version`.

**Every step says what comes next.** `next_step` on list results, `edgegap_get_deployment` (connect, wait, or read the logs), `edgegap_create_app_version` (the exact deploy), `edgegap_stop_deployment` (confirm nothing is left). `edgegap_wait_for_deployment`:
- ready: a `cost_reminder` with the exact `edgegap_stop_deployment` call, and the address in `next_step`;
- failed: says not to redeploy the same version unchanged, and when it could not read logs, names the `edgegap_get_deployment_logs` call to try;
- timed out: the current status, and "call again, do not deploy a second server";
- sends MCP progress notifications while it polls, when the client asks for them.

**Errors the agent can fix.** API validation detail (`details`) is passed through with secrets masked, so a duplicate version name or a bad port reads as such. A quota or plan limit says which limit and to raise it on the Billing page instead of suggesting a new token.

**Fewer refusals before the API is called.** `limit` on the list tools, `max_characters` on `edgegap_get_deployment_logs` and `timeout_seconds` on `edgegap_wait_for_deployment` are clamped into range instead of refused (their ranges moved from the schema to the descriptions; any value accepted before is accepted now). `edgegap_build_matchmaker_config` without a token builds the config and says the version was not checked, instead of failing.

**Onboarding without a token.**
- `edgegap_context` reports `token_status` (present, accepted, rejected, absent, or a client-issued credential, with what to do), the token's last four characters to find it on the tokens page, and `works_without_token`. New optional `check_token: true` makes one read-only call to confirm Edgegap accepts the token; without it the tool still makes no API call.
- Token messages, local and hosted, give the sign-up link and list the tools that work without a token.
- `edgegap_get_skill` suggests the skill that was probably meant ("unity" → `edgegap-unity`).
- New prompt `deploy-game-server` ("Deploy my game server to Edgegap"): the obvious place to start. It finds the engine and netcode, loads the matching skill and walks the golden path, cleanup included.
- Unity `.meta` files are no longer listed in skill file indexes (one session read `EdgegapSettings.cs.meta` 14 times). They stay in the bundle and readable by exact path: the PurrNet skill asks agents to copy one.

**Hosted analytics** (`docs/analytics.md` has the full list and the real-user definition):
- Every `$mcp_tool_call` carries `tool_name`, `success`, a stable `error_code`, a sanitized `error_message` (token, argument values and credential-shaped strings masked, 300 characters), `failed_stage` (`pre_flight`/`upstream`/`post_process`), `upstream_status`, `upstream_calls`, `latency_ms`, `org_id_hash`, `is_internal`, `client_name`/`client_version`, `transport` and `server_version`, plus tool facts: `skill_name`, `wait_for_deployment`'s `outcome`/`final_status`/`poll_count`/`timeout_ms_configured`, the validator's `validation_result`/`issue_count`, a salted `request_id_hash` on deploy, wait and stop, matchmaker config shape, empty-state `result_state`.
- New events: `mcp_session_started` on initialize, and `mcp_milestone_*` for each golden-path step (registry credentials, image pushed, app found or created, version created, deployment ready, deployment stopped). `$mcp_prompt_get` adds `prompt_name`.
- `is_internal` comes from the new `TELEMETRY_INTERNAL_IDS` Worker variable; `npm run telemetry:id` prints a token's id. `is_probe` flags tokenless scanner traffic and made-up tool names.
- The README's analytics paragraph says what changed: a sanitized error message is now sent on failed calls.
- Skills pack 0.17.0 (llm-agent-skills `ec626ec`, 22 skills): agent rules for empty states, the registry, token problems, waiting and cleanup, matching this release. Includes 0.16.0's new `edgegap-matchmaking` skill (matchmaking design, parties, regions, backfill, third-party matchmakers), now routed in the server instructions.
- README: install snippets for Cursor, VS Code and Windsurf, the six skills missing from the table, and troubleshooting for empty states and starting without a token.

## 0.11.0

- `edgegap_update_app_version` takes `ports` and `env`. Edgegap's spec (2026.10.23) now says updating them **replaces all current values**, so the description, the parameters and the result all say so. `env` gets the same token refusal and secret-name hiding as create; `ports` gets the same `tls_upgrade` check.
- `edgegap_deploy`'s `cpu_units`/`memory_mb` override is documented by Edgegap now (v2 `DeploymentV2.resources`), so the "may be ignored" warning is gone. Passing only one of the two is refused instead of silently dropped, memory over twice the CPU is refused locally, and the result reports the `resources` that were sent.
- `spec/` refreshed to the latest Edgegap specs (v1 2026.10.23, v2 2026.08.05).
- Lighter connection:
  - `edgegap_list_skills` and `edgegap_get_skill` no longer repeat the engine-to-skill routing; the server instructions carry it once.
  - Resources list each skill's `SKILL.md` only (21 instead of 257). Every other file is read through the new `edgegap-skill://{skill}/{+path}` template, on the local and hosted servers alike.
- Output schemas on 14 tools: context, apps and versions, locations and beacons, deploy, deployments, metrics, registry tags, relay sessions, and the config validator. They're loose (optional fields, extra fields allowed), so they document the result rather than reject it. Results also leave out `null` fields.
- Bad arguments get the API host label like every other result, one plain line per problem ("version: missing (required)", "application: must be string (got number)"), and the tool's required and optional parameters. Errors the SDK raises itself now go through the token scrub too.
- The repository is `edgegap/llm-mcp-server`: `package.json`, `server.json` and the README use the new name. The Docker image is published as `ghcr.io/edgegap/llm-mcp-server`, and still as `ghcr.io/edgegap/edgegap-mcp` for existing hosts.
- The MCP registry entry has an icon (the repository's `icon.png`).
- Dependencies: `zod` ^4.6.7, plus `body-parser` 2.4.0 and `fast-uri` 3.1.9 in the lockfile, for GHSA advisories (zod memory exhaustion, body-parser DoS, fast-uri URI spoofing). They affected the Docker image, the hosted Worker and the `.mcpb` bundle, which install from the lockfile. `npx` installs already resolved the fixed versions. `npm audit --omit=dev` is clean. Dev-only `wrangler` 4.152.0 still carries a Cloudflare-pinned `undici` advisory.

## 0.10.0 (2026-10-22)

From a review of the hosted server's PostHog errors: several "errors" were expected answers, and some real ones did not say what to do.

- `edgegap_get_registry_credentials` with a regular API token returns the manual steps as a normal result (`status: "manual_steps_required"`, `credentials_returned: false`), not an error. Every regular-token developer was counted as a failed call, and some agents retried.
- A 403 now gets an explanation: for relay tools, that the organization cannot use relays (the token is fine, a new one will not help); for any other tool, that the feature or resource is not available to this organization. Before, agents saw only "You are not authorized to access this resource".
- `edgegap_wait_for_deployment` puts the tail of the container logs in its failure message. A failed deployment is cleaned up quickly, so a separate `edgegap_get_deployment_logs` call often found nothing.
- `edgegap_wait_for_deployment` running out of time is no longer an error: it returns the deployment with `ready: false` and says to wait again or stop it.
- `edgegap_stop_deployment` is idempotent as declared: stopping a deployment that is already terminated returns `already_stopped`, and one Edgegap no longer knows returns `not_running` (it says the request_id may be wrong instead of claiming it stopped anything).
- Hosted analytics: failed calls carry `error_cause`, a fixed label (`token_absent`, `token_foreign`, `api_<status>`, `validation`, `unknown_tool`, `deployment_failed`, `request_timeout`, `network`, `unknown_skill`, `guardrail_refused`, `other`) read from the error text, which is still never sent. Known MCP scanners (`sentinel-probe`, `verifymcp-probe`, `mcp-checkup-prober`) are flagged `probe: true`.

## 0.9.1 (2026-10-22)

- Skills pack 0.15.2 (llm-agent-skills `f3fd976`, 21 skills). Every matchmaker template and skill example now uses a 30 s `ticket_expiration` with expansions at or under 20 s, matching the `edgegap_build_matchmaker_config` default since 0.8.0, so the skills no longer tell agents to use 5 minutes.

## 0.9.0 (2026-10-22)

- New `edgegap_update_skills`: checks whether the Edgegap skills installed in the developer's agent are current, skill by skill, against GitHub main. The local server finds skills CLI installs (user-wide and project), the Claude Code plugin `edgegap@edgegap` and skills copied by hand into `~/.claude/skills`, `~/.agents/skills` and similar folders. With `apply: true` it runs `npx skills update` for the Edgegap skills only or `claude plugin update`, and rewrites hand-copied skills from this release's bundle, keeping files the developer added and refusing symlinks and git checkouts. Refused in read-only mode. On the hosted server it compares the versions an agent passes in `installed_versions`. It never downloads skill text.
- Skills version check: `edgegap_list_skills` reports `latest_pack` from GitHub and whether the served pack is the latest; `edgegap_get_skill` adds a note under the header when it is not. One request for a version number, cached for an hour, 3 s timeout; `EDGEGAP_SKILLS_CHECK=off` turns it off. `edgegap_list_skills` is now marked `openWorldHint`.
- One-click install: `manifest.json` builds an MCPB bundle (`npm run bundle`) of the local server with its runtime dependencies, for Claude Desktop and other MCPB clients. Its settings set the token (kept in the OS secure storage), read-only mode, the allowlist, the max duration ceiling and the deployment cap. `.github/workflows/mcpb.yml` attaches `edgegap-mcp.mcpb` to every GitHub release. An unexpanded `${user_config.*}` value in the environment counts as unset.
- Tests: `test/updateskills.mjs` (fake home folder and a local stand-in for GitHub), and `test/package.mjs` keeps `manifest.json`'s version and tool list in step with the package.

## 0.8.0 (2026-10-22)

- `edgegap_build_matchmaker_config` defaults `ticket_expiration` to `"30s"` (was `"5m"`). On matchmaker 3.3.2 a lone or partial ticket may only be matched when it nears expiry, so a developer testing alone waited about 5 minutes and gave up. The "is short" caution now starts below 20 s instead of 60 s, and a new caution flags any expansion whose `after_seconds` is at or past the expiration (it never applies). Pass `ticket_expiration` to keep longer production queues.

## 0.7.2 (2026-10-22)

- Skills pack 0.15.1 (llm-agent-skills `6bd8353`, 21 skills). Every skill now tags server images and names app versions with the same UTC timestamp, `YYYYMMDD-HHMM` (e.g. `20261022-1430`), instead of `v1`, `v2` or `latest`, so anyone can see when a server was last updated: agent rules, matchmaker templates, build steps, the BR200 and Simple FPS `package.sh` defaults and the Manus GitHub workflow.
- Includes pack 0.15.0: new skill `edgegap-threejs` for Three.js and other browser games with their own Node.js server, verified with `netcode-sample-threejs-minigames`. The server instructions, `edgegap_get_skill` and `edgegap_list_skills` name it.
- `sync-skills` accepts `.html` and `.css` files (served as `text/html` and `text/css`) and points to the renamed repository, github.com/edgegap/llm-agent-skills.

## 0.7.1 (2026-10-21)

- Skills pack 0.14.0 (edgegap-agent-skills `67df139`): new skill `edgegap-playfab` for games that keep PlayFab for players, login and Matchmaking. A rule on `match_found` runs Azure Functions that deploy an Edgegap server near the matched players and hand out the address through read-only player data, verified end to end with `sample-playfab-matchmaker-fishnet`. `edgegap` routes PlayFab to it, and `edgegap-deployments-api`, `edgegap-unity` and `edgegap-fishnet` point to it.
- The server instructions, `edgegap_get_skill` and `edgegap_list_skills` name `edgegap-playfab`.
- `sync-skills` accepts `.js` and `.funcignore` files (the skill ships Node Azure Functions).

## 0.7.0

**New tools:**
- `edgegap_list_locations` and `edgegap_list_ping_beacons`: where servers can run (only the locations with capacity, when you give a version) and the beacons clients ping to measure latency.
- `edgegap_get_app_version` and `edgegap_update_app_version`: read a version in full, and change its tag, active state, max duration, registry login, image caching (`force_cache`), verify_image or grace period without creating a new one.
- `edgegap_update_app`: turn an application on or off.
- `edgegap_get_deployment_metrics`: CPU, throttling, memory and network, as latest, average and peak.
- `edgegap_delete_registry_tag`: delete one exact tag. Wildcards, `latest` and bulk deletes are refused.
- `edgegap_list_relay_sessions` and `edgegap_revoke_relay_user`.

**Changes:**
- Every result is scrubbed of the API token, including successful ones. Results also carry `structuredContent`.
- `edgegap_deploy` now says its `cpu_units`/`memory_mb` override is not in the published v2 API and may be ignored.
- The Docker image is built for `linux/arm64` as well as `linux/amd64`.
- New tests: spec parity (`test/spec.mjs`), a tool-list snapshot (`test/snapshot.mjs`) and unit tests. CI also scans every tracked file for secrets and local paths.

## 0.6.3 (2026-10-21)
- Skills pack 0.13.1, with 19 skills: adds Photon's Simple FPS sample, Godot, Colyseus and Nakama, all routed in the server instructions.

## 0.6.2 (2026-10-20)
- `edgegap_build_matchmaker_config` next steps poll `GET /tickets/{id}`; groups and memberships are offered only as the party alternative.

## 0.6.1 (2026-10-20)
- Guardrails:
  - Refuses `latest`, empty and malformed image tags.
  - Refuses a `docker_image` that holds a registry or tag.
  - `EDGEGAP_MAX_AGENT_DEPLOYMENTS` caps running agent deployments (default 5).
  - Env vars named like secrets are hidden in the dashboard.
- The hosted endpoint only accepts UUID Edgegap tokens; other bearers are reported as `auth_problem: foreign`.
- Skills pack 0.9.0, adding `edgegap-fusion`.

## 0.5.7 (2026-10-20)
- Skills pack 0.8.0: adds `edgegap-ngo` and `edgegap-eos-voice`, routed in the instructions.

## 0.5.6 (2026-10-19)
- The hosted endpoint records why a call had no token (`auth_problem`).

## 0.5.5 (2026-10-15)
- Serves `edgegap-manus`. Fixes cached tool schemas blocking new skills. Upgrades dependencies past open advisories.

## 0.5.4 / 0.5.3 (2026-10-15)
- Serves `edgegap-purrnet` and `edgegap-fishnet`.

## 0.5.2 (2026-10-14)
- PostHog MCP Analytics on the hosted Worker (opt-out header; the local server sends nothing).

## 0.5.1 (2026-10-14)
- The skills line comes first in the server instructions.

## 0.5.0 (2026-10-14)
- Serves the Edgegap agent skills over MCP: `edgegap_list_skills`, `edgegap_get_skill`, prompts and `edgegap-skill://` resources.

## 0.4.0 (2026-10-13)
- Guardrails:
  - `dry_run` on every write tool.
  - Refuses the API token in env vars, tags and webhooks.
  - Forced `edgegap-mcp` deploy tag.
  - Auto-stop reporting.
  - Strict single-ID stop.
  - API host label on every result.
- Adds `edgegap_context` and a `User-Agent`.

## 0.3.3 / 0.3.2 / 0.3.1 (2026-10-08 to 2026-10-09)
- Fixes from the WebGL + Mirror + matchmaker end-to-end test.
- Registry tools fixed against the real API.
- `npx @edgegap/mcp` starts again.

## 0.3.0 / 0.2.2 / 0.2.0 (2026-09-30 to 2026-10-01)
- Dockerfile generator and validator, relays, and a matchmaker config builder.
- Dedicated servers recommended over relays.

## 0.1.x (2026-09-14 to 2026-09-16)
- First releases: apps, versions, deploy, wait, logs, stop.
