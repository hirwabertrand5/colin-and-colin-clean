import { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Search, Briefcase, ArrowUpDown } from 'lucide-react';
import { UserRole } from '../../App';
import { getClosedMatters, ClosedMatterRow } from '../../services/caseService';
import usePageTitle from '../../hooks/usePageTitle';
import { isCompletedMatter } from '../../utils/matterLifecycle';
import {
  formatDueCountdown,
  formatDeadlineDateTime,
  getDeadlinePillClass,
  getUrgencyColorForDueDate,
  resolveDeadlineDateTime,
} from '../../utils/workflowDeadline';
import { formatCaseAssignedTo } from '../../utils/caseAssignments';
import SortableHeader from '../ui/SortableHeader';
import TableExport from '../ui/TableExport';

interface ClosedCasesProps {
  userRole: UserRole;
}

const workflowName = (row: ClosedMatterRow) => row.pendingLossStatus ? 'Non-Converted' : row.workflow || row.matterType || row.caseType || '—';
const stepName = (row: ClosedMatterRow) => row.pendingLossStatus || 'Completed';
const rowLink = (row: ClosedMatterRow, role: UserRole) => {
  if (!row.pendingLossStatus) return `/cases/${row._id}`;
  return role === 'intern' ? `/matters/intake-prospects/${row._id}` : `/client-experience?tab=assessments&prospectId=${row._id}`;
};

