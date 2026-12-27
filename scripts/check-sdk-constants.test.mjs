import test from 'node:test';
import assert from 'node:assert/strict';
import {
  numericValue,
  parseContractConstantsFromSource,
  parsePythonConstantsFromSource,
  parseSdkConstantsFromSource,
  checkMirrored,
  shadowingFailures,
  MIRRORED,
  MIRRORED_PYTHON,
} from './check-sdk-constants.mjs';

const c = (name, value, raw, file = 'contract.rs') =>
  [name, { value, raw: raw ?? String(value), file }];

const map = (entries) => new Map(entries);

test('numericValue parses plain, underscored and suffixed literals', () => {
  assert.equal(numericValue('16'), 16);
  assert.equal(numericValue('1_000'), 1000);
  assert.equal(numericValue('12u32'), 12);
  assert.equal(numericValue('5_000i64'), 5000);
  assert.equal(numericValue('MAX'), undefined);
});

test('parseContractConstantsFromSource reads pub const u32 definitions', () => {
  const src = `
pub const MAX_BATCH_SIZE: u32 = 16;
pub const MAX_SETTLE_OPS: u32 = 12;
pub const NOT_NUMERIC: &str = "hello";
`;
  const got = parseContractConstantsFromSource(src, 'constants.rs');
  assert.equal(got.get('MAX_BATCH_SIZE').value, 16);
  assert.equal(got.get('MAX_SETTLE_OPS').value, 12);
  assert.equal(got.get('NOT_NUMERIC').value, undefined);
});

test('parsePythonConstantsFromSource reads module-level numeric constants', () => {
  const src = `
MAX_RELEASERS = 10
MAX_APPROVAL_EXPIRATION_LEDGERS = 1_000
I128_MAX = 2**127 - 1
    CLASS_CONST = 99
MAX_CONDITION_REF_LEN = 64  # mirrors the contract
`;
  const got = parsePythonConstantsFromSource(src, 'client.py');
  assert.equal(got.get('MAX_RELEASERS').value, 10);
  assert.equal(got.get('MAX_APPROVAL_EXPIRATION_LEDGERS').value, 1000);
  assert.equal(got.get('MAX_CONDITION_REF_LEN').value, 64);
  // Expression RHS is not a bare numeric literal.
  assert.equal(got.has('I128_MAX'), false);
  // Indented (class/function) constants are ignored.
  assert.equal(got.has('CLASS_CONST'), false);
});

test('parseSdkConstantsFromSource reads exported TS constants', () => {
  const src = `
export const MAX_BATCH_SIZE = 16;
export const MAX_CONDITION_REF_LENGTH = 64;
export const LABEL = "text";
`;
  const got = parseSdkConstantsFromSource(src, 'sdk.ts');
  assert.equal(got.get('MAX_BATCH_SIZE').value, 16);
  assert.equal(got.get('MAX_CONDITION_REF_LENGTH').value, 64);
  assert.equal(got.has('LABEL'), false);
});

test('checkMirrored passes when values match', () => {
  const contract = map([
    c('MAX_RELEASERS', 10),
    c('MAX_GET_ESCROWS', 24),
    c('MAX_BATCH_SIZE', 16),
    c('MAX_SETTLE_OPS', 12),
    c('MAX_CONDITION_REF_LEN', 64),
  ]);
  const parsed = map([
    ['MAX_RELEASERS', { value: 10, raw: '10', file: 'client.py' }],
    ['MAX_GET_ESCROWS', { value: 24, raw: '24', file: 'client.py' }],
    ['MAX_BATCH_SIZE', { value: 16, raw: '16', file: 'client.py' }],
    ['MAX_SETTLE_OPS', { value: 12, raw: '12', file: 'client.py' }],
    ['MAX_CONDITION_REF_LEN', { value: 64, raw: '64', file: 'scval.py' }],
  ]);
  const failures = checkMirrored({
    mirrored: MIRRORED_PYTHON,
    contract,
    parsed,
    kind: 'sdk-python',
  });
  assert.deepEqual(failures, []);
});

