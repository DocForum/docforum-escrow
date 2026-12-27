---
file: ARCHITECTURE_ESSENTIALS.md
after: "get_schedule(schedule_id) -> RecurringSchedule // read-only schedule record"
---
next_schedule_id() -> u64 // IMPLEMENTED (issue #514) — read-only view of the schedule id counter: the next id create_schedule will assign; 0 on an untouched contract
get_schedules(ids: Vec<u64>) -> Result<Vec<Option<RecurringSchedule>>, Error> // IMPLEMENTED (issue #514) — read-only batch of get_schedule; None for unknown ids; at most MAX_GET_SCHEDULES = 24 ids (BatchTooLarge)
