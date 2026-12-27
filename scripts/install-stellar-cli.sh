#!/usr/bin/env bash
# Install the Stellar CLI pinned in scripts/stellar-cli-version on Linux.
#
# Every CI job that builds the contract, generates bindings or deploys uses
# this script, so the version, checksum and download retries live in one place.
# Installs to $HOME/.local/bin (override with STELLAR_INSTALL_DIR) and adds that
# directory to $GITHUB_PATH when running in GitHub Actions.
#
# The release binary links libdbus-1 and libudev; slim containers need
# `apt-get install libdbus-1-3 libudev1` first.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
version_file="$repo_root/scripts/stellar-cli-version"
install_dir="${STELLAR_INSTALL_DIR:-$HOME/.local/bin}"
version="$(sed -n 's/^version=//p' "$version_file")"

if [[ "$(uname -s)" != "Linux" ]]; then
  echo "install-stellar-cli: only Linux is supported; install Stellar CLI $version yourself." >&2
  exit 1
fi
case "$(uname -m)" in
  x86_64) arch=x86_64 ;;
  aarch64 | arm64) arch=aarch64 ;;
  *)
    echo "install-stellar-cli: unsupported architecture $(uname -m)." >&2
    exit 1
    ;;
esac
checksum="$(sed -n "s/^linux-${arch}-sha256=//p" "$version_file")"
if [[ -z "$version" || -z "$checksum" ]]; then
  echo "install-stellar-cli: could not read the version and checksum from $version_file." >&2
  exit 1
fi

temp_dir="$(mktemp -d)"
trap 'rm -rf "$temp_dir"' EXIT
archive="$temp_dir/stellar-cli.tar.gz"
url="https://github.com/stellar/stellar-cli/releases/download/v${version}/stellar-cli-${version}-${arch}-unknown-linux-gnu.tar.gz"
curl -fsSL --retry 5 --retry-all-errors --retry-delay 5 -o "$archive" "$url"
echo "${checksum}  ${archive}" | sha256sum -c -
mkdir -p "$install_dir"
tar -xzf "$archive" -C "$install_dir" stellar
"$install_dir/stellar" --version
if [[ -n "${GITHUB_PATH:-}" ]]; then
  echo "$install_dir" >>"$GITHUB_PATH"
fi
