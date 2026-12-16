# Design

Why the Edgegap MCP server is built the way it is: where the API token goes, what the guardrails do and do not cover, and what is deliberately left out. User-facing setup is in [README.md](README.md).

## Where your token goes

This differs by mode, and the difference is the reason both modes exist.

**Local.** The server runs as a process on your own computer. The first tool
call asks you for a token, shows what it authorises, and requires an explicit
acknowledgement before accepting it. Where that token then lives, exhaustively:

- one variable in that process's memory, for the life of your editor session

That is the whole list. Not on disk. Not in a config file. Not in logs. Not on
any Edgegap server — the only thing sent to Edgegap is the API call itself,
exactly as if you had run `curl`. Closing your editor revokes this server's
access completely.

**Remote.** Your token is sent to `mcp.edgegap.com` on every request and
forwarded from there to the Edgegap API. It transits infrastructure Edgegap
operates. The worker holds it for the life of the request and does not persist
it, but that is a "we don't store it" claim rather than a "we never see it"
claim. The two are different, and only local mode makes the second one.

**Self-hosted.** The Docker image (`src/http.ts`) works like the remote
endpoint, except the token transits whoever runs the container instead of
Edgegap. It holds no credential of its own and ignores `EDGEGAP_API_TOKEN`.

Generate a token at <https://app.edgegap.com/user-settings?tab=tokens>.

In local mode, setting `EDGEGAP_API_TOKEN` takes precedence over the prompt,
for CI and for clients that cannot show prompts. Do not pass a token as a
command-line argument — arguments are visible to other processes via `ps`, and
the server warns if it detects one.

**Which to use.** Remote for a first try, a demo, or a supervised session where
setup friction matters more than custody. Local for anything unattended,
anything in an organization with a live game in it, and anything where you
would rather not extend trust you don't have to. The guardrails described below
exist only where you set the environment: local mode, or a self-hosted copy.

## Read this before connecting an agent

**The Edgegap API token cannot be scoped.** One token authorises every
application, every version, every running deployment, and your usage across the
whole organization. There is no deploy-only token and no per-application token.

Consequences worth being deliberate about:

- An agent holding this token can stop production deployments, not just the
  test ones it created.
- Prompt injection reaching the agent — from a repo file, an issue, a fetched
  page — reaches the token too.
- Anything the agent logs, echoes, or sends to a model provider is a place the
  token could end up. This server does not log it, but it cannot control what
  the rest of the agent does.
- On the remote endpoint, the same unscoped token is additionally handled by
  Edgegap's worker on every call.

Recommended setup, in decreasing order of caution:

