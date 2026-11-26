---
name: coordinate-calendar
description: Find a mutually offered interval using only scoped availability and actual peer receipts.
version: 2.2.0
metadata:
  hermes:
    category: research
---

# Coordinate academic calendars

The `read-calendar` action reports Alice's own weekly workspace records as weekday, time and status. Treat an omitted entry as unknown. A shared interval must fit both verified offers, the requested duration, the date window and any preferences the owner gave.

`task_status` provides the scoped `availability` resource and actual peer receipts. Use `peer_send` for the authorized busy/free projection. You can request missing availability through `peer_request` or use `skill_action({skill: "coordinate-calendar", action: "find-overlap"})` for interval candidates computed from the received offers. The action provides candidates that start at each overlap's earliest or latest possible time.

Use the requested constraints to choose an interval from the verified offers. As the initiator, submit the selected interval with `task_checkpoint({status: "complete", candidate: {day, date, time}})`, including `date` when the task has a date window. Use `candidate: null` when both offers are available and there is no match. A matching interval supports a time recommendation. A calendar invitation or booking requires its own receipt.

