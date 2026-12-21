---
file: ROADMAP.md
section: Phase E6 — SDK & integrator tooling
---
- [x] Devcontainer Go and Python SDK integration targets (issue #590): added
  `make dev-go-test`, `make dev-python-test`, and `make dev-all` targets wired
  to `.dev-env.local`, plus Go 1.25 and Python 3.13 features in
  `.devcontainer/devcontainer.json` matching CI (with no container autorun
  command). `make dev` remains unchanged.