| Situation | Setup |
| --- | --- |
| Unattended or autonomous agent | Local mode. Separate non-production organization, plus `EDGEGAP_READ_ONLY=1` |
| Supervised agent, live game in the org | Local mode. `EDGEGAP_APP_ALLOWLIST` scoped to the app being worked on, plus `EDGEGAP_MAX_DURATION_MINUTES`. Read [Scope of the allowlist](#scope-of-the-allowlist) first — deployments that are already running are not covered |
| Solo developer, no production workload | Either mode. Defaults are fine; revoke the token when finished |

The allowlist and read-only flag are enforced in the local server, which means
they protect against an agent that makes a mistake, not against one that has
been compromised into calling the API directly. They narrow the blast radius;
they do not remove it.

### Scope of the allowlist

`EDGEGAP_APP_ALLOWLIST` is enforced by the tools that create something in, change,
delete or deploy from an application: `edgegap_create_app`, `edgegap_create_app_version`,
`edgegap_update_app_version`, `edgegap_delete_app_version`, `edgegap_delete_app`,
`edgegap_link_pull_profile`, `edgegap_deploy`, and `edgegap_create_matchmaker`,
`edgegap_update_matchmaker` and `edgegap_restart_matchmaker`, which read the
application each profile deploys from the configuration
(`profiles.<profile>.application.name`, the same in every configuration
version). A server browser's configuration names no application.

Reads are not covered: `edgegap_list_apps` and `edgegap_list_app_versions` work on
any application. Until 0.3.3 `edgegap_list_app_versions` was blocked too, which
contradicted the README and stopped agents from checking a version's settings.

Relay sessions and the container registry belong to the organization, not to an
application, so the relay and registry tools are not covered by it either.

Before 0.19.0 it was **not** enforced by the five tools keyed on `request_id`:
`edgegap_get_deployment`, `edgegap_wait_for_deployment`,
`edgegap_list_deployments`, `edgegap_stop_deployment`, and
`edgegap_get_deployment_logs`. An agent running with an allowlist set can list
every deployment in the organization and then inspect, read the logs of, or stop
any of them — including deployments belonging to applications outside the list.

So the allowlist scopes what an agent can **create and deploy into**, not what it
can **read once running**.

Since 0.19.0 the write tools keyed on `request_id` are covered:
`edgegap_stop_deployment`, `edgegap_tag_deployment` and
`edgegap_report_deployment` first read the deployment's status and refuse one
whose application is not in the list (one extra API call, only when an allowlist
is set). The read tools keyed on `request_id` (get, wait, list, logs, metrics)
and the 0.19.0 operations tools (`edgegap_fleet_health`,
`edgegap_search_deployment_logs`, `edgegap_compare_versions`) stay open, so an
agent with an allowlist can still read every deployment in the organization.
`EDGEGAP_STOP_OWN_ONLY=1` narrows stop further: only deployments with the
`edgegap-mcp` tag.

On the hosted endpoint and the Docker image, the same two limits come from
connection headers: `X-Edgegap-Read-Only: 1` and `X-Edgegap-App-Allowlist`.
They can only narrow the server's own settings (read-only cannot be switched
off; a header allowlist is intersected with the server's, and one that shares
no application allows none, never all). They are a stopgap for scoped tokens:
the token itself stays organization-wide, and a client that drops the header
gets the unscoped server.

For a stronger guarantee today, use `EDGEGAP_READ_ONLY=1`, which never registers
the mutating tools at all, or point the agent at a separate non-production
organization. Both are unaffected by this gap.

Reported by Syed Anas Mohiuddin, September 2026.

## The support agent

On the hosted server, `edgegap_search_docs`, `edgegap_ask_support` and `edgegap_open_ticket` call
Edgegap's support agent (`src/support.ts`): `POST /docs/search`, and `POST /a2a` with the A2A
protocol's `message/send`.

The hosted server holds one credential of its own here: `SUPPORT_AGENT_KEY`, the service key the
support agent admits it with. It is not an Edgegap API credential and gives no access to any account.
What the support agent is told about the caller:

- **Signed in, the developer's own access token**, in `X-Edgegap-User-Token` beside the service
  key: the token the request to this server carried, as received, after this server verified it. The
  support agent checks its signature, issuer and expiry against `auth.edgegap.com` itself and takes
  the organization and the person from it. It accepts a token made out to this server only beside the
  service key, only to learn who is asking, and calls nothing with it. This is the one place the
  hosted server sends the access token anywhere but the Edgegap API. It is deliberate: a header this
  server wrote (`X-Edgegap-Org`, `X-Edgegap-User`, used until 0.22.1) made the service key enough to
  speak for any organization; with the token, the service key alone speaks for none.
- **Nothing else.** No header and no tool argument names an organization or a person, so a call can
  only reach the memory of the organization whose member made it.
- **Signed out, no token.** The support agent then answers from product knowledge alone.

The token goes in a header and never in a body, is never logged, and is removed from any result that
would echo it, like the service key. The question itself is sent, and the support agent keeps the
conversation, with the organization it came from when signed in; its staff can read it. The tool
description says so, and tells the agent to leave secrets out. Analytics records that the tool was
called, how the answer was classified, how many sources and missing keys it had, never the question,
the answer, the conversation's id or an email address.

