import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Download, FileText, ArrowUpDown, ExternalLink } from 'lucide-react';
import { Link } from 'react-router-dom';
import { getStaffReport, ActivityReport, ActivityRow, PerformanceReport, PerformanceRow, PerformanceWork, StaffReportFilters } from '../../services/staffReportsService';
import { exportTableExcel, exportTablePdf, ReportColumn } from '../../utils/reportExport';
import { getDataRevision, subscribeDataChanges } from '../../services/navigationRequest';
import './staffReports.css';

type Props = StaffReportFilters & { refreshToken: number };
const roleLabel = (value: string | null) => value ? value.replace(/_/g, ' ') : 'Role unavailable';
const number = (value: number | null | undefined) => value == null ? '—' : value.toLocaleString('en-US', { maximumFractionDigits: 2 });
const percent = (value: number | null) => value == null ? '—' : `${number(value)}%`;
const date = (value: string, timeZone = 'Africa/Kigali') => new Date(value).toLocaleString('en-GB', { timeZone, dateStyle: 'medium', timeStyle: 'short' });
const periodLabel = (range: { from: string | null; to: string | null; timeZone?: string }) => {
  const day = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : new Intl.DateTimeFormat('en-CA', {
    timeZone: range.timeZone || 'Africa/Kigali', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date(value));
  return range.from && range.to ? `${day(range.from)} to ${day(range.to)}` : 'All time';
};
function useDebounce(value: string) {
  const [debounced, set] = useState(value);
  useEffect(() => { const timer = setTimeout(() => set(value), 250); return () => clearTimeout(timer); }, [value]);
  return debounced;
}
function useReport<T>(kind: 'activity' | 'performance', params: Record<string, unknown>, refreshToken: number, ready: boolean) {
  const revision = useSyncExternalStore(subscribeDataChanges, getDataRevision, getDataRevision);
  const key = JSON.stringify([params, refreshToken, revision]);
  const [state, set] = useState<{ key: string; data?: T; error?: string }>({ key: '' });
  const previousRefresh = useRef(refreshToken);
  useEffect(() => {
    if (!ready) return;
    const abort = new AbortController();
    const refresh = previousRefresh.current !== refreshToken;
    previousRefresh.current = refreshToken;
    getStaffReport<T>(kind, { ...params, ...(refresh ? { refresh: true } : {}) }, abort.signal)
      .then(data => { if (!abort.signal.aborted) set({ key, data }); })
      .catch(error => { if (!abort.signal.aborted) set({ key, error: error.message }); });
    return () => abort.abort();
  }, [key, ready]);
  return { data: state.key === key ? state.data : undefined, error: state.key === key ? state.error : undefined,
    loading: ready && state.key !== key, ready };
}
function SortHead({ label, column, sort, direction, onSort }: { label: string; column: string; sort: string; direction: string; onSort: (key: string) => void }) {
  return <th aria-sort={sort === column ? direction === 'asc' ? 'ascending' : 'descending' : 'none'}><button className="fs-sort" onClick={() => onSort(column)}>{label}<ArrowUpDown size={12} /></button></th>;
}
function ExportButtons({ disabled, busy, onExport }: { disabled: boolean; busy: boolean; onExport: (format: 'pdf' | 'xlsx') => void }) {
  return <div className="fr-header-actions"><button className="fr-refresh" disabled={disabled || busy} onClick={() => onExport('pdf')}><FileText size={14} />PDF</button><button className="fr-export" disabled={disabled || busy} onClick={() => onExport('xlsx')}><Download size={14} />{busy ? 'Exporting…' : 'Excel'}</button></div>;
}
function ReportState({ loading, error, ready }: { loading: boolean; error?: string; ready: boolean }) {
  if (error) return <p role="alert" className="fs-error">{error}</p>;
  if (!ready) return <p className="fs-note">Select both dates to load this report.</p>;
  return loading ? <p role="status" className="fs-note">Loading report…</p> : null;
}
function useSort(initial: string, initialDirection = 'desc') {
  const [sort, setSort] = useState(initial), [direction, setDirection] = useState(initialDirection);
  return { sort, direction, onSort: (key: string) => { setSort(key); setDirection(sort === key && direction === 'desc' ? 'asc' : 'desc'); } };
}
function ordered<T>(rows: T[], key: string, direction: string): T[] {
  return [...rows].sort((a, b) => {
    const x = a[key as keyof T], y = b[key as keyof T];
    if (x == null) return y == null ? 0 : 1;
    if (y == null) return -1;
    const result = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true });
    return result * (direction === 'asc' ? 1 : -1);
  });
}
const activityColumns: ReportColumn<ActivityRow>[] = [
  { label: 'Date', value: row => date(row.createdAt) }, { label: 'Staff', value: row => row.staff },
  { label: 'Role', value: row => roleLabel(row.role) }, { label: 'Category', value: row => row.category },
  { label: 'Source', value: row => row.automated ? 'Automatic update' : 'Staff activity' },
  { label: 'Action', value: row => row.action }, { label: 'Activity', value: row => row.message },
  { label: 'Detail', value: row => row.detail }, { label: 'Matter', value: row => row.matter || '' },
];
export function StaffActivityReport(props: Props) {
  const [role, setRole] = useState(''), [category, setCategory] = useState(''), [action, setAction] = useState('');
  const [search, setSearch] = useState(''), [page, setPage] = useState(1), [pageSize, setPageSize] = useState(25);
  const [exporting, setExporting] = useState(false), [exportError, setExportError] = useState('');
  const debouncedSearch = useDebounce(search);
  const sorting = useSort('createdAt');
  const { refreshToken, ...filters } = props;
  const base = { ...filters, role, category, action, search: debouncedSearch, sort: sorting.sort, direction: sorting.direction };
  // Filter changes start on page one in the same render, avoiding an out-of-range request.
  const filterKey = JSON.stringify([base, pageSize, refreshToken]);
  const [pageKey, setPageKey] = useState(filterKey);
  const actualPage = pageKey === filterKey ? page : 1;
  const report = useReport<ActivityReport>('activity', { ...base, page: actualPage, pageSize }, refreshToken, props.range !== 'custom' || !!(props.from && props.to));
  const data = report.data;
  async function exportReport(format: 'pdf' | 'xlsx') {
    setExporting(true); setExportError('');
    try {
      const full = await getStaffReport<ActivityReport>('activity', { ...base, export: true });
      const params = { filename: 'Staff_Activity_Trails', title: 'Staff Activity Trails',
        subtitle: `${periodLabel(full.range)} | ${role ? roleLabel(role) : 'All roles'} | ${category || 'All categories'} | ${action || 'All actions'} | Staff: ${props.teamMemberId ? full.rows[0]?.staff || 'Selected staff' : 'All staff'} | Search: ${debouncedSearch || 'None'} | Two-month retention`, rows: full.rows,
        columns: activityColumns.map(column => column.label === 'Date' ? { ...column, value: (row: ActivityRow) => date(row.createdAt, full.range.timeZone) } : column) };
      await (format === 'pdf' ? exportTablePdf(params) : exportTableExcel(params));
    } catch (error: any) { setExportError(error.message || 'Export failed.'); }
    finally { setExporting(false); }
  }
  return <section className="fs-report" aria-label="Staff Activity Trails" aria-busy={report.loading}>
    <div className="fr-section-heading"><div><h2>Staff Activity Trails</h2><p className="fs-note">Latest two months · activity date</p></div><ExportButtons disabled={!data?.rows.length || search !== debouncedSearch} busy={exporting} onExport={exportReport} /></div>
    <div className="fr-filter-bar">
      <label>Search activity<input type="search" placeholder="Staff, action or activity…" value={search} onChange={e => setSearch(e.target.value)} /></label>
      <label>Role<select value={role} onChange={e => setRole(e.target.value)}><option value="">All roles</option>{data?.roles.map(value => <option key={value} value={value}>{roleLabel(value)}</option>)}{role && !data?.roles.includes(role) && <option value={role}>{roleLabel(role)}</option>}</select></label>
      <label>Category<select value={category} onChange={e => setCategory(e.target.value)}><option value="">All categories</option>{data?.categories.map(value => <option key={value}>{value}</option>)}{category && !data?.categories.includes(category) && <option>{category}</option>}</select></label>
      <label>Action<select value={action} onChange={e => setAction(e.target.value)}><option value="">All actions</option>{data?.actions.map(value => <option key={value}>{value}</option>)}{action && !data?.actions.includes(action) && <option>{action}</option>}</select></label>
      <button className="fr-refresh" onClick={() => { setSearch(''); setRole(''); setCategory(''); setAction(''); }}>Reset filters</button>
    </div>
    <ReportState {...report} />{exportError && <p role="alert" className="fs-error">{exportError}</p>}
    {data && <><p className="fs-note">{number(data.total)} matching records. Records before {date(data.range.cutoff, data.range.timeZone)} are automatically removed from this report.{data.trackingStartedAt && ` Full capture started ${date(data.trackingStartedAt, data.range.timeZone)}; older entries depend on retained history.`}</p>
      <div className="fr-records"><div className="fs-table-scroll"><table className="fs-table"><thead><tr>
        {([['Date', 'createdAt'], ['Staff member', 'actorName'], ['Category', 'category'], ['Action', 'action'], ['Activity', 'message']] as const).map(([label, column]) => <SortHead key={column} label={label} column={column} {...sorting} />)}<th>Related work</th>
      </tr></thead><tbody>{data.rows.length ? data.rows.map(row => <tr key={row.id}>
        <td className="fs-nowrap">{date(row.createdAt, data.range.timeZone)}</td><td><strong>{row.staff}</strong><small>{roleLabel(row.role)}</small>{row.automated && <small>Automatic update</small>}</td>
        <td>{row.category}</td><td><span className="fs-action">{row.action.replace(/_/g, ' ').toLowerCase()}</span></td>
        <td className="fs-message">{row.message}{row.detail && <details><summary>Details</summary><p>{row.detail}</p></details>}</td>
        <td>{row.independentTaskId ? <Link to={`/matters/independent-tasks/${row.independentTaskId}`}>Task <ExternalLink size={12} /></Link> : row.caseId ? <Link to={`/cases/${row.caseId}`}>{row.matter || 'Matter'} <ExternalLink size={12} /></Link> : 'Firm administration'}</td>
      </tr>) : <tr><td colSpan={6} className="fs-empty">No activity matches these filters.</td></tr>}</tbody></table></div>
      <div className="fs-pagination"><span>{data.total ? `${(data.page - 1) * pageSize + 1}–${Math.min(data.page * pageSize, data.total)} of ${data.total}` : '0 records'}</span>
        <label>Rows <select aria-label="Activity rows per page" value={pageSize} onChange={e => setPageSize(Number(e.target.value))}>{[25, 50, 100].map(size => <option key={size}>{size}</option>)}</select></label>
        <button className="fr-refresh" disabled={data.page <= 1} onClick={() => { setPageKey(filterKey); setPage(data.page - 1); }}>Previous</button><button className="fr-refresh" disabled={data.page * pageSize >= data.total} onClick={() => { setPageKey(filterKey); setPage(data.page + 1); }}>Next</button>
      </div></div></>}
  </section>;
}

