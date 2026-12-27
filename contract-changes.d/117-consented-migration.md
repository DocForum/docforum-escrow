bump: minor
---
Issue #117: added consent-gated `export_to`/`import_from` migration for ordinary
funded escrows, with immutable trusted-source configuration and atomic token
movement. Pooled, streamed and milestone escrows are explicitly unsupported, and a paused
deployment refuses imports.
