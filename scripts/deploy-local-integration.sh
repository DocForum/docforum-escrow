#!/usr/bin/env bash
# Deploy the escrow contract to a local quickstart for the SDK integration jobs.
#
# Shared by the Go and Python integration jobs in .github/workflows/. It
# installs the Stellar CLI version pinned in scripts/stellar-cli-version,
# waits for the quickstart RPC to answer getHealth, creates and funds the
# deployer and contributor accounts, deploys a native asset SAC and the escrow
# contract, and exports the variables the integration tests read.
#
# Requires the WASM at contracts/escrow/target/wasm32v1-none/release/
# docforum_escrow.wasm (build it first) and a quickstart service reachable at
# http://localhost:8000.
#
# Environment:
#   STELLAR_RPC_URL  quickstart RPC URL (default http://localhost:8000/rpc)
#   GITHUB_ENV       when set, variables are appended for later steps;
#                    otherwise they are printed to stdout.
#
# Usage: scripts/deploy-local-integration.sh

set -Eeuo pipefail

# Surface the failing step in the GitHub check annotations; the job log is not
# always available to contributors.
trap 'echo "::error::deploy-local-integration.sh failed at line $LINENO: $BASH_COMMAND"' ERR

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"

rpc_url="${STELLAR_RPC_URL:-http://localhost:8000/rpc}"
passphrase="Standalone Network ; February 2017"
wasm="contracts/escrow/target/wasm32v1-none/release/docforum_escrow.wasm"

# --- Install the pinned Stellar CLI -----------------------------------------
version=$(sed -n 's/^version=//p' scripts/stellar-cli-version)
checksum=$(sed -n 's/^linux-x86_64-sha256=//p' scripts/stellar-cli-version)
url="https://github.com/stellar/stellar-cli/releases/download/v${version}/stellar-cli-${version}-x86_64-unknown-linux-gnu.tar.gz"
curl -fsSL -o /tmp/stellar-cli.tar.gz "$url"
echo "${checksum}  /tmp/stellar-cli.tar.gz" | sha256sum -c -
mkdir -p "$HOME/.local/bin"
tar -xzf /tmp/stellar-cli.tar.gz -C "$HOME/.local/bin"
"$HOME/.local/bin/stellar" --version
export PATH="$HOME/.local/bin:$PATH"
if [[ -n "${GITHUB_PATH:-}" ]]; then
  echo "$HOME/.local/bin" >>"$GITHUB_PATH"
fi

# --- Wait for the RPC to be healthy -----------------------------------------
for attempt in $(seq 1 90); do
  health=$(curl -fsS -X POST "$rpc_url" \
    -H 'Content-Type: application/json' \
    -d '{"jsonrpc":"2.0","id":1,"method":"getHealth"}' 2>/dev/null || true)
  # The endpoint can answer 200 with an unhealthy or error body while
  # quickstart is still booting, so wait for the healthy status itself.
  if printf '%s' "$health" | grep -q '"status"[[:space:]]*:[[:space:]]*"healthy"'; then
    echo "RPC is healthy after ${attempt} attempt(s)."
    break
  fi
  if [ "$attempt" -eq 90 ]; then
    echo "::error::local quickstart RPC did not become healthy"
    exit 1
  fi
  sleep 2
done

# --- Configure the local network --------------------------------------------
# "local" is already a built-in CLI network, so use a distinct name.
stellar network add escrow-local \
  --rpc-url "$rpc_url" \
  --network-passphrase "$passphrase"

# --- Generate and fund the test identities ----------------------------------
fund_key() {
  local name="$1"
  for attempt in $(seq 1 60); do
    if stellar keys fund "$name" --network escrow-local; then
      return 0
    fi
    if [ "$attempt" -eq 60 ]; then
      echo "::error::friendbot did not fund $name"
      return 1
    fi
    sleep 2
  done
}

stellar keys generate deployer --network escrow-local --overwrite
# RPC health can be ready before quickstart finishes starting Horizon and
# friendbot, so retry the faucet instead of racing startup.
fund_key deployer
stellar keys public-key deployer

# The two-party integration cases (payee acceptance by a signer that is not
# Config.Signer, and a pooled failed round with two claims) need a second
# funded account of their own.
stellar keys generate contributor --network escrow-local --overwrite
fund_key contributor
stellar keys public-key contributor

# --- Deploy the native asset SAC and the escrow contract --------------------
test -f "$wasm"

stellar contract asset deploy \
  --asset native \
  --source-account deployer \
  --network escrow-local \
  --alias native-token
token_id=$(stellar contract alias show native-token --network escrow-local)

# __constructor(allowed_tokens: Vec<Address>, pause_admin: Address) — empty
# list keeps the legacy open-token behavior, which is fine for an ephemeral
# local net; the deployer doubles as the pause custodian (docs/adr/0011).
deploy_out=$(mktemp)
if ! stellar contract deploy \
  --wasm "$wasm" \
  --source-account deployer \
  --network escrow-local \
  --alias escrow \
  -- --allowed_tokens '[]' --pause_admin "$(stellar keys public-key deployer)" \
  >"$deploy_out" 2>&1; then
  echo "::error::contract deploy failed: $(tail -c 1500 "$deploy_out" | tr '\n' ' ')"
  exit 1
fi
rm -f "$deploy_out"
contract_id=$(stellar contract alias show escrow --network escrow-local)

echo "token_id=$token_id"
echo "contract_id=$contract_id"

env_file="${GITHUB_ENV:-/dev/stdout}"
{
  echo "STELLAR_RPC_URL=$rpc_url"
  echo "STELLAR_NETWORK_PASSPHRASE=$passphrase"
  echo "STELLAR_SECRET_KEY=$(stellar keys secret deployer)"
  echo "STELLAR_CONTRIBUTOR_SECRET_KEY=$(stellar keys secret contributor)"
  echo "ESCROW_CONTRACT_ID=$contract_id"
  echo "ESCROW_TOKEN_ID=$token_id"
  echo "ESCROW_INTEGRATION=1"
  # The Python integration tests fund their own keypairs; point them at the
  # quickstart's friendbot, not the public testnet one.
  echo "FRIENDBOT_URL=http://localhost:8000/friendbot"
} >>"$env_file"
