import { Suspense, lazy, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  BarChart3,
  Boxes,
  Check,
  ChevronLeft,
  ChevronRight,
  Database,
  Download,
  Lock,
  LockKeyhole,
  Plus,
  ReceiptText,
  RefreshCw,
  ShieldCheck,
  UsersRound,
} from "lucide-react";
import { Link } from "react-router-dom";
import { apiRequest } from "../api.js";
import InvoiceStatementModal from "../components/InvoiceStatementModal.jsx";
import { canManageBilling } from "../components/ReadOnlyRoleNotice.jsx";
import { useAuth } from "../context/AuthContext.jsx";
import { useVault } from "../context/VaultContext.jsx";
import { downloadCsvFile, formatMoney } from "../format.js";

const BillingHistoryChart = lazy(() => import("../components/BillingHistoryChart.jsx"));
const ResourceBreakdownChart = lazy(() => import("../components/ResourceBreakdownChart.jsx"));
const UsageSourceChart = lazy(() => import("../components/UsageSourceChart.jsx"));

const SOURCE_COLORS = {
  "cloudify-api-gateway": "#1c8c64",
  "cloudify-storage": "#d7aa5a",
  manual: "#31443c",
};

function MetricCard({ label, value, subtext, icon: Icon, badge, tint = "jade" }) {
  const tintStyles = {
    jade: "bg-jade-50 text-jade-700 border-jade-200",
    champagne: "bg-champagne-50 text-champagne-700 border-champagne-200",
    forest: "bg-forest-800 text-ivory-100 border-forest-700",
    ivory: "bg-ivory-200 text-ink-700 border-ivory-300",
  };

  return (
    <article className="relative overflow-hidden rounded-2xl border border-ivory-300 bg-white p-5 sm:p-6 shadow-card hover:shadow-elevated transition duration-200">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-ink-500 font-display">
            {label}
          </p>
          <p className="mt-2 text-2xl sm:text-3xl font-display font-extrabold tracking-tight text-ink-950">
            {value}
          </p>
        </div>
        <span
          className={`grid h-11 w-11 shrink-0 place-items-center rounded-2xl border ${
            tintStyles[tint] || tintStyles.jade
          }`}
        >
          <Icon size={20} strokeWidth={2} />
        </span>
      </div>
      <div className="mt-4 flex items-center justify-between border-t border-ivory-200 pt-3 text-xs text-ink-500">
        <span className="truncate">{subtext}</span>
        {badge && (
          <span className="rounded-full bg-ivory-200 px-2 py-0.5 text-[10px] font-bold text-ink-600 shrink-0">
            {badge}
          </span>
        )}
      </div>
    </article>
  );
}

function StatusBadge({ status }) {
  if (status === "paid") {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-jade-300 bg-jade-50 px-2.5 py-0.5 text-xs font-semibold text-jade-800">
        <span className="h-1.5 w-1.5 rounded-full bg-jade-600" />
        Paid
      </span>
    );
  }
  if (status === "sent") {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-champagne-300 bg-champagne-50 px-2.5 py-0.5 text-xs font-semibold text-champagne-800">
        <span className="h-1.5 w-1.5 rounded-full bg-champagne-600" />
        Sent
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-ivory-400 bg-ivory-200 px-2.5 py-0.5 text-xs font-semibold text-ink-700">
      <span className="h-1.5 w-1.5 rounded-full bg-ink-400" />
      Draft
    </span>
  );
}

function currentUtcPeriod() {
  const now = new Date();
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
}