**Conversations.** The support agent issues the A2A `contextId` of a conversation and keeps its last
turns; a message that carries the id continues it. This server keeps no state, so the caller holds
the id between calls and passes it back as `context_id`, exactly as the support agent issued it.
Whose conversation it is stays the support agent's decision: it binds a conversation to the
organization and person of the first token that continues it, forward only, and answers anyone else
(another person, another organization, or nobody once it is bound) with `-32050`, context not found,
the same answer as for an id it never issued. This server adds no check of its own (until 0.22.1 it
sealed the id to the caller's organization, which also stopped a conversation started signed out from
being continued after signing in). It only refuses, before sending, a value that could not be an id.
On `-32050` the tools say the conversation is gone, or expired after 30 idle days, and to start over
without a `context_id`.

**Clarifications.** A `clarify` answer lists what it needs as keys (`metadata.missing`). The tool
returns each with where it usually comes from, a tool of this server or the developer
(`MISSING_SOURCES`), so the calling agent fetches what it can before asking the person.

**Tickets.** `edgegap_open_ticket` is the same call with `metadata.openTicket: true`, and the only
one that sends it: a question never opens a ticket. It needs a sign-in (the gate answers 401 signed
out) and no scope, since it calls no Edgegap API route. It is not read-only, and takes `dry_run`.
`contact_email` is sent as `metadata.contactEmail` and only says where support writes.

The local server and the Docker image have no service key and do not register these tools.

## Why relays are not the default

