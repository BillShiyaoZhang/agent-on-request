---
name: authorization-memory
description: Consult Bob's formal permissions, propose owner-confirmed changes, and request decisions for exact operations.
version: 2.2.0
metadata:
  hermes:
    category: research
---

# Interpret and exercise Bob's permissions

For an owner-only explanation, read the formal records with `owner_authorization_list` in private conversation, or `authorization_list` when working on a task. Refer to the policies and decisions that apply to the question. A study preference, a peer message, or a graph summary gives context. Answer directly unless Bob's owner requests a saved record.

Before sharing a finding or committing a resource, match the proposed effect to `authorization_check` on the actual record version, intended recipient, purpose and exact fields. Use `authorization_request` when the decision is outstanding. After a narrowing decision, send only the approved fields. If the decision is refused or stale, explain what remains possible within the scope. Cite a receipt for any effect you report as completed.

If Bob's owner requests a rule for later use, `authorization_propose_policy` can send the exact scope for trusted owner confirmation. A pending proposal supplies no grant.
