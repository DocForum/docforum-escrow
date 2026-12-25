#!/usr/bin/env bash
# Makes Scout install a pinned dylint-link with its own lockfile.
#
# cargo-scout-audit's build script runs `cargo install --force dylint-link`
# with neither a version nor `--locked`, on an old nightly. Any new release of
# dylint-link or of a transitive crate can then break the Scout job with no
# change here: cargo-platform 0.3.5 (rustc 1.97+) did on 2026-12-24.
#
# The build script calls the toolchain's cargo by absolute path, so neither
# PATH nor a cargo alias can add the flags. This wraps that one binary: an
# `install ... dylint-link` call without `--locked` gets the pinned version and
# `--locked`; every other call is passed through unchanged.
#
# CI only (it edits an installed toolchain). Usage:
#   scripts/pin-scout-dylint-link.sh <toolchain> <dylint-link version>
set -euo pipefail

toolchain="${1:?usage: $0 <toolchain> <dylint-link version>}"
version="${2:?usage: $0 <toolchain> <dylint-link version>}"

cargo_bin="$(rustup which cargo --toolchain "$toolchain")"
real="$cargo_bin.real"
if [[ -e "$real" ]]; then
  echo "$cargo_bin is already wrapped" >&2
  exit 1
fi
mv "$cargo_bin" "$real"

cat > "$cargo_bin" <<WRAPPER
#!/usr/bin/env bash
if [[ "\${1:-}" == install ]]; then
  dylint_link=false
  locked=false
  for arg in "\$@"; do
    [[ "\$arg" == dylint-link ]] && dylint_link=true
    [[ "\$arg" == --locked ]] && locked=true
  done
  if \$dylint_link && ! \$locked; then
    echo "pin-scout-dylint-link: installing dylint-link $version with --locked" >&2
    exec "$real" "\$@" --version "$version" --locked
  fi
fi
exec "$real" "\$@"
WRAPPER
chmod +x "$cargo_bin"
