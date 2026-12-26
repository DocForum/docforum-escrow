---
file: ARCHITECTURE_ESSENTIALS.md
section: Go client (issue #128)
---
Issue #574 adds recurring-schedule support (`CreateSchedule`, `FundNext`,
`CancelSchedule`, `GetSchedule`, `ApproveScheduleAllowance`,
`RecurringSchedule`, and `IsScheduleTerminal`), wrapping `create_schedule`,
`fund_next`, `cancel_schedule`, `get_schedule` (ADR 0015) and the token's
SEP-41 `approve`. `FundNext` needs only a fee payer, `GetSchedule` returns
`nil` and `ErrNotFound` for missing schedules, and `ErrScheduleTooEarly` vs
`ErrScheduleComplete`/`ErrScheduleCancelled` let Go keepers distinguish wait
from stop. Additive Go API (minor `sdk-go` version bump; no contract change).
