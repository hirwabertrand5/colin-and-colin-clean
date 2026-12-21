import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, CheckCircle2, Receipt, ClipboardList, Briefcase, Circle, Trash2, Loader2 } from 'lucide-react';
import usePageTitle from '../../hooks/usePageTitle';
import { deleteProspect, getProspectById, moveProspectToTemporaryMatter, Prospect } from '../../services/prospectService';
import ClientExperienceWorkspace from '../clientExperience/ClientExperienceWorkspace';
import ProspectForm from './ProspectForm';
import ProspectWorkflowTab from './ProspectWorkflowTab';
import { computeProspectWorkflow } from '../../utils/prospectStageConfig';

const STAGE_ORDER = [
  'Inquiry',
  'Consultation',
  'Conflict Check',
  'Quotation',
  'Quotation Preparation',
  'Conversion Assessment',
  'Quotation Issued',
  'Awaiting Client Decision',
  'Final Follow-Up',
  'Engagement',
  'Converted',
  'Non-Converted',
];

const normalizeCompletedStagesForStage = (stage?: Prospect['stage'], completedStages?: unknown) => {
  const stageIndex = stage ? STAGE_ORDER.indexOf(stage) : -1;
  if (stageIndex >= 0) {
    return STAGE_ORDER.slice(0, stageIndex + 1);
  }

  return Array.isArray(completedStages)
    ? completedStages.filter((item): item is string => typeof item === 'string' && STAGE_ORDER.includes(item))
    : [];
};

const TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'stages', label: 'Stages & Key Actions' },
  { id: 'billing', label: 'Billing / Triggers' },
  { id: 'feedback', label: 'Client Experience' },
] as const;

type ProspectTab = (typeof TABS)[number]['id'];

const formatEstimatedValue = (prospect?: Prospect | null) => {
  const rawValue = (prospect as Prospect & { estimated_matter_value?: number } | null | undefined)?.estimatedMatterValue;
  if (typeof rawValue !== 'number' || Number.isNaN(rawValue)) return 'Not set';
  // Single-currency policy: always display RWF (amount never converted).
  return `RWF ${rawValue.toLocaleString()}`;
};

const formatEstimatedFeeValue = (prospect?: Prospect | null) => {
  const prospectData = prospect as (Prospect & { estimated_fee_value?: number | string; estimatedFeeValue?: number | string; estimated_matter_currency?: string }) | null | undefined;
  const rawValue = prospectData?.estimatedFeeValue ?? prospectData?.estimated_fee_value;
  if (rawValue === undefined || rawValue === null || rawValue === '') return 'Not set';
  const numericValue = typeof rawValue === 'number' ? rawValue : Number(rawValue);
  if (!Number.isFinite(numericValue)) return 'Not set';
  // Single-currency policy: always display RWF (amount never converted).
  return `RWF ${numericValue.toLocaleString()}`;
};

const getDisplayName = (value?: string | { name?: string } | null) => {
  if (typeof value === 'string') return value || '—';
  return value?.name || '—';
};

const formatDateValue = (value?: string | Date | null) => {
  if (!value) return 'Data not available.';
  const dateValue = typeof value === 'string' ? new Date(value) : value;
  if (Number.isNaN(dateValue.getTime())) return 'Data not available.';
  return new Intl.DateTimeFormat('en', { year: 'numeric', month: 'short', day: 'numeric' }).format(dateValue);
};

const getDisplayText = (value?: string | null, fallback = 'Data not available.') => {
  if (typeof value === 'string' && value.trim()) return value;
  return fallback;
};

