---
file: README.md
section: Python client
---
The Python client also covers on-chain batches (issue #567, ADR 0012):
`create_escrows` and `settle_many` split long inputs into chunks and report a
typed result per settlement.