The server recommends a dedicated server by default, and tells the agent so in its instructions, in the tool descriptions, and in every relay result. See the comparison in the [README](README.md#dedicated-servers-or-relays).

Agents left alone tend to pick relays because they need no server image. That
saves the agent work, not the developer's game, so the relay tool tells the
agent to use it only when the developer has chosen host-client, or the netcode
is already a listen server and moving to a dedicated server is not an option —
and to ask when that is unclear.

## Design decisions

**Curated, not generated.** The Edgegap API has roughly sixty operations.
Auto-generating one tool per operation puts all sixty descriptions into the
agent's context on every turn and measurably degrades tool selection. These
cover the path that converts a new developer — including the steps before the
first deploy, which are where that path used to end.

**`wait_for_deployment` is a tool, not a loop.** Left to itself an agent will
call a status endpoint in a tight loop, burn turns, and give up early. Folding
the polling and backoff into one call removes the most common failure in
agent-driven deploys.

**Errors are written for self-correction.** A 424 comes back saying the image
could not be pulled and which fields to check. A 422 says to try different
coordinates or lower the resource request. The agent can act on these without a
round trip to the human.

**Local validation before the wire.** The memory-to-CPU ratio and the missing
player location are caught here rather than surfacing as an opaque 400.
`edgegap_validate_server_config` extends this to the image itself, before a
build and push are spent discovering a problem.

**Generated Dockerfiles are validated before they are returned.**
`edgegap_generate_dockerfile` runs its own output through
`edgegap_validate_server_config` and refuses to return anything that fails, so
the two tools cannot disagree. Every value it writes into the Dockerfile (paths,
binary name, launch arguments) is restricted to characters that cannot start a
new instruction or escape into a shell. The Unity template leaves out the `env`
dump from Edgegap's plugin Dockerfile, which writes hidden environment variables
into container logs.

**Skill updates never fetch skill text.** `edgegap_list_skills`, `edgegap_get_skill`
and `edgegap_update_skills` read version numbers from GitHub (the skills repo's
`plugin.json` and the frontmatter of each `SKILL.md`), and nothing else is
taken from the response. New skill text reaches an agent only through this
server's own release, or through the developer's package manager when
`edgegap_update_skills` runs `npx skills update` or `claude plugin update`
with `apply: true`. Hand-copied skills are rewritten from the bundle in this
release, never from the network, so a compromised branch on GitHub cannot
inject instructions through this server. The request carries no token and no
project data; `EDGEGAP_SKILLS_CHECK=off` stops it.

**The hosted server never touches the developer's disk.** Finding and updating
installed skills is local-only: the hosted and self-hosted servers register
`edgegap_update_skills` without `apply` and compare only the versions the
agent passes in.

**The same instructions on every transport.** The hosted Worker used to start
without server instructions, so hosted agents never saw the golden path. All
three entry points (`src/index.ts`, `src/http.ts`, `worker/worker.ts`) use
`serverInstructions()` from `src/tools.ts`.

**The registry token is handed to the agent; the API token never is.** The agent
has to run `docker login`, so the registry token is returned in the tool result.
It is scoped to the org's registry project, and the returned command reads it
from an environment variable over `--password-stdin` so it stays off command
lines and out of shell history. The tool is hidden in read-only mode.

**Push credentials are short-lived, labelled, and deleted after the push.**
`edgegap_get_registry_credentials` calls `POST /v3/container-registry/short-lived-credentials`,
which issues a new set on every call, for any API token or sign-in with
`registry:write`. The registry refuses them 24 hours later; the tool's
`next_step` has the agent delete them with `edgegap_delete_registry_credentials`
as soon as `edgegap_list_registry_tags` confirms the push, so a set lives for
the length of one push rather than a day. Each set carries a label, so
`edgegap_list_registry_credentials` can tell an agent's sets from a teammate's
or a CI job's: the agent may name its session or machine, and the default is the
MCP client name and the time. The label is checked locally against the API's
rule (1 to 64 printable code points), so a bad one fails before anything is
sent. The organization holds at most 100 active sets; at that limit the tool
says to list and delete unneeded ones, and to ask before deleting sets labelled
for someone else. The version created from the pushed image does not use these
credentials: on registry.edgegap.com it pulls with the organization's own login
(`registry_profile "Edgegap"`), so deleting them breaks no deployment.

**The registry routes are not in the published spec yet.** `test/spec.mjs`
lists the five `/v3/container-registry` routes as unpublished and skips their
bodies in the dynamic pass. Their errors carry the code in `code` rather than
`error`; the client reads either. Issuing is limited to 10 calls a minute and
creating the registry to 5, per organization: on 429 the tools give the API's
`Retry-After` and say to call once, not in a loop. Writes are never retried by
the client.

**Registry tag listing takes the image name only.** The API reads the project
from the token, so `/v1/container-registry/images/<project>/<image>/tags` is a
404. The tool tries the name as given first (nested image names are valid),
then retries without a leading `<project>/`, and strips a registry host or tag
if the agent passes a full image reference.

**Destructive calls need confirm.** `edgegap_delete_app`,
`edgegap_delete_app_version`, `edgegap_delete_registry_tag`, and
`edgegap_stop_deployment` on a running deployment without the `edgegap-mcp`
tag, send nothing unless the call carries `confirm: true`. Without it they run
their local checks and return `status: "confirmation_required"` with a preview
(the deployment's application, version and location; the versions an
application delete takes with it), as a normal result rather than an error, so
the agent shows it to the developer instead of retrying. The matchmaker and
server browser stop, restart, delete and token replacement tools need it too;
their preview is Edgegap's own check of the call, so it sends a dry run that
changes nothing. Stopping a deployment
this server started needs no confirm: it is the cleanup every task ends with,
and a speed bump there would teach agents to pass `confirm: true` by reflex.
`dry_run` is unchanged and needs no confirm. The parameter is a speed bump for a
well-behaved agent, not a security boundary: an agent can always pass it.

**Operations tools read many deployments per call, within a budget.**
`edgegap_fleet_health`, `edgegap_search_deployment_logs` and
`edgegap_compare_versions` make one API call per deployment they read (status,
logs, metrics), at most 8 at a time. The hosted Worker runs inside a
per-request subrequest budget, so it reads at most 20 deployments per call (6
per version for a comparison) against 100 (20) locally, and every result says
how many were left out. They only see deployments Edgegap still lists, so they
report current state, not history; there is no API for past deployments,
costs or fleet utilization yet. A log search regex is opt-in, capped at 200
characters, refuses nested quantifiers, and only reads the last 200 KB of each
log, since it runs on the hosted server.

**Bulk operations are deliberately absent.** `stop` takes one `request_id`.
There is no bulk-stop tool, because an agent with a filter expression and a bug
can stop a production fleet.

**Both a hosted endpoint and a local package.** The hosted endpoint removes
every step between finding this server and calling a tool, which is where most
developers drop out. The local package is the only way to run the server
without extending custody of an unscoped token to a third party, including us.
Neither one dominates the other, so both ship. See `worker/DECISION.md` for the
longer version.

**One hosted design, two runtimes.** `src/http.ts` is the Worker's stateless
design on plain Node, for hosts that are not Cloudflare (the Docker image, a
VM next to another service). Both read the token from each request through
`src/hosted.ts`, ignore any token in the environment, and answer discovery
without one, so the two cannot drift on who holds a credential.

**Deployment filters are structured, not free text.** `edgegap_list_deployments`
takes `filters` and `order_by` as typed fields and builds the JSON query the
API expects, so an agent that only saw the OpenAPI spec cannot send a filter
the API rejects. The field and operator lists come from the
[filtering guide](https://docs.edgegap.com/learn/orchestration/deployments#filter-deployments).

## Scope

Not exposed, on purpose: smart fleets, ACL/whitelist entries, DNS
configuration, bulk stop, and PATCH on a running deployment (marked as a warning
in the spec).

Moved into scope in 0.24.0, because Edgegap now has an API for them:
matchmakers and server browsers, their whole lifecycle, on the v3 API. Each
service has its own tools rather than one set with a service argument: their
configurations, tokens and restart differ, and a tool per service keeps every
signature exact. `dry_run` on these tools asks Edgegap to check the call, so
it runs the same validation as the real write and changes nothing; stop,
restart, delete and token replacement need `confirm: true`, and without it
return that check as a preview. Their scopes are `matchmaker:*` and
`server_browser:*`; reading the URL and tokens needs the write scope, as the
API requires. They replace `edgegap_build_matchmaker_config`, which wrote a
configuration to upload in the dashboard: templates and the API's own check
cover it for every version.

Moved into scope in 0.15.0, so test resources can be cleaned up without the
dashboard (a live test left an Endpoint Storage behind): deleting one pull
profile and one Endpoint Storage. They follow the delete rule below; an
Endpoint Storage with pull profiles needs `max_pull_profiles`.

Moved into scope in 0.14.0, to match what Gameye's MCP covers for its own
platform and because agents reach them once a game runs: deployment tags,
reporting a deployment, deleting one app or version, private fleet hosts and
deploying onto them (`private_host_ids` on `edgegap_deploy`, so a fleet deploy
gets every deploy guardrail), deploy webhooks and `require_cached_locations`,
and Endpoint Storage with pull profiles (logs that outlive a deployment).
Deletes follow the stop rule: one exact name per call, no wildcards, refused
while a deployment of it runs; an application with versions needs
`max_versions`. The `edgegap-mcp` tag cannot be removed from a deployment.

Moved into scope in 0.7.0, because agents reach them while sizing and cleaning
up a first game: deployment metrics, locations and ping beacons, updating a
version or turning an app off, listing relay sessions and removing a relay
player, and deleting one registry tag. Tag deletion follows the stop rule: one
exact tag per call, no wildcards, no bulk delete.

These belong to studios already operating on the platform, not to a developer
getting a first game online. Dockerfile generation and validation, registry
push, and relays were moved in scope because agents
hit them before the first deploy, not after.

## Known limitation: asking for the token at all

This applies to local mode, where the token is collected through elicitation
rather than read from config.

The MCP specification says servers should not use elicitation to collect
sensitive data, and an API token is sensitive. This server does it anyway,
because requiring a token in a config file before anything works is the largest
drop in the onboarding funnel, and the whole point of the server is to remove
setup friction.

That is a deliberate trade rather than a pattern to copy. What makes it
defensible is the set of mitigations in `src/auth.ts` — memory-only storage,
plain-language disclosure, required acknowledgement, redaction from all output,
and the environment variable always winning when present. Removing any of them
breaks the trade.

The real fix is on Edgegap's side and would improve both modes: scoped,
revocable, deploy-only credentials, issued through OAuth rather than pasted as
a secret. Until those exist, the interactive prompt is a workaround and is
labelled as one in the code.
