bump: patch
---
Issue #287: when multiple authorization roles name the same address, require
that address once rather than attempting a second `require_auth`; every
distinct role holder remains required to authorize.
