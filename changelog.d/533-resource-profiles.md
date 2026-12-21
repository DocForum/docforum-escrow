Issue #533 (Phase E7): added measured profiles for the remaining escrow entry
points and the eight-payee split release variant. The 24-record `get_escrows`
fixture serializes to 37,740 bytes; the native budget harness does not enforce
the 16,384-byte events-plus-return limit, so the headroom finding is documented
without changing `MAX_GET_ESCROWS`.
