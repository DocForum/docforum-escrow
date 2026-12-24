Issue #584 (Phase E7): `scripts/check-sdk-constants.mjs` now covers the Python
SDK in addition to the TypeScript SDK. A new `MIRRORED_PYTHON` table maps the
contract's `MAX_RELEASERS` and `MAX_CONDITION_REF_LEN` to the module constants
in `sdk-python/src/docforum_escrow/client.py` and `scval.py`; the check fails
on drift, on a mirrored constant that disappears, and on a Python constant
that shadows a contract constant name without being listed. The script's
parsing and check logic is exported and covered by
`scripts/check-sdk-constants.test.mjs`. The `contract-interface` CI job already
runs on every PR (no path filter), so Python SDK changes trigger it. No
contract or SDK surface change.