export default function ClosedCases({ userRole }: ClosedCasesProps) {
  const navigate = useNavigate();
  const CASES_PER_PAGE = 10;

  usePageTitle('Closed Matters');

  const [searchTerm, setSearchTerm] = useState('');
  const [sortKey, setSortKey] = useState<'nextDeadline' | 'createdAt' | 'caseNo' | 'parties' | 'workflow' | 'currentStep' | 'assignedTo'>('nextDeadline');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const COLUMN_SORT_KEYS: Record<string, string> = {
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
      setSortKey(nextKey as any);
      setSortDir('asc');
    }
  };
  const [cases, setCases] = useState<ClosedMatterRow[]>([]);
  const [currentPage, setCurrentPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const deferredSearchTerm = useDeferredValue(searchTerm);

  useEffect(() => {
    loadCases();
    // eslint-disable-next-line
  }, []);

  const loadCases = async () => {
    setLoading(true);
    setError('');
    try {
      const data = await getClosedMatters();
      setCases(data.filter(row => row.pendingLossStatus || isCompletedMatter(row)));
    } catch (err: any) {
      setError(err.message || 'Failed to load closed cases');
    } finally {
      setLoading(false);
    }
  };

  const getDeadlinePillClassForCase = (c: ClosedMatterRow) =>
    // Use the same deadline value shown in the table.
    getDeadlinePillClass(
      c.workflowProgress?.nextDueAt || c.workflowProgress?.currentStepDueAt,
      c.workflowProgress?.currentStepStartAt || c.workflowStartDate || c.createdAt
    );

  const collator = useMemo(() => new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }), []);

  const indexedCases = useMemo(() => {
    const toMs = (value: string | undefined) => {
      if (!value) return 0;
      const ms = Date.parse(value);
      return Number.isFinite(ms) ? ms : 0;
    };

    const urgencyRank = (c: ClosedMatterRow) => {
      if (c.pendingLossStatus) return -1;
      const start = c.workflowProgress?.currentStepStartAt || c.workflowStartDate || c.createdAt;
      const due = c.workflowProgress?.currentStepDueAt || c.workflowProgress?.nextDueAt;
      const color = getUrgencyColorForDueDate(due, start);
      if (color === 'red') return 0;
      if (color === 'yellow') return 1;
      if (color === 'green') return 2;
      if (color === 'blue') return 3;
      return 4;
    };

    const nextDueAtMs = (c: ClosedMatterRow) => {
      const raw = c.workflowProgress?.nextDueAt || c.workflowProgress?.currentStepDueAt;
      if (!raw) return Number.MAX_SAFE_INTEGER;
      const ms = resolveDeadlineDateTime(raw)?.getTime() ?? Number.NaN;
      return Number.isFinite(ms) ? ms : Number.MAX_SAFE_INTEGER;
    };

    return cases.map((c, originalIndex) => ({
      c,
      originalIndex,
      searchable: [c.caseNo, c.prospectNo, c.prospectNo && 'Non-Converted', c.parties, formatCaseAssignedTo(c), c.workflow, c.matterType, c.caseType, c.workflowProgress?.currentStepTitle, stepName(c)].join(' ').toLowerCase(),
      createdAtMs: toMs(c.createdAt),
      workflowLabel: workflowName(c).toLowerCase(),
      currentStepLabel: stepName(c).toLowerCase(),
      assignedToLabel: formatCaseAssignedTo(c).toLowerCase(),
      deadlineRank: urgencyRank(c),
      nextDueAtMs: nextDueAtMs(c),
    }));
  }, [cases]);

  const filteredSortedCases = useMemo(() => {
    const q = deferredSearchTerm.trim().toLowerCase();

    let list = indexedCases;
    if (q) {
      list = list.filter((x) => x.searchable.includes(q));
    }

    const dir = sortDir === 'asc' ? 1 : -1;
    const sorted = list.slice().sort((a, b) => {
      let cmp = 0;

      switch (sortKey) {
        case 'createdAt':
          cmp = a.createdAtMs - b.createdAtMs;
          break;
        case 'nextDeadline': {
          cmp = a.deadlineRank - b.deadlineRank;
          if (cmp === 0) cmp = a.nextDueAtMs - b.nextDueAtMs;
          break;
        }
        case 'caseNo':
          cmp = collator.compare(String(a.c.caseNo ?? ''), String(b.c.caseNo ?? ''));
          break;
        case 'parties':
          cmp = collator.compare(String(a.c.parties ?? ''), String(b.c.parties ?? ''));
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
  }, [collator, deferredSearchTerm, indexedCases, sortDir, sortKey]);

  const totalPages = Math.max(1, Math.ceil(filteredSortedCases.length / CASES_PER_PAGE));
  const paginatedCases = filteredSortedCases.slice((currentPage - 1) * CASES_PER_PAGE, currentPage * CASES_PER_PAGE);

  useEffect(() => {
    setCurrentPage(1);
  }, [searchTerm, sortKey, sortDir]);

  useEffect(() => {
    setCurrentPage((prev) => Math.min(prev, totalPages));
  }, [totalPages]);

  return (
    <div>
      <div className="mb-6">
        <div className="flex items-center justify-between mb-4">
          <div>
            <h1 className="text-2xl font-semibold text-gray-900 mb-1">Closed Matters</h1>
            <p className="text-gray-600">Closed matters and Non-Converted prospects awaiting partner approval.</p>
          </div>

          {/* no create button for closed matters */}
        </div>

        <div className="flex flex-col sm:flex-row gap-3">
          <div className="flex-1 relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-gray-400" />
            <input
              type="text"
              placeholder="Search by matter, prospect number, name or status..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full pl-10 pr-4 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-gray-400 focus:outline-none"
            />
          </div>

          <div className="flex gap-2">
            <select
              value={sortKey}
              onChange={(e) => {
                const nextKey = e.target.value as any;
                setSortKey(nextKey);
                if (nextKey === 'nextDeadline') setSortDir('asc');
              }}
              className="px-4 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-gray-400 focus:outline-none"
            >
              <option value="nextDeadline">Sort: Next Deadline (Urgent)</option>
              <option value="createdAt">Sort: Date Created</option>
              <option value="workflow">Sort: Workflow</option>
              <option value="currentStep">Sort: Current Step</option>
              <option value="caseNo">Sort: Case No.</option>
              <option value="parties">Sort: Parties</option>
              <option value="assignedTo">Sort: Assigned To</option>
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
                filename="closed_matters"
                title="Closed Matters"
                subtitle={`${filteredSortedCases.length} records`}
                columns={[
                  { label: 'Case / prospect no.', value: (c: ClosedMatterRow) => c.prospectNo && !c.pendingLossStatus ? c.caseNo + ' / ' + c.prospectNo : c.caseNo },
                  { label: 'Parties', value: (c: ClosedMatterRow) => c.parties },
                  { label: 'Workflow', value: workflowName },
                  { label: 'Current Step', value: stepName },
                  { label: 'Assigned To', value: (c: ClosedMatterRow) => formatCaseAssignedTo(c) },
                  { label: 'Date Created', value: (c: ClosedMatterRow) => c.createdAt || '' },
                  { label: 'Next Deadline', value: (c: ClosedMatterRow) => c.workflowProgress?.currentStepDueAt || c.workflowProgress?.nextDueAt || '' },
                ]}
                rows={filteredSortedCases}
              />
            )}
          </div>
        </div>
      </div>

      {error && (
        <div className="mb-4 bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded">{error}</div>
      )}

      <div className="bg-white border border-gray-200 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="min-w-[1180px] w-full">
            <thead className="bg-gray-50 border-b">
              <tr>
                <th className="px-6 py-4 text-left text-xs font-medium text-gray-600 uppercase tracking-wider">No.</th>
                <SortableHeader label="Case / prospect no." column="caseNo" sortKey={sortKey} sortDir={sortDir} onSort={handleSort} className="px-6 py-4 text-xs font-medium text-gray-600 uppercase tracking-wider" />
                <SortableHeader label="Parties" column="parties" sortKey={sortKey} sortDir={sortDir} onSort={handleSort} className="px-6 py-4 text-xs font-medium text-gray-600 uppercase tracking-wider" />
                <SortableHeader label="Workflow" column="workflow" sortKey={sortKey} sortDir={sortDir} onSort={handleSort} className="px-6 py-4 text-xs font-medium text-gray-600 uppercase tracking-wider" />
                <SortableHeader label="Current Step" column="currentStep" sortKey={sortKey} sortDir={sortDir} onSort={handleSort} className="px-6 py-4 text-xs font-medium text-gray-600 uppercase tracking-wider" />
                <SortableHeader label="Assigned To" column="assignedTo" sortKey={sortKey} sortDir={sortDir} onSort={handleSort} className="px-6 py-4 text-xs font-medium text-gray-600 uppercase tracking-wider" />
                <SortableHeader label="Date Created" column="createdAt" sortKey={sortKey} sortDir={sortDir} onSort={handleSort} className="px-6 py-4 text-xs font-medium text-gray-600 uppercase tracking-wider" />
                <SortableHeader label="Next Deadline" column="nextDeadline" sortKey={sortKey} sortDir={sortDir} onSort={handleSort} className="px-6 py-4 text-xs font-medium text-gray-600 uppercase tracking-wider" />
                <th className="px-6 py-4 text-left text-xs font-medium text-gray-600 uppercase tracking-wider">Actions</th>
              </tr>
            </thead>

            <tbody className="divide-y divide-gray-200">
              {paginatedCases.map((item, index) => (
                <tr
                  key={item._id}
                  onClick={() => item._id && navigate(rowLink(item, userRole))}
                  onKeyDown={(e) => {
                    if ((e.key === 'Enter' || e.key === ' ') && item._id) {
                      e.preventDefault();
                      navigate(rowLink(item, userRole));
                    }
                  }}
                  tabIndex={0}
                  className="cursor-pointer hover:bg-gray-50 transition-colors focus:outline-none focus:ring-2 focus:ring-inset focus:ring-gray-400"
                >
                  <td className="px-6 py-5 text-sm text-gray-500">{(currentPage - 1) * CASES_PER_PAGE + index + 1}</td>
                  <td className="px-6 py-5 text-sm font-medium text-gray-900">{item.caseNo}
                    {item.prospectNo && !item.pendingLossStatus && <div className="mt-1 text-xs text-gray-500">Non-Converted · {item.prospectNo}</div>}
                  </td>
                  <td className="px-6 py-5 text-sm text-gray-900">{item.parties}</td>
                  <td className="px-6 py-5 text-sm text-gray-700">{workflowName(item)}</td>
                  <td className="px-6 py-5 text-sm text-gray-700">
                    {item.pendingLossStatus
                      ? <span className="inline-flex whitespace-nowrap rounded-full bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-800 dark:bg-amber-950 dark:text-amber-200">{item.pendingLossStatus}</span>
                      : stepName(item)}
                  </td>
                  <td className="px-6 py-5 text-sm text-gray-600">{formatCaseAssignedTo(item)}</td>
                  <td className="px-6 py-5 text-sm text-gray-500">{item.createdAt ? new Date(item.createdAt).toLocaleDateString() : '—'}</td>
                  <td className="px-6 py-5 text-sm text-gray-500">
                    {String(item.status || '').toLowerCase() === 'closed' || item.workflowProgress?.status === 'Completed'
                      ? '—'
                      : item.workflowProgress?.nextDueAt || item.workflowProgress?.currentStepDueAt
                      ? formatDeadlineDateTime(item.workflowProgress.nextDueAt || item.workflowProgress.currentStepDueAt)
                      : '—'}
                    {!(String(item.status || '').toLowerCase() === 'closed' || item.workflowProgress?.status === 'Completed') && (item.workflowProgress?.nextDueAt || item.workflowProgress?.currentStepDueAt) ? (
                      <div className={`mt-1 inline-flex rounded-full border px-2 py-1 text-[11px] font-semibold ${getDeadlinePillClassForCase(item)}`}>{formatDueCountdown(item.workflowProgress?.nextDueAt || item.workflowProgress?.currentStepDueAt)}</div>
                    ) : null}
                  </td>
                  <td className="px-6 py-5" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
                    <Link to={rowLink(item, userRole)} className="whitespace-nowrap text-sm font-medium text-gray-700 hover:text-gray-900">{item.pendingLossStatus && userRole !== 'intern' ? 'Assessment' : 'Open'} →</Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {loading && <div className="text-center py-12 text-gray-500">Loading closed matters...</div>}

        {!loading && filteredSortedCases.length === 0 && (
          <div className="text-center py-12">
            <Briefcase className="w-12 h-12 text-gray-300 mx-auto mb-3" />
            <p className="text-gray-500">No closed matters found</p>
          </div>
        )}

        {!loading && filteredSortedCases.length > 0 && (
          <div className="flex items-center justify-between border-t border-gray-200 px-6 py-4">
            <p className="text-sm text-gray-600">Showing {(currentPage - 1) * CASES_PER_PAGE + 1}-{Math.min(currentPage * CASES_PER_PAGE, filteredSortedCases.length)} of {filteredSortedCases.length} records</p>

            <div className="flex items-center gap-2">
              <button type="button" onClick={() => setCurrentPage((prev) => Math.max(prev - 1, 1))} disabled={currentPage === 1} className="rounded-md border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 transition hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50">Previous</button>
              <span className="text-sm text-gray-600">Page {currentPage} of {totalPages}</span>
              <button type="button" onClick={() => setCurrentPage((prev) => Math.min(prev + 1, totalPages))} disabled={currentPage === totalPages} className="rounded-md border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 transition hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50">Next</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
