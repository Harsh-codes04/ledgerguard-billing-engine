import { useEffect, useState } from "react";
import { ArrowDownLeft, Clock3, FileClock, RefreshCw, ShieldCheck } from "lucide-react";
import { apiRequest } from "../api.js";
import { useAuth } from "../context/AuthContext.jsx";
import { formatMoney } from "../format.js";

function formatDate(value) {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}

export default function PaymentLedgerPage() {
  const { workspaceSocket, realtimeStatus } = useAuth();
  const [entries, setEntries] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    apiRequest("/api/ledger", { signal: controller.signal })
      .then((data) => {
        setEntries(data.entries || []);
        setError("");
      })
      .catch((requestError) => {
        if (requestError.name !== "AbortError") setError(requestError.message);
      })
      .finally(() => setLoading(false));
    return () => controller.abort();
  }, [refreshKey]);

  useEffect(() => {
    if (!workspaceSocket) return undefined;
    const refreshPayments = (event) => {
      if (event.resource === "payments") setRefreshKey((key) => key + 1);
    };
    workspaceSocket.on("workspace:changed", refreshPayments);
    return () => workspaceSocket.off("workspace:changed", refreshPayments);
  }, [workspaceSocket]);

  const totalSettled = entries.reduce((sum, entry) => sum + (entry.amountPaise || 0), 0);

  return (
    <div className="space-y-7">
      <section className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div>
          <p className="inline-flex items-center gap-2 text-[10px] font-extrabold uppercase tracking-[0.2em] text-jade-700">
            <ShieldCheck size={14} /> Workspace settlement records
          </p>
          <h1 className="mt-1 font-display text-2xl font-extrabold tracking-tight text-ink-950 sm:text-3xl">Payment Ledger</h1>
          <p className="mt-1 max-w-xl text-sm text-ink-500">
            A read-only record of simulated payments committed for invoices in this workspace.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setRefreshKey((key) => key + 1)}
          className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-xl border border-ivory-300 bg-white px-4 py-2 text-xs font-semibold text-ink-700 shadow-card transition hover:bg-ivory-100"
        >
          <span className={`h-2 w-2 rounded-full ${realtimeStatus === "connected" ? "bg-jade-500" : "bg-ink-400"}`} />
          <RefreshCw size={14} className={loading ? "animate-spin" : ""} /> Refresh
        </button>
      </section>

      <section className="grid gap-4 sm:grid-cols-2">
        <article className="flex items-center gap-4 rounded-2xl border border-ivory-300 bg-white p-5 shadow-card">
          <span className="grid h-11 w-11 place-items-center rounded-xl border border-jade-200 bg-jade-50 text-jade-800"><ArrowDownLeft size={20} /></span>
          <div><p className="text-xs font-semibold uppercase tracking-wider text-ink-500">Payments recorded</p><p className="mt-1 font-display text-2xl font-extrabold text-ink-950">{loading ? "…" : entries.length}</p></div>
        </article>
        <article className="flex items-center gap-4 rounded-2xl border border-ivory-300 bg-white p-5 shadow-card">
          <span className="grid h-11 w-11 place-items-center rounded-xl border border-champagne-300 bg-champagne-50 text-champagne-800"><FileClock size={20} /></span>
          <div><p className="text-xs font-semibold uppercase tracking-wider text-ink-500">Recorded total (latest 100)</p><p className="mt-1 font-display text-2xl font-extrabold text-ink-950">{loading ? "…" : formatMoney(totalSettled)}</p></div>
        </article>
      </section>

      {error && <div className="rounded-2xl border border-rose-300 bg-rose-50 p-4 text-sm text-rose-800" role="alert">{error}</div>}

      <section className="overflow-hidden rounded-2xl border border-ivory-300 bg-white shadow-card">
        <div className="flex items-center justify-between gap-3 border-b border-ivory-200 px-5 py-4 sm:px-6">
          <div><h2 className="font-display text-base font-bold text-ink-950">Latest settlement events</h2><p className="mt-0.5 text-xs text-ink-500">Showing up to 100 records from this workspace only</p></div>
          <Clock3 size={18} className="text-ink-400" />
        </div>

        {loading ? (
          <div className="p-12 text-center text-sm text-ink-500">Loading payment records…</div>
        ) : entries.length ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[680px] text-left text-sm">
              <thead className="bg-ivory-100 text-[10px] font-bold uppercase tracking-wider text-ink-500">
                <tr><th className="px-5 py-3 sm:px-6">Invoice</th><th className="px-5 py-3">Event</th><th className="px-5 py-3">Amount</th><th className="px-5 py-3 sm:px-6">Recorded</th></tr>
              </thead>
              <tbody className="divide-y divide-ivory-200">
                {entries.map((entry) => (
                  <tr key={entry._id} className="transition hover:bg-ivory-50">
                    <td className="px-5 py-4 sm:px-6"><p className="font-semibold text-ink-900">{entry.invoice?.customerNameSnapshot || "Invoice"}</p><p className="mt-0.5 font-mono text-[11px] text-ink-500">{entry.invoice?.period || ""} · {String(entry.invoiceId).slice(-8)}</p></td>
                    <td className="px-5 py-4"><span className="inline-flex items-center gap-1.5 rounded-full border border-jade-200 bg-jade-50 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide text-jade-800"><span className="h-1.5 w-1.5 rounded-full bg-jade-600" />{entry.eventType.replaceAll("_", " ")}</span></td>
                    <td className="px-5 py-4 font-mono font-bold text-ink-900">{formatMoney(entry.amountPaise)}</td>
                    <td className="px-5 py-4 text-xs text-ink-600 sm:px-6">{formatDate(entry.recordedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="px-6 py-14 text-center">
            <span className="mx-auto grid h-12 w-12 place-items-center rounded-2xl border border-ivory-300 bg-ivory-100 text-ink-500"><FileClock size={21} /></span>
            <h3 className="mt-4 font-display text-sm font-bold text-ink-900">No payment events yet</h3>
            <p className="mx-auto mt-1 max-w-sm text-xs leading-relaxed text-ink-500">When a sent invoice is marked paid, the payment simulator records one event here. Redis must be configured for that action.</p>
          </div>
        )}
      </section>
    </div>
  );
}
