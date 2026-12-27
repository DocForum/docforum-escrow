---
file: README.md
after: "The SDK exports an in-memory `FakeEscrowClient`"
---
`FakeEscrowClient` supports core creation/settlement (`createEscrow`, `getStatus`, `getEscrow`, `release`, `refund`) and lifecycle amendments (`accept`, `cancel`, `topUp`, `transferPayee`), with `failNext` failure injection for each operation (issue #614).
