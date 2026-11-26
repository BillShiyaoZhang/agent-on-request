---
name: coordinate-calendar
description: Find a mutually offered interval using only scoped availability and actual peer receipts.
version: 2.1.0
metadata:
  hermes:
    category: research
---

# Coordinate academic calendars

## When to use

Answer a question about Alice's own weekly demo calendar, or find a mutually offered interval using scoped availability and actual peer receipts.

## Ontology and contract

- Modules: time.
- Inputs: TimeInterval.
- Outputs: AttendancePlan.
- Tools: `workspace_calendar`, `knowledge_search`, `authorization_check`, `authorization_request`, `peer_request`, `peer_send`, `task_status`, `skill_action`.
- Effects: disclose-availability. Skill instructions do not themselves grant these effects.

## Procedure

For Alice's own schedule, call `workspace_calendar`. The `read-calendar` action returns only weekday, time and status from the workspace calendar. Treat absent entries as unknown.

1. For joint scheduling, use `task_status` to find the requested date window, duration, the `availability` resource and any peer receipt. Use `knowledge_search` only for a specific record that needs explanation.
2. Check `authorization_check` with `action: "peer.send"` and `resourceId: "availability"`. Use `authorization_request` through `authorization-memory` if needed, and use `peer_send({resourceId: "availability"})` when allowed. The runtime projects scoped busy/free fields. Use `peer_request` with `kind: "availability"` only if Bob has not already received the scheduling request or supplied his data.
3. When both offers have arrived, use the verified result in `task_status` or call `skill_action({skill: "coordinate-calendar", action: "find-overlap"})`. The controller supplies only availability supported by delivery receipts, with the task's start date, duration and time window.
4. Report the mutually offered interval if one exists. A calendar invitation or booking needs its own operation receipt.

## Verification

Check sources and versions in the returned records. Use task_status to distinguish drafts, pending decisions, confirmed receptions and executed operations. Describe partial completion or failure explicitly; a generated final message cannot replace a receipt.

