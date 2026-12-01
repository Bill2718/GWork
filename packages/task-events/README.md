# @gwork/task-events

Small, transport-independent Run event projection. It is not a NestJS event store, SSE server, or source of authorization decisions.

## Contract

- Events require `schemaVersion: 1`, task/run IDs, a non-empty event ID/type, positive safe integer `seq`, parseable `at`, and a payload field.
- A projection accepts only its own task/run, contiguous sequence numbers, and unseen event IDs. A gap does not advance the cursor; the caller must request replay from `lastSeq`.
- Only `run.queued`, `run.starting`, `run.started`, `approval.requested`, `approval.resolved`, `run.cancelling`, and `run.finished` can change Run status. `run.started` means `RUNNING` without requiring a status field; `run.finished` requires a terminal `payload.status`. `approval.resolved` returns to `RUNNING` for explicit `APPROVED`, `REJECTED`, or `EXPIRED` decisions so the runtime can continue with the decision result. Other event types cannot change status via payload fields.
- Invalid transitions and nonterminal updates after a terminal status advance the event cursor but do not change the projected status. Results distinguish `cursorAdvanced` from `projectionChanged`.
- The in-memory event ID cache retains the most recent 2,048 IDs. Since seq rejects older replay, this bounds projection memory. A production event store must still enforce run-wide `UNIQUE(runId, eventId)` and `UNIQUE(runId, seq)` constraints.

Run `pnpm --filter @gwork/task-events test` for the pure logic contract. The product preview imports this module for a synthetic demonstration; no network or persistent storage is involved.
