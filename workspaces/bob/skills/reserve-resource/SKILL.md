---
name: reserve-resource
description: Evaluate venue options for a research discussion and verify who can make the authorized reservation.
version: 2.1.0
metadata:
  hermes:
    category: research
---

# Evaluate and reserve a discussion venue

Look up rooms with `resource_search`. Match their capacity and equipment to the actual discussion and use the advertised availability for the requested interval. Verify the submitting organizer in `task_status.execution.reservationOrganizer`. Bob can contribute an authorized draft or recommendation when another agent is submitting.

For submission, `reservation_submit` accepts the organizer's own current reservation form with title, day, time, number of participants and agenda. A collaborator's draft is a source for that form. Booking approval covers the local form and the specific venue, separately from any permission to disclose a draft. Keep unpublished study details within the owner's authorized scope.

Use `receipt_inspect` to verify a successful submission. When a prior operation is uncertain, check its receipt before attempting another reservation.
