# Workflow save latency

These changes cover Overview ticking and Case Management review/approval for all matters. They have been verified locally with synthetic data. Ismail Ustun's production records have not been inspected: DNS resolution succeeded after the approved fallback, but the configured database connection was rejected.

## Cause and changes

Completing reviewed work on a partially paid matter can redistribute collected value across many existing staff earnings entries. The previous implementation updated and audited each correction separately. In the 60-action fixture, one review completion issued 357 finds, 183 updates, 177 inserts and 156 deletes, taking 54.659 seconds with added database latency.

- Financial inserts/corrections now use a validated batch inside the existing transaction. Revision checks, frozen TPA, prior inputs and audit records remain intact. An audit failure or one stale revision aborts the entire batch.
- The financial transaction reads current inputs and ledger entries together, excluding historical revision arrays from the read. Related audit records use normal model validation and retention hooks once per batch.
- Workflow handlers reuse their own freshly read rate inputs for one save. This reuse is scoped to a document/request and version, never crosses sessions, and never survives a second save. Transactions reread their inputs.
- Untouched activity-rate arrays stay unchanged. Step lookups and task-rate snapshots are indexed/reused during fee calculation. Delegated-task lifecycle updates share one ordered database batch.
- Deferred handoff notifications use one atomic durable-outbox write. Duplicate submissions preserve read/opened/resolved state and cannot reset email delivery.
- Vehicle ownership-transfer completion emails also use durable background delivery. They retain transactional behavior independent of staff notification rollout, provider idempotency/retries, and a current-approval check before sending.
- Large lists reuse currency/date formatters and action lookups. Overview ticks retain their saving indicator, use keepalive requests, and warn before a refresh can discard queued changes. A response still confirms persisted work and earnings.

Automatic notification handling is preserved: handled review requests, approvals, corrections and finished-work reminders become read/opened, leave the unread count and remain in history. Reading/resolving an alert does not cancel its email.

## Immediate interaction follow-up

The clarified UX requirement is an immediate visible action while the existing save completes in the background. Case Management now projects each accepted review/approval onto the displayed row immediately, alongside a small background-sync indicator. Other rows remain available. Overview ticks already use this pattern and now use the same background-sync wording.

The last confirmed response stays separate from pending visual changes. Each response is reconciled by workflow version and pending changes are reapplied, so an older response cannot undo a newer save. A failed action removes only its own provisional change. Earnings remain the confirmed server values. Existing quality-score completion (including zero), optional final sign-off, role permissions and backend transitions are retained. This follow-up changes presentation; it does not make an unconfirmed save durable or remove refresh protection.

The final follow-up production-bundle browser run measured visible review/approval transitions in 50–161 ms and a 200-action Overview tick in 364 ms, with 1.2-second saves deliberately pending. The run checked immediate row status, continued use of other rows, individual rollback, older-response rejection, quality scores of zero and 90, optional sign-off, administrator stage-order guards, refresh persistence and the native unsaved-change warning. The projection, existing tick-queue and navigation-request checks also passed, along with strict TypeScript checking of the projection and its service dependencies.

## Measurements

The HTTP benchmark uses a disposable MongoDB replica set and a TCP proxy. An injected 20 ms delay in each direction produced measured database pings around 60 ms on this Windows host; it must not be described as an exact 40 ms database RTT. Timings include the confirmed backend response, financial persistence and audit handling. They exclude the user's internet/VPN latency and production startup time.

The original 60-action partial-collection fixture's slowest request took **54.659 seconds**. The final optimized run took **1.599 seconds** for the same request, and its financial fingerprint matched the original amounts, rates, revision counts and history lengths across all 177 ledger entries. Results vary with host load.

| Confirmed request, 60 actions | Original | Final |
| --- | ---: | ---: |
| Overview tick | 1,525 ms | 1,041 ms |
| Send to Reviewer | 1,262 ms | 987 ms |
| Complete Review / Send to Approver | 54,659 ms | 1,599 ms |
| Approve / Complete | 1,894 ms | 1,129 ms |
| Next Overview tick | 1,414 ms | 1,286 ms |

The 200-action stress run recorded:

| Confirmed request | Time |
| --- | ---: |
| Overview tick | 1,758 ms |
| Send to Reviewer | 1,617 ms |
| Complete Review / Send to Approver | 2,998 ms |
| Approve / Complete | 1,891 ms |
| Next Overview tick | 1,883 ms |

All 597 financial entries were already persisted when the responses returned; recomputing the full financial snapshot made no changes. This run reports correctness and timing, and does **not** pass a one-second performance target.

In the production-bundle browser check, a 200-action matter showed Overview tick feedback in 468 ms and management-button feedback in 179–255 ms. The API was deliberately delayed 1.2 seconds. These figures measure UI response and prompt submission, not completed backend saves. Saving indicators, failures, refresh persistence and the pending-tick refresh warning were checked.

**The end-to-end one-second goal remains unmet under stress and unverified in production.** A zero-added-delay local run also exceeded one second on some requests. The improvement is substantial, but this change must not be presented as a universal subsecond save guarantee.

## Verification

- Frontend production build and backend TypeScript build passed.
- 17 reviewed-completion groups passed, including twelve simultaneous submissions/reviews/approvals, refresh persistence, role denials, distributed leases and notification resolution.
- 16 TPA/financial integration scenarios passed, including the new batch-audit rollback and stale-revision rollback checks.
- 45 notification groups passed with mocked provider calls, including deferred handoff races and transactional client completion mail.
- 28 workflow progress/order checks passed.
- Audit retention checks passed for the latest 20 per actor, legacy identities, transactions, concurrent writes and capped feeds.
- Browser workflow checks passed for rapid clicks, failures, saving status, refresh, 200-action lists, pending-review/approval filtering and sorting.
- The older `scripts/verifyStaffEarningsPeriod.ts` has six failing assertions. The same six failures were reproduced using the unchanged HEAD ledger implementation; this change does not resolve those existing expectations.

No production case, account or financial record was modified during verification. Production deployment and direct inspection of Ismail Ustun still need completion.

To reproduce confirmed-save measurements after building the backend:

```powershell
node colin-backend/dist/scripts/verifyWorkflowLatency.js --report-only
node colin-backend/dist/scripts/verifyWorkflowLatency.js --large --report-only
node colin-backend/dist/scripts/verifyWorkflowLatency.js --database-delay-ms=0
```

The default mode asserts the one-second target; `--report-only` retains persistence/accounting assertions and reports timings without asserting that target. Reports and command traces are stored under `node_modules/.cache/workflow-latency/`. `--baseline` records the currently checked-out implementation, so capture an original baseline before applying optimizations when making a comparison.
