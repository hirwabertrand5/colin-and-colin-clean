import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { subscribeDataChanges } from '../../services/navigationRequest';
import { startVisibleRefresh } from '../../services/visibleRefresh';
import { Link, useNavigate } from 'react-router-dom';
import { Plus, Search, Briefcase, ArrowUpDown, ShieldQuestion, Loader2 } from 'lucide-react';
import { UserRole } from '../../App';
import { getMatterTable, deleteCase, CaseData, requestTakeCase } from '../../services/caseService';
import usePageTitle from '../../hooks/usePageTitle';
import { isActiveMatter, isTemporarilyClosedMatter } from '../../utils/matterLifecycle';
import {
  formatDeadlineDateTime,
  formatDueCountdown,
  getDeadlinePillClass,
  getUrgencyColorForDueDate,
  resolveDeadlineDateTime,
} from '../../utils/workflowDeadline';
import { getCasePracticePath } from '../../utils/caseLabels';
import { caseMatchesAssignee, formatCaseAssignedTo } from '../../utils/caseAssignments';
import SortableHeader from '../ui/SortableHeader';
import TableExport from '../ui/TableExport';

interface CaseListProps {
  userRole: UserRole;
  mode?: 'active' | 'temporarilyClosed';
}

const isAssociateLike = (role: UserRole) =>
  role === 'associate' || role === 'trainee_associate' || role === 'senior_associate' || role === 'intern';

const isAdminLike = (role: UserRole) =>
  role === 'managing_director' ||
  role === 'managing_partner' ||
  role === 'executive_managing_partner' ||
  role === 'senior_partner' ||
  role === 'partner' ||
  role === 'executive_partner' ||
  role === 'associate_partner' ||
  role === 'executive_associate_partner' ||
  role === 'senior_executive_assistant' ||
  role === 'originating_attorney' ||
  role === 'executive_assistant';

type SortKey = 'nextDeadline' | 'createdAt' | 'caseNo' | 'parties' | 'assignedTo' | 'workflow' | 'currentStep' | 'pendingReview' | 'pendingApproval';
type SortDir = 'asc' | 'desc';

