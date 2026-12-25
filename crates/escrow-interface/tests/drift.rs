// Offline drift checks: this crate re-declares contract types so calling
// contracts can decode escrow results and failures. These tests parse the
// contract sources in this repository (no network) and fail if the copies
// drift in either direction.

use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;

fn read(relative: &str) -> String {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(relative);
    fs::read_to_string(&path).unwrap_or_else(|error| panic!("read {}: {error}", path.display()))
}

// Return the brace-delimited body of the first declaration matching `decl`.
fn body(source: &str, decl: &str) -> String {
    let start = source
        .find(decl)
        .unwrap_or_else(|| panic!("missing declaration: {decl}"));
    let open = start
        + source[start..]
            .find(char::from(123u8))
            .expect("opening brace");
    let mut depth = 0usize;
    for (offset, ch) in source[open..].char_indices() {
        match ch as u32 {
            123 => depth += 1,
            125 => {
                depth -= 1;
                if depth == 0 {
                    return source[open + 1..open + offset].to_string();
                }
            }
            _ => {}
        }
    }
    panic!("unclosed declaration: {decl}")
}

fn is_code(line: &str) -> bool {
    !line.is_empty() && !line.starts_with("/") && !line.starts_with("#")
}

// Every `Variant = code` pair in an `Error` enum, keyed by variant name.
fn error_codes(source: &str) -> BTreeMap<String, u32> {
    let mut codes = BTreeMap::new();
    for line in body(source, "pub enum Error").lines() {
        let line = line.trim();
        if !is_code(line) {
            continue;
        }
        let Some((name, code)) = line.split_once("=") else {
            continue;
        };
        let name = name.trim().to_string();
        let code: u32 = code
            .trim()
            .trim_end_matches(",")
            .parse()
            .unwrap_or_else(|_| panic!("bad error code for {name}"));
        assert!(
            codes.insert(name.clone(), code).is_none(),
            "duplicate {name}"
        );
    }
    codes
}

// Variant names of a plain enum, in declaration order.
fn variants(source: &str, decl: &str) -> Vec<String> {
    body(source, decl)
        .lines()
        .map(str::trim)
        .filter(|line| is_code(line))
        .map(|line| {
            line.split(|ch: char| !ch.is_alphanumeric() && ch != char::from(95u8))
                .next()
                .expect("variant name")
                .to_string()
        })
        .collect()
}

// `(field name, field type)` pairs of a struct, in declaration order.
// Field order is part of the Soroban encoding, so order matters here.
fn fields(source: &str, decl: &str) -> Vec<(String, String)> {
    body(source, decl)
        .lines()
        .map(str::trim)
        .filter_map(|line| line.strip_prefix("pub "))
        .filter_map(|line| line.split_once(":"))
        .map(|(name, ty)| {
            (
                name.trim().to_string(),
                ty.trim()
                    .trim_end_matches(",")
                    .chars()
                    .filter(|ch| !ch.is_whitespace())
                    .collect(),
            )
        })
        .collect()
}

#[test]
fn error_codes_match_contract_in_both_directions() {
    let interface = read("src/lib.rs");
    let contract = read("../../contracts/escrow/src/errors.rs");
    let interface_codes = error_codes(&interface);
    // Map equality catches a variant missing from, extra in, or renumbered
    // in either copy.
    assert_eq!(
        interface_codes,
        error_codes(&contract),
        "interface Error drifted from contracts/escrow/src/errors.rs"
    );
    assert_eq!(interface_codes.get("DuplicateConditionRef"), Some(&60));
    assert_eq!(interface_codes.get("InvalidReleaseDeadline"), Some(&61));
}

#[test]
fn shared_type_layout_matches_contract() {
    let interface = read("src/lib.rs");
    let contract = read("../../contracts/escrow/src/types.rs");
    assert_eq!(
        variants(&interface, "pub enum EscrowStatus"),
        variants(&contract, "pub enum EscrowStatus"),
        "EscrowStatus variants drifted from contracts/escrow/src/types.rs"
    );
    for decl in ["pub struct PayeeShare", "pub struct EscrowData"] {
        assert_eq!(
            fields(&interface, decl),
            fields(&contract, decl),
            "{decl} field order or types drifted from contracts/escrow/src/types.rs"
        );
    }
}
