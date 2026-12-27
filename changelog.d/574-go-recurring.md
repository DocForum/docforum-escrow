Issue #574 (Phase E6): added recurring-schedule support to the Go SDK
(`CreateSchedule`, `FundNext`, `CancelSchedule`, `GetSchedule`,
`ApproveScheduleAllowance`, `RecurringSchedule`, `CreateScheduleParams`,
`CreateScheduleResult`, and `IsScheduleTerminal`). `FundNext` signs with the
fee payer only, `ApproveScheduleAllowance` calls the token's SEP-41 `approve`
with offline validation of `amount` and `liveUntilLedger`, and
`ErrScheduleTooEarly` / `ErrScheduleComplete` / `ErrScheduleCancelled` let
keepers distinguish wait from stop. No contract change; additive Go API, so
the next `sdk-go` tag is a minor bump (`sdk-go/VERSIONING.md`).
