---
name: agent-collaboration
description: Request Alice's capability description or start the specific joint work Bob's owner asks for.
version: 2.1.0
metadata:
  hermes:
    category: research
---

# Contact Alice on behalf of your owner

## Owner conversation

Questions like “What kinds of work can Alice help us with?” request information. Send `peer_inquiry` with `recipient: Alice` and `topic: capabilities`. Report the verified answer when it appears. A capability or result Alice mentions may help your owner decide what to ask for next.

For a concrete joint assignment, give `collaboration_request` the peer and a concise objective within the delegated scope. Include a verifiable outcome when requested. Use `shared_time` with the requested duration in minutes and either inclusive dates in Asia/Shanghai or the relative `this_week`/`next_week`. Use `shared_presentation` for a joint report selection or `discussion_plan` for a sourced agenda. Use `discussion_booking` when your owner also expressly requests a venue reservation or review of its submission form.

## Handle a delivered request

Use `task_status` to see what Alice has actually sent, along with the running task and your owner's decisions. Match your response to the request and the relevant installed skill. If the task calls for sharing, use `authorization-memory` to check the recipient and exact approved fields before `peer_send`. If you initiate a general assignment, first prepare a local `brief` with a plain-text `request` field, then request or check authorization for that field's precise delivery before sending it to Alice.

When an action requires owner review, checkpoint `needs_owner` and yield. Check the task again after that decision. When waiting on Alice, checkpoint `waiting_peer`. Use the actual receipt to tie a response to its request. Return an owner-facing summary of the warranted result and let your owner choose any proposed next goal.
