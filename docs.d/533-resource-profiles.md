---
file: ROADMAP.md
section: Phase E7 — Verification, testing & release engineering
---
- [x] **Remaining worst-case resource profiles (issue #533)** — added baseline
  rows for the remaining public entry points and an eight-payee split release
  variant. The 24-record `get_escrows` simulation returns 37,740 bytes of XDR,
  above the 16,384-byte events-plus-return transaction limit; the limit was
  left unchanged and the result-size finding is recorded in the resource
  profile notes. No contract or SDK behavior changed.
