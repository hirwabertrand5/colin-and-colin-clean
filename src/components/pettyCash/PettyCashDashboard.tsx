import { useEffect, useMemo, useRef, useState } from 'react';
import usePageTitle from '../../hooks/usePageTitle';
import {
  Plus,
  Trash2,
  Wallet,
  AlertTriangle,
  X,
  DollarSign,
  TrendingUp,
  TrendingDown,
  Receipt,
  FileText,
  Download,
  Loader2,
} from 'lucide-react';

import {
  addExpenseToFund,
  addRefundToExpense,
  closeActivePettyCashFund,
  createPettyCashFund,
  deleteExpense,
  getActivePettyCashFund,
  listPettyCashFunds,
  listExpensesForFund,
  PettyCashExpense,
  PettyCashFund,
  topUpActivePettyCashFund,
} from '../../services/pettyCashService';
import { CaseData, getAllCases } from '../../services/caseService';
import { getAllUsers, User } from '../../services/userService';
import { downloadWorkbook } from '../../utils/excelExport';
import { exportTablePdf } from '../../utils/reportExport';
import { uploadedFileUrl } from '../../services/apiConfig';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '../ui/dialog';
import './petty-cash.css';

const formatRwf = (n: number) => `RWF ${Math.round(n).toLocaleString('en-US')}`;

const EXPENSE_DESCRIPTION_OPTIONS = [
  'Office rent',
  'Salaries',
  'Electricity',
  'Water',
  'Internet',
  'Software subscriptions',
  'Professional indemnity insurance',
  'Marketing',
  'Bank/MOMO charges',
  'Office stationery',
  'Cleaning',
  'Security',
  'Vehicles',
  'Depreciation',
] as const;

