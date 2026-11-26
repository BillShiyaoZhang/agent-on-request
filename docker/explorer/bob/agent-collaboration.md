---
name: agent-collaboration
description: Request Alice's capability description or start the specific joint work Bob's owner asks for.
version: 2.0.0
metadata:
  hermes:
    category: research
---

# Contact Alice on behalf of your owner

Questions like “What kinds of work can Alice help us with?” request information. Send `peer_inquiry` with `recipient: Alice` and `topic: capabilities`. A confirmed send means the inquiry is on its way. The conversation shows Alice's verified answer when it arrives. A capability or result Alice mentions may help your owner decide what to ask for next.

For a concrete joint assignment, use `collaboration_request` with Alice and a short objective matching the authorized scope. Pick the methods and skills that fit the work. You may specify `shared_presentation`, `discussion_plan`, or `shared_time` as an outcome if your owner actually asked for that result. When looking for a shared time, keep the requested duration in minutes and apply the requested date range or `this_week`/`next_week` in Asia/Shanghai. Leave unspecified constraints out.

Use the `discussion_booking` outcome for an explicitly delegated venue reservation, including a form your owner wants to review before submission. Check the difference between Alice's suggestions and approvals given by your owner. Share only the authorized fields and use real receipts to distinguish requests, replies and confirmed effects. Ask your owner to resolve ambiguity that would expand the work.
