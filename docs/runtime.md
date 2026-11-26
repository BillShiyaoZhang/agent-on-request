# Local Alice and Bob runtime

Node.js 26 or newer is required. `npm start` always creates two local child processes; neither the event app nor its default configuration selects a remote Bob. Each Agent owns independent in-memory contexts, received projections, outgoing ledgers, an ephemeral signing identity and a private temporary working directory. POSIX directories use mode 0700; Windows access follows the parent directory's ACL. The directory is removed on process exit.

## Isolation boundary

Workers start with Node's permission model and exact read allowlists for `agent-worker.mjs`, `runtime-helpers.mjs` and `ontology-dialogue.mjs`. They have no filesystem write, network, child-process, worker-thread, native-addon or Inspector permissions. String code generation, experimental SQLite/FFI and global module search are disabled. Only a small platform/locale environment whitelist and Agent-specific IPC credentials are passed; provider keys and endpoint URLs are never passed to Workers. Missing network permission support fails startup explicitly.

These controls restrict the trusted, fixed Worker implementation. They are not an OS container or a hostile-code sandbox: [Node's permission documentation](https://nodejs.org/api/permissions.html) explicitly limits that guarantee. The harness does not run model-produced code or arbitrary user tools.

Alice receives her own initialized KG, fictional calendar, skills and authorization profile. Bob receives his own initialized KG, profile and synthetic configuration. Neither receives the other's initial private profile. Alice rows enter Bob's context through an exact authorized projection and confirmed delivery. Both Agents use real local IPC and separate processes in Controlled and Live modes.

Each worker starts with its own versioned ontology profile. Peer task modules are delivered through the signed ontology protocol rather than injecting a complete shared private profile during initialization. The worker code knows the supported fictional schema families so it can validate disclosed modules; this is a bounded demonstration, not unknown-ontology discovery.

## Purpose-built harness

The harness consists of the session controller, isolated Agent planners, task working ontologies, accepted mapping/received-fact registries, typed proposals, registered operations, permission gates and receipt checks. It is a bounded event workflow. Each planning stage makes one model request (plus its configured retry budget), obtains one structured proposal, and returns to the controller. The `submit_proposal` function describes proposal data; calling it does not execute an operation. No tool-results continuation history is needed by this single-call design.

```mermaid
flowchart TD
    P[Participant choice] --> C[Session controller]
    C --> A[Alice isolated Worker]
    C --> B[Bob isolated Worker]
    A -->|bound IPC planning request| M[Parent model broker]
    B -->|bound IPC planning request| M
    M -->|server-only subscription Key| L[MiniMax China / M3.1 Flash]
    L -->|proposal JSON| M
    M --> A
    M --> B
    A --> G{Controller permissions + schema + source checks}
    B --> G
    G -->|owner approval when required| R[Researcher dialog]
    R --> G
    G --> O[Registered operation]
    O --> V[Signed destination receipt]
    V --> C
```

Every Agent has an ephemeral Ed25519 identity. The source signs the exact outgoing operation; the receiver verifies the paired identity and signs its immutable receipt. The manager checks the session, epoch, roles, operation ID, payload hash and payload digest. Controller/Worker RPC and model request/response/cancel envelopes are HMAC authenticated; model envelopes also bind request ID and model revision. The parent accepts the role assigned to its Worker connection, never a role selected by a model payload.

## Signed task ontology exchange

The ontology channel exchanges six actual signed messages: Alice's working modules, Bob's working modules, Alice's mapping proposal, Bob's decision and both agents' acknowledgements. Each recipient verifies the paired signature and signs a receipt. The protocol binds session, epoch, round identifier/revision, ordered sequence, preceding message hash and exact payload digest. Repeated identical steps are idempotent; stale rounds, conflicting content, invalid order, altered modules and unsupported candidates fail explicitly.

The conceptual transcript uses join/pick/propose/decide/end/close and records the owner clarification separately from signed execution evidence. Workers register an alignment only after both acknowledgements and a matching task/schema/version. Data messages name their accepted task and mapping version; recipients reject unsupported or stale mappings. A verified Alice data receipt is converted into Bob's numeric-weekday/minute/eligibility facts, and meeting queries consume that registry. Pending or rejected alignment cannot support calendar interpretation.

Guided/Controlled uses deterministic candidate selection with this same signed protocol. Every browser-started Controlled/Live round requests alignment review. In Live, Alice's model selects candidate IDs or none. A proposed acceptance receives an independent model decision from Bob; Alice's refusal already prevents a mapping and needs no further model proposal. The model proposal contract contains `message`, `decision` and `selectedMappingIds`; arbitrary transformation code, out-of-module correspondences and grant fields cannot enter an accepted result. Negative decisions are safely projected as described below. Compatibility API callers that omit `alignmentReview` retain a known Guided mapping for an unambiguous quick start, including in a Live scheduling session. A separate briefing task selects its own module after an actual outbound field scope has been authorized. Replay performs no actual ontology exchange.

The paper-inspired working subset is not a data authorization. Conditional mapping and owner clarification extend the papers' equivalence scope. Publishing selected fictional definitions, interpreting received values, approving disclosure and confirming receipt remain separate operations. See [ontology-dialogue.md](ontology-dialogue.md) for the O/W/AL/N/K correspondence and adaptation boundaries.

The user-facing alignment card makes this concrete: agree how to interpret dates, clock ranges and Free; then independently decide which actual values may be shared. Calendar occupancy and invitation eligibility remain different concepts until the task-scoped interpretation is accepted.

## Model broker and fixed rounds

The administrator configures both Agents from Model configuration. The default is China Token Plan with `MiniMax-M3.1-Flash`, using the subscription Key entered there. Only the parent service performs provider HTTP requests. Each round captures the current provider, model revision, per-role settings and Key in parent memory; Workers receive only sanitized availability, model name, timeout and role settings. Saving global models does not mutate existing rounds or cancel their planning. A new round captures the new revision.

The model broker makes exactly one attempt per request. A Worker owns the complete attempt budget: transport/timeouts, JSON/schema validation and semantic validation all share `1 + retryLimit` calls for that role and planning stage. New model configurations default to one retry; existing explicit zero remains one attempt. Validation runs inside the same loop, before any ontology proposal is signed or a data operation is prepared. There is no second independent schema-retry budget or broker retry loop.

Correction uses only a fixed instruction and safe error code with the original allowed task/source context. Failed provider text, malformed output and arbitrary exception messages are never copied into a correction prompt. Unknown mapping IDs, incomplete acceptance, invented meeting intervals, changed source brief values and unsupported action/grant fields remain invalid in accepting proposals until a new model proposal passes validation. During ontology alignment, a complete parsed object with an own `decision: 'reject'` or `'none'` is conservatively projected to a refusal before positive-proposal schema checks. A bounded valid explanation is preserved; a missing, blank or oversized explanation uses a fixed message, and all identifiers/extras are discarded. Both the stage-scoped provider parser and Worker enforce this negative decision, which does not trigger correction into acceptance. Unknown decisions and accepting outputs remain strict. Exhaustion returns the original error class and a whitelisted planning-step identifier; it cannot become Guided success.

Every attempt checks the current session, planning generation, configuration revision and applicable ontology round. Abort, clear, policy change and process shutdown cancel pending broker work and discard late responses. Policy changes invalidate Bob's in-flight planning while preserving his immutable previously received snapshots. Provider keys are sent only as authorization headers; redirects are rejected. Errors do not copy provider bodies or network exception text into the UI.

MiniMax uses function proposals, `max_completion_tokens`, and separated reasoning. M3.1 Flash requires adaptive thinking. The parser accepts a single registered function call or final JSON, rejects unparseable or invalid accepting outputs and drops reasoning. The conservative ontology-refusal rule above applies only to a complete recognized negative object. The advanced compatible-provider option retains JSON-object mode for test services. See [MiniMax integration](minimax.md) for the exact defaults and official sources.

Initial/additional Bob planning cannot see his private brief body. Brief planning sees Bob's own configured brief; public Bob messages remain fixed safe summaries until actual fields are authorized. Meeting proposals must fit the registered task duration within both a mapped received Alice interval and Bob's own availability. The interface offers 30, 45 or 60 minutes; the API additionally supports 15 minutes. The default task is 30 minutes. Missing day/time/status does not imply availability. Invalid proposals never execute or silently become Controlled success.

Controlled uses rules and never contacts a provider, even if a Key is configured. Replay displays a labeled synthetic trajectory and creates no real delivery or research record. Choosing Live discloses model traffic separately from optional research consent.

## Recovery and lifecycle

Identical operation IDs and exact payloads return the original immutable receipt. Different content using the same ID fails. Refresh, reconnection and reconfiguration do not deliver data automatically; retry is an explicit controller operation.

A planning retry obtains and validates a fresh proposal, whereas a delivery retry verifies/reuses the exact existing approved operation. Recovery retains already confirmed receipt-backed snapshots and semantic facts. It does not fabricate delivery, erase received knowledge or widen permissions. Guided recovery requires an explicit new round rather than an automatic mode switch.

The participant action `skip_optional_brief` ends an unfinished optional context step while preserving an exact already-confirmed meeting. It requires a paused non-Replay round with sharing still active, waiting step `bob_brief` or `brief_alignment`, and no pending delivery other than that optional meeting brief. It clears the pending brief and cancels its pending approvals, records `optional_brief_skipped` and completes the task as `arranged`. It makes no model call or data send, consumes no further grant use and retains immutable receipts. A prepared but unconfirmed meeting cannot satisfy this guard.

`verifyReceipt` is read-only: it returns the verified receipt or null and cannot create a send. Expired authorization first triggers receipt lookup, then a fresh approval if no receipt exists. `clear` evicts both contexts, aborts planning and retires the epoch. A late operation cannot revive that epoch. A new round begins with new identifiers and empty peer knowledge. Cleanup must be confirmed before starting another round; crashes are reported as technical failures.

End, stop sharing, pause, current-round configuration changes, reset and shutdown preempt in-flight planning before waiting for the session queue. Restrictive participant intents first validate authentication, request ID, exact intent digest and current version. The controller advances an interruption generation, cancels Worker model calls, and ignores results from older generations. Cleanup or the new configuration then enters the queue. Real receipts arriving from an already-authorized delivery remain historical facts; cancellation never claims they were deleted. Pause preserves its continuation for an explicit resume. The browser keeps unresolved operation IDs and ignores older state responses, so a late sharing response cannot revive an ended round.

`status()` reports local transport and permission metadata. `close()` clears active contexts, terminates both processes and removes temporary directories. The old authenticated HTTP peer adapter remains for library compatibility tests; the event server ignores remote-Bob settings and Live remote operation is not supported.

Condition bundles, research records, model settings and profiles replace their persisted snapshot by atomic rename. On Windows only, `EPERM`, `EACCES` and `EBUSY` from that rename receive at most four short waits of 25, 50, 100 and 200 ms before the same operation is retried. The destination is never deleted to force replacement, permissions are not bypassed, and persistent or other errors still fail. Each store retains its serialized save/revision behavior and cleans its own generated temporary file after failure.

The central controller is trusted and still manages both local stakeholders. Process separation, exact message scopes and signatures demonstrate implementation boundaries, not a formal privacy guarantee or independently administered cross-machine deployment. HTTP owner views exclude peer private state; authenticated observer views intentionally inspect synthetic state for research. The open-controls local demo is not a multi-tenant security configuration.

## Verification

`npm test` exercises real Worker permissions, independent processes, exact projections, immutable signed receipts, model brokers and cancellation, provider failures, role-bound requests, model revision snapshots, secret storage/redaction, admin and participant authority, lifecycle and consent. Providers in automated tests are local fixtures; no paid external model is called.