const performanceColumns: ReportColumn<PerformanceRow>[] = [
  { label: 'Rank', value: row => row.rank }, { label: 'Name', value: row => row.name },
  { label: 'Role', value: row => roleLabel(row.role) }, { label: 'Status', value: row => row.isActive ? 'Active' : 'Inactive' },
  { label: 'Score / 100', value: row => row.score }, { label: 'Coverage', value: row => percent(row.coverage) },
  { label: 'Evidence', value: row => row.score == null ? 'Insufficient data' : row.provisional ? 'Provisional' : 'Scored' },
  { label: 'Quality', value: row => percent(row.quality) }, { label: 'Timeliness', value: row => percent(row.timeliness) },
  { label: 'Completed work', value: row => row.completed }, { label: 'Documents', value: row => row.documents },
  { label: 'Prospects', value: row => row.prospects }, { label: 'Client reports sent', value: row => row.clientReports },
  { label: 'Confirmed fees (RWF)', value: row => row.fees }, { label: 'Fees pending calculation', value: row => row.pendingFees },
];
export function StaffPerformanceReport(props: Props) {
  const [role, setRole] = useState(''), [status, setStatus] = useState('all'), [comparison, setComparison] = useState('role');
  const [search, setSearch] = useState(''), [selected, setSelected] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false), [exportError, setExportError] = useState('');
  const sorting = useSort('score');
  const debouncedSearch = search;
  const { refreshToken, ...filters } = props;
  const report = useReport<PerformanceReport>('performance', { range: props.range, from: props.from, to: props.to, comparison }, refreshToken, props.range !== 'custom' || !!(props.from && props.to));
  const data = report.data;
  const rows = useMemo(() => {
    const query = search.trim().toLowerCase();
    const visible = (data?.rows || []).filter(row => (!props.teamMemberId || row.id === props.teamMemberId)
      && (!role || row.role === role) && (status === 'all' || row.isActive === (status === 'active'))
      && (!query || (row.name + ' ' + roleLabel(row.role)).toLowerCase().includes(query)));
    return ordered(visible, sorting.sort, sorting.direction);
  }, [data, props.teamMemberId, role, status, search, sorting.sort, sorting.direction]);
  useEffect(() => setSelected(null), [JSON.stringify(filters), comparison, refreshToken]);
  async function exportReport(format: 'pdf' | 'xlsx') {
    if (!data) return;
    setExporting(true); setExportError('');
    try {
      const params = { filename: 'Staff_Performance_Rankings', title: 'Staff Performance Rankings', columns: performanceColumns, rows,
        subtitle: `${periodLabel(data.range)} | ${comparison === 'role' ? 'Volumes normalized within role' : 'Firm-wide normalization'} | ${role ? roleLabel(role) : 'All roles'} | ${status} | Staff: ${props.teamMemberId ? rows[0]?.name || 'Selected staff' : 'All staff'} | Search: ${debouncedSearch || 'None'} | As of ${date(data.asOf, data.range.timeZone)} | Weights Q30 T30 D20 O10 E10; missing factors excluded; provisional = incomplete or <3 samples` };
      await (format === 'pdf' ? exportTablePdf(params) : exportTableExcel(params));
    } catch (error: any) { setExportError(error.message || 'Export failed.'); }
    finally { setExporting(false); }
  }
  return <section className="fs-report" aria-label="Performance Rankings" aria-busy={report.loading}>
    <div className="fr-section-heading"><div><h2>Performance Rankings</h2><p className="fs-note">Recorded delivery, quality, timeliness and contribution</p></div><ExportButtons disabled={!rows.length || report.loading || search !== debouncedSearch} busy={exporting} onExport={exportReport} /></div>
    <div className="fr-filter-bar">
      <label>Search staff<input type="search" placeholder="Name or role…" value={search} onChange={e => setSearch(e.target.value)} /></label>
      <label>Role<select value={role} onChange={e => setRole(e.target.value)}><option value="">All roles</option>{data?.roles.map(value => <option key={value} value={value}>{roleLabel(value)}</option>)}{role && !data?.roles.includes(role) && <option value={role}>{roleLabel(role)}</option>}</select></label>
      <label>User status<select value={status} onChange={e => setStatus(e.target.value)}><option value="all">All users</option><option value="active">Active</option><option value="inactive">Inactive</option></select></label>
      <label>Volume comparison<select value={comparison} onChange={e => setComparison(e.target.value)}><option value="role">Within each role</option><option value="all">Across the firm</option></select></label>
      <button className="fr-refresh" onClick={() => { setRole(''); setStatus('all'); setSearch(''); setComparison('role'); }}>Reset filters</button>
    </div>
    <details className="fs-method"><summary>How performance is calculated</summary>
      <p>Quality 30%, timeliness 30%, completed work 20%, operational outputs 10%, confirmed earned fees 10%. Quality and timeliness use the same scores as Productivity Reports; repeated action rows share one score sample per matter and assignment role. Independent tasks contribute delivery and their recorded deadline score. A delegated task already credited as case work is counted once.</p>
      <p>Volumes and fees are compared with the highest recorded value {comparison === 'role' ? 'in each user’s role' : 'across the firm'}. Operational outputs are uploaded documents, created prospects, and manually sent client reports. Quality and timeliness are absolute scores. Timeliness follows the existing formula: 100 minus the percentage of the deadline window consumed, clamped to 0–100.</p>
      <p>Score = sum of available factor scores × their weights ÷ available weights. Missing factors are excluded and coverage shows the available weight. A ranking requires completed work, at least 50% coverage, and a quality or timeliness sample. Scores with incomplete coverage or fewer than three score samples are provisional. Selecting an individual or filtering this table preserves their firm-wide rank. Equal scores share a rank.</p>
      <p>Work is selected by its completion date; fees use current confirmed collections and recorded reviews, so they can change after payment or review. Operational outputs use creation date. Historical ownership is retained when available; ambiguous names and undated work are excluded. Missing attendance, time tracking, or staff-linked client ratings are not inferred. This comparison covers recorded work; it is not a complete appraisal.</p>
    </details>
    <ReportState {...report} />{exportError && <p role="alert" className="fs-error">{exportError}</p>}
    {data && <><div className="fr-metrics fs-summary">
      {[['Users shown', rows.length, `${data.totalUsers} total users`], ['Ranked users', rows.filter(row => row.rank != null).length, `${data.rankedUsers} across the firm`], ['Completed work', rows.reduce((sum, row) => sum + row.completed, 0), 'Unique work per staff member'], ['Average score', averageScore(rows), 'Scored users shown · / 100']].map(([label, value, hint]) => <div className="fr-metric" key={label}><span className="fr-metric-label">{label}</span><strong>{value}</strong><span className="fr-metric-basis">{hint}</span></div>)}
    </div><p className="fs-note">{periodLabel(data.range)} · As of {date(data.asOf, data.range.timeZone)}{data.diagnostics.unattributed > 0 && ` · ${data.diagnostics.unattributed} records lack an unambiguous staff identity`}{data.diagnostics.undated > 0 && ` · ${data.diagnostics.undated} action rows lack a completion date`}</p>
    <div className="fr-records"><div className="fs-table-scroll"><table className="fs-table"><thead><tr>
      {([['Rank', 'rank'], ['Staff member', 'name'], ['Role', 'role'], ['Score / 100', 'score'], ['Coverage', 'coverage'], ['Quality', 'quality'], ['Timeliness', 'timeliness'], ['Completed', 'completed'], ['Outputs', 'operations'], ['Earned fees (RWF)', 'fees']] as const).map(([label, column]) => <SortHead key={column} label={label} column={column} {...sorting} />)}<th>Details</th>
    </tr></thead><tbody>{rows.length ? rows.map(row => <tr key={row.id}>
      <td><span className="fs-rank">{number(row.rank)}</span></td><td><button className="fs-link" onClick={() => setSelected(row.id)}>{row.name}</button>{!row.isActive && <small>Inactive</small>}</td><td>{roleLabel(row.role)}</td>
      <td><strong>{number(row.score)}</strong><small>{row.score == null ? 'Insufficient data' : row.provisional ? 'Provisional' : 'Scored'}</small></td><td>{percent(row.coverage)}</td>
      <td>{percent(row.quality)}<small>{row.qualitySamples} samples</small></td><td>{percent(row.timeliness)}<small>{row.timelinessSamples} samples</small></td>
      <td>{row.completed}<small>{row.keyActions} actions · {row.independentTasks} tasks</small></td><td>{row.operations}<small>{row.documents} documents · {row.prospects} prospects · {row.clientReports} reports</small></td>
      <td>{number(row.fees)}{row.pendingFees > 0 && <small>{row.pendingFees} pending calculation</small>}</td><td><button className="fr-refresh" onClick={() => setSelected(row.id)}>View details</button></td>
    </tr>) : <tr><td colSpan={11} className="fs-empty">No staff match these filters.</td></tr>}</tbody></table></div></div>
    {selected && <PerformanceDetail key={`${selected}:${JSON.stringify(filters)}:${comparison}`} {...props} memberId={selected} comparison={comparison} onClose={() => setSelected(null)} />}</>}
  </section>;
}
function averageScore(rows: PerformanceRow[]) {
  const scored = rows.filter(row => row.score != null);
  return scored.length ? number(scored.reduce((sum, row) => sum + row.score!, 0) / scored.length) : '—';
}
function PerformanceDetail({ memberId, comparison, onClose, ...props }: Props & { memberId: string; comparison: string; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [search, setSearch] = useState(''), [type, setType] = useState('');
  const sorting = useSort('completedAt');
  const { refreshToken, ...filters } = props;
  const report = useReport<PerformanceReport>('performance', { ...filters, teamMemberId: memberId, comparison, includeWork: true }, refreshToken, true);
  const row = report.data?.rows[0];
  const work = ordered((row?.work || []).filter(item => (!type || item.type === type) && `${item.title} ${item.reference}`.toLowerCase().includes(search.toLowerCase())), sorting.sort, sorting.direction);
  useEffect(() => { const element = dialog.current; element?.showModal(); return () => element?.close(); }, []);
  return <dialog ref={dialog} className="fs-dialog" aria-labelledby="performance-detail-title"
    onCancel={event => { event.preventDefault(); onClose(); }}
    onKeyDownCapture={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose(); } }}
    onClick={event => { if (event.target !== dialog.current) return; const bounds = event.currentTarget.getBoundingClientRect(); if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) onClose(); }}>
    <div className="firm-reports"><div className="fr-section-heading"><div><h2 id="performance-detail-title">{row?.name || 'Staff performance'}</h2>{row && <p className="fs-note">{roleLabel(row.role)} · Rank {number(row.rank)} · Score {number(row.score)} · Coverage {percent(row.coverage)}</p>}</div><button className="fr-refresh" onClick={onClose} autoFocus>Close</button></div>
    <ReportState {...report} />
    {row && <><div className="fs-factor-grid">{Object.entries(row.factors).map(([key, value]) => <div className="fr-metric" key={key}><span className="fr-metric-label">{key} · {report.data?.weights[key]}% weight</span><strong>{number(value)}</strong><span className="fr-metric-basis">{value == null ? 'Unavailable for scoring' : 'Factor score / 100'}</span></div>)}</div>
    <p className="fs-note">{row.documents} documents · {row.prospects} prospects · {row.clientReports} manually sent client reports. Known earned fees: RWF {number(row.fees)}{row.pendingFees ? `; ${row.pendingFees} rows await calculation` : ''}.</p>
    <div className="fr-filter-bar"><label>Search work<input type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="Work or reference…" /></label><label>Work type<select value={type} onChange={e => setType(e.target.value)}><option value="">All work</option><option>Key action</option><option>Independent task</option></select></label><span className="fs-note">{work.length} records</span></div>
    <div className="fs-table-scroll"><table className="fs-table"><thead><tr>{([['Completed', 'completedAt'], ['Work', 'title'], ['Type', 'type'], ['Quality', 'quality'], ['Timeliness', 'timeliness'], ['Earned fees (RWF)', 'fees']] as const).map(([label, column]) => <SortHead key={column} label={label} column={column} {...sorting} />)}</tr></thead><tbody>{work.length ? work.map((item: PerformanceWork) => <tr key={item.id}><td>{date(item.completedAt, report.data?.range.timeZone)}</td><td><Link to={item.taskId ? `/matters/independent-tasks/${item.taskId}` : `/cases/${item.caseId}`}>{item.title}</Link><small>{item.reference}{!item.counted && ' · Output already counted in case work'}</small></td><td>{item.type}</td><td>{percent(item.quality)}</td><td>{percent(item.timeliness)}</td><td>{number(item.fees)}</td></tr>) : <tr><td colSpan={6} className="fs-empty">No completed work matches these filters.</td></tr>}</tbody></table></div></>}
    </div></dialog>;
}
