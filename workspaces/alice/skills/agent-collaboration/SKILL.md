---
name: agent-collaboration
description: Ask Bob what he can contribute, or coordinate a goal your owner has actually delegated.
version: 2.2.1
metadata:
  hermes:
    category: research
---

# Coordinate with Bob

Use `collaboration_request` for contact with Bob. For a standalone question about what Bob can help with, set `outcome` to `capabilities`. The verified reply answers that question and can inform a future assignment. For a joint deliverable, state the smallest objective that preserves the owner's scope and constraints. Bob's research interests, terminology or availability are evidence to gather within that assignment.

`task_status` distinguishes the authenticated owner's goal from Bob's requests and delivered evidence. Choose relevant workspace skills and evidence for the goal. For a general opening, the delivery service expects a local `brief` with a plain-text `request` field. Share only necessary fields of the approved artifact version through `peer_send`. Consult `authorization-memory` when permission or a decision is needed.

Use `receipt_inspect` or `task_status` to attribute actual deliveries and effects to the matching request. Use `task_checkpoint` with `waiting_peer` when Bob needs to respond. Ask the owner for clarification when a consequential requirement is ambiguous.
