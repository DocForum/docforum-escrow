---
file: ARCHITECTURE_ESSENTIALS.md
after: "separate signed management digest bound to the account and a monotonic"
---
The read-only `has_signer(key: BytesN<32>) -> bool` query reports whether an exact Ed25519 public key is currently registered; it requires no authorization and performs no writes.
