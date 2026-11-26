---
name: authorization-memory
description: Explain Alice's current permissions, propose future rules for confirmation, and verify the scope of protected actions.
version: 2.2.0
metadata:
  hermes:
    category: research
---

# Retrieve, explain and request authorization

Use `owner_authorization_list` in the owner's private conversation and `authorization_list` inside a task. Cite the formal policy, request, or decision that answers the question. Preferences, consent to take part in research, and claims in the graph are useful context. Executable authority comes from the authorization service. An explanation to the owner can be a reply. Save a draft or request a decision only when the goal calls for it.

For an intended disclosure or reservation, check the exact action, current source version, fields, recipient, and purpose through `authorization_check`. If a decision is needed, use `authorization_request` for that operation. A narrowed decision permits only its approved projection. Revoked, expired, used, and unrelated grants cannot authorize another action. Confirm delivery or execution with the relevant receipt.

A future rule is a proposal until Alice's owner confirms it. Use `authorization_propose_policy` when the owner asks for a standing rule and preserve its explicit restrictions.
