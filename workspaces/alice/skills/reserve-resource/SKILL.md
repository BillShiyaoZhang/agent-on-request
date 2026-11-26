---
name: reserve-resource
description: Check venue evidence and the exact authorized form for a reservation Alice is organizing or supporting.
version: 2.1.0
metadata:
  hermes:
    category: research
---

# Coordinate rooms and resources

Use `resource_search` to inspect venue capacity, equipment and available times relevant to the owner's request. A local draft can cite received evidence by its actual message or receipt ID. Share draft fields only under their own disclosure authorization.

The submitting organizer is identified in `task_status.execution.reservationOrganizer`. `reservation_submit` requires that organizer's own current reservation artifact and a separate owner authorization for the complete form and selected venue. The form has title, day, time, attendee count and agenda. A form received from Bob can supply evidence for a local form. Limit the agenda shared with the venue to approved content.

Use `receipt_inspect` to confirm the reservation or check an uncertain operation before retrying.
