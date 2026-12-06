import { useEffect, useMemo, useState } from "react";
import { ArrowDownLeft, Clock3, Download, FileClock, RefreshCw, Search, ShieldCheck, X } from "lucide-react";
import { apiRequest } from "../api.js";
import { useAuth } from "../context/AuthContext.jsx";
import { useVault } from "../context/VaultContext.jsx";
import { downloadCsvFile, formatMoney } from "../format.js";

function formatDate(value) {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}

export default function PaymentLedgerPage() {
  const { workspaceSocket, realtimeStatus } = useAuth();
  const { isUnlocked, decrypt } = useVault();
  const [entries, setEntries] = useState([]);
  const [decryptedNames, setDecryptedNames] = useState({});
  const [periodFilter, setPeriodFilter] = useState("");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    const query = periodFilter ? `?period=${encodeURIComponent(periodFilter)}` : "";
    apiRequest(`/api/ledger${query}`, { signal: controller.signal })
      .then((data) => {
        setEntries(data.entries || []);
        setError("");
      })
      .catch((requestError) => {
        if (requestError.name !== "AbortError") setError(requestError.message);
      })
      .finally(() => setLoading(false));
    return () => controller.abort();
  }, [refreshKey, periodFilter]);

  useEffect(() => {
    if (!workspaceSocket) return undefined;
    const refreshPayments = (event) => {
      if (event.resource === "payments") setRefreshKey((key) => key + 1);
    };
    workspaceSocket.on("workspace:changed", refreshPayments);
    return () => workspaceSocket.off("workspace:changed", refreshPayments);
  }, [workspaceSocket]);

  useEffect(() => {
    let active = true;
    if (!isUnlocked) {
      setDecryptedNames({});
      return undefined;
    }

    const encryptedEntries = entries.filter((entry) => entry.invoice?.encryptedEnvelope?.ciphertextBase64);
    if (!encryptedEntries.length) return undefined;

    Promise.all(
      encryptedEntries.map(async (entry) => {
        try {
          const plain = await decrypt(
            entry.invoice.encryptedEnvelope.ciphertextBase64,
            entry.invoice.encryptedEnvelope.ivBase64
          );
          return [entry._id, plain?.customerName || ""];
        } catch {
          return [entry._id, ""];
        }
      })
    ).then((pairs) => {
      if (active) setDecryptedNames(Object.fromEntries(pairs));
    });

    return () => { active = false; };
  }, [entries, isUnlocked, decrypt]);

  const resolvedEntries = useMemo(() => {
    return entries.map((entry) => {
      const hasEnvelope = Boolean(entry.invoice?.encryptedEnvelope?.ciphertextBase64);
      const displayName = hasEnvelope
        ? (decryptedNames[entry._id] || "Encrypted Customer (Unlock Vault)")
        : (entry.invoice?.customerNameSnapshot || "Invoice");
      return { ...entry, displayName };
    });
  }, [entries, decryptedNames]);

  const filteredEntries = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return resolvedEntries;
    return resolvedEntries.filter((entry) =>
      `${entry.displayName} ${entry.invoice?.period || ""} ${entry.invoiceId} ${entry._id}`
        .toLowerCase()
        .includes(query)
    );
  }, [resolvedEntries, search]);

  const totalSettled = filteredEntries.reduce((sum, entry) => sum + (entry.amountPaise || 0), 0);

  function exportLedgerCsv() {
    const headings = ["Ledger Entry ID", "Invoice ID", "Customer", "Billing Period", "Event", "Amount (INR)", "Recorded At"];
    const rows = filteredEntries.map((entry) => [
      entry._id,
      entry.invoiceId,
      entry.displayName,
      entry.invoice?.period || "",
      entry.eventType,
      (Number(entry.amountPaise || 0) / 100).toFixed(2),
      entry.recordedAt,
    ]);
    downloadCsvFile({
      filename: `ledgerguard-payments-${periodFilter || "all"}-${new Date().toISOString().slice(0, 10)}.csv`,
      headings,
      rows,
    });
  }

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
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={exportLedgerCsv}
            disabled={!filteredEntries.length}
            className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl border border-ivory-300 bg-white px-4 py-2 text-xs font-semibold text-ink-700 shadow-card transition hover:bg-ivory-100 disabled:opacity-50"
          >
            <Download size={14} /> Export CSV
          </button>
          <button
            type="button"
            onClick={() => setRefreshKey((key) => key + 1)}
            className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-xl border border-ivory-300 bg-white px-4 py-2 text-xs font-semibold text-ink-700 shadow-card transition hover:bg-ivory-100"
          >
            <span className={`h-2 w-2 rounded-full ${realtimeStatus === "connected" ? "bg-jade-500" : "bg-ink-400"}`} />
            <RefreshCw size={14} className={loading ? "animate-spin" : ""} /> Refresh
          </button>
        </div>
      </section>

      <section className="grid gap-4 sm:grid-cols-2">
        <article className="flex items-center gap-4 rounded-2xl border border-ivory-300 bg-white p-5 shadow-card">
          <span className="grid h-11 w-11 place-items-center rounded-xl border border-jade-200 bg-jade-50 text-jade-800"><ArrowDownLeft size={20} /></span>
          <div><p className="text-xs font-semibold uppercase tracking-wider text-ink-500">Payments shown</p><p className="mt-1 font-display text-2xl font-extrabold text-ink-950">{loading ? "…" : filteredEntries.length}</p></div>
        </article>
        <article className="flex items-center gap-4 rounded-2xl border border-ivory-300 bg-white p-5 shadow-card">
          <span className="grid h-11 w-11 place-items-center rounded-xl border border-champagne-300 bg-champagne-50 text-champagne-800"><FileClock size={20} /></span>
          <div><p className="text-xs font-semibold uppercase tracking-wider text-ink-500">Settled total</p><p className="mt-1 font-display text-2xl font-extrabold text-ink-950">{loading ? "…" : formatMoney(totalSettled)}</p></div>
        </article>
      </section>

      {error && <div className="rounded-2xl border border-rose-300 bg-rose-50 p-4 text-sm text-rose-800" role="alert">{error}</div>}

      <section className="overflow-hidden rounded-2xl border border-ivory-300 bg-white shadow-card">
        <div className="flex flex-col gap-3 border-b border-ivory-200 px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <div><h2 className="font-display text-base font-bold text-ink-950">Latest settlement events</h2><p className="mt-0.5 text-xs text-ink-500">Showing up to 100 records from this workspace only</p></div>
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="flex items-center gap-1.5">
              <input
                type="month"
                aria-label="Filter payments by billing period"
                value={periodFilter}
                onChange={(e) => setPeriodFilter(e.target.value)}
                className="rounded-xl border border-ivory-300 bg-ivory-50 px-2.5 py-1.5 text-xs font-semibold text-ink-900 outline-none focus:border-jade-600"
              />
              {periodFilter && (
                <button
                  type="button"
                  onClick={() => setPeriodFilter("")}
                  className="text-xs font-semibold text-jade-700 hover:underline"
                >
                  All
                </button>
              )}
            </div>
            <div className="relative w-full sm:w-52">
              <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-ink-400" />
              <input
                type="search"
                aria-label="Search payments"
                placeholder="Search customer or ID…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="w-full rounded-xl border border-ivory-300 bg-ivory-50 py-1.5 pl-8 pr-7 text-xs outline-none focus:border-jade-600 focus:bg-white"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch("")}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-ink-400 hover:text-ink-700"
                  aria-label="Clear search"
                >
                  <X size={12} />
                </button>
              )}
            </div>
            <Clock3 size={18} className="hidden text-ink-400 sm:block" />
          </div>
        </div>

        {loading ? (
          <div className="p-12 text-center text-sm text-ink-500">Loading payment records…</div>
        ) : filteredEntries.length ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[680px] text-left text-sm">
              <thead className="bg-ivory-100 text-[10px] font-bold uppercase tracking-wider text-ink-500">
                <tr><th className="px-5 py-3 sm:px-6">Invoice</th><th className="px-5 py-3">Event</th><th className="px-5 py-3">Amount</th><th className="px-5 py-3 sm:px-6">Recorded</th></tr>
              </thead>
              <tbody className="divide-y divide-ivory-200">
                {filteredEntries.map((entry) => (
                  <tr key={entry._id} className="transition hover:bg-ivory-50">
                    <td className="px-5 py-4 sm:px-6"><p className="font-semibold text-ink-900">{entry.displayName}</p><p className="mt-0.5 font-mono text-[11px] text-ink-500">{entry.invoice?.period || ""} · {String(entry.invoiceId).slice(-8)}</p></td>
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
            <h3 className="mt-4 font-display text-sm font-bold text-ink-900">
              {search || periodFilter ? "No matching payment events" : "No payment events yet"}
            </h3>
            <p className="mx-auto mt-1 max-w-sm text-xs leading-relaxed text-ink-500">
              {search || periodFilter
                ? "Clear your search or period filter to view all workspace payments."
                : "When a sent invoice is marked paid, the payment simulator records one event here. Redis must be configured for that action."}
            </p>
          </div>
        )}
      </section>
    </div>
  );
}
