---
file: ROADMAP.md
section: Phase E7 — Verification, testing & release engineering
---
- [x] **Public contract function resource-baseline coverage (issue #534)** — `scripts/check-resource-baseline.py` reads public functions from the committed `contract-spec.json` and requires each function (except `__constructor`) to have a measured baseline or an explicit temporary entry in `benchmarks/resource-baseline-allowlist.txt`. CI tests missing, allowlisted, stale-allowlist and stale-baseline cases, and runs the coverage check before Rust installation or contract benchmarking.
