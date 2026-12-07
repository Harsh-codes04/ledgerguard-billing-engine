import { useEffect, useMemo, useState } from "react";
import { ArrowDownRight, ArrowUpRight, FileSpreadsheet, ReceiptText } from "lucide-react";
import { apiRequest } from "../api.js";
import { formatMoney } from "../format.js";
import BillingPanel from "../components/BillingPanel.jsx";
import { useAuth } from "../context/AuthContext.jsx";

export default function InvoicesPage() {
  const { workspaceSocket } = useAuth();
  const [data, setData] = useState({ customers: [], plans: [], invoices: [], subscriptions: [] });
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    Promise.all([
      apiRequest("/api/customers", { signal: controller.signal }),
      apiRequest("/api/plans", { signal: controller.signal }),
      apiRequest("/api/invoices", { signal: controller.signal }),
      apiRequest("/api/subscriptions", { signal: controller.signal }),
    ])
      .then(([customers, plans, invoices, subscriptions]) => {
        setData({
          customers: customers.customers || [],
          plans: plans.plans || [],
          invoices: invoices.invoices || [],
          subscriptions: subscriptions.subscriptions || [],
        });
      })
      .catch((requestError) => {
        if (requestError.name !== "AbortError") setError(requestError.message);
      })
      .finally(() => setLoading(false));
    return () => controller.abort();
  }, [refreshKey]);

  useEffect(() => {
    if (!workspaceSocket) return undefined;
    const refreshInvoices = () => setRefreshKey((key) => key + 1);
    workspaceSocket.on("workspace:changed", refreshInvoices);
    return () => workspaceSocket.off("workspace:changed", refreshInvoices);
  }, [workspaceSocket]);

  const stats = useMemo(() => {
    const paid = data.invoices.filter((i) => i.status === "paid");
    const open = data.invoices.filter((i) => i.status !== "paid");
    const now = Date.now();
    const overdueCount = open.filter(
      (i) => i.status === "sent" && i.dueDate && new Date(i.dueDate).getTime() < now
    ).length;
    const paidTotal = paid.reduce((sum, i) => sum + (i.totalPaise || 0), 0);
    const openTotal = open.reduce((sum, i) => sum + (i.totalPaise || 0), 0);
    return {
      totalCount: data.invoices.length,
      paidTotal,
      paidCount: paid.length,
      openTotal,
      openCount: open.length,
      overdueCount,
    };
  }, [data.invoices]);

  return (
    <div className="space-y-7">
      {/* Header bar */}
      <section className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div>
          <div className="inline-flex items-center gap-2 text-[10px] font-extrabold uppercase tracking-[0.2em] text-jade-700">
            <span>Billing Engine</span>
          </div>
          <h1 className="mt-1 font-display text-2xl sm:text-3xl font-extrabold tracking-tight text-ink-950">
            Usage Metering & Invoices
          </h1>
          <p className="mt-1 text-sm text-ink-500 max-w-xl">
            Log monthly metered consumption, compile immutable draft invoices, and manage payment reconciliation.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="inline-flex items-center gap-2 rounded-xl border border-ivory-300 bg-white px-3.5 py-2 text-xs font-semibold text-ink-700 shadow-card">
            <ReceiptText size={16} className="text-jade-700" />
            <span>
              {stats.totalCount} invoices ({stats.openCount} open
              {stats.overdueCount > 0 ? ` · ${stats.overdueCount} overdue` : ""})
            </span>
          </div>
          <div className="inline-flex items-center gap-2 rounded-xl border border-ivory-300 bg-white px-3.5 py-2 text-xs font-semibold text-ink-700 shadow-card">
            <span className="font-mono text-champagne-700 font-bold">₹</span>
            <span>{formatMoney(stats.paidTotal)} collected</span>
          </div>
        </div>
      </section>

      {error && (
        <div className="rounded-2xl border border-rose-300 bg-rose-50 p-4 text-sm text-rose-800" role="alert">
          {error}
        </div>
      )}

      {loading ? (
        <div className="rounded-2xl border border-ivory-300 bg-white p-14 text-center shadow-card">
          <div className="mx-auto h-7 w-7 animate-spin rounded-full border-2 border-ivory-400 border-t-jade-600" />
          <p className="mt-3 text-xs text-ink-500">Loading workspace billing ledgers…</p>
        </div>
      ) : (
        <BillingPanel
          customers={data.customers}
          plans={data.plans}
          invoices={data.invoices}
          subscriptions={data.subscriptions}
          refreshSignal={refreshKey}
          onInvoicesChanged={(invoices) =>
            setData((current) => ({ ...current, invoices }))
          }
          onSubscriptionsChanged={(subscriptions) =>
            setData((current) => ({ ...current, subscriptions }))
          }
        />
      )}
    </div>
  );
}