test('checkMirrored fails on drift', () => {
  const contract = map([
    c('MAX_RELEASERS', 10),
    c('MAX_GET_ESCROWS', 24),
    c('MAX_BATCH_SIZE', 16),
    c('MAX_SETTLE_OPS', 12),
    c('MAX_CONDITION_REF_LEN', 64),
  ]);
  const parsed = map([
    ['MAX_RELEASERS', { value: 11, raw: '11', file: 'client.py' }],
    ['MAX_GET_ESCROWS', { value: 24, raw: '24', file: 'client.py' }],
    ['MAX_BATCH_SIZE', { value: 16, raw: '16', file: 'client.py' }],
    ['MAX_SETTLE_OPS', { value: 12, raw: '12', file: 'client.py' }],
    ['MAX_CONDITION_REF_LEN', { value: 64, raw: '64', file: 'scval.py' }],
  ]);
  const failures = checkMirrored({
    mirrored: MIRRORED_PYTHON,
    contract,
    parsed,
    kind: 'sdk-python',
  });
  assert.equal(failures.length, 1);
  assert.match(failures[0], /MAX_RELEASERS = 11 does not match/);
});

test('checkMirrored fails when the mirrored constant disappears', () => {
  const contract = map([
    c('MAX_RELEASERS', 10),
    c('MAX_GET_ESCROWS', 24),
    c('MAX_BATCH_SIZE', 16),
    c('MAX_SETTLE_OPS', 12),
    c('MAX_CONDITION_REF_LEN', 64),
  ]);
  const parsed = map([
    ['MAX_RELEASERS', { value: 10, raw: '10', file: 'client.py' }],
    ['MAX_GET_ESCROWS', { value: 24, raw: '24', file: 'client.py' }],
    ['MAX_BATCH_SIZE', { value: 16, raw: '16', file: 'client.py' }],
    ['MAX_SETTLE_OPS', { value: 12, raw: '12', file: 'client.py' }],
  ]);
  const failures = checkMirrored({
    mirrored: MIRRORED_PYTHON,
    contract,
    parsed,
    kind: 'sdk-python',
  });
  assert.equal(failures.length, 1);
  assert.match(failures[0], /MAX_CONDITION_REF_LEN is missing/);
});

test('checkMirrored fails when the contract constant is missing', () => {
  const contract = map([]);
  const parsed = map([['MAX_RELEASERS', { value: 10, raw: '10', file: 'client.py' }]]);
  const failures = checkMirrored({
    mirrored: MIRRORED_PYTHON,
    contract,
    parsed,
    kind: 'sdk-python',
  });
  assert.equal(failures.length, MIRRORED_PYTHON.length);
  assert.match(failures[0], /contract constant MAX_RELEASERS is missing/);
});

test('shadowingFailures flags a Python constant that mirrors a contract name without being listed', () => {
  const contract = map([
    c('MAX_RELEASERS', 10),
    c('MAX_FEE_BPS', 1000),
  ]);
  const parsed = map([
    ['MAX_RELEASERS', { value: 10, raw: '10', file: 'client.py' }],
    // MAX_FEE_BPS shadows the contract name but is not in MIRRORED_PYTHON.
    ['MAX_FEE_BPS', { value: 1000, raw: '1000', file: 'client.py' }],
  ]);
  const mapped = new Set(MIRRORED_PYTHON.flatMap((e) => [e.contract, e.name]));
  const failures = shadowingFailures({
    contract,
    parsed,
    mapped,
    table: 'MIRRORED_PYTHON',
  });
  assert.equal(failures.length, 1);
  assert.match(failures[0], /MAX_FEE_BPS mirrors contract MAX_FEE_BPS but is not in MIRRORED_PYTHON/);
});

test('shadowingFailures ignores constants that are not contract names or are already mapped', () => {
  const contract = map([c('MAX_RELEASERS', 10)]);
  const parsed = map([
    ['MAX_RELEASERS', { value: 10, raw: '10', file: 'client.py' }],
    ['MAX_APPROVAL_EXPIRATION_LEDGERS', { value: 1000, raw: '1_000', file: 'client.py' }],
  ]);
  const mapped = new Set(MIRRORED_PYTHON.flatMap((e) => [e.contract, e.name]));
  const failures = shadowingFailures({
    contract,
    parsed,
    mapped,
    table: 'MIRRORED_PYTHON',
  });
  assert.deepEqual(failures, []);
});

test('MIRRORED and MIRRORED_PYTHON tables cover the expected limits', () => {
  assert.deepEqual(
    MIRRORED_PYTHON.map((e) => e.contract).sort(),
    ['MAX_BATCH_SIZE', 'MAX_CONDITION_REF_LEN', 'MAX_GET_ESCROWS', 'MAX_RELEASERS', 'MAX_SETTLE_OPS'],
  );
  // Go SDK limits are intentionally not in the Python table.
  assert.equal(
    MIRRORED_PYTHON.some((e) => e.contract === 'MAX_FEE_BPS'),
    false,
  );
  assert.equal(MIRRORED.some((e) => e.contract === 'MAX_BATCH_SIZE'), true);
});
