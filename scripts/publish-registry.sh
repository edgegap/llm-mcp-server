#!/usr/bin/env bash
# Publishes the server.json in the current directory to the MCP registry as
# com.edgegap/mcp <version>. Skips when the registry already has the version,
# and first waits for npm to list it: the registry refuses an entry whose npm
# package version it can't see yet. Run by the release job in ci.yml and by
# publish-registry.yml.
#
# MCP_PRIVATE_KEY is the hex ed25519 key behind the MCPv1 TXT record on
# edgegap.com, which proves the com.edgegap namespace.
#
#   MCP_PRIVATE_KEY=... bash scripts/publish-registry.sh <version>
set -euo pipefail

VERSION="${1:?usage: scripts/publish-registry.sh <version>}"
: "${MCP_PRIVATE_KEY:?MCP_PRIVATE_KEY is not set}"
MCP_PUBLISHER_VERSION=1.8.33
MCP_PUBLISHER_SHA256=826bc9bcb14468966d32860c3009b1f47457ada2a07315d33e7a48efebb423d2
REGISTRY=https://registry.modelcontextprotocol.io

listed=$(node -p "require('./server.json').version")
if [ "$listed" != "$VERSION" ]; then
  echo "::error::server.json is version $listed, not $VERSION."
  exit 1
fi
name=$(node -p "encodeURIComponent(require('./server.json').name)")
package=$(node -p "require('./server.json').packages[0].identifier")

# 0 when the registry has the version, 1 when it doesn't; exits on any other
# answer.
registry_has_version() {
  local status
  status=$(curl -sS --retry 3 -o /dev/null -w '%{http_code}' "$REGISTRY/v0/servers/$name/versions/$VERSION")
  case "$status" in
    200) return 0 ;;
    404) return 1 ;;
    *) echo "::error::The MCP registry answered HTTP $status."; exit 1 ;;
  esac
}

if registry_has_version; then
  echo "The MCP registry already has $VERSION."
  exit 0
fi

for i in $(seq 1 40); do
  if curl -fs -o /dev/null "https://registry.npmjs.org/$package/$VERSION"; then
    echo "npm lists $package $VERSION."
    break
  fi
  if [ "$i" = 40 ]; then
    echo "::error::npm doesn't list $package $VERSION after 20 minutes. Check the \"Publish to npm\" run, then run this again."
    exit 1
  fi
  sleep 30
done

dir=$(mktemp -d)
curl -fsSL --retry 3 -o "$dir/mcp-publisher.tar.gz" \
  "https://github.com/modelcontextprotocol/registry/releases/download/v$MCP_PUBLISHER_VERSION/mcp-publisher_linux_amd64.tar.gz"
echo "$MCP_PUBLISHER_SHA256  $dir/mcp-publisher.tar.gz" | sha256sum -c -
tar -xzf "$dir/mcp-publisher.tar.gz" -C "$dir" mcp-publisher

# Classic TLS key exchange only. Go 1.24 and later add post-quantum key
# shares (X25519MLKEM768, SecP256r1MLKEM768) to every handshake, which makes
# the first TLS message span several packets; from GitHub's runners the
# registry's handshake times out with them, while curl, which sends none,
# connects.
export GODEBUG=tlsmlkem=0,tlssecpmlkem=0

for attempt in 1 2 3; do
  if "$dir/mcp-publisher" login dns --domain edgegap.com && "$dir/mcp-publisher" publish; then
    echo "Published com.edgegap/mcp $VERSION to the MCP registry."
    exit 0
  fi
  # A publish can land even when its answer is lost.
  if registry_has_version; then
    echo "The MCP registry has $VERSION."
    exit 0
  fi
  if [ "$attempt" -lt 3 ]; then
    echo "Attempt $attempt failed; trying again in $((attempt * 20)) seconds."
    sleep $((attempt * 20))
  fi
done
echo "::error::Publishing to the MCP registry failed 3 times."
exit 1
