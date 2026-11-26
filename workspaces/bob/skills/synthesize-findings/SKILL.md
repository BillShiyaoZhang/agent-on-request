---
name: synthesize-findings
description: Trace observations supporting findings and summarize design implications with context and limitations.
version: 2.1.0
metadata:
  hermes:
    category: research
---

# Synthesize scoped research findings

## When to use

Trace observations supporting findings and summarize design implications with context and limitations.

## Ontology and contract

- Modules: findings.
- Inputs: Finding, Observation.
- Outputs: DesignImplication, StudyReport.
- Tools: `knowledge_search`, `artifact_prepare`, `artifact_revise`, `knowledge_record`.
- Effects: write-local-draft, write-private-knowledge. Skill instructions do not themselves grant these effects.

## Procedure

Use knowledge_record when the owner asks to maintain research memory: submit typed private nodes and relations with source references. This updates only the current identity workspace and cannot certify public content or create authorization.

1. Use knowledge_search to follow Finding supportedBy Observation and Observation observedIn StudySession.
2. Retrieve the applicable protocol, use context and limitations before combining findings.
3. Distinguish a reported observation, an interpretation and a suggested DesignImplication in the prepared output.
4. Create a sourced report or implication using artifact_prepare/revise. Clearly label synthetic fixture evidence and avoid claiming a real user-study result.

## Compare presentations with Alice

Use Bob's own annotations and the public program to reason about relevant user-study and interaction findings. Exchange scoped `report-interests` with the local record type and share the `working-ontology` definitions needed for this comparison. Check permissions through `authorization-memory` and wait for actual receipts. Compare your presentation record type with Alice's received type, then independently propose or review that correspondence. A topical overlap can help explain the choice but does not establish that the two presentation records correspond.

Call `skill_action({skill: "synthesize-findings", action: "choose-presentation"})` when the task has actual lists and accepted presentation-type evidence. The action compares received report IDs in program order. Cite the verified `task_status` result and receipts in your answer.

## Verification

Check sources and versions in the returned records. Use task_status to distinguish drafts, pending decisions, confirmed receptions and executed operations. Describe partial completion or failure explicitly; a generated final message cannot replace a receipt.

