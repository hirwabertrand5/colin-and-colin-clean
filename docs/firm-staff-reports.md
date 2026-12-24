# Firm staff reports

The Firm Reports page (`/reports`) has two additional management tabs. Access uses the existing Firm Reports roles: Managing Director, Managing Partner, Executive Managing Partner and Executive Assistant.

## Staff Activity Trails

Select a reporting period and optionally a team member above the tabs. Within this report, search activity or filter by role, category and action. Column headings sort the complete matching set; pagination supports 25, 50 or 100 rows. Related records open their existing workspaces. PDF and Excel export all matching rows, with a 10,000-row export limit that asks users to narrow their filters instead of silently truncating data.

Only the latest two **calendar** months are retained, starting at midnight in `APP_TIMEZONE` (Africa/Kigali by default). For example, December 23 retains October 23 onward. Month-end dates clamp to the last valid day two months earlier. The requested reporting period is intersected with this retention window.

`firm_staff_activity` is a separate projection of AuditLog events, captured in save/insertMany hooks **before** the existing dashboard twenty-record pruning. Transactions propagate to the projection. Cleanup deletes only projection records, at startup, during the minute scheduler and before reads. A conservative 63-day TTL provides a fallback without expiring the inclusive cutoff day early; reads always enforce the exact calendar boundary.

Startup backfills surviving source events idempotently, keyed by source ID. It cannot reconstruct events already removed by the existing twenty-record rule. The report displays when full capture began. Dashboard components, endpoints and their twenty-record retention are unchanged.

Automatic earnings snapshots display the affected staff member from the exact earnings-ledger event, with an Automatic update label. The original system recorder is preserved separately. Existing report copies are repaired at startup and before report reads, including copies whose source audit was pruned. Staff filters, search, sorting and exports use the resolved employee identity. Names are never inferred from the viewing user or current matter assignment; ambiguous or unavailable identities are not guessed.

## Performance Rankings

The common period selects completed work by completion date and operational outputs by creation date. The user selector, search, role and active/inactive filters narrow displayed users **after** normalization and ranking, preserving an individual's firm-wide rank. All users, including users without evidence, appear. Click a staff name or View details for factor scores and completed work, with individual search, type filtering and column sorting.

| Factor | Weight | Source |
| --- | ---: | --- |
| Quality | 30% | Shared Productivity/Case Workspace scores, once per matter/assignment role |
| Timeliness | 30% | Shared scores plus completed independent-task deadline scores |
| Delivery | 20% | Unique completed Key Actions per staff member plus nonduplicated independent tasks |
| Operational outputs | 10% | Uploaded documents, created prospects and manually sent client reports |
| Confirmed earned fees | 10% | Shared collected-fee engine, current confirmed payments, historical ownership and TPA |

Volume factors are normalized to the highest value within each role by default; users may select firm-wide normalization. Quality and timeliness remain absolute 0–100 scores. A user holding multiple roles on one action receives additive legitimate fee credits while the delivery unit counts once. Delegated independent work already credited in Key Actions is not counted again.

Missing factors are excluded: score = sum(factor score × weight) / sum(available weights). Coverage is the sum of available weights. Ranking requires completed work, coverage of at least 50%, and at least one quality or timeliness sample. Incomplete coverage or fewer than three score samples is marked provisional. Equal scores share competition rank. Missing reviews are never invented or treated as a zero review. Pending financial calculations exclude the earnings factor until complete; known fee amounts remain visible.

Fees use the same current collection/review valuation as Productivity Reports; this is not a historical payment-period ledger. Historical ownership uses the existing shared engine and independent-task handovers. Stable user IDs or unique exact names are required; ambiguous attribution and missing completion dates are reported. Automated client reports do not generate staff credit. Attendance, tracked hours and client ratings lacking reliable staff attribution are not inferred.

Performance summary requests avoid transferring work histories. An individual detail request loads only that user's work into the response. MongoDB selects potentially relevant matters before transferring their histories; calculations retain all actions, historical ownership and all confirmed collections for those matters. Legacy and missing dates remain eligible for the shared engine to resolve. Unstarted matters and work belonging entirely to unrelated periods are skipped.

Calculations share a bounded 20-second read cache invalidated by normal application writes. Role and firm-wide volume comparisons reuse the same measured financial snapshot. Refresh replaces that report snapshot. Staff, role, active/inactive and search filters run immediately in the browser against the already ranked summary. Normal application writes trigger a fresh request. Filtering does not call the unrelated full-firm report endpoint.

## Verification

Run `npm.cmd --prefix colin-backend run verify:firm-staff-reports` for isolated calculation, database, API and browser checks (requires the existing local MongoDB test binary and Edge). No production database or real email is used.

Run `npm.cmd --prefix colin-backend run verify:staff-performance-speed` for a 1,020-matter synthetic benchmark. It compares the optimized results with the previous full-history calculation for current, historical and all-time periods, including legacy dates, checklists, tasks, handovers and financial allocations. It also verifies cache reuse, simultaneous requests, write invalidation and explicit refresh.

Manual checks:

1. Open Firm Reports, then Staff Activity Trails. Search, select an individual, change the period and sort a column. Check pagination and PDF/Excel exports.
2. Select an older custom period. Records outside the latest two months must not appear; confirm the staff dashboard still shows its normal trail.
3. Open Performance Rankings. Compare all users and an individual: their rank must remain the same. Sort by score, quality, completed work or fees; try role and inactive-user filters.
4. Open View details. Compare completed actions, quality, timeliness and fees with Productivity Reports for the same completion period. Try work search and type filters.
5. Verify users lacking reviews show missing/provisional evidence. Change a real review or payment through its existing workflow, then Refresh and confirm the new valuation.
