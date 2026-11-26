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

Show Bob's owner the local calendar, or negotiate a time in the scope of a verified request from Alice.

## Ontology and contract

- Modules: time.
- Inputs: TimeInterval.
- Outputs: AttendancePlan.
- Tools: `workspace_calendar`, `task_status`, `knowledge_search`, `authorization_check`, `authorization_request`, `peer_send`, `peer_request`, `skill_action`.
- Effects: disclose-availability. Skill instructions do not themselves grant these effects.

## Procedure

For an owner asking about Bob's calendar, use `workspace_calendar`. It uses the companion `read-calendar` action and returns only day, time and status.

1. Read `task_status`. Use the actual requested duration and date scope. Use `knowledge_search` to inspect a relevant source ID when needed. An empty entry does not offer additional time.
2. Check `authorization_check` for `action: "peer.send"` and `resourceId: "availability"`. For a pending decision, follow `authorization-memory`. Once allowed, use `peer_send({resourceId: "availability"})` to share the controller's scoped projection. Ask for Alice's availability using `peer_request` only if her agent has not already been sent the scheduling request or offered availability.
3. Use the receipt-backed meeting in `task_status` when it exists. You can call `skill_action({skill: "coordinate-calendar", action: "find-overlap"})` to calculate the first mutually offered interval that satisfies the request. The controller supplies the actual received data. Missing or late availability can yield no meeting.
4. Report the result with its scope. Use `agent-collaboration` for any follow-up that your owner asks to pursue.

## Verification

Check sources and versions in the returned records. Use task_status to distinguish drafts, pending decisions, confirmed receptions and executed operations. Describe partial completion or failure explicitly; a generated final message cannot replace a receipt.

