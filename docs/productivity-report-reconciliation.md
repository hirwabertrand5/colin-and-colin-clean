# Productivity report reconciliation

The Productivity Report opens on **Fees for completed work**. This view and **Key Actions Completed** use the selected **Key Action completion period** in the firm timezone (`APP_TIMEZONE`, default `Africa/Kigali`). A custom November 25 to December 22 range includes both boundary days and excludes October work, even if that earlier work was paid during the selected period.

The earnings view includes funded work completed in the selected range, valued using current all-time Paid collections linked to each matter, recorded TPA rates and current scores. The completed-work view additionally includes unpaid work. Both show the current valuation of that work.

**Payments & Fees** uses the financial dashboard's payment dates (`paidAt`, with `updatedAt` for legacy invoices). It can include October work funded by December payments. Each contribution appears once with its matter's payment dates and its own completion date. PDF and Excel downloads follow the selected view. The comparison with dashboard totals stays on screen only.

| Value | Source and meaning |
| --- | --- |
| Completed Key Actions | Distinct matter ID + Key Action key with an attributed contributor in the selected completion period |
| Contribution records | One action, staff member and assignment role; several records can refer to one action |
| Dashboard Key Actions checked | Completed workflow steps in the selected member's current assignments |
| Sections completed | Every step in the section completed; date is the latest completion |
| Whole matters completed | Distinct completed workflows whose final action completed in the period |
| Contract and progress value | Matter financial settings and effective workflow percentages |
| Collected action base for earnings | Contract value times action percentage, proportionally capped by current all-time Paid collections linked to the matter; actions are selected by completion date |
| Quality | Case Management quality review; completed task quality scores are a legacy fallback |
| Timeliness | Shared Case Workspace work-event scoring rules |
| TPA | Recorded activity rate, then applicable user rate history |
| Fees | Action base × TPA × timeliness × quality; row rounding reconciles to shared matter earnings |
| Completed-work valuation | Current valuation of all actions completed in the period, including unpaid work and explicitly pending scores |
| Matter reference | Court case number where present; transactional matters without a number display their parties and remain linked by matter ID |

Bases are counted once per action. Fees add across the contributor role records. Pending fees are excluded from calculated totals and counted explicitly. A total with no calculated fees stays pending. Recorded zero scores produce a calculated zero fee; missing scores remain null. Quality scores and financial allocations are never invented to clear an exception.

The default Earnings view shows funded completed work; Completed work shows all work completed within the same dates. Both retain the full table, search, numeric sorting, pagination and issue filters. Headline totals and exports share the same scoped selectors. Missing reviews remain pending and recorded zero scores remain zero. Payment-period earnings are kept separate from the selected completion-period valuation.

The staff dashboard's financial contribution section includes a **Productivity Report** tab. It loads only the authenticated member's `/reports/my-productivity` data, on demand, and follows the dashboard's applied period. The main Financial Contribution tab keeps its payment-date calculation. Productivity shares the same completion-period selectors, overview, records and exports as Firm Reports. Downloads include every matching record across pages, preserve table order and cents, and recheck dates and canonical work values before export. Incomplete or invalid custom dates do not replace the applied range; stale or failed requests cannot be exported.

## Verification

- `npm.cmd --prefix colin-backend run verify:productivity`: isolated fixtures, real dashboard/personal/management report handlers, identical headline and detail fees, earlier work paid in-period, work paid outside the period, Kigali boundaries, missing data, zero scores, deleted and undated actions, and role deduplication. No database connection.
- `node scripts/verify-productivity-ui.cjs --unit`: exact Nov 25/Dec 22 Kigali boundaries, earlier/later/undated exclusions, legacy payment-row rejection, canonical financial values, zero/pending fees, role deduplication, all-time and DST checks.
- `node scripts/verify-productivity-ui.cjs`: synthetic API responses for firm/personal parity, selected periods, filtering, sorting, pagination, actual PDF/Excel contents, refresh/error/stale states and desktop/mobile rendering. No production API connection.
- Frontend and backend production builds.

For a read-only live comparison, run `colin-backend/node_modules/.bin/tsx.cmd colin-backend/scripts/auditProductivityFees.ts STAFF_NAME FROM_DATE TO_DATE`. It loads the configured database connection and compares dashboard, personal report, management report and detail totals without writing records or indexes. Review zero-allocation reasons against billing and workflow percentages; obtain missing quality reviews from authorized reviewers and correct missing references on source matters. The reporting changes do not backfill production data.
