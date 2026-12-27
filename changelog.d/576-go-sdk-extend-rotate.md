Issue #576 (Phase E6): added `ExtendRefundAfter` and `RotateReleaser` two-party
amendment methods to the Go SDK (`sdk-go/client.go`), with client-side validation,
deduplicated multi-signer authorization (including single-signature handling when
payer and releaser share an address, #287), offline unit tests, integration tests,
and README documentation. No contract change.
