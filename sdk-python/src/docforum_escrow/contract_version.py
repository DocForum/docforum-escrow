"""Which contract versions this client talks to, and how to compare them.

``SUPPORTED_CONTRACT_VERSION_MIN`` (inclusive) and
``SUPPORTED_CONTRACT_VERSION_MAX`` (exclusive) must equal the range in the Go
SDK (``sdk-go/version.go``: ``SupportedContractVersionMin`` / ``Max``) and the
TypeScript SDK (``sdk/src/contract-version.ts``: ``SUPPORTED_CONTRACT_VERSIONS``).
Change all three together; ``tests/test_contract_version.py`` fails when they
drift.
"""

from __future__ import annotations

import re

__all__ = [
    "CONTRACT_VERSION_CHECK_MODES",
    "MISSING_FUNCTION_PATTERN",
    "SUPPORTED_CONTRACT_VERSION_MAX",
    "SUPPORTED_CONTRACT_VERSION_MIN",
    "is_supported_contract_version",
]

#: Lowest supported contract version (inclusive). Mirrors sdk-go/version.go
#: ``SupportedContractVersionMin`` and ``minInclusive`` in
#: sdk/src/contract-version.ts.
SUPPORTED_CONTRACT_VERSION_MIN = "2.0.0"
#: First unsupported contract version (exclusive). Mirrors sdk-go/version.go
#: ``SupportedContractVersionMax`` and ``maxExclusive`` in
#: sdk/src/contract-version.ts.
SUPPORTED_CONTRACT_VERSION_MAX = "4.0.0"

#: Values accepted by ``EscrowClient(contract_version_check=...)``.
CONTRACT_VERSION_CHECK_MODES = ("off", "auto", "required")

#: How Soroban reports an unknown entry point (``missingFunctionPattern`` in
#: sdk-go/version.go, ``MISSING_FUNCTION_ERROR`` in the TypeScript SDK).
MISSING_FUNCTION_PATTERN = re.compile(
    r"non-?existent contract function|Error\(WasmVm, MissingValue\)", re.IGNORECASE
)

_VERSION_PATTERN = re.compile(r"^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$")


def _parse(version: str) -> tuple[int, int, int] | None:
    match = _VERSION_PATTERN.match(version.strip())
    if match is None:
        return None
    return int(match.group(1)), int(match.group(2)), int(match.group(3))


def is_supported_contract_version(version: str) -> bool:
    """Whether ``version`` is in ``[MIN, MAX)``. An unparsable version never is."""
    parsed = _parse(version)
    low = _parse(SUPPORTED_CONTRACT_VERSION_MIN)
    high = _parse(SUPPORTED_CONTRACT_VERSION_MAX)
    if parsed is None or low is None or high is None:
        return False
    return low <= parsed < high
