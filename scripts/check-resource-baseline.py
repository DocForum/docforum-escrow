#!/usr/bin/env python3
"""Check public-function baseline coverage and measured Soroban cost regressions."""

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SNAPSHOT_FORMAT = 1
BASELINE_FORMAT = 3
FIELDS = ("cpu_instructions", "memory_bytes")

# A benchmark scenario can cover a public entry point under a distinct name.
PROFILE_VARIANTS = {"release_split_8": "release"}


def fail(message):
    raise SystemExit(f"resource baseline: {message}")


def load_json(path):
    try:
        return json.loads(path.read_text())
    except FileNotFoundError:
        fail(f"missing {path.relative_to(ROOT)}")
    except json.JSONDecodeError as error:
        fail(f"{path.relative_to(ROOT)} is not valid JSON: {error}")


def contract_public_functions():
    """Read public function names from the committed contract specification."""
    spec = load_json(ROOT / "contract-spec.json")
    functions = spec.get("functions")
    if not isinstance(functions, list):
        fail("contract-spec.json must contain a functions list")

    names = set()
    for function in functions:
        if not isinstance(function, dict) or not isinstance(function.get("name"), str):
            fail("contract-spec.json contains a function without a valid name")
        name = function["name"]
        if name != "__constructor":
            names.add(name)
    return names


def load_allowlist(path):
    """Read temporary unprofiled function names; blank lines and comments are ignored."""
    try:
        lines = path.read_text().splitlines()
    except FileNotFoundError:
        fail(f"missing {path.relative_to(ROOT)}")

    return {
        line.strip()
        for line in lines
        if line.strip() and not line.lstrip().startswith("#")
    }


def validate_function_coverage(public, expected, allowlisted):
    """Require every public function to be baselined or explicitly allowlisted."""
    profiled_public = {PROFILE_VARIANTS.get(name, name) for name in expected}
    stale = sorted(name for name in expected if PROFILE_VARIANTS.get(name, name) not in public)
    if stale:
        fail(
            "baselined functions that are no longer public contract functions: "
            + ", ".join(stale)
        )

    unknown_allowlist = sorted(allowlisted - public)
    if unknown_allowlist:
        fail(
            "allowlist contains functions that are not public contract functions: "
            + ", ".join(unknown_allowlist)
            + "\n  Remove these stale entries from "
            "benchmarks/resource-baseline-allowlist.txt."
        )

    stale_allowlist = sorted(allowlisted & profiled_public)
    if stale_allowlist:
        fail(
            "allowlist entries already have resource baselines: "
            + ", ".join(stale_allowlist)
            + "\n  Remove these entries from benchmarks/resource-baseline-allowlist.txt."
        )

    missing = sorted(public - profiled_public - allowlisted)
    if missing:
        fail(
            "public contract functions have neither a resource baseline nor an allowlist entry: "
            + ", ".join(missing)
            + "\n  Add measured rows with scripts/update-resource-baseline.py "
            "--note <why>, or add temporary entries to "
            "benchmarks/resource-baseline-allowlist.txt."
        )


def load_and_check_coverage():
    baseline = load_json(ROOT / "benchmarks/baseline.json")
    if baseline.get("format") != BASELINE_FORMAT:
        fail(
            f"benchmarks/baseline.json has format {baseline.get('format')!r}, expected "
            f"{BASELINE_FORMAT}; rewrite it with scripts/update-resource-baseline.py"
        )

    expected = baseline.get("functions") or {}
    if not isinstance(expected, dict) or not expected:
        fail("benchmarks/baseline.json profiles no functions")

    public = contract_public_functions()
    allowlisted = load_allowlist(ROOT / "benchmarks/resource-baseline-allowlist.txt")
    validate_function_coverage(public, set(expected), allowlisted)
    print(
        f"resource baseline coverage: {len(expected)} profiled, "
        f"{len(allowlisted)} temporarily allowlisted, "
        f"{len(public)} public functions"
    )


def change_percent(measured, baseline):
    if baseline == 0:
        return 0.0 if measured == 0 else float("inf")
    return (measured - baseline) / baseline * 100


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--coverage-only",
        action="store_true",
        help="check committed contract-spec and baseline files without running a benchmark",
    )
    args = parser.parse_args()

    load_and_check_coverage()
    if args.coverage_only:
        return 0

    profile_path = ROOT / "benchmarks/resource-profile.json"
    baseline_path = ROOT / "benchmarks/baseline.json"
    snapshot = load_json(profile_path)
    baseline = load_json(baseline_path)

    if snapshot.get("format") != SNAPSHOT_FORMAT:
        fail(
            f"{profile_path.relative_to(ROOT)} has format {snapshot.get('format')!r}, "
            f"expected {SNAPSHOT_FORMAT}; regenerate it with the profile bench"
        )

    threshold = baseline["threshold_percent"]
    measured = snapshot.get("functions") or {}
    expected = baseline.get("functions") or {}

    missing = sorted(name for name in expected if name not in measured)
    unexpected = sorted(name for name in measured if name not in expected)
    if missing:
        fail(
            "the profile did not measure: "
            + ", ".join(missing)
            + "\n  Is the function still in the profile bench? Drop it from the baseline with"
            "\n  scripts/update-resource-baseline.py --drop <name> --note <why>."
        )
    if unexpected:
        fail(
            "the profile measured functions with no baseline: "
            + ", ".join(unexpected)
            + "\n  Run scripts/update-resource-baseline.py --note <why> so a reviewer sees the new cost."
        )

    regressions = []
    improvements = []
    print(f"{'function':<32} {'cost':<17} {'baseline':>12} {'measured':>12} {'change':>9}")
    for name in sorted(expected):
        for field in FIELDS:
            limit = expected[name].get(field)
            value = measured[name].get(field)
            if not isinstance(limit, int):
                fail(f"benchmarks/baseline.json is missing an integer {field} for {name}")
            if not isinstance(value, int):
                fail(f"the profile is missing an integer {field} for {name}")
            change = change_percent(value, limit)
            print(f"{name:<32} {field:<17} {limit:>12} {value:>12} {change:>8.1f}%")
            if change > threshold:
                regressions.append(
                    f"{name}.{field}: {limit} -> {value} ({change:+.1f}%, limit {threshold}%)"
                )
            elif change < -threshold:
                improvements.append(f"{name}.{field}: {limit} -> {value} ({change:+.1f}%)")

    if regressions:
        print("\nMeasured resource regressions past the threshold:", file=sys.stderr)
        for regression in regressions:
            print(f"  {regression}", file=sys.stderr)
        print(
            "\nEither bring the cost back below the threshold, or, if the increase is "
            "reviewed and intended, regenerate the baseline with\n"
            "  scripts/update-resource-baseline.py --note \"why this cost is accepted\"\n"
            "and say so in the PR description.",
            file=sys.stderr,
        )
        return 1

    if improvements:
        print(
            "\nCost improved by more than the threshold; consider re-baselining so the win is "
            "locked in:\n  " + "\n  ".join(improvements),
            file=sys.stderr,
        )

    print(
        f"\nresource baseline covers {len(expected)} profiled public functions "
        f"(threshold {threshold}%, {snapshot.get('runs', 1)} identical runs)"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