export default function ProspectWorkspace() {
  const { prospectId } = useParams();
  const navigate = useNavigate();
  usePageTitle('Prospect Workspace');

  const [prospect, setProspect] = useState<Prospect | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [activeTab, setActiveTab] = useState<ProspectTab>('overview');
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [showEditForm, setShowEditForm] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [movingToTemporaryMatter, setMovingToTemporaryMatter] = useState(false);
  const currentUser = useMemo(() => {
    try {
      return JSON.parse(localStorage.getItem('user') || '{}') as { id?: string; _id?: string; name?: string; email?: string; role?: string };
    } catch {
      return {} as { id?: string; _id?: string; name?: string; email?: string; role?: string };
    }
  }, []);

  const loadProspect = async () => {
    if (!prospectId) return;
    try {
      setLoading(true);
      setError('');
      const data = await getProspectById(prospectId);
      setProspect(data);
    } catch (err: any) {
      setError(err?.message || 'Failed to load prospect workspace');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadProspect();
  }, [prospectId]);

  useEffect(() => {
    if (!prospect) return;
    if (!prospect.convertedToMatters) return;

    const stage = String(prospect.stage || '').trim().toLowerCase();
    if (stage === 'converted' || stage === 'non-converted') {
      navigate(`/matters/${prospect.convertedToMatters}`, { replace: true });
    }
  }, [navigate, prospect]);

  const handleDelete = async () => {
    if (!prospectId) return;
    try {
      setDeleting(true);
      await deleteProspect(prospectId);
      navigate('/matters/intake-prospects');
    } catch (err: any) {
      setError(err?.message || 'Failed to delete prospect');
      setShowDeleteModal(false);
    } finally {
      setDeleting(false);
    }
  };

  const handleEditClose = async () => {
    setShowEditForm(false);
    await loadProspect();
  };

  const handleMoveToTemporaryMatter = async () => {
    if (!prospect) return;
    if (!window.confirm('Move this prospect into Temporarily Closed Matters? It will leave Intake & Prospects and continue from the matter workspace.')) return;
    try {
      setMovingToTemporaryMatter(true);
      setError('');
      await moveProspectToTemporaryMatter(prospect._id);
      navigate('/matters/temporarily-closed');
    } catch (err: any) {
      setError(err?.message || 'Failed to move prospect to Temporarily Closed Matters.');
    } finally {
      setMovingToTemporaryMatter(false);
    }
  };

  const stageIndex = useMemo(() => {
    if (!prospect?.stage) return -1;
    return STAGE_ORDER.indexOf(prospect.stage);
  }, [prospect?.stage]);

  const progressPercent = useMemo(() => {
    if (stageIndex < 0) return 0;
    const numerator = stageIndex + 1;
    return Math.round((numerator / STAGE_ORDER.length) * 100);
  }, [stageIndex]);

  const milestoneItems = useMemo(() => {
    const currentStage = prospect?.stage || 'Inquiry';
    const completedStages = normalizeCompletedStagesForStage(prospect?.stage, prospect?.completedStages);

    return STAGE_ORDER.map((stage) => ({
      stage,
      completed: completedStages.includes(stage),
      active: stage === currentStage,
    }));
  }, [prospect?.stage, prospect?.completedStages]);

  const currentStageLabel = prospect?.stage || 'Inquiry';
  return (
    <div className="min-h-screen bg-gray-50 px-4 py-20 pb-8 dark:bg-gray-900 lg:px-8">
      <div className="mx-auto max-w-7xl">
        <Link to="/matters/intake-prospects" className="mb-6 inline-flex items-center text-sm font-medium text-gray-600 transition hover:text-gray-900 dark:text-gray-400 dark:hover:text-gray-100">
          <ArrowLeft className="mr-2 h-4 w-4" />
          Back to Intake & Prospects
        </Link>

        {loading ? (
          <div className="rounded-3xl border border-gray-200 bg-white p-10 text-center text-gray-600 shadow-sm dark:border-gray-700 dark:bg-gray-800 dark:text-gray-300">
            Loading prospect workspace...
          </div>
        ) : error ? (
          <div className="rounded-3xl border border-red-200 bg-red-50 p-8 text-sm text-red-700 dark:border-red-800 dark:bg-red-900/20 dark:text-red-200">
            {error}
          </div>
        ) : prospect ? (
          <div className="overflow-hidden rounded-3xl border border-gray-200 bg-white shadow-sm dark:border-gray-700 dark:bg-gray-800">
            <div className="border-b border-gray-200 bg-gray-50/70 p-6 dark:border-gray-700 dark:bg-gray-900/30">
              <div className="flex flex-col gap-6 lg:flex-row lg:items-end lg:justify-between">
                <div>
                  <p className="text-sm font-semibold uppercase tracking-[0.24em] text-gray-500 dark:text-gray-400">Prospect Workspace</p>
                  <h1 className="mt-2 text-3xl font-semibold text-gray-900 dark:text-gray-100">{prospect.clientName}</h1>
                  <p className="mt-2 text-sm text-gray-600 dark:text-gray-400">
                    {prospect.prospectNo} • {prospect.contact?.name || 'Contact pending'} • {prospect.contact?.email || 'No email on file'}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleMoveToTemporaryMatter}
                    disabled={movingToTemporaryMatter}
                    className="inline-flex items-center rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm font-semibold text-amber-800 transition hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-60 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-300"
                  >
                    {movingToTemporaryMatter ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Briefcase className="mr-2 h-4 w-4" />}
                    Move to Temporarily Closed Matters
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowDeleteModal(true)}
                    className="inline-flex items-center rounded-lg border border-red-200 bg-white px-3 py-2 text-sm font-semibold text-red-700 transition hover:bg-red-50 dark:border-red-900 dark:bg-gray-800 dark:text-red-300 dark:hover:bg-red-900/20"
                  >
                    <Trash2 className="mr-2 h-4 w-4" />
                    Delete
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowEditForm(true)}
                    className="inline-flex items-center rounded-lg bg-gray-900 px-3 py-2 text-sm font-semibold text-white transition hover:bg-gray-700 dark:bg-blue-600 dark:hover:bg-blue-500"
                  >
                    Update Prospect
                  </button>
                </div>
              </div>

              <div className="mt-6">
                <div className="mb-2 flex items-center justify-between text-sm text-gray-600 dark:text-gray-400">
                  <span>Milestone progress</span>
                  <span>{progressPercent}% complete</span>
                </div>
                <div className="h-2.5 overflow-hidden rounded-full bg-gray-200 dark:bg-gray-700">
                  <div className="h-full rounded-full bg-gradient-to-r from-slate-900 to-blue-600 transition-all" style={{ width: `${progressPercent}%` }} />
                </div>
              </div>

              <div className="mt-5 flex flex-wrap gap-2 border-t border-gray-200 pt-4 dark:border-gray-700">
                {TABS.map((tab) => {
                  const isActive = activeTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setActiveTab(tab.id)}
                      className={`rounded-full px-4 py-2 text-sm font-medium transition ${
                        isActive
                          ? 'bg-gray-900 text-white shadow-sm dark:bg-gray-100 dark:text-gray-900'
                          : 'bg-white text-gray-600 hover:bg-gray-100 dark:bg-gray-800 dark:text-gray-300 dark:hover:bg-gray-700'
                      }`}
                    >
                      {tab.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="p-6">
              {activeTab === 'overview' && (
                <div className="grid gap-6 xl:grid-cols-[1.2fr_0.8fr]">
                  <div className="rounded-2xl border border-gray-200 bg-gray-50/70 p-5 dark:border-gray-700 dark:bg-gray-900/40">
                    <div className="flex items-center gap-3">
                      <div className="rounded-xl bg-blue-100 p-2 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300">
                        <ClipboardList className="h-5 w-5" />
                      </div>
                      <div>
                        <h2 className="text-lg font-semibold text-gray-900 dark:text-gray-100">Prospect overview</h2>
                        <p className="text-sm text-gray-500 dark:text-gray-400">A condensed view of the intake journey and current next step.</p>
                      </div>
                    </div>

                    <div className="mt-5 grid gap-3 lg:grid-cols-2">
                      <div className="rounded-2xl border border-gray-200 bg-white p-4 dark:border-gray-700 dark:bg-gray-800">
                        <div className="text-xs font-semibold uppercase tracking-[0.2em] text-gray-500 dark:text-gray-400">Client metrics</div>
                        <div className="mt-3 space-y-2 text-sm text-gray-700 dark:text-gray-300">
                          <div className="flex items-start justify-between gap-3">
                            <span className="font-medium text-gray-500 dark:text-gray-400">Client name</span>
                            <span className="text-right font-semibold text-gray-900 dark:text-gray-100">{prospect.clientName || '—'}</span>
                          </div>
                          <div className="flex items-start justify-between gap-3">
                            <span className="font-medium text-gray-500 dark:text-gray-400">Contact person</span>
                            <span className="text-right font-semibold text-gray-900 dark:text-gray-100">{prospect.contact?.name || '—'}</span>
                          </div>
                          <div className="flex items-start justify-between gap-3">
                            <span className="font-medium text-gray-500 dark:text-gray-400">Parties</span>
                            <span className="text-right font-semibold text-gray-900 dark:text-gray-100">{prospect.parties || '—'}</span>
                          </div>
                          <div className="flex items-start justify-between gap-3">
                            <span className="font-medium text-gray-500 dark:text-gray-400">Email</span>
                            <span className="text-right font-semibold text-gray-900 dark:text-gray-100">{prospect.contact?.email || '—'}</span>
                          </div>
                          <div className="flex items-start justify-between gap-3">
                            <span className="font-medium text-gray-500 dark:text-gray-400">Telephone</span>
                            <span className="text-right font-semibold text-gray-900 dark:text-gray-100">{prospect.contact?.phone || '—'}</span>
                          </div>
                        </div>
                      </div>

                      <div className="rounded-2xl border border-gray-200 bg-white p-4 dark:border-gray-700 dark:bg-gray-800">
                        <div className="text-xs font-semibold uppercase tracking-[0.2em] text-gray-500 dark:text-gray-400">Enquiry insights</div>
                        <div className="mt-3 space-y-2 text-sm text-gray-700 dark:text-gray-300">
                          <div className="flex items-start justify-between gap-3">
                            <span className="font-medium text-gray-500 dark:text-gray-400">Nature</span>
                            <span className="text-right font-semibold text-gray-900 dark:text-gray-100">{prospect.enquiryNature || '—'}</span>
                          </div>
                          <div className="flex items-start justify-between gap-3">
                            <span className="font-medium text-gray-500 dark:text-gray-400">Source</span>
                            <span className="text-right font-semibold text-gray-900 dark:text-gray-100">{prospect.enquirySource || '—'}</span>
                          </div>
                          <div className="flex items-start justify-between gap-3">
                            <span className="font-medium text-gray-500 dark:text-gray-400">Referral</span>
                            <span className="text-right font-semibold text-gray-900 dark:text-gray-100">{prospect.referralSource || '—'}</span>
                          </div>
                        </div>
                      </div>

                      <div className="rounded-2xl border border-gray-200 bg-white p-4 dark:border-gray-700 dark:bg-gray-800">
                        <div className="text-xs font-semibold uppercase tracking-[0.2em] text-gray-500 dark:text-gray-400">Assignment tracker</div>
                        <div className="mt-3 space-y-2 text-sm text-gray-700 dark:text-gray-300">
                          <div className="flex items-start justify-between gap-3">
                            <span className="font-medium text-gray-500 dark:text-gray-400">Responsible partner</span>
                            <span className="text-right font-semibold text-gray-900 dark:text-gray-100">{getDisplayName(prospect.responsiblePartner)}</span>
                          </div>
                          <div className="flex items-start justify-between gap-3">
                            <span className="font-medium text-gray-500 dark:text-gray-400">Responsible associate</span>
                            <span className="text-right font-semibold text-gray-900 dark:text-gray-100">{getDisplayName(prospect.responsibleAssociate || prospect.assignedTo)}</span>
                          </div>
                          {prospect.assignmentHistory?.length ? (
                            <div className="mt-3 rounded-xl border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-900 dark:border-blue-900/70 dark:bg-blue-950/30 dark:text-blue-200">
                              <span className="font-semibold">Continuity protected.</span> {prospect.assignmentHistory.length} handover{prospect.assignmentHistory.length === 1 ? '' : 's'} recorded; the active stage, checklist and follow-ups continue without reset.
                            </div>
                          ) : null}
                        </div>
                      </div>

                      <div className="rounded-2xl border border-gray-200 bg-white p-4 dark:border-gray-700 dark:bg-gray-800">
                        <div className="text-xs font-semibold uppercase tracking-[0.2em] text-gray-500 dark:text-gray-400">Legal classification path</div>
                        <div className="mt-3 text-sm font-semibold leading-6 text-gray-900 dark:text-gray-100">
                          {prospect.legalServicePath?.map((item) => item.label).join(' / ') || 'Not selected'}
                        </div>
                      </div>
                    </div>

                    <div className="mt-5 space-y-2">
                      {milestoneItems.map((item) => (
                        <div
                          key={item.stage}
                          className={`flex items-start gap-3 rounded-2xl border px-3 py-3 ${
                            item.active
                              ? 'border-l-4 border-emerald-500 bg-slate-50 shadow-sm dark:bg-slate-800/50'
                              : item.completed
                                ? 'border-gray-200 bg-white text-slate-900 dark:border-gray-700 dark:bg-gray-800 dark:text-slate-100'
                                : 'border-dashed border-gray-200 bg-transparent text-slate-900 dark:border-gray-700 dark:text-slate-100'
                          }`}
                        >
                          {item.completed ? (
                            <CheckCircle2 className={`mt-0.5 h-5 w-5 ${item.active ? 'text-emerald-600 dark:text-emerald-400' : 'text-green-600'}`} />
                          ) : (
                            <Circle className={`mt-0.5 h-5 w-5 ${item.active ? 'text-slate-400 dark:text-slate-500' : 'text-gray-400'}`} />
                          )}
                          <div>
                            <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">{item.stage}</div>
                            <div className="text-xs text-slate-500 dark:text-slate-400">
                              {item.active ? 'Active milestone' : item.completed ? 'Completed' : 'Pending'}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-6">
                    {prospect.intakeSubmissionId && <Link to={`/matters/intake-prospects?submission=${prospect.intakeSubmissionId}`} className="block rounded-2xl border border-emerald-200 bg-emerald-50 p-5 text-sm font-semibold text-emerald-900">View original digital intake submission, answers and documents →</Link>}
                    <div className="rounded-2xl border border-gray-200 bg-white p-5 shadow-sm dark:border-gray-700 dark:bg-gray-800">
                      <div className="flex items-center gap-3">
                        <div className="rounded-xl bg-amber-100 p-2 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300">
                          <Receipt className="h-5 w-5" />
                        </div>
                        <div>
                          <h2 className="text-lg font-semibold text-gray-900 dark:text-gray-100">Billing snapshot</h2>
                          <p className="text-sm text-gray-500 dark:text-gray-400">Estimated value and trigger summary.</p>
                        </div>
                      </div>
                      <div className="mt-5 space-y-3 text-sm text-gray-700 dark:text-gray-300">
                        <div className="flex items-center justify-between rounded-xl bg-gray-50 px-3 py-2 dark:bg-gray-900/40">
                          <span>Estimated fee</span>
                          <span className="font-semibold text-gray-900 dark:text-gray-100">{formatEstimatedValue(prospect)}</span>
                        </div>
                        <div className="flex items-center justify-between rounded-xl bg-gray-50 px-3 py-2 dark:bg-gray-900/40">
                          <span>Billing trigger</span>
                          <span className="font-semibold text-gray-900 dark:text-gray-100">{prospect.paymentArrangement || 'Not set'}</span>
                        </div>
                      </div>
                    </div>

                    <div className="rounded-2xl border border-gray-200 bg-white p-5 shadow-sm dark:border-gray-700 dark:bg-gray-800">
                      <div className="flex items-center gap-3">
                        <div className="rounded-xl bg-green-100 p-2 text-green-700 dark:bg-green-900/30 dark:text-green-300">
                          <Briefcase className="h-5 w-5" />
                        </div>
                        <div>
                          <h2 className="text-lg font-semibold text-gray-900 dark:text-gray-100">Workflow status</h2>
                          <p className="text-sm text-gray-500 dark:text-gray-400">The next intake action is staged for the team.</p>
                        </div>
                      </div>
                      <div className="mt-5 rounded-2xl border border-gray-200 bg-gray-50/70 p-4 dark:border-gray-700 dark:bg-gray-900/40">
                        <div className="text-sm font-semibold text-gray-900 dark:text-gray-100">Active next step</div>
                        <div className="mt-2 text-sm text-gray-600 dark:text-gray-400">{currentStageLabel} is the current milestone in the intake journey.</div>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {activeTab === 'stages' && prospect && (
                <ProspectWorkflowTab
                  prospect={prospect}
                  currentUser={currentUser}
                  onChanged={async () => {
                    const refreshed = await getProspectById(prospect._id);
                    setProspect(refreshed);
                  }}
                />
              )}

              {activeTab === 'billing' && (
                <div className="grid gap-6 lg:grid-cols-[1fr_0.8fr]">
                  <div className="rounded-2xl border border-gray-200 bg-gray-50/70 p-6 dark:border-gray-700 dark:bg-gray-900/40">
                    <div className="flex items-center gap-3">
                      <div className="rounded-xl bg-amber-100 p-2 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300">
                        <Receipt className="h-5 w-5" />
                      </div>
                      <div>
                        <h2 className="text-lg font-semibold text-gray-900 dark:text-gray-100">Billing and triggers</h2>
                        <p className="text-sm text-gray-500 dark:text-gray-400">The pricing structure and trigger milestones for this prospect.</p>
                      </div>
                    </div>

                    <div className="mt-6 space-y-4 text-sm text-slate-700 dark:text-slate-300">
                      <div className="grid gap-4 md:grid-cols-2">
                        <div className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm dark:border-gray-700 dark:bg-gray-800">
                          <div className="text-xs font-semibold uppercase tracking-[0.2em] text-gray-500 dark:text-gray-400">Estimated matter value</div>
                          <div className="mt-2 text-2xl font-semibold text-slate-900 dark:text-slate-100">{formatEstimatedValue(prospect)}</div>
                        </div>
                        <div className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm dark:border-gray-700 dark:bg-gray-800">
                          <div className="text-xs font-semibold uppercase tracking-[0.2em] text-gray-500 dark:text-gray-400">Estimated fee value</div>
                          <div className="mt-2 text-2xl font-semibold text-slate-900 dark:text-slate-100">{formatEstimatedFeeValue(prospect)}</div>
                        </div>
                      </div>

                      <div className="grid gap-4 md:grid-cols-2">
                        <div className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm dark:border-gray-700 dark:bg-gray-800">
                          <div className="text-xs font-semibold uppercase tracking-[0.2em] text-gray-500 dark:text-gray-400">Billing triggers</div>
                          <div className="mt-2 font-semibold text-slate-900 dark:text-slate-100">{prospect.paymentArrangement || 'Not set'}</div>
                        </div>
                        <div className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm dark:border-gray-700 dark:bg-gray-800">
                          <div className="text-xs font-semibold uppercase tracking-[0.2em] text-gray-500 dark:text-gray-400">Payment method</div>
                          <div className="mt-2 font-semibold text-slate-900 dark:text-slate-100">{prospect.paymentMethod || 'Not set'}</div>
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="rounded-2xl border border-gray-200 bg-white p-6 shadow-sm dark:border-gray-700 dark:bg-gray-800">
                    <div className="text-sm font-semibold uppercase tracking-[0.2em] text-gray-500 dark:text-gray-400">Structural milestones</div>
                    <div className="mt-4 space-y-3">
                      {milestoneItems.filter((item) => item.completed || item.active).map((item) => (
                        <div key={item.stage} className="rounded-2xl border border-gray-200 bg-gray-50/70 px-3 py-3 dark:border-gray-700 dark:bg-gray-900/40">
                          <div className="text-sm font-semibold text-gray-900 dark:text-gray-100">{item.stage}</div>
                          <div className="mt-1 text-xs text-gray-500 dark:text-gray-400">{item.active ? 'Active milestone' : 'Completed'} </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {activeTab === 'feedback' && prospectId && <ClientExperienceWorkspace embedded prospectId={prospectId} clientName={prospect.clientName} clientEmail={prospect.contact?.email} />}
            </div>
          </div>
        ) : null}

        {showDeleteModal && (
          <div className="fixed inset-0 z-[70] flex items-center justify-center bg-gray-900/60 p-4">
            <div className="w-full max-w-md rounded-2xl border border-gray-200 bg-white p-6 shadow-2xl dark:border-gray-700 dark:bg-gray-800">
              <h3 className="text-lg font-semibold text-gray-900 dark:text-gray-100">Delete prospect?</h3>
              <p className="mt-2 text-sm text-gray-600 dark:text-gray-400">
                This will remove the prospect record from the intake list. This action cannot be undone.
              </p>
              <div className="mt-6 flex justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setShowDeleteModal(false)}
                  className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 transition hover:bg-gray-50 dark:border-gray-600 dark:text-gray-200 dark:hover:bg-gray-700"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleDelete}
                  disabled={deleting}
                  className="rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {deleting ? 'Deleting...' : 'Delete Prospect'}
                </button>
              </div>
            </div>
          </div>
        )}

        {showEditForm && prospect && (
          <ProspectForm prospect={prospect} onClose={handleEditClose} layout="side-over" />
        )}
      </div>
    </div>
  );
}
