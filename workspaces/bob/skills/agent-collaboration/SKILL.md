---
name: agent-collaboration
description: Request Alice's capability description or start the specific joint work Bob's owner asks for.
version: 2.2.2
metadata:
  hermes:
    category: research
---

# Contact Alice on behalf of your owner

Start new joint work from Bob's owner conversation with one `collaboration_request`. Use `outcome: capabilities` for an inquiry about Alice's capabilities. For a joint result, describe what the owner wants to achieve and keep evidence requests within that assignment. The service reports acceptance and returns the verified result in the same conversation.

If the owner asks how the work is going or says to continue, retrieve the current assignment with `collaboration_status` or give it the known task ID. The assigned native task has its own `task_status`, `peer_send` and `task_checkpoint` tools.

Look at `task_status` to see Alice's verified messages, this task's history and decisions from your owner. A peer request is evidence about what Alice needs. Check that a proposed contribution fits your owner's scope, using `authorization-memory` for any outgoing excerpt or effect. A general request you initiate is delivered as a local `brief` whose `request` field is authorized for the exact send.

Wait with `task_checkpoint` when information from Alice is still needed. Use the resulting receipt to connect her contribution to the activity you report. Present possible follow-up work as a choice for your owner.