function shiftPeriod(periodStr, deltaMonths) {
  const [year, month] = periodStr.split("-").map(Number);
  const shifted = new Date(Date.UTC(year, month - 1 + deltaMonths, 1));
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, "0")}`;
}

export default function Overview() {
  const { user, tenant, workspaceSocket, realtimeStatus, updateWorkspaceTier } = useAuth();
  const { isUnlocked, decrypt } = useVault();
  const defaultPeriod = useMemo(() => currentUtcPeriod(), []);
  const [dashboardPeriod, setDashboardPeriod] = useState(defaultPeriod);
  const [summary, setSummary] = useState({ customers: [], plans: [], invoices: [] });
  const [decryptedInvoiceNames, setDecryptedInvoiceNames] = useState({});
  const [analytics, setAnalytics] = useState({
    history: [],
    overdue: { count: 0, totalPaise: 0 },
    receivablesAging: null,
    currentMonthUsage: { units: 0, billedPaise: 0 },
    resourceBreakdown: [],
    sourceBreakdown: [],
    tierLimits: null,
    tenantIsolation: null,
  });
  const [statementInvoice, setStatementInvoice] = useState(null);
  const [health, setHealth] = useState(null);
  const [tierBusy, setTierBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    Promise.all([
      apiRequest("/api/customers", { signal: controller.signal }),
      apiRequest("/api/plans", { signal: controller.signal }),
      apiRequest("/api/invoices", { signal: controller.signal }),
      apiRequest(`/api/analytics/summary?period=${dashboardPeriod}`, { signal: controller.signal }),
      apiRequest("/api/health", { signal: controller.signal }).catch(() => null),
    ])
      .then(([customers, plans, invoices, analyticsSummary, healthData]) => {
        setSummary({
          customers: customers.customers || [],
          plans: plans.plans || [],
          invoices: invoices.invoices || [],
        });
        setAnalytics(analyticsSummary);
        if (healthData) setHealth(healthData);
        setError("");
      })
      .catch((requestError) => {
        if (requestError.name !== "AbortError") setError(requestError.message);
      })
      .finally(() => setLoading(false));
    return () => controller.abort();
  }, [refreshKey, dashboardPeriod]);

  async function handleTierChange(nextTier) {
    if (!nextTier || nextTier === tenant?.planTier) return;
    setTierBusy(true);
    setError("");
    try {
      await updateWorkspaceTier(nextTier);
      setRefreshKey((key) => key + 1);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setTierBusy(false);
    }
  }

  useEffect(() => {
    if (!workspaceSocket) return undefined;
    const refreshSummary = () => setRefreshKey((key) => key + 1);
    workspaceSocket.on("workspace:changed", refreshSummary);
    return () => workspaceSocket.off("workspace:changed", refreshSummary);
  }, [workspaceSocket]);

  useEffect(() => {
    let active = true;
    if (!isUnlocked) {
      setDecryptedInvoiceNames({});
      return undefined;
    }

    const encrypted = summary.invoices.filter((inv) => inv.encryptedEnvelope?.ciphertextBase64);
    if (!encrypted.length) return undefined;

    Promise.all(
      encrypted.map(async (inv) => {
        try {
          const plain = await decrypt(inv.encryptedEnvelope.ciphertextBase64, inv.encryptedEnvelope.ivBase64);
          return [inv._id, plain?.customerName || ""];
        } catch {
          return [inv._id, ""];
        }
      })
    ).then((entries) => {
      if (active) setDecryptedInvoiceNames(Object.fromEntries(entries));
    });

    return () => { active = false; };
  }, [summary.invoices, isUnlocked, decrypt]);

  const totals = useMemo(() => {
    const paid = summary.invoices.filter((invoice) => invoice.status === "paid");
    const open = summary.invoices.filter((invoice) => invoice.status !== "paid");
    const paidAmount = paid.reduce((sum, invoice) => sum + (invoice.totalPaise || 0), 0);
    const openAmount = open.reduce((sum, invoice) => sum + (invoice.totalPaise || 0), 0);
    const totalVolume = paidAmount + openAmount;
    const collectionRate = totalVolume > 0 ? Math.round((paidAmount / totalVolume) * 100) : 0;

    return {
      paidCount: paid.length,
      paidAmount,
      openCount: open.length,
      openAmount,
      totalVolume,
      collectionRate,
    };
  }, [summary.invoices]);

  const checklist = [
    {
      done: summary.customers.length > 0,
      label: "Add your first workspace customer",
      hint: "Manage organization contacts",
      to: "/customers",
    },
    {
      done: summary.plans.length > 0,
      label: "Configure rate plan & unit metering",
      hint: "Define price per unit/request",
      to: "/plans",
    },
    {
      done: summary.invoices.length > 0,
      label: "Log usage & generate a billing invoice",
      hint: "Compile usage records to draft invoice",
      to: "/invoices",
    },
  ];
  const completedCount = checklist.filter((item) => item.done).length;

  const recentInvoices = useMemo(() => {
    return [...summary.invoices]
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
      .slice(0, 5)
      .map((invoice) => {
        const hasEnvelope = Boolean(invoice.encryptedEnvelope?.ciphertextBase64);
        const decryptedName = decryptedInvoiceNames[invoice._id];
        return {
          ...invoice,
          hasEnvelope,
          isDecrypted: Boolean(decryptedName),
          displayCustomerName: hasEnvelope
            ? (decryptedName || "Encrypted Customer (Unlock Vault)")
            : invoice.customerNameSnapshot,
        };
      });
  }, [summary.invoices, decryptedInvoiceNames]);

  function exportHistoryCsv() {
    const historyRows = analytics.history || [];
    if (!historyRows.length) return;
    downloadCsvFile({
      filename: `ledgerguard-analytics-${dashboardPeriod}.csv`,
      headings: [
        "Period",
        "Invoices",
        "Total Billed (INR)",
        "Collected (INR)",
        "Outstanding (INR)",
        "Metered Units",
        "Usage Value (INR)",
      ],
      rows: historyRows.map((row) => [
        row.period,
        row.invoiceCount || 0,
        ((row.totalPaise || 0) / 100).toFixed(2),
        ((row.paidPaise || 0) / 100).toFixed(2),
        ((row.outstandingPaise || 0) / 100).toFixed(2),
        row.usageUnits || 0,
        ((row.usageBilledPaise || 0) / 100).toFixed(2),
      ]),
    });
  }

  const billingChartData = useMemo(() => ({
    labels: (analytics.history || []).map((row) =>
      new Date(`${row.period}-01T00:00:00Z`).toLocaleDateString("en", { month: "short", year: "2-digit", timeZone: "UTC" })
    ),
    datasets: [
      {
        label: "Collected",
        data: (analytics.history || []).map((row) => row.paidPaise || 0),
        backgroundColor: "#1c8c64",
        borderRadius: 5,
        maxBarThickness: 38,
        stack: "billing",
      },
      {
        label: "Outstanding",
        data: (analytics.history || []).map((row) => row.outstandingPaise || 0),
        backgroundColor: "#d7aa5a",
        borderRadius: 5,
        maxBarThickness: 38,
        stack: "billing",
      },
    ],
  }), [analytics.history]);

  const resourceChartData = useMemo(() => {
    const rows = analytics.resourceBreakdown || [];
    return {
      labels: rows.map((row) => row.planName),
      datasets: [
        {
          label: "Current Cycle Cost",
          data: rows.map((row) => row.billedPaise || 0),
          backgroundColor: "#1c8c64",
          borderRadius: 6,
          maxBarThickness: 24,
        },
      ],
    };
  }, [analytics.resourceBreakdown]);

  const sourceBreakdown = analytics.sourceBreakdown || [];
  const sourceValueMode = useMemo(() => {
    const totalBilled = sourceBreakdown.reduce((sum, row) => sum + (row.billedPaise || 0), 0);
    return totalBilled > 0 ? "money" : "units";
  }, [sourceBreakdown]);

  const sourceChartData = useMemo(() => {
    return {
      labels: sourceBreakdown.map((row) => row.label),
      datasets: [
        {
          label: "Metering Source",
          data: sourceBreakdown.map((row) =>
            sourceValueMode === "units" ? (row.units || 0) : (row.billedPaise || 0)
          ),
          backgroundColor: sourceBreakdown.map((row) => SOURCE_COLORS[row.source] || "#64756d"),
          borderColor: "#ffffff",
          borderWidth: 2,
          hoverOffset: 4,
        },
      ],
    };
  }, [sourceBreakdown, sourceValueMode]);

  function exportSourceBreakdownCsv() {
    if (!sourceBreakdown.length) return;
    downloadCsvFile({
      filename: `ledgerguard-metering-sources-${dashboardPeriod}.csv`,
      headings: ["Source", "Label", "Events", "Metered Units", "Billed Value (INR)", "Share (%)"],
      rows: sourceBreakdown.map((row) => [
        row.source,
        row.label,
        row.eventCount || 0,
        row.units || 0,
        ((row.billedPaise || 0) / 100).toFixed(2),
        row.sharePct || 0,
      ]),
    });
  }

  const agingBuckets = useMemo(() => {
    const aging = analytics.receivablesAging;
    if (!aging) return [];
    return [
      { key: "draft", label: "Draft (Unsent)", tone: "border-ivory-300 bg-ivory-50 text-ink-800", ...aging.draft },
      { key: "current", label: "Current Sent", tone: "border-jade-200 bg-jade-50 text-jade-900", ...aging.current },
      { key: "overdue1to15", label: "1–15d Overdue", tone: "border-champagne-300 bg-champagne-50 text-champagne-900", ...aging.overdue1to15 },
      { key: "overdue16to30", label: "16–30d Overdue", tone: "border-rose-200 bg-rose-50 text-rose-800", ...aging.overdue16to30 },
      { key: "overdue31Plus", label: "31+d Overdue", tone: "border-rose-300 bg-rose-100/70 text-rose-900", ...aging.overdue31Plus },
    ];
  }, [analytics.receivablesAging]);

  function exportReceivablesAgingCsv() {
    if (!agingBuckets.length) return;
    downloadCsvFile({
      filename: `ledgerguard-receivables-aging-${new Date().toISOString().slice(0, 10)}.csv`,
      headings: ["Aging Bucket", "Invoice Count", "Total Amount (INR)"],
      rows: agingBuckets.map((bucket) => [
        bucket.label,
        bucket.count || 0,
        ((bucket.totalPaise || 0) / 100).toFixed(2),
      ]),
    });
  }

  return (
    <div className="space-y-7 sm:space-y-8">
      {/* Executive Hero Banner */}
      <section className="relative overflow-hidden rounded-3xl bg-forest-900 border border-forest-800 p-6 sm:p-8 text-ivory-50 shadow-elevated">
        <div className="pointer-events-none absolute -right-16 -top-20 h-72 w-72 rounded-full bg-jade-600/10 blur-3xl" />
        <div className="pointer-events-none absolute left-1/3 -bottom-24 h-64 w-64 rounded-full bg-champagne-500/10 blur-3xl" />

        <div className="relative flex flex-col justify-between gap-6 md:flex-row md:items-end">
          <div className="max-w-2xl">
            <div className="inline-flex items-center gap-2 rounded-full border border-forest-750 bg-forest-850 px-3 py-1 text-xs font-semibold text-champagne-300">
              <span className="h-1.5 w-1.5 rounded-full bg-jade-400" />
              <span>{tenant?.name || "Active Workspace"}</span>
              <span className="text-forest-600">·</span>
              <span className="uppercase text-[10px] tracking-wider font-bold">
                {tenant?.planTier || "STARTER"} TIER
              </span>
            </div>
            <h1 className="mt-4 font-display text-2xl sm:text-3xl font-extrabold tracking-tight text-white">
              Billing Ledger Overview
            </h1>
            <p className="mt-2 text-sm leading-relaxed text-ink-300">
              Real-time scoped metrics for customer contracts, unit rates, metered usage, and invoice reconciliations.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {canManageBilling(user) ? (
              <>
                <Link
                  to="/customers"
                  className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-jade-600 hover:bg-jade-500 px-4 py-2 text-xs font-bold text-white transition shadow-sm"
                >
                  <Plus size={15} /> Add customer
                </Link>
                <Link
                  to="/invoices"
                  className="inline-flex min-h-[42px] items-center gap-2 rounded-xl border border-forest-700 bg-forest-800 hover:bg-forest-750 px-4 py-2 text-xs font-bold text-ivory-100 transition shadow-sm"
                >
                  <ReceiptText size={15} /> New invoice
                </Link>
              </>
            ) : (
              <span className="inline-flex min-h-[42px] items-center gap-2 rounded-xl border border-forest-750 bg-forest-850 px-3.5 py-2 text-xs font-semibold text-champagne-300">
                <ShieldCheck size={14} /> Read-Only Auditor
              </span>
            )}
            <button
              type="button"
              onClick={() => setRefreshKey((key) => key + 1)}
              className="inline-flex min-h-[42px] items-center gap-2 rounded-xl border border-forest-750 bg-forest-850 hover:bg-forest-800 px-3.5 py-2 text-xs font-semibold text-ink-300 hover:text-ivory-100 transition"
              aria-label="Refresh workspace metrics"
              title="Refresh ledger metrics"
            >
              <RefreshCw size={14} className={loading ? "animate-spin text-jade-400" : ""} />
            </button>
            <span
              className="inline-flex min-h-[42px] items-center gap-2 rounded-xl border border-forest-750 bg-forest-850 px-3 text-[11px] font-semibold text-ink-300"
              title="Live workspace update connection"
            >
              <span className={`h-2 w-2 rounded-full ${realtimeStatus === "connected" ? "bg-jade-400" : realtimeStatus === "connecting" ? "bg-champagne-400 animate-pulse" : "bg-ink-500"}`} />
              <span className="hidden sm:inline">{realtimeStatus === "connected" ? "Live" : realtimeStatus === "connecting" ? "Reconnecting" : "Offline"}</span>
            </span>
          </div>
        </div>
      </section>

      {/* Error alert if any API call fails */}
      {error && (
        <div className="flex items-center justify-between gap-3 rounded-2xl border border-rose-300 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          <p>{error}</p>
          <button
            className="text-xs font-bold underline underline-offset-2 hover:text-rose-950"
            type="button"
            onClick={() => setRefreshKey((key) => key + 1)}
          >
            Retry
          </button>
        </div>
      )}

      {/* Primary KPI Grid — Strictly real values */}
      <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4" aria-label="Real-time workspace statistics">
        <MetricCard
          label="Customers"
          value={loading ? "…" : summary.customers.length}
          subtext="Scoped to this workspace"
          icon={UsersRound}
          tint="ivory"
          badge={`${summary.customers.length} active`}
        />
        <MetricCard
          label="Billing Plans"
          value={loading ? "…" : summary.plans.length}
          subtext="Active metering rate tiers"
          icon={Boxes}
          tint="jade"
          badge={`${summary.plans.length} rates`}
        />
        <MetricCard
          label="Outstanding Balance"
          value={loading ? "…" : formatMoney(totals.openAmount)}
          subtext={loading ? "Computing…" : `${totals.openCount} unpaid invoice${totals.openCount === 1 ? "" : "s"}`}
          icon={ArrowUpRight}
          tint="champagne"
          badge={
            analytics.overdue?.count > 0
              ? `${analytics.overdue.count} overdue`
              : totals.openCount > 0
              ? "Pending"
              : "All cleared"
          }
        />
        <MetricCard
          label="Collected Total"
          value={loading ? "…" : formatMoney(totals.paidAmount)}
          subtext={loading ? "Computing…" : `${totals.paidCount} settled invoice${totals.paidCount === 1 ? "" : "s"}`}
          icon={ArrowDownRight}
          tint="forest"
          badge={`${totals.collectionRate}% collected`}
        />
      </section>

      <section className="grid items-stretch gap-6 xl:grid-cols-[minmax(0,1.45fr)_minmax(280px,0.55fr)]" aria-label="Six-month billing and usage history">
        <article className="rounded-2xl border border-ivory-300 bg-white p-5 sm:p-6 shadow-card">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-ivory-200 pb-4">
            <div>
              <p className="text-[10px] font-extrabold uppercase tracking-widest text-ink-500 font-display">Historical scope</p>
              <h2 className="mt-1 font-display text-lg font-bold text-ink-950">Six-month billing activity</h2>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex items-center gap-1 rounded-xl border border-ivory-300 bg-ivory-50 p-1">
                <button
                  type="button"
                  onClick={() => setDashboardPeriod((prev) => shiftPeriod(prev, -1))}
                  aria-label="Previous billing month"
                  className="rounded-lg p-1 text-ink-600 transition hover:bg-white hover:text-ink-950"
                >
                  <ChevronLeft size={14} />
                </button>
                <input
                  type="month"
                  aria-label="Analytics billing month"
                  value={dashboardPeriod}
                  onChange={(event) => {
                    if (/^\d{4}-(0[1-9]|1[0-2])$/.test(event.target.value)) {
                      setDashboardPeriod(event.target.value);
                    }
                  }}
                  className="bg-transparent px-1.5 text-xs font-mono font-semibold text-ink-900 outline-none"
                />
                <button
                  type="button"
                  onClick={() => setDashboardPeriod((prev) => shiftPeriod(prev, 1))}
                  aria-label="Next billing month"
                  className="rounded-lg p-1 text-ink-600 transition hover:bg-white hover:text-ink-950"
                >
                  <ChevronRight size={14} />
                </button>
                {dashboardPeriod !== defaultPeriod && (
                  <button
                    type="button"
                    onClick={() => setDashboardPeriod(defaultPeriod)}
                    className="rounded-lg bg-white px-2 py-0.5 text-[10px] font-bold text-jade-700 shadow-sm hover:bg-jade-50"
                  >
                    Current
                  </button>
                )}
              </div>
              <button
                type="button"
                onClick={exportHistoryCsv}
                disabled={!analytics.history?.length}
                className="inline-flex items-center gap-1 rounded-xl border border-ivory-300 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-ink-700 transition hover:bg-ivory-100 disabled:opacity-50"
              >
                <Download size={12} /> CSV
              </button>
              <span className="inline-flex items-center gap-2 rounded-full border border-ivory-300 bg-ivory-100 px-3 py-1 text-[11px] font-semibold text-ink-600">
                <span className="h-2 w-2 rounded-full bg-jade-600" /> Collected
                <span className="ml-1 h-2 w-2 rounded-full bg-champagne-500" /> Outstanding
              </span>
            </div>
          </div>

          {loading ? (
            <div className="grid h-48 place-items-center text-sm text-ink-500">Loading billing history…</div>
          ) : analytics.history?.length ? (
            <div className="h-48 pt-5" aria-label="Chart of collected and outstanding invoices over six months">
              <Suspense fallback={<div className="grid h-full place-items-center text-xs text-ink-500">Loading chart…</div>}>
                <BillingHistoryChart data={billingChartData} />
              </Suspense>
            </div>
          ) : (
            <div className="grid h-48 place-items-center text-sm text-ink-500">No billing history for this workspace yet.</div>
          )}
          <p className="mt-3 text-[11px] text-ink-500">Each month stacks collected and outstanding invoice value. Hover over a bar to see the amounts.</p>
        </article>

        <article className="flex flex-col justify-between rounded-2xl border border-forest-800 bg-forest-900 p-5 sm:p-6 text-ivory-50 shadow-card">
          <div>
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-[10px] font-extrabold uppercase tracking-widest text-ink-300 font-display">Usage this month</p>
                <h2 className="mt-1 font-display text-lg font-bold text-white">Metered activity</h2>
              </div>
              <span className="grid h-10 w-10 place-items-center rounded-xl border border-forest-700 bg-forest-850 text-jade-300">
                <BarChart3 size={18} />
              </span>
            </div>
            <p className="mt-7 font-display text-3xl font-extrabold tracking-tight text-white">
              {(analytics.currentMonthUsage?.units || 0).toLocaleString()}
            </p>
            <p className="mt-1 text-xs text-ink-300">units recorded in {analytics.period || "the current cycle"}</p>
          </div>
          <div className="mt-6 space-y-3 border-t border-forest-750 pt-4">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="text-ink-300">Usage value</span>
              <span className="font-mono font-bold text-ivory-100">{formatMoney(analytics.currentMonthUsage?.billedPaise || 0)}</span>
            </div>
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="text-ink-300">Settlements recorded</span>
              <span className="font-mono font-bold text-ivory-100">{(analytics.paymentCount || 0).toLocaleString()}</span>
            </div>
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="text-ink-300">Active rate plans</span>
              <span className="font-mono font-bold text-ivory-100">{analytics.activePlanCount ?? summary.plans.length}</span>
            </div>
          </div>
        </article>
      </section>

      {/* Active Resource Expenditures & Tier Limits */}
      <section className="grid items-stretch gap-6 xl:grid-cols-[minmax(0,1.25fr)_minmax(280px,0.75fr)]" aria-label="Active resource expenditures and limits">
        <article className="rounded-2xl border border-ivory-300 bg-white p-5 sm:p-6 shadow-card">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-ivory-200 pb-4">
            <div>
              <p className="text-[10px] font-extrabold uppercase tracking-widest text-ink-500 font-display">
                Metered Cost Allocation
              </p>
              <h2 className="mt-1 font-display text-lg font-bold text-ink-950">
                Active Resource Expenditures ({analytics.period || dashboardPeriod})
              </h2>
            </div>
            {analytics.tenantIsolation?.dbName && (
              <span className="rounded-full border border-jade-200 bg-jade-50 px-3 py-1 font-mono text-[10px] font-semibold text-jade-800">
                DB: {analytics.tenantIsolation.dbName} · {analytics.tenantIsolation.queryTimeMs} ms
              </span>
            )}
          </div>

          {loading ? (
            <div className="grid h-44 place-items-center text-sm text-ink-500">Loading resource expenditures…</div>
          ) : analytics.resourceBreakdown?.length ? (
            <div className="h-44 pt-4" aria-label="Chart of current period cost by metered plan">
              <Suspense fallback={<div className="grid h-full place-items-center text-xs text-ink-500">Loading chart…</div>}>
                <ResourceBreakdownChart data={resourceChartData} />
              </Suspense>
            </div>
          ) : (
            <div className="grid h-44 place-items-center text-sm text-ink-500">
              No metered usage recorded for {analytics.period || dashboardPeriod} yet.
            </div>
          )}
        </article>

        <article className="rounded-2xl border border-ivory-300 bg-white p-5 sm:p-6 shadow-card flex flex-col justify-between space-y-5">
          <div className="border-b border-ivory-200 pb-4 flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-[10px] font-extrabold uppercase tracking-widest text-ink-500 font-display">
                Quota &amp; Expenditure Guardrails
              </p>
              <h2 className="mt-1 font-display text-lg font-bold text-ink-950">
                {analytics.tierLimits?.label || "Workspace Limits"}
              </h2>
            </div>
            {user?.role === "OrgAdmin" ? (
              <select
                aria-label="Workspace plan tier"
                disabled={tierBusy}
                value={analytics.tierLimits?.planTier || tenant?.planTier || "STARTER"}
                onChange={(event) => handleTierChange(event.target.value)}
                className="rounded-xl border border-champagne-300 bg-champagne-50 px-2.5 py-1 text-[11px] font-bold uppercase text-champagne-900 outline-none focus:border-jade-600 disabled:opacity-60"
              >
                <option value="STARTER">STARTER</option>
                <option value="GROWTH">GROWTH</option>
                <option value="ENTERPRISE">ENTERPRISE</option>
              </select>
            ) : (
              <span className="rounded-full border border-champagne-300 bg-champagne-50 px-2.5 py-0.5 text-[10px] font-bold uppercase text-champagne-800">
                {analytics.tierLimits?.planTier || tenant?.planTier || "STARTER"}
              </span>
            )}
          </div>

          <div className="space-y-4">
            {((analytics.tierLimits?.budgetUtilizationPct || 0) >= 80 || (analytics.tierLimits?.unitsUtilizationPct || 0) >= 80) && (
              <div className="flex items-start gap-2 rounded-xl border border-champagne-300 bg-champagne-50 p-3 text-xs text-champagne-900">
                <AlertTriangle size={15} className="mt-0.5 shrink-0 text-champagne-700" />
                <span>
                  Workspace utilization is above 80% of the active tier threshold. Consider upgrading the plan tier above.
                </span>
              </div>
            )}
            <div>
              <div className="flex items-center justify-between text-xs mb-1.5">
                <span className="font-semibold text-ink-700">Monthly Expenditure Limit</span>
                <span className="font-mono font-bold text-ink-950">
                  {formatMoney(analytics.tierLimits?.budgetUsedPaise || 0)} / {formatMoney(analytics.tierLimits?.monthlyBudgetPaise || 5000000)}
                </span>
              </div>
              <div
                className="h-2 w-full overflow-hidden rounded-full bg-ivory-200"
                role="progressbar"
                aria-label="Monthly expenditure limit utilization"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={analytics.tierLimits?.budgetUtilizationPct || 0}
              >
                <div
                  className="h-full rounded-full bg-jade-600 transition-all duration-300"
                  style={{ width: `${analytics.tierLimits?.budgetUtilizationPct || 0}%` }}
                />
              </div>
              <p className="mt-1 text-[11px] text-ink-500">
                {analytics.tierLimits?.budgetUtilizationPct || 0}% of monthly spend tier threshold utilized
              </p>
            </div>

            <div>
              <div className="flex items-center justify-between text-xs mb-1.5">
                <span className="font-semibold text-ink-700">Metered Units Quota</span>
                <span className="font-mono font-bold text-ink-950">
                  {(analytics.tierLimits?.unitsUsed || 0).toLocaleString()} / {(analytics.tierLimits?.monthlyUnitsLimit || 50000).toLocaleString()}
                </span>
              </div>
              <div
                className="h-2 w-full overflow-hidden rounded-full bg-ivory-200"
                role="progressbar"
                aria-label="Metered units quota utilization"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={analytics.tierLimits?.unitsUtilizationPct || 0}
              >
                <div
                  className="h-full rounded-full bg-champagne-500 transition-all duration-300"
                  style={{ width: `${analytics.tierLimits?.unitsUtilizationPct || 0}%` }}
                />
              </div>
              <p className="mt-1 text-[11px] text-ink-500">
                {analytics.tierLimits?.unitsUtilizationPct || 0}% of active cycle unit quota
              </p>
            </div>
          </div>
        </article>
      </section>

      {/* Cloudify Metering Source Breakdown */}
      <section className="rounded-2xl border border-ivory-300 bg-white p-5 sm:p-6 shadow-card" aria-label="Cloudify metering source breakdown">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-ivory-200 pb-4">
          <div>
            <p className="text-[10px] font-extrabold uppercase tracking-widest text-ink-500 font-display">
              Cloudify Event Ingestion Mix
            </p>
            <h2 className="mt-1 font-display text-lg font-bold text-ink-950">
              Metering Source Breakdown ({analytics.period || dashboardPeriod})
            </h2>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={exportSourceBreakdownCsv}
              disabled={!sourceBreakdown.length}
              className="inline-flex items-center gap-1 rounded-xl border border-ivory-300 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-ink-700 transition hover:bg-ivory-100 disabled:opacity-50"
            >
              <Download size={12} /> CSV
            </button>
            <Link
              to="/invoices"
              className="inline-flex items-center gap-1 text-xs font-bold text-jade-700 hover:text-jade-900 transition"
            >
              Event stream <ArrowRight size={13} />
            </Link>
          </div>
        </div>

        {loading ? (
          <div className="grid h-40 place-items-center text-sm text-ink-500">Loading metering sources…</div>
        ) : sourceBreakdown.length ? (
          <div className="grid items-center gap-6 pt-5 md:grid-cols-[200px_minmax(0,1fr)]">
            <div className="mx-auto h-44 w-44" aria-label="Doughnut chart of Cloudify metering sources for the selected period">
              <Suspense fallback={<div className="grid h-full place-items-center text-xs text-ink-500">Loading chart…</div>}>
                <UsageSourceChart data={sourceChartData} valueMode={sourceValueMode} />
              </Suspense>
            </div>
            <div className="divide-y divide-ivory-200">
              {sourceBreakdown.map((item) => (
                <div key={item.source} className="flex flex-wrap items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      className="h-3 w-3 shrink-0 rounded-full"
                      style={{ backgroundColor: SOURCE_COLORS[item.source] || "#64756d" }}
                    />
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold text-ink-950">{item.label}</p>
                      <p className="font-mono text-[11px] text-ink-500">
                        {item.eventCount.toLocaleString()} event{item.eventCount === 1 ? "" : "s"} · {item.units.toLocaleString()} units
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="rounded-full border border-ivory-300 bg-ivory-100 px-2 py-0.5 font-mono text-[11px] font-bold text-ink-700">
                      {item.sharePct}%
                    </span>
                    <span className="font-mono text-sm font-bold text-ink-950">
                      {formatMoney(item.billedPaise)}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div className="grid h-36 place-items-center text-center text-sm text-ink-500">
            No Cloudify usage events ingested for {analytics.period || dashboardPeriod} yet.
          </div>
        )}
      </section>

      {/* Accounts Receivable Aging Strip */}
      {agingBuckets.length > 0 && (
        <section className="rounded-2xl border border-ivory-300 bg-white p-5 sm:p-6 shadow-card" aria-label="Accounts receivable aging">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-ivory-200 pb-4">
            <div>
              <p className="text-[10px] font-extrabold uppercase tracking-widest text-ink-500 font-display">
                Open Receivables Posture
              </p>
              <h2 className="mt-1 font-display text-lg font-bold text-ink-950">
                Accounts Receivable Aging
              </h2>
            </div>
            <button
              type="button"
              onClick={exportReceivablesAgingCsv}
              className="inline-flex items-center gap-1 rounded-xl border border-ivory-300 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-ink-700 transition hover:bg-ivory-100"
            >
              <Download size={12} /> CSV
            </button>
          </div>
          <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            {agingBuckets.map((bucket) => (
              <article key={bucket.key} className={`rounded-xl border p-3.5 ${bucket.tone}`}>
                <p className="text-[10px] font-extrabold uppercase tracking-wider opacity-80">{bucket.label}</p>
                <p className="mt-1.5 font-mono text-lg font-extrabold">{formatMoney(bucket.totalPaise)}</p>
                <p className="mt-1 text-[11px] font-semibold opacity-80">
                  {bucket.count} invoice{bucket.count === 1 ? "" : "s"}
                </p>
              </article>
            ))}
          </div>
        </section>
      )}

      {/* Workspace Isolation & Cryptographic Posture Strip */}
      <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4" aria-label="Workspace isolation and security posture">
        <article className="flex items-center gap-3 rounded-2xl border border-ivory-300 bg-white px-4 py-3.5 shadow-card">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-jade-200 bg-jade-50 text-jade-700">
            <Database size={16} />
          </span>
          <div className="min-w-0">
            <p className="text-[10px] font-bold uppercase tracking-wider text-ink-500">Tenant DB Pool</p>
            <p className="truncate font-mono text-xs font-bold text-ink-950">
              {analytics.tenantIsolation?.mode === "dedicated-cluster" ? "Dedicated Cluster" : "Isolated DB"} · {health?.tenantConnectionPool ? `${health.tenantConnectionPool.activeConnections}/${health.tenantConnectionPool.maximumConnections}` : "Active"}
            </p>
          </div>
        </article>
        <article className="flex items-center gap-3 rounded-2xl border border-ivory-300 bg-white px-4 py-3.5 shadow-card">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-jade-200 bg-jade-50 text-jade-700">
            <ShieldCheck size={16} />
          </span>
          <div className="min-w-0">
            <p className="text-[10px] font-bold uppercase tracking-wider text-ink-500">Session &amp; Payload Auth</p>
            <p className="truncate font-mono text-xs font-bold text-ink-950">
              RS256 JWT · RSA-256 {health?.payloadSignatureRequired ? "Strict" : "Signed"}
            </p>
          </div>
        </article>
        <article className="flex items-center gap-3 rounded-2xl border border-ivory-300 bg-white px-4 py-3.5 shadow-card">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-champagne-200 bg-champagne-50 text-champagne-700">
            <Lock size={16} />
          </span>
          <div className="min-w-0">
            <p className="text-[10px] font-bold uppercase tracking-wider text-ink-500">Redis Settlement Lock</p>
            <p className="truncate font-mono text-xs font-bold text-ink-950">
              {health ? (health.redisConfigured ? "Connected / Configured" : "Setup Needed (REDIS_URL)") : "Checking…"}
            </p>
          </div>
        </article>
        <article className="flex items-center gap-3 rounded-2xl border border-ivory-300 bg-white px-4 py-3.5 shadow-card">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-ivory-300 bg-ivory-100 text-ink-700">
            <BarChart3 size={16} />
          </span>
          <div className="min-w-0">
            <p className="text-[10px] font-bold uppercase tracking-wider text-ink-500">Analytics Query Latency</p>
            <p className="truncate font-mono text-xs font-bold text-ink-950">
              {analytics.tenantIsolation?.queryTimeMs !== undefined ? `${analytics.tenantIsolation.queryTimeMs} ms` : "…"}
            </p>
          </div>
        </article>
      </section>

      {/* Operational Deck: Recent Invoices + Getting Started Checklist */}
      <section className="grid items-start gap-6 xl:grid-cols-[minmax(0,1.35fr)_minmax(320px,0.85fr)]">
        {/* Recent Invoices Card */}
        <article className="rounded-2xl border border-ivory-300 bg-white p-5 sm:p-6 shadow-card">
          <div className="flex items-center justify-between gap-3 border-b border-ivory-200 pb-4">
            <div>
              <p className="text-[10px] font-extrabold uppercase tracking-widest text-ink-500 font-display">
                Billing Activity
              </p>
              <h2 className="mt-1 font-display text-lg font-bold text-ink-950">
                Recent Invoices
              </h2>
            </div>
            <Link
              to="/invoices"
              className="inline-flex items-center gap-1.5 text-xs font-bold text-jade-700 hover:text-jade-900 transition"
            >
              All invoices <ArrowRight size={14} />
            </Link>
          </div>

          {loading ? (
            <div className="py-14 text-center">
              <div className="mx-auto h-7 w-7 animate-spin rounded-full border-2 border-ivory-400 border-t-jade-600" />
              <p className="mt-3 text-xs text-ink-500">Loading ledger records…</p>
            </div>
          ) : recentInvoices.length > 0 ? (
            <div className="divide-y divide-ivory-200">
              {recentInvoices.map((invoice) => {
                const isOverdue =
                  invoice.status === "sent" &&
                  invoice.dueDate &&
                  new Date(invoice.dueDate).getTime() < Date.now();
                return (
                <div
                  key={invoice._id}
                  className="flex flex-wrap items-center justify-between gap-3 py-3.5 first:pt-3 last:pb-1"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-ivory-200 border border-ivory-300 text-ink-600">
                      <ReceiptText size={16} />
                    </span>
                    <div className="min-w-0">
                      <p className="flex items-center gap-2 truncate font-semibold text-sm text-ink-900">
                        <span className="truncate">{invoice.displayCustomerName}</span>
                        {invoice.hasEnvelope && (
                          <span
                            className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[9px] font-bold uppercase ${
                              invoice.isDecrypted
                                ? "border-jade-300 bg-jade-50 text-jade-800"
                                : "border-champagne-300 bg-champagne-50 text-champagne-800"
                            }`}
                          >
                            {invoice.isDecrypted ? <ShieldCheck size={10} /> : <LockKeyhole size={10} />}
                            {invoice.isDecrypted ? "ZK" : "Locked"}
                          </span>
                        )}
                      </p>
                      <p className="text-xs text-ink-500">
                        Period: <span className="font-mono text-ink-700">{invoice.period}</span> · {invoice.lineItems?.length || 0} line item{invoice.lineItems?.length === 1 ? "" : "s"}
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2.5">
                    <span className="font-mono font-bold text-sm text-ink-900">
                      {formatMoney(invoice.totalPaise)}
                    </span>
                    <StatusBadge status={invoice.status} />
                    {isOverdue && (
                      <span className="inline-flex items-center rounded-full border border-rose-300 bg-rose-50 px-2 py-0.5 text-[10px] font-bold uppercase text-rose-700">
                        Overdue
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => setStatementInvoice(invoice)}
                      className="rounded-lg border border-ivory-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-ink-700 hover:bg-ivory-100 transition"
                    >
                      Statement
                    </button>
                  </div>
                </div>
                );
              })}
            </div>
          ) : (
            <div className="py-14 text-center">
              <div className="mx-auto grid h-12 w-12 place-items-center rounded-2xl bg-ivory-200 text-ink-400">
                <ReceiptText size={22} />
              </div>
              <p className="mt-3 text-sm font-semibold text-ink-800">
                No invoices recorded yet
              </p>
              <p className="mt-1 text-xs text-ink-500 max-w-sm mx-auto">
                Once customers have metered usage logged, you can generate draft invoices and advance them through settlement.
              </p>
              <Link
                to="/invoices"
                className="mt-4 inline-flex items-center gap-1.5 rounded-xl border border-ivory-300 bg-ivory-100 px-3.5 py-2 text-xs font-bold text-jade-700 hover:bg-ivory-200 transition"
              >
                Go to Invoices console <ArrowRight size={13} />
              </Link>
            </div>
          )}
        </article>

        {/* Getting Started & Workspace Health */}
        <article className="rounded-2xl border border-ivory-300 bg-white p-5 sm:p-6 shadow-card space-y-5">
          <div className="flex items-center justify-between gap-3 border-b border-ivory-200 pb-4">
            <div>
              <p className="text-[10px] font-extrabold uppercase tracking-widest text-ink-500 font-display">
                Cycle Preparation
              </p>
              <h2 className="mt-1 font-display text-lg font-bold text-ink-950">
                Billing Readiness
              </h2>
            </div>
            <span className="rounded-full bg-jade-50 border border-jade-200 px-2.5 py-0.5 text-xs font-bold text-jade-800">
              {completedCount} of 3 ready
            </span>
          </div>

          {/* Progress bar with jade and champagne finish */}
          <div>
            <div
              className="h-2 w-full overflow-hidden rounded-full bg-ivory-200"
              role="progressbar"
              aria-label="Workspace billing readiness"
              aria-valuemin={0}
              aria-valuemax={checklist.length}
              aria-valuenow={completedCount}
            >
              <div
                className="h-full rounded-full bg-jade-600 transition-all duration-300"
                style={{ width: `${(completedCount / checklist.length) * 100}%` }}
              />
            </div>
          </div>

          <div className="space-y-2">
            {checklist.map((item, index) => (
              <Link
                key={item.label}
                to={item.to}
                className="group flex items-center gap-3 rounded-xl border border-ivory-200 p-3 transition hover:border-jade-300 hover:bg-jade-50/30"
              >
                <span
                  className={`grid h-7 w-7 shrink-0 place-items-center rounded-lg text-xs font-bold transition ${
                    item.done
                      ? "bg-jade-600 text-white"
                      : "bg-ivory-200 text-ink-500 group-hover:bg-ivory-300"
                  }`}
                >
                  {item.done ? <Check size={14} strokeWidth={2.5} /> : index + 1}
                </span>
                <div className="min-w-0 flex-1">
                  <p
                    className={`text-xs font-bold transition ${
                      item.done ? "text-ink-500 line-through" : "text-ink-900 group-hover:text-jade-900"
                    }`}
                  >
                    {item.label}
                  </p>
                  <p className="text-[11px] text-ink-500 truncate">{item.hint}</p>
                </div>
                {!item.done && (
                  <ArrowRight
                    size={14}
                    className="text-ink-400 group-hover:translate-x-0.5 group-hover:text-jade-700 transition"
                  />
                )}
              </Link>
            ))}
          </div>

          <div className="rounded-xl border border-ivory-300 bg-ivory-100 p-3.5 text-xs text-ink-600 leading-relaxed">
            <span className="font-bold text-ink-900">Workspace scope notice:</span> All customer records, unit rates, and invoice line items are isolated to this tenant.
          </div>
        </article>
      </section>

      {statementInvoice && (
        <InvoiceStatementModal
          invoice={statementInvoice}
          onClose={() => setStatementInvoice(null)}
        />
      )}
    </div>
  );
}
