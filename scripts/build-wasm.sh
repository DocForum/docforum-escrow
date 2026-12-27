#!/usr/bin/env bash
set -euo pipefail

usage() {
  echo "Usage: $0 [escrow|releaser-account]" >&2
}

if [[ $# -gt 1 ]]; then
  usage
  echo "build-wasm: expected at most one crate argument." >&2
  exit 2
fi

# Keep the historical no-argument invocation compatible: it builds escrow.
crate="escrow"
if [[ $# -eq 1 ]]; then
  crate="$1"
fi
case "$crate" in
  escrow)
    crate_dir="contracts/escrow"
    ;;
  releaser-account)
    crate_dir="contracts/releaser-account"
    ;;
  *)
    usage
    echo "build-wasm: unsupported crate '$crate' (choose escrow or releaser-account)." >&2
    exit 2
    ;;
esac

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export CARGO_ENCODED_RUSTFLAGS="--remap-path-prefix=$repo_root=."
export SOURCE_DATE_EPOCH=0
# soroban-sdk 30 contracts must be built with `stellar contract build`: the CLI
# strips the spec entries that are not reachable from the contract interface.
# A plain `cargo build` keeps them, which bloats the WASM past the network's
# size limit and leaks internal type names into the generated bindings.
stellar_bin="${STELLAR_BIN:-stellar}"
pinned_version="$(sed -n 's/^version=//p' "$repo_root/scripts/stellar-cli-version")"
installed_version="$("$stellar_bin" --version 2>/dev/null | awk '$1 == "stellar" { print $2; exit }' || true)"
if [[ "$installed_version" != "$pinned_version" ]]; then
  echo "build-wasm: Stellar CLI $pinned_version is required, found '${installed_version:-none}'." >&2
  echo "            On Linux, run scripts/install-stellar-cli.sh." >&2
  exit 1
fi
cd "$repo_root/$crate_dir"
"$stellar_bin" contract build --locked
