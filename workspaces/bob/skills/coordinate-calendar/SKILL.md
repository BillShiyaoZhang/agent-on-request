---
name: coordinate-calendar
description: Find a mutually offered interval using only scoped availability and actual peer receipts.
version: 2.2.0
metadata:
  hermes:
    category: research
---

# Coordinate academic calendars

Read Bob's own weekly calendar with `read-calendar`. It returns recorded weekdays, times and their status. For a joint request, distinguish a missing entry from an interval actually offered to Alice. The `availability` projection in `task_status` limits the busy/free fields for `peer_send` to the current request and owner approval. Use `peer_request` if a needed offer is missing.

Evaluate received dates and durations against what each side offered. `skill_action` with `coordinate-calendar` and `find-overlap` can calculate starting and ending options within each overlap from the two verified offers. Use the owner's preferences when picking among valid intervals. If evidence is missing, report what both sides still need to supply.

When you initiated the request, record a final choice with `task_checkpoint` using status `complete` and a `candidate` with `day`, `time` and a `date` for tasks with a date window. If you have both offers and no interval fits, record `candidate: null`. As a contributing peer, report your verified evidence and leave the final choice with the initiator.