export default function PettyCashDashboard() {
  const [fund, setFund] = useState<PettyCashFund | null>(null);
  const [fundHistory, setFundHistory] = useState<PettyCashFund[]>([]);
  const [expenses, setExpenses] = useState<PettyCashExpense[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [deletingExpenseId, setDeletingExpenseId] = useState<string | null>(null);
  usePageTitle('Petty Cash');
  // Create fund modal
  const [showCreateFund, setShowCreateFund] = useState(false);
  const [fundForm, setFundForm] = useState({ name: '', description: '', initialAmount: '' });
  const [showTopUpFund, setShowTopUpFund] = useState(false);
  const [topUpForm, setTopUpForm] = useState({ amount: '', note: '' });

  // Add expense modal
  const [showAddExpense, setShowAddExpense] = useState(false);
  const [selectedFundForWorkspace, setSelectedFundForWorkspace] = useState<PettyCashFund | null>(null);
  const [selectedFundExpenses, setSelectedFundExpenses] = useState<PettyCashExpense[]>([]);
  const [showFundLedger, setShowFundLedger] = useState(false);
  const [ledgerLoading, setLedgerLoading] = useState(false);
  const [ledgerError, setLedgerError] = useState('');
  const [ledgerExportError, setLedgerExportError] = useState('');
  const [exportingExcel, setExportingExcel] = useState(false);
  const [downloadingFunds, setDownloadingFunds] = useState<Set<string>>(new Set());
  const [downloadErrors, setDownloadErrors] = useState<Record<string, string>>({});
  const ledgerRequest = useRef(0);
  const ledgerTrigger = useRef<HTMLButtonElement | null>(null);
  const pendingDownloads = useRef(new Set<string>());
  const [cases, setCases] = useState<CaseData[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [expenseForm, setExpenseForm] = useState({
    date: '',
    expenseType: '',
    title: '',
    itemDescription: '',
    receivedByUserId: '',
    chargeType: 'internal' as const,
    caseId: '',
    amount: '',
    amountRwf: '',
    dateSpent: '',
    spentByUserId: '',
    isBillableToMatter: false,
    matterId: '',
    note: '',
    receiptFiles: [] as File[],
  });

  // Add refund modal
  const [showAddRefund, setShowAddRefund] = useState(false);
  const [refundForm, setRefundForm] = useState({
    expenseId: '',
    refundAmount: '',
    refundedBy: '',
    date: '',
    note: '',
  });
  const [refundSubmitting, setRefundSubmitting] = useState(false);
  const refundableExpenses = useMemo(() => {
    return expenses
      .map((ex) => {
        const alreadyRefunded = ex.refundAmount || 0;
        const remainingRefundable = Math.max(0, ex.amount - alreadyRefunded);
        return { ex, remainingRefundable };
      })
      .filter((x) => x.remainingRefundable > 0)
      .sort((a, b) => (a.ex.date < b.ex.date ? 1 : -1));
  }, [expenses]);

  const activeFundExpenses = useMemo(() => {
    if (!fund?._id) return [];
    return expenses.filter((expense) => expense.fundId === fund._id);
  }, [expenses, fund?._id]);

  const workspaceFund = selectedFundForWorkspace;
  const workspaceExpenses = selectedFundExpenses;
  const workspaceTotalExpenses = useMemo(() => {
    return Number(workspaceFund?.spentAmount) || 0;
  }, [workspaceFund]);
  const workspaceRemaining = useMemo(() => {
    return Number(workspaceFund?.remainingAmount) || 0;
  }, [workspaceFund]);
  const workspaceBillableTotal = useMemo(() => {
    return workspaceExpenses
      .filter((expense) => expense.isBillableToMatter || expense.chargeType === 'client')
      .reduce((sum, expense) => sum + Math.max(0, (Number(expense.amount) || 0) - (Number(expense.refundAmount) || 0)), 0);
  }, [workspaceExpenses]);
  const workspaceFirmOverhead = useMemo(() => {
    return Math.max(0, workspaceTotalExpenses - workspaceBillableTotal);
  }, [workspaceBillableTotal, workspaceTotalExpenses]);

  const lowThreshold = useMemo(() => {
    if (!fund) return 0;
    return (fund.initialAmount || 0) * ((fund.lowBalancePercent || 20) / 100);
  }, [fund]);

  const isLow = useMemo(() => {
    if (!fund) return false;
    return (fund.remainingAmount || 0) <= lowThreshold;
  }, [fund, lowThreshold]);

  const spentPercent = useMemo(() => {
    if (!fund || !fund.initialAmount) return 0;
    const pct = (fund.spentAmount / fund.initialAmount) * 100;
    return Math.max(0, Math.min(100, pct));
  }, [fund]);

  const remainingPercent = useMemo(() => {
    if (!fund || !fund.initialAmount) return 0;
    const pct = (fund.remainingAmount / fund.initialAmount) * 100;
    return Math.max(0, Math.min(100, pct));
  }, [fund]);

  const load = async () => {
    try {
      setLoading(true);
      setError('');
      const [active, allCases, funds, allUsers] = await Promise.all([
        getActivePettyCashFund(),
        getAllCases().catch(() => []),
        listPettyCashFunds().catch(() => []),
        getAllUsers().catch(() => []),
      ]);
      setFund(active);
      setCases(allCases);
      setFundHistory(funds);
      setUsers(allUsers);

      if (active?._id) {
        const ex = await listExpensesForFund(active._id);
        setExpenses(ex);
      } else {
        setExpenses([]);
      }
    } catch (e: any) {
      setError(e.message || 'Failed to load petty cash');
      setFund(null);
      setExpenses([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    return () => { ledgerRequest.current += 1; };
  }, []);

  const handleCreateFund = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      setError('');
      const initialAmount = Number(String(fundForm.initialAmount).replace(/[^\d.]/g, ''));

      if (!fundForm.name.trim() || !Number.isFinite(initialAmount) || initialAmount <= 0) {
        setError('Provide fund name and a valid initial amount.');
        return;
      }

      await createPettyCashFund({
        name: fundForm.name.trim(),
        description: fundForm.description.trim(),
        initialAmount,
      });

      setShowCreateFund(false);
      setFundForm({ name: '', description: '', initialAmount: '' });
      await load();
    } catch (e: any) {
      setError(e.message || 'Failed to create fund');
    }
  };

  const handleAddExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fund?._id) return;

    try {
      setError('');
      const amount = Number(String(expenseForm.amount).replace(/[^\d.]/g, ''));
      const description =
        expenseForm.expenseType === 'others'
          ? expenseForm.title.trim()
          : expenseForm.expenseType.trim();

      if (!expenseForm.date || !expenseForm.expenseType || !description || !Number.isFinite(amount) || amount <= 0) {
        setError('Provide date, expense description and a valid amount.');
        return;
      }
      if (expenseForm.chargeType === 'client' && !expenseForm.caseId) {
        setError('Select the related case for a client-related expense.');
        return;
      }

      const amountRwf = Number(String(expenseForm.amountRwf).replace(/[^\d.]/g, ''));
      await addExpenseToFund(fund._id, {
        date: expenseForm.date,
        title: description,
        amount,
        chargeType: expenseForm.chargeType,
        caseId: expenseForm.chargeType === 'client' ? expenseForm.caseId : undefined,
        category: expenseForm.expenseType,
        itemDescription: description,
        amountRwf: Number.isFinite(amountRwf) ? amountRwf : undefined,
        dateSpent: expenseForm.dateSpent || undefined,
        receivedByUserId: expenseForm.receivedByUserId || undefined,
        spentByUserId: expenseForm.spentByUserId.trim() || undefined,
        isBillableToMatter: expenseForm.isBillableToMatter,
        matterId: expenseForm.matterId.trim() || undefined,
        note: expenseForm.note.trim() || undefined,
        receiptFiles: expenseForm.receiptFiles.length > 0 ? expenseForm.receiptFiles : undefined,
      });

      setShowAddExpense(false);
      setExpenseForm({
        date: '',
        expenseType: '',
        title: '',
        itemDescription: '',
        chargeType: 'internal',
        caseId: '',
        amount: '',
        amountRwf: '',
        dateSpent: '',
        receivedByUserId: '',
        spentByUserId: '',
        isBillableToMatter: false,
        matterId: '',
        note: '',
        receiptFiles: [],
      });

      await load();
    } catch (e: any) {
      setError(e.message || 'Failed to add expense');
    }
  };

  const handleTopUpFund = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fund?._id) return;
    try {
      setError('');
      const amount = Number(String(topUpForm.amount).replace(/[^\d.]/g, ''));
      if (!Number.isFinite(amount) || amount <= 0) {
        setError('Provide a valid top-up amount.');
        return;
      }
      await topUpActivePettyCashFund({ amount, note: topUpForm.note.trim() || undefined });
      setShowTopUpFund(false);
      setTopUpForm({ amount: '', note: '' });
      await load();
    } catch (e: any) {
      setError(e.message || 'Failed to top up fund');
    }
  };

  const handleAddRefund = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fund?._id) return;

    try {
      setError('');
      setRefundSubmitting(true);
      const refundAmount = Number(String(refundForm.refundAmount).replace(/[^\d.]/g, ''));

      if (!refundForm.expenseId || !refundForm.date || !Number.isFinite(refundAmount) || refundAmount <= 0) {
        setError('Provide expense, date and a valid refund amount.');
        return;
      }
      if (!refundForm.refundedBy.trim()) {
        setError('Provide who processed the refund.');
        return;
      }

      const expense = expenses.find((ex) => ex._id === refundForm.expenseId);
      if (expense) {
        const alreadyRefunded = expense.refundAmount || 0;
        const remainingRefundable = Math.max(0, expense.amount - alreadyRefunded);
        if (refundAmount > remainingRefundable) {
          setError(`Refund exceeds remaining refundable amount (${formatRwf(remainingRefundable)}).`);
          return;
        }
      }

      await addRefundToExpense(refundForm.expenseId, {
        refundAmount,
        refundedBy: refundForm.refundedBy.trim(),
        date: refundForm.date,
        note: refundForm.note.trim() || undefined,
      });

      setShowAddRefund(false);
      setRefundForm({
        expenseId: '',
        refundAmount: '',
        refundedBy: '',
        date: '',
        note: '',
      });

      await load();
    } catch (e: any) {
      setError(e.message || 'Failed to add refund');
    } finally {
      setRefundSubmitting(false);
    }
  };

  const handleCloseFund = async () => {
    if (!window.confirm('Close the active petty cash fund?')) return;
    try {
      setError('');
      await closeActivePettyCashFund();
      await load();
    } catch (e: any) {
      setError(e.message || 'Failed to close fund');
    }
  };

  const handleDeleteExpense = async (expenseId: string) => {
    if (!expenseId) return;
    if (!window.confirm('Delete this expense?')) return;

    try {
      setError('');
      setDeletingExpenseId(expenseId);
      await deleteExpense(expenseId);
      setExpenses((prev) => prev.filter((ex) => ex._id !== expenseId));
      await load();
    } catch (e: any) {
      setError(e.message || 'Failed to delete expense');
    } finally {
      setDeletingExpenseId(null);
    }
  };

  // Stats (match BillingDashboard card style)
  const stats = useMemo(() => {
    const initial = fund?.initialAmount ?? 0;
    const spent = fund?.spentAmount ?? 0;
    const remaining = fund?.remainingAmount ?? 0;

    return [
      { label: 'Initial Amount', value: formatRwf(initial), trend: 'up' as const, icon: DollarSign },
      { label: 'Spent', value: formatRwf(spent), trend: 'up' as const, icon: TrendingUp },
      {
        label: 'Remaining',
        value: formatRwf(remaining),
        trend: isLow ? ('down' as const) : ('up' as const),
        icon: Wallet,
      },
      {
        label: 'Remaining Rate',
        value: `${Math.round(remainingPercent)}%`,
        trend: isLow ? ('down' as const) : ('up' as const),
        icon: TrendingDown,
      },
    ];
  }, [fund, isLow, remainingPercent]);

  const getTrendColor = (trend: 'up' | 'down') => (trend === 'up' ? 'text-green-600' : 'text-red-600');

  const getCardAccent = (label: string) => {
    if (label === 'Remaining' && isLow) return 'border-red-200 bg-red-50/30';
    return '';
  };

  const closeFundLedger = () => {
    ledgerRequest.current += 1;
    setShowFundLedger(false);
  };

  const openFundWorkspace = async (fundItem: PettyCashFund, trigger?: HTMLButtonElement) => {
    const request = ++ledgerRequest.current;
    if (trigger) ledgerTrigger.current = trigger;
    setSelectedFundForWorkspace(fundItem);
    setSelectedFundExpenses([]);
    setLedgerError('');
    setLedgerExportError('');
    setShowFundLedger(true);
    if (fundItem._id === fund?._id) {
      setSelectedFundExpenses(activeFundExpenses);
      setLedgerLoading(false);
      return;
    }
    setLedgerLoading(true);
    try {
      const fundExpenses = await listExpensesForFund(fundItem._id);
      if (ledgerRequest.current === request) setSelectedFundExpenses(fundExpenses);
    } catch (e: unknown) {
      if (ledgerRequest.current === request) {
        setLedgerError(e instanceof Error ? e.message : 'Failed to load fund ledger');
      }
    } finally {
      if (ledgerRequest.current === request) setLedgerLoading(false);
    }
  };

  const getUserName = (userId?: string) => {
    if (!userId) return '';
    return users.find((user) => String(user._id) === String(userId))?.name || '';
  };

  const getReceivedByLabel = (expense: PettyCashExpense) => {
    if (expense.receivedByName) return expense.receivedByName;
    return getUserName(expense.receivedByUserId) || '—';
  };

  const buildLedgerExportRows = () =>
    workspaceExpenses.map((expense, index) => [
      index + 1,
      expense.date,
      expense.itemDescription || expense.title || '—',
      getReceivedByLabel(expense),
      expense.createdByName || '—',
      Number(expense.amount) || 0,
      expense.matterId || expense.caseNoSnapshot || '—',
    ]);

  const exportLedgerToExcel = async () => {
    if (!workspaceFund || ledgerLoading || ledgerError || exportingExcel || workspaceExpenses.length === 0) return;

    setExportingExcel(true);
    setLedgerExportError('');
    const request = ledgerRequest.current;
    try {
      await downloadWorkbook(
        `${workspaceFund.name.replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '_') || 'petty_cash_ledger'}.xlsx`,
        [
          {
            title: 'Fund Ledger',
            sections: [
              {
                title: `${workspaceFund.name} Ledger`,
                headers: ['#', 'Date', 'Item Description', 'Received By', 'Logged By', 'Amount (RWF)', 'Linked Matter / File ID'],
                rows: buildLedgerExportRows(),
                currencyColumns: [6],
                centerColumns: [1, 2, 3, 4, 5, 7],
              },
            ],
          },
        ]
      );
    } catch (e: unknown) {
      if (ledgerRequest.current === request) {
        setLedgerExportError(e instanceof Error ? e.message : 'Failed to download Excel. Please try again.');
      }
    } finally {
      setExportingExcel(false);
    }
  };

  const exportFundToPdf = async (fundItem: PettyCashFund, loadedExpenses?: PettyCashExpense[]) => {
    if (pendingDownloads.current.has(fundItem._id)) return;
    pendingDownloads.current.add(fundItem._id);
    setDownloadingFunds(new Set(pendingDownloads.current));
    setDownloadErrors((previous) => ({ ...previous, [fundItem._id]: '' }));
    try {
      const fundExpenses = loadedExpenses ?? (fundItem._id === fund?._id
        ? activeFundExpenses
        : await listExpensesForFund(fundItem._id));
      await exportTablePdf({
        filename: `${fundItem.name.trim().replace(/\s+/g, '_') || 'petty_cash'}_ledger`,
        title: `${fundItem.name} - Fund Ledger`,
        subtitle: `Allocation: ${formatRwf(fundItem.initialAmount)} | Spent: ${formatRwf(fundItem.spentAmount)} | Remaining: ${formatRwf(fundItem.remainingAmount)} | ${fundItem.status}`,
        columns: [
          { label: 'Date', value: (expense: PettyCashExpense) => expense.date },
          { label: 'Item Description', value: (expense: PettyCashExpense) => expense.itemDescription || expense.title },
          { label: 'Received By', value: getReceivedByLabel },
          { label: 'Logged By', value: (expense: PettyCashExpense) => expense.createdByName || '—' },
          { label: 'Amount (RWF)', value: (expense: PettyCashExpense) => formatRwf(Number(expense.amount) || 0) },
          { label: 'Refund (RWF)', value: (expense: PettyCashExpense) => formatRwf(Number(expense.refundAmount) || 0) },
          { label: 'Linked Matter / File ID', value: (expense: PettyCashExpense) => expense.matterId || expense.caseNoSnapshot || '—' },
        ],
        rows: fundExpenses,
      });
    } catch (e: unknown) {
      setDownloadErrors((previous) => ({
        ...previous,
        [fundItem._id]: e instanceof Error ? e.message : 'Failed to download PDF. Please try again.',
      }));
    } finally {
      pendingDownloads.current.delete(fundItem._id);
      setDownloadingFunds(new Set(pendingDownloads.current));
    }
  };

  const renderFundHistory = () => fundHistory.map((item) => (
    <div key={item._id}>
      <div className="petty-cash-history-row">
        <button
          type="button"
          onClick={(event) => void openFundWorkspace(item, event.currentTarget)}
          aria-label={`View ledger for ${item.name}`}
          aria-haspopup="dialog"
          className="petty-cash-history-open"
        >
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-sm font-medium text-gray-900 break-words">{item.name}</p>
              <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${item.status === 'active' ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-700'}`}>
                {item.status}
              </span>
            </div>
            <p className="mt-1 text-xs text-gray-500">
              Created {new Date(item.createdAt).toLocaleDateString()} by {item.createdByName}
              {item.topUps?.length ? ` • ${item.topUps.length} top-up${item.topUps.length === 1 ? '' : 's'}` : ''}
            </p>
          </div>
          <div className="shrink-0 text-right">
            <p className="text-sm font-semibold text-gray-900">{formatRwf(item.initialAmount)}</p>
            <p className="text-xs text-gray-500">Remaining {formatRwf(item.remainingAmount)}</p>
          </div>
        </button>
        <button
          type="button"
          onClick={() => void exportFundToPdf(item)}
          disabled={downloadingFunds.has(item._id)}
          aria-label={`Download PDF for ${item.name}`}
          title="Download fund ledger as PDF"
          className="petty-cash-history-pdf"
        >
          {downloadingFunds.has(item._id) ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <Download className="h-4 w-4" aria-hidden="true" />}
        </button>
      </div>
      {downloadErrors[item._id] && <p role="alert" className="px-5 pb-3 text-xs text-red-600 dark:text-red-400">{downloadErrors[item._id]} Click the PDF button to retry.</p>}
    </div>
  ));

  return (
    <div className="min-h-screen bg-slate-50 px-4 py-6 dark:bg-slate-950 lg:px-8">
      {/* Header */}
      <div className="mb-6">
        <div className="flex items-center justify-between mb-4">
          <div>
            <h1 className="text-2xl font-semibold text-gray-900 mb-1">Petty Cash</h1>
            <p className="text-gray-600">Track petty cash allocations and expenses</p>
            {fund?.name ? (
              <p className="text-xs text-gray-500 mt-2">
                Active Fund: <span className="font-medium text-gray-700">{fund.name}</span>
              </p>
            ) : null}
          </div>

          <div className="flex gap-2">
            {!fund && (
              <button
                onClick={() => setShowCreateFund(true)}
                className="inline-flex items-center px-4 py-2 bg-gray-800 text-white rounded hover:bg-gray-700"
              >
                Create Fund
              </button>
            )}

            {fund && (
              <>
                <button
                  onClick={() => setShowAddExpense(true)}
                  className="inline-flex items-center gap-2 px-4 py-2 bg-gray-800 text-white rounded hover:bg-gray-700"
                >
                  <Plus className="w-4 h-4" />
                  Add Expense
                </button>

                <button
                  onClick={() => setShowTopUpFund(true)}
                  className="inline-flex items-center gap-2 px-4 py-2 border border-gray-300 rounded text-gray-700 hover:bg-gray-50"
                >
                  <Plus className="w-4 h-4" />
                  Top Up
                </button>

                <button
                  onClick={() => setShowAddRefund(true)}
                  className="inline-flex items-center gap-2 px-4 py-2 border border-gray-300 rounded text-gray-700 hover:bg-gray-50"
                >
                  <DollarSign className="w-4 h-4" />
                  Add Refund
                </button>

                <button
                  onClick={handleCloseFund}
                  className="inline-flex items-center px-4 py-2 border border-gray-300 rounded text-gray-700 hover:bg-gray-50"
                >
                  Close Fund
                </button>
              </>
            )}
          </div>
        </div>
      </div>

      {error && (
        <div className="mb-6 p-4 border border-red-200 bg-red-50 text-red-700 rounded">
          {error}
        </div>
      )}

      <Dialog open={showFundLedger} onOpenChange={(open) => { if (!open) closeFundLedger(); }}>
        {workspaceFund ? (
        <DialogContent
          className="petty-cash-ledger"
          overlayClassName="petty-cash-ledger-overlay"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            ledgerTrigger.current?.focus({ preventScroll: true });
          }}
        >
          <DialogHeader className="petty-cash-ledger-header">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="text-xs font-semibold uppercase tracking-[0.24em] text-slate-500 dark:text-slate-400">Fund ledger</p>
                <DialogTitle className="mt-2 break-words text-xl font-semibold text-slate-900 dark:text-slate-100">{workspaceFund.name}</DialogTitle>
                <DialogDescription className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                  {workspaceFund.status === 'active' ? 'Active fund cycle' : 'Closed fund history'} • {workspaceFund.description || 'No description provided'}
                </DialogDescription>
              </div>
            </div>
          </DialogHeader>

          <div className="petty-cash-ledger-body">
          <div className="petty-cash-ledger-stats">
            <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4 dark:border-slate-700 dark:bg-slate-800/60">
              <div className="text-xs font-semibold uppercase tracking-[0.2em] text-slate-500 dark:text-slate-400">Initial fund allocation</div>
              <div className="mt-2 text-2xl font-semibold text-slate-900 dark:text-slate-100">{formatRwf(Number(workspaceFund.initialAmount) || 0)}</div>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4 dark:border-slate-700 dark:bg-slate-800/60">
              <div className="text-xs font-semibold uppercase tracking-[0.2em] text-slate-500 dark:text-slate-400">Spent after refunds</div>
              <div className="mt-2 text-2xl font-semibold text-slate-900 dark:text-slate-100">{formatRwf(workspaceTotalExpenses)}</div>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4 dark:border-slate-700 dark:bg-slate-800/60">
              <div className="text-xs font-semibold uppercase tracking-[0.2em] text-slate-500 dark:text-slate-400">Remaining cash on hand</div>
              <div className="mt-2 text-2xl font-semibold text-slate-900 dark:text-slate-100">{formatRwf(workspaceRemaining)}</div>
            </div>
          </div>

          <div className="petty-cash-ledger-content" aria-busy={ledgerLoading}>
            <div className="min-w-0 rounded-2xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-700 dark:bg-slate-800/50">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <FileText className="h-4 w-4 text-slate-600 dark:text-slate-400" />
                  <h3 className="text-sm font-semibold uppercase tracking-[0.2em] text-slate-600 dark:text-slate-400">Fund ledger</h3>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void exportFundToPdf(workspaceFund, workspaceExpenses)}
                    disabled={ledgerLoading || !!ledgerError || downloadingFunds.has(workspaceFund._id)}
                    className="inline-flex items-center gap-2 rounded-full border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                  >
                    {downloadingFunds.has(workspaceFund._id) ? <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" /> : <Download className="h-3.5 w-3.5" />}
                    Download PDF
                  </button>
                  <button
                    type="button"
                    onClick={exportLedgerToExcel}
                    disabled={ledgerLoading || !!ledgerError || exportingExcel || workspaceExpenses.length === 0}
                    className="inline-flex items-center gap-2 rounded-full border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                  >
                    {exportingExcel ? <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" /> : <Download className="h-3.5 w-3.5" />}
                    {exportingExcel ? 'Exporting…' : 'Export Excel'}
                  </button>
                </div>
              </div>
              {ledgerExportError && <p role="alert" className="mb-3 text-sm text-red-600 dark:text-red-400">{ledgerExportError}</p>}
              {downloadErrors[workspaceFund._id] && <p role="alert" className="mb-3 text-sm text-red-600 dark:text-red-400">{downloadErrors[workspaceFund._id]} Click Download PDF to retry.</p>}
              <div className="petty-cash-ledger-table">
                <table className="min-w-[1150px] w-full text-sm">
                  <thead>
                    <tr className="text-left text-slate-600 dark:text-slate-400">
                      <th className="px-3 py-2">#</th>
                      <th className="px-3 py-2">Date</th>
                      <th className="px-3 py-2">Item Description</th>
                      <th className="px-3 py-2">Received By</th>
                      <th className="px-3 py-2">Logged By</th>
                      <th className="px-3 py-2">Amount (RWF)</th>
                      <th className="px-3 py-2">Linked Matter / File ID</th>
                      <th className="px-3 py-2">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {ledgerLoading ? (
                      <tr>
                        <td colSpan={8} className="px-3 py-8 text-center text-slate-500 dark:text-slate-400">
                          <span role="status" className="inline-flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" />Loading fund ledger…</span>
                        </td>
                      </tr>
                    ) : ledgerError ? (
                      <tr>
                        <td colSpan={8} className="px-3 py-6 text-center">
                          <p role="alert" className="text-red-600 dark:text-red-400">{ledgerError}</p>
                          <button type="button" onClick={() => void openFundWorkspace(workspaceFund)} className="mt-3 rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium hover:bg-slate-100 dark:border-slate-600 dark:hover:bg-slate-700">Retry loading ledger</button>
                        </td>
                      </tr>
                    ) : workspaceExpenses.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="px-3 py-6 text-center text-slate-500 dark:text-slate-400">No expenses recorded in this fund cycle.</td>
                      </tr>
                    ) : (
                      workspaceExpenses.map((expense, index) => (
                        <tr key={expense._id} className="border-t border-slate-200 text-slate-700 dark:border-slate-700 dark:text-slate-300">
                          <td className="px-3 py-3">{index + 1}</td>
                          <td className="px-3 py-3">{expense.date}</td>
                          <td className="px-3 py-3">{expense.itemDescription || expense.title}</td>
                          <td className="px-3 py-3">{getReceivedByLabel(expense)}</td>
                          <td className="px-3 py-3">{expense.createdByName}</td>
                          <td className="px-3 py-3">{formatRwf(Number(expense.amount) || 0)}</td>
                          <td className="px-3 py-3">{expense.matterId || expense.caseNoSnapshot || '—'}</td>
                          <td className="px-3 py-3">
                            {expense.receiptUrls?.length || expense.receiptUrl ? (
                              <a href={uploadedFileUrl(expense.receiptUrls?.[0] || expense.receiptUrl)} target="_blank" rel="noreferrer" className="font-medium text-blue-600 underline">View receipt</a>
                            ) : (
                              <span className="text-slate-400">No receipt</span>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-800">
              <div className="flex items-center gap-2">
                <Receipt className="h-4 w-4 text-slate-600 dark:text-slate-400" />
                <h3 className="text-sm font-semibold uppercase tracking-[0.2em] text-slate-600 dark:text-slate-400">Allocation breakdown</h3>
              </div>
              <div className="petty-cash-ledger-allocation">
                <div className="rounded-xl bg-slate-50 p-3 dark:bg-slate-900/40">
                  <div className="text-sm text-slate-600 dark:text-slate-400">Client-reimbursable disbursements</div>
                  <div className="mt-1 text-lg font-semibold text-slate-900 dark:text-slate-100">{ledgerLoading || ledgerError ? '—' : formatRwf(workspaceBillableTotal)}</div>
                </div>
                <div className="rounded-xl bg-slate-50 p-3 dark:bg-slate-900/40">
                  <div className="text-sm text-slate-600 dark:text-slate-400">Firm overhead / internal spend</div>
                  <div className="mt-1 text-lg font-semibold text-slate-900 dark:text-slate-100">{ledgerLoading || ledgerError ? '—' : formatRwf(workspaceFirmOverhead)}</div>
                </div>
              </div>
            </div>
          </div>
          </div>
        </DialogContent>
        ) : null}
      </Dialog>

      {loading ? (
        <div className="text-gray-500">Loading…</div>
      ) : !fund ? (
        <div className="space-y-6">
          <div className="bg-white border border-gray-200 rounded-lg p-6">
            <div className="flex items-center gap-3">
              <Wallet className="w-6 h-6 text-gray-700" />
              <div>
                <div className="font-semibold text-gray-900">No active petty cash fund</div>
                <div className="text-sm text-gray-500">Create a fund to start recording expenses.</div>
              </div>
            </div>
          </div>
          <div className="bg-white border border-gray-200 rounded-lg">
            <div className="px-5 py-4 border-b border-gray-200 flex items-center justify-between">
              <h2 className="font-semibold text-gray-900">Closed Fund History</h2>
              <span className="text-xs text-gray-500">{fundHistory.length} funds</span>
            </div>
            <div className="divide-y divide-gray-200">
              {renderFundHistory()}
              {fundHistory.length === 0 ? <div className="px-5 py-8 text-sm text-gray-500">No fund history yet.</div> : null}
            </div>
          </div>
        </div>
      ) : (
        <>
          {/* Stats (BillingDashboard style) */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
            {stats.map((stat) => {
              const Icon = stat.icon;
              const TrendIcon = stat.trend === 'up' ? TrendingUp : TrendingDown;

              return (
                <div
                  key={stat.label}
                  className={`bg-white border border-gray-200 rounded-lg p-5 ${getCardAccent(stat.label)}`}
                >
                  <div className="flex items-start justify-between mb-3">
                    <div className="w-10 h-10 bg-gray-100 rounded-lg flex items-center justify-center">
                      <Icon className="w-5 h-5 text-gray-700" />
                    </div>
                    <div className={`flex items-center text-xs ${getTrendColor(stat.trend)}`}>
                      <TrendIcon className="w-3 h-3 mr-1" />
                      —
                    </div>
                  </div>

                  <div className="text-2xl font-semibold text-gray-900 mb-1">
                    {loading ? '…' : stat.value}
                  </div>
                  <div className="text-sm text-gray-600">{stat.label}</div>

                  {/* Progress bar only on Remaining */}
                  {stat.label === 'Remaining' && (
                    <div className="mt-4">
                      <div className="flex items-center justify-between text-xs text-gray-500 mb-2">
                        <span>Remaining</span>
                        <span className="font-medium text-gray-700">{Math.round(remainingPercent)}%</span>
                      </div>
                      <div className="h-2 bg-gray-100 rounded-full overflow-hidden">
                        <div
                          className={`h-full ${isLow ? 'bg-red-500' : 'bg-green-600'} transition-all`}
                          style={{ width: `${remainingPercent}%` }}
                        />
                      </div>
                      <div className="flex items-center justify-between text-xs text-gray-500 mt-2">
                        <span>Spent: {Math.round(spentPercent)}%</span>
                        <span>
                          {formatRwf(fund.spentAmount)} / {formatRwf(fund.initialAmount)}
                        </span>
                      </div>

                      {isLow && (
                        <div className="mt-2 text-xs text-red-700 flex items-center gap-2">
                          <AlertTriangle className="w-4 h-4" />
                          Low balance (≤ {fund.lowBalancePercent}%)
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Expenses panel */}
          <div className="bg-white border border-gray-200 rounded-lg mb-6">
            <div className="px-5 py-4 border-b border-gray-200 flex items-center justify-between">
              <h2 className="font-semibold text-gray-900">Fund History</h2>
              <span className="text-xs text-gray-500">{fundHistory.length} funds</span>
            </div>
            <div className="divide-y divide-gray-200">
              {renderFundHistory()}
              {fundHistory.length === 0 ? <div className="px-5 py-8 text-sm text-gray-500">No fund history yet.</div> : null}
            </div>
          </div>

          <div className="bg-white border border-gray-200 rounded-lg">
            <div className="px-5 py-4 border-b border-gray-200 flex items-center justify-between">
              <h2 className="font-semibold text-gray-900">
                Expenses <span className="text-gray-500 font-medium">({expenses.length})</span>
              </h2>
              <Receipt className="w-5 h-5 text-gray-500" />
            </div>

            {expenses.length === 0 ? (
              <div className="px-5 py-10 text-gray-500">No expenses recorded yet.</div>
            ) : (
              <div className="divide-y divide-gray-200">
                {expenses.map((ex, idx) => (
                  <div key={ex._id} className="px-5 py-4 hover:bg-gray-50">
                    <div className="flex items-start justify-between gap-4">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 mb-1 flex-wrap">
                          <span className="text-xs text-gray-400">{idx + 1}.</span>
                          <p className="text-sm font-medium text-gray-900">{ex.title}</p>

                          {ex.chargeType === 'client' ? (
                            <span className="px-2 py-0.5 text-xs rounded bg-blue-50 text-blue-700 border border-blue-200">
                              Client-related
                            </span>
                          ) : null}

                          {ex.caseNoSnapshot ? (
                            <span className="px-2 py-0.5 text-xs rounded bg-gray-100 text-gray-700">
                              Case: {ex.caseNoSnapshot}
                            </span>
                          ) : null}
                        </div>

                        <p className="text-xs text-gray-500 mb-1">
                          {ex.date} • By {ex.createdByName}
                          {ex.receiptRef ? ` • Receipt: ${ex.receiptRef}` : ''}
                        </p>

                        {ex.partiesSnapshot ? (
                          <p className="text-xs text-gray-600">
                            Parties: <span className="font-medium">{ex.partiesSnapshot}</span>
                          </p>
                        ) : null}

                        {ex.note ? <p className="text-xs text-gray-600 mt-1">{ex.note}</p> : null}

                        {ex.refundAmount ? (
                          <p className="text-xs text-green-600 mt-1">
                            Refund: {formatRwf(ex.refundAmount)}
                            {ex.refundedBy ? ` by ${ex.refundedBy}` : ''}
                            {ex.refundDate ? ` • ${ex.refundDate}` : ''}
                          </p>
                        ) : null}

                        <div className="mt-2 text-xs space-y-1">
                          {ex.receiptUrls && ex.receiptUrls.length > 0 ? (
                            ex.receiptUrls.map((url, idx) => (
                              <div key={idx}>
                                <a
                                  href={uploadedFileUrl(url)}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="text-blue-600 underline font-medium"
                                >
                                  Receipt {idx + 1}
                                </a>
                              </div>
                            ))
                          ) : ex.receiptUrl ? (
                            <a
                              href={uploadedFileUrl(ex.receiptUrl)}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-blue-600 underline font-medium"
                            >
                              View Receipt
                            </a>
                          ) : (
                            <span className="text-gray-400">No receipts</span>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-3 shrink-0">
                        <div className="text-right">
                          <p className="text-sm font-semibold text-gray-900 mb-1">
                            {formatRwf(ex.amount)}
                          </p>
                        </div>

                        <button
                          onClick={() => handleDeleteExpense(ex._id)}
                          className="p-2 text-red-700 hover:bg-red-50 rounded"
                          title="Delete"
                          disabled={deletingExpenseId === ex._id}
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="px-5 py-3 border-t border-gray-200">
              <span className="text-sm text-gray-600">Receipts are optional.</span>
            </div>
          </div>
        </>
      )}

      {showTopUpFund && fund && (
        <div className="fixed inset-0 bg-gray-900 bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-lg max-w-md w-full p-6">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-semibold text-gray-900">Top Up Petty Cash</h3>
              <button onClick={() => setShowTopUpFund(false)} className="text-gray-500 hover:text-gray-700">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleTopUpFund} className="space-y-4">
              <div className="rounded-lg border border-gray-200 bg-gray-50 p-3 text-sm text-gray-700">
                Current remaining: <span className="font-semibold text-gray-900">{formatRwf(fund.remainingAmount)}</span>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Amount to Add (RWF) *</label>
                <input
                  inputMode="numeric"
                  value={topUpForm.amount}
                  onChange={(e) => setTopUpForm((p) => ({ ...p, amount: e.target.value }))}
                  className="w-full px-3 py-2 border border-gray-300 rounded"
                  placeholder="250000"
                  required
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Note</label>
                <textarea
                  value={topUpForm.note}
                  onChange={(e) => setTopUpForm((p) => ({ ...p, note: e.target.value }))}
                  className="w-full px-3 py-2 border border-gray-300 rounded"
                  rows={2}
                  placeholder="Reason or approval reference"
                />
              </div>
              <div className="flex gap-3 mt-6">
                <button
                  type="button"
                  onClick={() => setShowTopUpFund(false)}
                  className="flex-1 px-4 py-2 border border-gray-300 rounded text-gray-700 hover:bg-gray-50"
                >
                  Cancel
                </button>
                <button type="submit" className="flex-1 px-4 py-2 bg-gray-800 text-white rounded hover:bg-gray-700">
                  Add Money
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Create Fund Modal (kept simple, consistent) */}
      {showCreateFund && (
        <div className="fixed inset-0 bg-gray-900 bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-lg max-w-md w-full p-6">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-semibold text-gray-900">Create Petty Cash Fund</h3>
              <button onClick={() => setShowCreateFund(false)} className="text-gray-500 hover:text-gray-700">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCreateFund} className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Fund Name *</label>
                <input
                  value={fundForm.name}
                  onChange={(e) => setFundForm((p) => ({ ...p, name: e.target.value }))}
                  className="w-full px-3 py-2 border border-gray-300 rounded"
                  placeholder="Office Petty Cash - April"
                  required
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Initial Amount (RWF) *</label>
                <input
                  inputMode="numeric"
                  value={fundForm.initialAmount}
                  onChange={(e) => setFundForm((p) => ({ ...p, initialAmount: e.target.value }))}
                  className="w-full px-3 py-2 border border-gray-300 rounded"
                  placeholder="500000"
                  required
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Description</label>
                <textarea
                  value={fundForm.description}
                  onChange={(e) => setFundForm((p) => ({ ...p, description: e.target.value }))}
                  className="w-full px-3 py-2 border border-gray-300 rounded"
                  rows={2}
                />
              </div>

              <div className="flex gap-3 mt-6">
                <button
                  type="button"
                  onClick={() => setShowCreateFund(false)}
                  className="flex-1 px-4 py-2 border border-gray-300 rounded text-gray-700 hover:bg-gray-50"
                >
                  Cancel
                </button>
                <button type="submit" className="flex-1 px-4 py-2 bg-gray-800 text-white rounded hover:bg-gray-700">
                  Create
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Add Expense Modal (Task modal reference) */}
      {showAddExpense && fund && (
        <div className="fixed inset-0 bg-gray-900 bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-lg max-w-lg w-full flex flex-col" style={{ maxHeight: '90vh' }}>
            {/* Header */}
            <div className="p-6 border-b flex items-center justify-between">
              <h3 className="text-lg font-semibold text-gray-900">Add Expense</h3>
              <button
                type="button"
                onClick={() => setShowAddExpense(false)}
                className="text-gray-500 hover:text-gray-700"
                title="Close"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleAddExpense} className="flex-1 overflow-y-auto space-y-4 p-6">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Date *</label>
                <input
                  type="date"
                  value={expenseForm.date}
                  onChange={(e) => setExpenseForm((p) => ({ ...p, date: e.target.value }))}
                  required
                  className="w-full px-3 py-2 border border-gray-300 rounded"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Item / Expense Description *</label>
                <select
                  value={expenseForm.expenseType}
                  onChange={(e) => {
                    const nextValue = e.target.value;
                    setExpenseForm((p) => ({
                      ...p,
                      expenseType: nextValue,
                      title: nextValue === 'others' ? '' : nextValue,
                      itemDescription: nextValue === 'others' ? '' : nextValue,
                    }));
                  }}
                  required
                  className="w-full px-3 py-2 border border-gray-300 rounded bg-white dark:bg-slate-900 dark:border-slate-700 dark:text-slate-100"
                >
                  <option value="" disabled>
                    Select an expense type
                  </option>
                  {EXPENSE_DESCRIPTION_OPTIONS.map((option) => (
                    <option key={option} value={option}>
                      {option}
                    </option>
                  ))}
                  <option value="others">Others</option>
                </select>
                {expenseForm.expenseType === 'others' ? (
                  <input
                    type="text"
                    value={expenseForm.title}
                    onChange={(e) =>
                      setExpenseForm((p) => ({
                        ...p,
                        title: e.target.value,
                        itemDescription: e.target.value,
                      }))
                    }
                    required
                    className="mt-3 w-full rounded border border-gray-300 px-3 py-2 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                    placeholder="Type the expense name"
                  />
                ) : null}
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Received By</label>
                <select
                  value={expenseForm.receivedByUserId}
                  onChange={(e) => setExpenseForm((p) => ({ ...p, receivedByUserId: e.target.value }))}
                  className="w-full px-3 py-2 border border-gray-300 rounded bg-white"
                >
                  <option value="">Select user</option>
                  {users.map((user) => (
                    <option key={user._id} value={user._id}>
                      {user.name} ({user.role})
                    </option>
                  ))}
                </select>
                <p className="mt-1 text-xs text-gray-500">Choose the staff member who received or processed the cash.</p>
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Link to Specific Case File / Matter (Optional)</label>
                <input
                  list="petty-cash-case-options"
                  value={expenseForm.caseId}
                  onChange={(e) => setExpenseForm((p) => ({ ...p, caseId: e.target.value }))}
                  className="w-full px-3 py-2 border border-gray-300 rounded"
                  placeholder="Search case or matter"
                />
                <datalist id="petty-cash-case-options">
                  {cases.map((c) => (
                    <option key={String(c._id)} value={String(c._id)}>
                      {c.caseNo} — {c.parties}
                    </option>
                  ))}
                </datalist>
                <p className="mt-1 text-xs text-gray-500">Use the case or matter reference when this expense should become a disbursement entry.</p>
              </div>

              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4 dark:border-slate-700 dark:bg-slate-800/50">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <label className="block text-sm font-medium text-slate-700 dark:text-slate-300">Billable to Client (Disbursement)</label>
                    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">When enabled, this expense is flagged for client reimbursement and invoice routing.</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setExpenseForm((p) => ({ ...p, isBillableToMatter: !p.isBillableToMatter, chargeType: !p.isBillableToMatter ? 'client' : 'internal' }))}
                    className={`relative inline-flex h-6 w-11 items-center rounded-full transition ${expenseForm.isBillableToMatter ? 'bg-emerald-600' : 'bg-slate-300 dark:bg-slate-700'}`}
                  >
                    <span className={`inline-block h-5 w-5 transform rounded-full bg-white transition ${expenseForm.isBillableToMatter ? 'translate-x-5' : 'translate-x-1'}`} />
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Amount (RWF) *</label>
                  <input
                    inputMode="numeric"
                    value={expenseForm.amount}
                    onChange={(e) => setExpenseForm((p) => ({ ...p, amount: e.target.value }))}
                    required
                    className="w-full px-3 py-2 border border-gray-300 rounded"
                    placeholder="45000"
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Expense Type</label>
                  <select
                    value={expenseForm.chargeType}
                    onChange={(e) =>
                      setExpenseForm((p) => ({
                        ...p,
                        chargeType: (e.target.value === 'client' ? 'client' : 'internal') as 'internal' | 'client',
                        caseId: e.target.value === 'client' ? p.caseId : '',
                      }))
                    }
                    className="w-full px-3 py-2 border border-gray-300 rounded bg-white"
                  >
                    <option value="internal">Internal (Firm)</option>
                    <option value="client">Client-related (Case)</option>
                  </select>
                </div>
              </div>

              {expenseForm.chargeType === 'client' && (
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Related Case *</label>
                  <select
                    value={expenseForm.caseId}
                    onChange={(e) => setExpenseForm((p) => ({ ...p, caseId: e.target.value }))}
                    required
                    className="w-full px-3 py-2 border border-gray-300 rounded bg-white"
                  >
                    <option value="" disabled>
                      Select a case…
                    </option>
                    {cases.map((c) => (
                      <option key={String(c._id)} value={String(c._id)}>
                        {c.caseNo} — {c.parties}
                      </option>
                    ))}
                  </select>
                  <p className="text-xs text-gray-500 mt-1">This helps reporting and client reimbursements.</p>
                </div>
              )}

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Note (Description)</label>
                <textarea
                  value={expenseForm.note}
                  onChange={(e) => setExpenseForm((p) => ({ ...p, note: e.target.value }))}
                  rows={2}
                  className="w-full px-3 py-2 border border-gray-300 rounded"
                  placeholder="Additional details about the expense"
                />
              </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Upload Scan of Receipt / Cash Invoice *</label>
                <div className="space-y-2">
                  {expenseForm.receiptFiles.length > 0 && (
                    <div className="space-y-2 mb-3">
                      {expenseForm.receiptFiles.map((file, idx) => (
                        <div
                          key={idx}
                          className="flex items-center justify-between p-2 bg-gray-50 border border-gray-200 rounded"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <Receipt className="w-4 h-4 text-gray-600 shrink-0" />
                            <span className="text-sm text-gray-700 truncate">{file.name}</span>
                            <span className="text-xs text-gray-500 shrink-0">
                              ({(file.size / 1024).toFixed(1)} KB)
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              setExpenseForm((p) => ({
                                ...p,
                                receiptFiles: p.receiptFiles.filter((_, i) => i !== idx),
                              }))
                            }
                            className="text-red-600 hover:text-red-700 ml-2 shrink-0"
                            title="Remove file"
                          >
                            <X className="w-4 h-4" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                  <label
                    className="flex cursor-pointer flex-col items-center justify-center rounded-2xl border border-dashed border-slate-300 bg-slate-50 px-4 py-6 text-center transition hover:border-slate-400 dark:border-slate-700 dark:bg-slate-800/50"
                    onDragOver={(event) => event.preventDefault()}
                    onDrop={(event) => {
                      event.preventDefault();
                      const droppedFiles = Array.from(event.dataTransfer?.files || []);
                      if (droppedFiles.length > 0) {
                        setExpenseForm((p) => ({ ...p, receiptFiles: [...p.receiptFiles, ...droppedFiles] }));
                      }
                    }}
                  >
                    <Receipt className="mb-2 h-6 w-6 text-slate-500" />
                    <span className="text-sm font-medium text-slate-700 dark:text-slate-200">Drop files here or click to browse</span>
                    <span className="mt-1 text-xs text-slate-500 dark:text-slate-400">PDF, JPG, PNG, WEBP, DOC, DOCX</span>
                    <input
                      type="file"
                      multiple
                      onChange={(e) => {
                        const newFiles = Array.from(e.target.files || []);
                        setExpenseForm((p) => ({
                          ...p,
                          receiptFiles: [...p.receiptFiles, ...newFiles],
                        }));
                        if (e.target) e.target.value = '';
                      }}
                      className="hidden"
                      accept=".pdf,.jpg,.jpeg,.png,.webp,.heic,.jfif,.doc,.docx"
                    />
                  </label>
                  <p className="text-xs text-gray-500 mt-1">
                    Supported: PDF, JPG/PNG/WEBP/HEIC, DOC/DOCX.
                  </p>
                  {expenseForm.receiptFiles.length > 0 && (
                    <p className="text-xs text-gray-500">
                      {expenseForm.receiptFiles.length} file{expenseForm.receiptFiles.length > 1 ? 's' : ''} selected
                    </p>
                  )}
                </div>
              </div>

              {/* Footer */}
              <div className="flex gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setShowAddExpense(false)}
                  className="flex-1 px-4 py-2 border border-gray-300 rounded text-gray-700 hover:bg-gray-50"
                >
                  Cancel
                </button>

                <button type="submit" className="flex-1 px-4 py-2 bg-gray-800 text-white rounded hover:bg-gray-700">
                  Add Expense
                </button>
              </div>

              <p className="text-xs text-gray-500">
                Note: Expenses exceeding the remaining balance will be blocked automatically.
              </p>
            </form>
          </div>
        </div>
      )}

      {/* Add Refund Modal */}
      {showAddRefund && fund && (
        <div className="fixed inset-0 bg-gray-900 bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-lg max-w-lg w-full flex flex-col" style={{ maxHeight: '90vh' }}>
            {/* Header */}
            <div className="p-6 border-b flex items-center justify-between">
              <h3 className="text-lg font-semibold text-gray-900">Add Refund</h3>
              <button
                type="button"
                onClick={() => setShowAddRefund(false)}
                className="text-gray-500 hover:text-gray-700"
                title="Close"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleAddRefund} className="flex-1 overflow-y-auto space-y-4 p-6">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Expense to Refund *</label>
                <select
                  value={refundForm.expenseId}
                  onChange={(e) => setRefundForm((p) => ({ ...p, expenseId: e.target.value }))}
                  required
                  className="w-full px-3 py-2 border border-gray-300 rounded bg-white"
                >
                  <option value="" disabled>
                    Select an expense…
                  </option>
                  {refundableExpenses.map(({ ex, remainingRefundable }) => (
                    <option key={ex._id} value={ex._id}>
                      {ex.title} • {ex.date} • Remaining: {formatRwf(remainingRefundable)}
                    </option>
                  ))}
                </select>
                {refundableExpenses.length === 0 ? (
                  <p className="text-xs text-gray-500 mt-1">No expenses currently have refundable balance.</p>
                ) : null}
              </div>

              {refundForm.expenseId ? (
                <div className="rounded border border-gray-200 bg-gray-50 p-3 text-xs text-gray-700">
                  {(() => {
                    const ex = expenses.find((e) => e._id === refundForm.expenseId);
                    if (!ex) return null;
                    const alreadyRefunded = ex.refundAmount || 0;
                    const remainingRefundable = Math.max(0, ex.amount - alreadyRefunded);
                    return (
                      <div className="space-y-1">
                        <div>
                          Selected: <span className="font-medium">{ex.title}</span>
                        </div>
                        <div>
                          Expense Amount: <span className="font-medium">{formatRwf(ex.amount)}</span>
                        </div>
                        <div>
                          Already Refunded: <span className="font-medium">{formatRwf(alreadyRefunded)}</span>
                        </div>
                        <div>
                          Remaining Refundable:{' '}
                          <span className="font-medium">{formatRwf(remainingRefundable)}</span>
                        </div>
                      </div>
                    );
                  })()}
                </div>
              ) : null}

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Refund Date *</label>
                <input
                  type="date"
                  value={refundForm.date}
                  onChange={(e) => setRefundForm((p) => ({ ...p, date: e.target.value }))}
                  required
                  className="w-full px-3 py-2 border border-gray-300 rounded"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Refund Amount (RWF) *</label>
                <input
                  inputMode="numeric"
                  value={refundForm.refundAmount}
                  onChange={(e) => setRefundForm((p) => ({ ...p, refundAmount: e.target.value }))}
                  required
                  className="w-full px-3 py-2 border border-gray-300 rounded"
                  placeholder="Amount refunded"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Refunded By *</label>
                <input
                  value={refundForm.refundedBy}
                  onChange={(e) => setRefundForm((p) => ({ ...p, refundedBy: e.target.value }))}
                  required
                  className="w-full px-3 py-2 border border-gray-300 rounded"
                  placeholder="Person who processed the refund"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Note (Description)</label>
                <textarea
                  value={refundForm.note}
                  onChange={(e) => setRefundForm((p) => ({ ...p, note: e.target.value }))}
                  rows={2}
                  className="w-full px-3 py-2 border border-gray-300 rounded"
                  placeholder="Additional details about the refund"
                />
              </div>

              {/* Footer */}
              <div className="flex gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setShowAddRefund(false)}
                  className="flex-1 px-4 py-2 border border-gray-300 rounded text-gray-700 hover:bg-gray-50"
                >
                  Cancel
                </button>

                <button
                  type="submit"
                  disabled={refundSubmitting}
                  className="flex-1 px-4 py-2 bg-gray-800 text-white rounded hover:bg-gray-700 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {refundSubmitting ? 'Saving…' : 'Add Refund'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
