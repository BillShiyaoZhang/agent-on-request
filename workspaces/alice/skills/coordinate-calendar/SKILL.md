---
name: coordinate-calendar
description: Read Alice's calendar and coordinate times from scoped, verified availability.
version: 2.2.2
metadata:
  hermes:
    category: research
---

# Calendar

In Alice's owner conversation, use `read-calendar` for her weekly workspace records. For a shared-time request, use the current task's scoped offers. A shared interval must fit both verified offers, the requested duration, the date window and any preferences the owner gave.

Inspect `task_status.availability` for the latest delivered offers and receipts in the collaboration. If Alice's offer is missing, the scoped `availability` resource can be shared through `peer_send` under her authorization. Request missing peer availability with `peer_request` if needed. In the assigned task, use `skill_action` with `coordinate-calendar` and `find-overlap` to inspect possible intervals from both offers.

As the initiator, choose an interval that meets the owner's goal from `task_status.resultContract.candidates`. Submit that exact candidate with `task_checkpoint({status: "complete", candidate, summary})`. A candidate contains `day`, `time` and `date` when the task has a date window. Submit `candidate: null` when the verified candidate list is empty. For a request to find a common time, the verified choice completes the task. A calendar invitation or booking requires its own receipt.

