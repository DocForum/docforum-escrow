---
file: README.md
section: How it's used
---
For a pooled escrow settled by an M-of-N releaser set, the TypeScript SDK
exposes `client.createPooledQuorumEscrow(...)`; contributors fund the pool
after creation, and the configured threshold approves its release.
