---
name: coordinate-calendar
description: Look up Bob's calendar and compare available times each party actually offered.
version: 2.2.2
metadata:
  hermes:
    category: research
---

# Calendar

For Bob's owner conversation, `read-calendar` returns the recorded weekdays, times and their status. Inside a joint task, check `task_status.availability` to see which offers were delivered to Alice and which offers she sent. Share Bob's scoped `availability` through `peer_send` when the task needs it and the owner permits it. Use `peer_request` if an offer you need is missing.

Inside the assigned task, `skill_action` with `coordinate-calendar` and `find-overlap` calculates options within the durations and dates supported by the two verified offers. As the contributing peer, record a short completion checkpoint after delivering the requested evidence. Alice will submit the final candidate when she initiated the task.

When Bob initiated the task, choose from `task_status.resultContract.candidates` using Bob's needs and preferences. Submit the chosen object as `candidate` with `task_checkpoint` status `complete`, or submit `candidate: null` when both verified offers yield an empty list. For a request to find time, this verified choice is the result.