export default function CaseList({ userRole, mode = 'active' }: CaseListProps) {
  const navigate = useNavigate();
  const CASES_PER_PAGE = 10;

  const isTemporaryClosedMode = mode === 'temporarilyClosed';

  usePageTitle(isTemporaryClosedMode ? 'Temporarily Closed Matters' : 'Active Matters');

  const [searchTerm, setSearchTerm] = useState('');
  const [sortKey, setSortKey] = useState<SortKey>('nextDeadline');
  const [sortDir, setSortDir] = useState<SortDir>('asc');
  const [pendingFilter, setPendingFilter] = useState('all');
  const loadId = useRef(0);
  const COLUMN_SORT_KEYS: Record<string, SortKey> = {
    caseNo: 'caseNo',
    parties: 'parties',
    workflow: 'workflow',
    currentStep: 'currentStep',
    assignedTo: 'assignedTo',
    createdAt: 'createdAt',
    nextDeadline: 'nextDeadline',
  };
  const handleSort = (column: string) => {
    const nextKey = COLUMN_SORT_KEYS[column];
    if (!nextKey) return;
    if (sortKey === nextKey) {
      setSortDir(sortDir === 'asc' ? 'desc' : 'asc');
    } else {
      setSortKey(nextKey);
      setSortDir('asc');
    }
  };
  const [cases, setCases] = useState<CaseData[]>([]);
  const [currentPage, setCurrentPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [statusMessage, setStatusMessage] = useState('');
  const [requestingCaseId, setRequestingCaseId] = useState('');

  const assocLike = isAssociateLike(userRole);
  const canManageCases = isAdminLike(userRole);
  const entityLabel = isTemporaryClosedMode ? 'matters' : 'cases';
  const currentUser = useMemo(() => {
    try {
      return JSON.parse(localStorage.getItem('user') || '{}') as {
        id?: string;
        _id?: string;
        name?: string;
        email?: string;
        role?: string;
      };
    } catch {
      return {};
    }
  }, []);
  const now = Date.now();

  const deferredSearchTerm = useDeferredValue(searchTerm);

  useEffect(() => {
    void loadCases();
    let timer: number | undefined;
    const refresh = () => { if (!document.hidden) void loadCases(true); };
    const unsubscribe = subscribeDataChanges(() => {
      loadId.current++;
      window.clearTimeout(timer);
      timer = window.setTimeout(refresh, 150);
    });
    const stopRefresh = startVisibleRefresh(refresh);
    return () => { loadId.current++; unsubscribe(); window.clearTimeout(timer); stopRefresh(); };
    // eslint-disable-next-line
  }, [mode]);

  const loadCases = async (quiet = false) => {
    const request = ++loadId.current;
    if (!quiet) setLoading(true);
    setError('');
    try {
      const data = await getMatterTable(isTemporaryClosedMode ? 'temporarily-closed' : 'active');
      if (request !== loadId.current) return;
      const active = (data || []).filter(isTemporaryClosedMode ? isTemporarilyClosedMatter : isActiveMatter);
      setCases(active);
    } catch (err: any) {
      if (request === loadId.current) setError(err.message || 'Failed to load cases');
    } finally {
      if (request === loadId.current) setLoading(false);
    }
  };

  const handleDeleteCase = async (caseId?: string) => {
    if (!caseId || !canManageCases) return;
    if (!window.confirm('Are you sure you want to delete this case?')) return;

    try {
      setError('');
      await deleteCase(caseId);
      setCases((prev) => prev.filter((c) => c._id !== caseId));
    } catch (err: any) {
      setError(err.message || 'Failed to delete case');
    }
  };

  const handleRequestTakeCase = async (caseId?: string) => {
    if (!caseId) return;
    try {
      setError('');
      setStatusMessage('');
      setRequestingCaseId(caseId);
      await requestTakeCase(caseId);
      await loadCases();
      setStatusMessage('Request sent. Seniors have been notified for approval.');
      window.setTimeout(() => setStatusMessage(''), 4000);
    } catch (err: any) {
      setError(err.message || 'Failed to request matter');
    } finally {
      setRequestingCaseId('');
    }
  };

  const isPendingLockActive = (c: CaseData) =>
    String(c.takeRequestState?.status || '').toLowerCase() === 'pending' &&
    (!c.takeRequestState?.lockExpiresAt || Date.parse(c.takeRequestState.lockExpiresAt) > now);

  // A matter is "requestable" when its next deadline is at YELLOW urgency (at risk).
  // This mirrors the backend isPublicYellowCase rule and the matter detail page logic.
  const isYellowCase = (c: CaseData) => {
    if (!isActiveMatter(c)) return false;
    if (String(c.status || '').toLowerCase() === 'closed') return false;
    if (String(c.status || '').toLowerCase() === 'temporarily closed') return false;
    if (String(c.workflowProgress?.status || '').toLowerCase() === 'completed') return false;
    if (String(c.takeRequestState?.status || '').toLowerCase() === 'claimed') return false;
    const due = c.workflowProgress?.currentStepDueAt || c.workflowProgress?.nextDueAt;
    const start = c.workflowProgress?.currentStepStartAt || c.workflowStartDate || c.createdAt;
    return getUrgencyColorForDueDate(due, start) === 'yellow';
  };

  const getDeadlinePillClassForCase = (c: CaseData) => {
    // Prefer current step due date when the current step exists and the case is not completed.
    const hasCurrent = Boolean(c.workflowProgress?.currentStepTitle || c.workflowProgress?.currentStepKey);
    const useCurrent = hasCurrent && String(c.workflowProgress?.status || '').toLowerCase() !== 'completed' && Boolean(c.workflowProgress?.currentStepDueAt);
    const due = useCurrent
      ? c.workflowProgress?.currentStepDueAt
      : c.workflowProgress?.nextDueAt || c.workflowProgress?.currentStepDueAt;
    const start = useCurrent
      ? c.workflowProgress?.currentStepStartAt || c.workflowStartDate || c.createdAt
      : c.workflowProgress?.currentStepStartAt || c.workflowStartDate || c.createdAt;

    // Logging for diagnostics: deadline, now, remaining ms/hours/days, computed status and color
    if (import.meta.env.DEV) try {
      const now = new Date();
      if (!due) {
        console.log(`[CaseDeadline] caseId=${c._id} caseNo=${c.caseNo || 'N/A'} no current step due date`);
        return getDeadlinePillClass(due, start);
      }
      const dueMs = Date.parse(String(due));
      const remainingMs = Number.isFinite(dueMs) ? dueMs - now.getTime() : NaN;
      const hours = Number.isFinite(remainingMs) ? remainingMs / (1000 * 60 * 60) : NaN;
      const days = Number.isFinite(hours) ? hours / 24 : NaN;

      const color = getUrgencyColorForDueDate(due, start, now);
      const cssClass = getDeadlinePillClass(due, start);

      let computedStatus = 'invalid';
      if (!Number.isFinite(remainingMs)) computedStatus = 'invalid date';
      else if (remainingMs <= 0) computedStatus = 'OVERDUE';
      else if (hours <= 48) computedStatus = '<=48h';
      else if (days <= 7) computedStatus = '<=7d';
      else if (days <= 21) computedStatus = '<=21d';
      else computedStatus = '>21d';

      console.log(`[CaseDeadline] caseId=${c._id} caseNo=${c.caseNo || 'N/A'} currentStepKey=${c.workflowProgress?.currentStepKey || 'N/A'} currentStepTitle=${c.workflowProgress?.currentStepTitle || 'N/A'} due=${due} now=${now.toISOString()} remainingMs=${remainingMs} hours=${hours} days=${days} status=${computedStatus} color=${color} cssClass=${cssClass}`);
    } catch (e) {
      // swallow logging errors to avoid breaking UI
      // console.error(e);
    }

    return getDeadlinePillClass(due, start);
  };

  const collator = useMemo(() => new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }), []);

  const indexedCases = useMemo(() => {
    const toMs = (value: string | undefined) => {
      if (!value) return 0;
      const ms = Date.parse(value);
      return Number.isFinite(ms) ? ms : 0;
    };

    const urgencyRank = (c: CaseData) => {
      const start = c.workflowProgress?.currentStepStartAt || c.workflowStartDate || c.createdAt;
      const due = c.workflowProgress?.currentStepDueAt || c.workflowProgress?.nextDueAt;
      const color = getUrgencyColorForDueDate(due, start);
      if (color === 'red') return 0;
      if (color === 'yellow') return 1;
      if (color === 'green') return 2;
      if (color === 'blue') return 3;
      return 4;
    };

    const nextDueAtMs = (c: CaseData) => {
      // Next deadline = authoritative progress date, with the pending-action
      // date as fallback (business rule). Never an unrelated action's date.
      const raw = c.workflowProgress?.currentStepDueAt || c.workflowProgress?.nextDueAt;
      if (!raw) return Number.MAX_SAFE_INTEGER;
      const ms = resolveDeadlineDateTime(raw)?.getTime() ?? Number.NaN;
      return Number.isFinite(ms) ? ms : Number.MAX_SAFE_INTEGER;
    };

    return cases.map((c, originalIndex) => ({
      c,
      originalIndex,
      searchable: `${c.caseNo ?? ''} ${c.parties ?? ''} ${formatCaseAssignedTo(c)} ${c.workflow ?? ''} ${c.matterType ?? ''} ${c.caseType ?? ''} ${c.workflowProgress?.currentStepTitle ?? ''} ${c.workflowProgress?.status ?? ''}`.toLowerCase(),
      createdAtMs: toMs(c.createdAt),
      workflowLabel: getCasePracticePath(c).toLowerCase(),
      currentStepLabel: String(c.workflowProgress?.currentStepTitle || '').toLowerCase(),
      assignedToLabel: formatCaseAssignedTo(c).toLowerCase(),
      deadlineRank: urgencyRank(c),
      nextDueAtMs: nextDueAtMs(c),
    }));
  }, [cases]);

  const filteredSortedCases = useMemo(() => {
    const q = deferredSearchTerm.trim().toLowerCase();

    let list = indexedCases;
    if (!isTemporaryClosedMode && pendingFilter !== 'all') {
      list = list.filter(({ c }) => pendingFilter === 'review' ? (c.workflowPending?.review || 0) > 0
        : pendingFilter === 'approval' ? (c.workflowPending?.approval || 0) > 0
        : (c.workflowPending?.review || 0) + (c.workflowPending?.approval || 0) > 0);
    }
    if (q) {
      list = list.filter((x) => x.searchable.includes(q));
    }

    const dir = sortDir === 'asc' ? 1 : -1;
    const sorted = list.slice().sort((a, b) => {
      let cmp = 0;

      switch (sortKey) {
        case 'pendingReview':
          cmp = (a.c.workflowPending?.review || 0) - (b.c.workflowPending?.review || 0);
          break;
        case 'pendingApproval':
          cmp = (a.c.workflowPending?.approval || 0) - (b.c.workflowPending?.approval || 0);
          break;
        case 'createdAt':
          cmp = a.createdAtMs - b.createdAtMs;
          break;
        case 'nextDeadline': {
          // Red first (most urgent), then earlier due dates
          cmp = a.deadlineRank - b.deadlineRank;
          if (cmp === 0) cmp = a.nextDueAtMs - b.nextDueAtMs;
          break;
        }
        case 'caseNo':
          cmp = collator.compare(a.c.caseNo ?? '', b.c.caseNo ?? '');
          break;
        case 'parties':
          cmp = collator.compare(a.c.parties ?? '', b.c.parties ?? '');
          break;
        case 'assignedTo':
          cmp = collator.compare(a.assignedToLabel, b.assignedToLabel);
          break;
        case 'workflow':
          cmp = collator.compare(a.workflowLabel, b.workflowLabel);
          break;
        case 'currentStep':
          cmp = collator.compare(a.currentStepLabel, b.currentStepLabel);
          break;
        default:
          cmp = 0;
      }

      if (cmp !== 0) return cmp * dir;
      return a.originalIndex - b.originalIndex;
    });

    return sorted.map((x) => x.c);
  }, [collator, deferredSearchTerm, indexedCases, sortDir, sortKey, pendingFilter, isTemporaryClosedMode]);

  const totalPages = Math.max(1, Math.ceil(filteredSortedCases.length / CASES_PER_PAGE));
  const paginatedCases = filteredSortedCases.slice(
    (currentPage - 1) * CASES_PER_PAGE,
    currentPage * CASES_PER_PAGE
  );

  useEffect(() => {
    setCurrentPage(1);
  }, [searchTerm, sortKey, sortDir, pendingFilter]);

  useEffect(() => {
    setCurrentPage((prev) => Math.min(prev, totalPages));
  }, [totalPages]);

  return (
    <div>
      {/* Header */}
      <div className="mb-6">
        <div className="flex items-center justify-between mb-4">
          <div>
            <h1 className="text-2xl font-semibold text-gray-900 mb-1">
              {isTemporaryClosedMode
                ? 'Temporarily Closed Matters'
                : assocLike
                  ? 'My Matters & Urgent Matters'
                  : 'Practice Management'}
            </h1>
            <p className="text-gray-600">
              {isTemporaryClosedMode
                ? 'Matters that are paused temporarily and can be reactivated later'
                : assocLike
                  ? 'Your assigned matters plus yellow urgent matters visible across the firm'
                  : 'Track firm-wide matters, assignments, and progress'}
            </p>
            {assocLike && !isTemporaryClosedMode && (
              <p className="mt-1 text-sm text-amber-700">
                Matters with a yellow next-deadline are visible firm-wide and can be requested for assignment.
              </p>
            )}
          </div>

          {canManageCases && (
            <Link
              to={isTemporaryClosedMode ? '/matters/temporarily-closed/new' : '/cases/new'}
              className="inline-flex items-center px-4 py-2 bg-gray-900 text-white rounded-md hover:bg-gray-800 transition"
            >
              <Plus className="w-4 h-4 mr-2" />
              {isTemporaryClosedMode ? 'Create Temporarily Closed Matter' : 'Create Case'}
            </Link>
          )}
        </div>

        {/* Search + Filter */}
        <div className="flex flex-col sm:flex-row gap-3">
          <div className="flex-1 relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-gray-400" />
            <input
              type="text"
              placeholder="Search by case number, client name, or assigned user..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full pl-10 pr-4 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-gray-400 focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap gap-2">
            {!isTemporaryClosedMode && (
              <select aria-label="Filter by pending work" value={pendingFilter} onChange={event => setPendingFilter(event.target.value)} className="px-4 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-gray-400 focus:outline-none">
                <option value="all">All active matters</option>
                <option value="review">Review pending</option>
                <option value="approval">Approval pending</option>
                <option value="either">Review or approval pending</option>
              </select>
            )}
            <select
              aria-label="Sort matters"
              value={sortKey}
              onChange={(e) => {
                const nextKey = e.target.value as SortKey;
                setSortKey(nextKey);
                if (nextKey === 'nextDeadline') setSortDir('asc');
                if (nextKey === 'pendingReview' || nextKey === 'pendingApproval') setSortDir('desc');
              }}
              className="px-4 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-gray-400 focus:outline-none"
            >
              <option value="nextDeadline">Sort: Next Deadline (Urgent)</option>
              <option value="createdAt">Sort: Date Created</option>
              <option value="workflow">Sort: Workflow</option>
              <option value="currentStep">Sort: Current Step</option>
              <option value="caseNo">Sort: Case No.</option>
              <option value="parties">Sort: Client / Parties</option>
              <option value="assignedTo">Sort: Assigned User</option>
              {!isTemporaryClosedMode && <option value="pendingReview">Sort: Pending Reviews</option>}
              {!isTemporaryClosedMode && <option value="pendingApproval">Sort: Pending Approvals</option>}
            </select>

            <button
              type="button"
              onClick={() => setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
              className="inline-flex items-center px-3 py-2 border border-gray-300 rounded-md text-gray-700 hover:bg-gray-50 transition"
              title={`Sort ${sortDir === 'asc' ? 'descending' : 'ascending'}`}
            >
              <ArrowUpDown className="w-4 h-4 mr-2" />
              {sortDir === 'asc' ? 'Asc' : 'Desc'}
            </button>

            {indexedCases.length > 0 && (
              <TableExport
                filename="matters_list"
                title={isTemporaryClosedMode ? 'Temporarily Closed Matters' : 'Matters'}
                subtitle={`${filteredSortedCases.length} matters`}
                columns={[
                  { label: 'Case No.', value: (c: CaseData) => c.caseNo || '' },
                  { label: 'Parties', value: (c: CaseData) => c.parties || '' },
                  { label: 'Workflow', value: (c: CaseData) => c.workflow || c.matterType || c.caseType || '' },
                  { label: 'Current Step', value: (c: CaseData) => (c.workflowProgress && (c.workflowProgress as any).status === 'Completed' ? 'Completed' : (c.workflowProgress as any)?.currentStepTitle || '') },
                  { label: 'Pending Reviews', value: (c: CaseData) => c.workflowPending?.review || 0 },
                  { label: 'Pending Approvals', value: (c: CaseData) => c.workflowPending?.approval || 0 },
                  { label: 'Assigned To', value: (c: CaseData) => formatCaseAssignedTo(c) },
                  { label: 'Date Created', value: (c: CaseData) => c.createdAt || '' },
                  { label: 'Next Deadline', value: (c: CaseData) => ((c.workflowProgress as any)?.currentStepDueAt || (c.workflowProgress as any)?.nextDueAt || '') },
                ]}
                rows={filteredSortedCases}
              />
            )}
          </div>
        </div>
      </div>

      {/* Error */}
      {error && (
        <div className="mb-4 bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded">
          {error}
        </div>
      )}

      {statusMessage && (
        <div className="mb-4 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-emerald-800">
          {statusMessage}
        </div>
      )}

      {/* Table */}
      <div className="bg-white border border-gray-200 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="min-w-[1280px] w-full">
            <thead className="bg-gray-50 border-b">
              <tr>
                <th className="px-6 py-4 text-left text-xs font-medium text-gray-600 uppercase tracking-wider">No.</th>
                <SortableHeader label="Case No." column="caseNo" sortKey={sortKey} sortDir={sortDir} onSort={handleSort} className="px-6 py-4 text-xs font-medium text-gray-600 uppercase tracking-wider" />
                <SortableHeader label="Parties" column="parties" sortKey={sortKey} sortDir={sortDir} onSort={handleSort} className="px-6 py-4 text-xs font-medium text-gray-600 uppercase tracking-wider" />
                <SortableHeader label="Workflow" column="workflow" sortKey={sortKey} sortDir={sortDir} onSort={handleSort} className="px-6 py-4 text-xs font-medium text-gray-600 uppercase tracking-wider" />
                <SortableHeader label="Current Step" column="currentStep" sortKey={sortKey} sortDir={sortDir} onSort={handleSort} className="px-6 py-4 text-xs font-medium text-gray-600 uppercase tracking-wider" />
                <SortableHeader label="Assigned To" column="assignedTo" sortKey={sortKey} sortDir={sortDir} onSort={handleSort} className="px-6 py-4 text-xs font-medium text-gray-600 uppercase tracking-wider" />
                <SortableHeader label="Date Created" column="createdAt" sortKey={sortKey} sortDir={sortDir} onSort={handleSort} className="px-6 py-4 text-xs font-medium text-gray-600 uppercase tracking-wider" />
                <th className="px-6 py-4 text-left text-xs font-medium text-gray-600 uppercase tracking-wider">Contract Value</th>
                <th className="px-6 py-4 text-left text-xs font-medium text-gray-600 uppercase tracking-wider">Task Fee</th>
                <SortableHeader label="Next Deadline" column="nextDeadline" sortKey={sortKey} sortDir={sortDir} onSort={handleSort} className="px-6 py-4 text-xs font-medium text-gray-600 uppercase tracking-wider" />
                <th className="px-6 py-4 text-left text-xs font-medium text-gray-600 uppercase tracking-wider">Actions</th>
              </tr>
            </thead>

            <tbody className="divide-y divide-gray-200">
              {paginatedCases.map((item, index) => (
                <tr
                  key={item._id}
                  onClick={() => item._id && navigate(`/cases/${item._id}`)}
                  onKeyDown={(e) => {
                    if ((e.key === 'Enter' || e.key === ' ') && item._id) navigate(`/cases/${item._id}`);
                  }}
                  tabIndex={0}
                  className="cursor-pointer hover:bg-gray-50 transition-colors focus:outline-none focus:ring-2 focus:ring-inset focus:ring-gray-400"
                >
                  <td className="px-6 py-5 text-sm text-gray-500">
                    {(currentPage - 1) * CASES_PER_PAGE + index + 1}
                  </td>
                  <td className="px-6 py-5 text-sm font-medium text-gray-900">{item.caseNo}</td>
                  <td className="px-6 py-5 text-sm text-gray-900">{item.parties}</td>
                  <td className="px-6 py-5 text-sm text-gray-700">{item.workflow || item.matterType || item.caseType || '—'}</td>

                  <td className="px-6 py-5 text-sm text-gray-700">
                    {item.workflowProgress?.status === 'Completed'
                      ? 'Completed'
                      : item.workflowProgress?.currentStepTitle || '—'}
                    {!isTemporaryClosedMode && (item.workflowPending?.review || 0) > 0 && <div className="mt-1 text-xs font-medium text-amber-700">Review pending: {item.workflowPending?.review}</div>}
                    {!isTemporaryClosedMode && (item.workflowPending?.approval || 0) > 0 && <div className="mt-1 text-xs font-medium text-violet-700">Approval pending: {item.workflowPending?.approval}</div>}
                  </td>

                  <td className="px-6 py-5 text-sm text-gray-600">{formatCaseAssignedTo(item)}</td>

                  <td className="px-6 py-5 text-sm text-gray-500">
                    {item.createdAt ? new Date(item.createdAt).toLocaleDateString() : '—'}
                  </td>

                  <td className="px-6 py-5 text-sm text-gray-500">
                    {typeof item.workflowProgress?.plannedValue?.amount === 'number'
                      ? `${item.workflowProgress.plannedValue.currency || 'RWF'} ${item.workflowProgress.plannedValue.amount.toLocaleString()}`
                      : '—'}
                  </td>

                  <td className="px-6 py-5 text-sm text-gray-500">
                    {typeof item.workflowProgress?.completedValue?.amount === 'number'
                      ? `${item.workflowProgress.completedValue.currency || 'RWF'} ${item.workflowProgress.completedValue.amount.toLocaleString()}`
                      : '—'}
                  </td>

                  <td className="px-6 py-5 text-sm text-gray-500">
                    {item.workflowProgress?.currentStepDueAt || item.workflowProgress?.nextDueAt ? formatDeadlineDateTime(item.workflowProgress.currentStepDueAt || item.workflowProgress.nextDueAt) : '—'}
                    {item.workflowProgress?.currentStepDueAt || item.workflowProgress?.nextDueAt ? (
                      <div className={`mt-1 inline-flex rounded-full border px-2 py-1 text-[11px] font-semibold ${getDeadlinePillClassForCase(item)}`}>
                        {formatDueCountdown(item.workflowProgress?.currentStepDueAt || item.workflowProgress?.nextDueAt)}
                      </div>
                    ) : null}
                    {isPendingLockActive(item) ? (
                      <div className="mt-2 inline-flex rounded-full border border-amber-200 bg-amber-50 px-2 py-1 text-[11px] font-semibold text-amber-800">
                        Request pending
                      </div>
                    ) : null}
                    {item.takeRequestState?.status === 'claimed' ? (
                      <div className="mt-2 inline-flex rounded-full border border-slate-200 bg-slate-100 px-2 py-1 text-[11px] font-semibold text-slate-700">
                        Claimed by approved requester
                      </div>
                    ) : null}
                    {item.workflowProgress?.currentStepExtension ? (
                      <div
                        className="mt-2 inline-flex rounded-full border border-amber-200 bg-amber-50 px-2 py-1 text-[11px] font-semibold text-amber-800"
                        title={`Extension granted${item.workflowProgress.currentStepExtension.days ? ` ${item.workflowProgress.currentStepExtension.days > 0 ? `+${item.workflowProgress.currentStepExtension.days}` : item.workflowProgress.currentStepExtension.days}d` : ''}${item.workflowProgress.currentStepExtension.reason ? ` • ${item.workflowProgress.currentStepExtension.reason}` : ''}${item.workflowProgress.currentStepExtension.grantedBy ? ` • by ${item.workflowProgress.currentStepExtension.grantedBy}` : ''}${item.workflowProgress.currentStepExtension.newDueAt ? ` • due ${formatDeadlineDateTime(item.workflowProgress.currentStepExtension.newDueAt)}` : ''}`}
                      >
                        Extension {item.workflowProgress.currentStepExtension.days && item.workflowProgress.currentStepExtension.days > 0 ? '+' : ''}
                        {item.workflowProgress.currentStepExtension.days || 0}d
                      </div>
                    ) : null}
                  </td>

                  <td className="px-6 py-5" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
                    <div className="flex flex-col items-start gap-2">
                      <Link to={`/cases/${item._id}`} className="text-sm font-medium text-gray-700 hover:text-gray-900">
                        Open →
                      </Link>

                      {!canManageCases &&
                        isYellowCase(item) &&
                        !caseMatchesAssignee(item, currentUser.name) &&
                        !caseMatchesAssignee(item, currentUser.email) &&
                        item.takeRequestState?.status !== 'claimed' &&
                        !isPendingLockActive(item) && (
                        <>
                          <button
                            type="button"
                            onClick={(e) => { e.stopPropagation(); handleRequestTakeCase(item._id); }}
                            disabled={requestingCaseId === item._id}
                            title="Request to be assigned to this yellow urgent matter"
                            className="inline-flex items-center gap-1.5 rounded-full border border-gray-900 bg-gray-900 px-2.5 py-1 text-[10px] font-semibold text-white transition hover:bg-gray-800 disabled:cursor-not-allowed disabled:opacity-60"
                          >
                            {requestingCaseId === item._id ? <Loader2 className="w-3 h-3 animate-spin" /> : <ShieldQuestion className="w-3 h-3" />}
                            <span>Request assignment</span>
                          </button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {loading && (
          <div className="text-center py-12 text-gray-500">
            {isTemporaryClosedMode ? 'Loading temporarily closed matters...' : 'Loading cases...'}
          </div>
        )}

        {!loading && filteredSortedCases.length === 0 && (
          <div className="text-center py-12">
            <Briefcase className="w-12 h-12 text-gray-300 mx-auto mb-3" />
            <p className="text-gray-500">
              {isTemporaryClosedMode ? 'No temporarily closed matters found' : 'No cases found'}
            </p>
          </div>
        )}

        {!loading && filteredSortedCases.length > 0 && (
          <div className="flex items-center justify-between border-t border-gray-200 px-6 py-4">
            <p className="text-sm text-gray-600">
              Showing {(currentPage - 1) * CASES_PER_PAGE + 1}-
              {Math.min(currentPage * CASES_PER_PAGE, filteredSortedCases.length)} of {filteredSortedCases.length}{' '}
              {entityLabel}
            </p>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setCurrentPage((prev) => Math.max(prev - 1, 1))}
                disabled={currentPage === 1}
                className="rounded-md border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 transition hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50"
              >
                Previous
              </button>
              <span className="text-sm text-gray-600">
                Page {currentPage} of {totalPages}
              </span>
              <button
                type="button"
                onClick={() => setCurrentPage((prev) => Math.min(prev + 1, totalPages))}
                disabled={currentPage === totalPages}
                className="rounded-md border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 transition hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50"
              >
                Next
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
