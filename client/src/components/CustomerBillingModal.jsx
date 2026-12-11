import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Download,
  LockKeyhole,
  Printer,
  ReceiptText,
  Repeat,
  ShieldCheck,
  X,
} from "lucide-react";
import { apiRequest } from "../api.js";
import { useVault } from "../context/VaultContext.jsx";
import { downloadCsvFile, formatMoney } from "../format.js";

function formatDate(value) {
  if (!value) return "—";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return "—";
  return parsed.toLocaleDateString(undefined, { dateStyle: "medium", timeZone: "UTC" });
}

function StatusBadge({ status, isOverdue }) {
  if (status === "paid") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-jade-300 bg-jade-50 px-2 py-0.5 text-[10px] font-bold uppercase text-jade-800">
        Paid
      </span>
    );
  }
  if (isOverdue) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-rose-300 bg-rose-50 px-2 py-0.5 text-[10px] font-bold uppercase text-rose-700">
        Overdue
      </span>
    );
  }
  if (status === "sent") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-champagne-300 bg-champagne-50 px-2 py-0.5 text-[10px] font-bold uppercase text-champagne-800">
        Sent
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-ivory-400 bg-ivory-200 px-2 py-0.5 text-[10px] font-bold uppercase text-ink-700">
      Draft
    </span>
  );
}

export default function CustomerBillingModal({ customer, onClose }) {
  const dialogRef = useRef(null);
  const titleId = useId();
  const tableCaptionId = useId();
  const { isUnlocked, decrypt } = useVault();
  const [summary, setSummary] = useState(null);
  const [decryptedCustomer, setDecryptedCustomer] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || !customer?._id) return undefined;

    if (!dialog.open) {
      dialog.showModal();
    }

    const handleClose = () => {
      dialog.returnValue = "";
      onClose();
    };
    dialog.addEventListener("close", handleClose);

    // Fallback light-dismiss for browsers without native HTMLDialogElement closedBy
    let cleanupOutside = () => {};
    if (!("closedBy" in HTMLDialogElement.prototype)) {
      let pressedOutside = false;
      const isOutside = (event) => {
        const rect = dialog.getBoundingClientRect();
        return (
          event.clientX < rect.left ||
          event.clientX > rect.right ||
          event.clientY < rect.top ||
          event.clientY > rect.bottom
        );
      };
      const onPointerDown = (event) => {
        pressedOutside = isOutside(event);
      };
      const onPointerUp = (event) => {
        if (pressedOutside && isOutside(event)) {
          dialog.close();
        }
        pressedOutside = false;
      };
      dialog.addEventListener("pointerdown", onPointerDown);
      dialog.addEventListener("pointerup", onPointerUp);
      cleanupOutside = () => {
        dialog.removeEventListener("pointerdown", onPointerDown);
        dialog.removeEventListener("pointerup", onPointerUp);
      };
    }

    return () => {
      cleanupOutside();
      dialog.removeEventListener("close", handleClose);
      if (dialog.open) {
        dialog.close();
      }
    };
  }, [customer?._id, onClose]);

  useEffect(() => {
    if (!customer?._id) return undefined;
    const controller = new AbortController();
    setLoading(true);
    setError("");
    setSummary(null);
    setDecryptedCustomer(null);

    apiRequest(`/api/customers/${customer._id}/summary`, { signal: controller.signal })
      .then((data) => setSummary(data.summary || null))
      .catch((requestError) => {
        if (requestError.name !== "AbortError") setError(requestError.message);
      })
      .finally(() => setLoading(false));

    return () => controller.abort();
  }, [customer?._id]);

  useEffect(() => {
    let active = true;
    const envelope = summary?.customer?.encryptedEnvelope;
    if (!isUnlocked || !envelope?.ciphertextBase64 || !envelope?.ivBase64) {
      setDecryptedCustomer(null);
      return undefined;
    }

    decrypt(envelope.ciphertextBase64, envelope.ivBase64)
      .then((plain) => {
        if (active) setDecryptedCustomer(plain || null);
      })
      .catch(() => {
        if (active) setDecryptedCustomer({ decryptError: true });
      });

    return () => {
      active = false;
    };
  }, [summary?.customer?.encryptedEnvelope, isUnlocked, decrypt]);

  const resolvedIdentity = useMemo(() => {
    const serverCust = summary?.customer;
    const encrypted = Boolean(serverCust?.encrypted || customer?.hasEnvelope);
    const name = encrypted
      ? decryptedCustomer?.name ||
        (decryptedCustomer?.decryptError
          ? "Encrypted Customer (Wrong Vault Passphrase)"
          : customer?.displayName || "Encrypted Customer (Unlock Vault to view)")
      : serverCust?.name || customer?.displayName || "Customer";
    const email = encrypted
      ? decryptedCustomer?.email || customer?.displayEmail || ""
      : serverCust?.email || customer?.displayEmail || "";
    return {
      name,
      email,
      encrypted,
      decrypted: Boolean(decryptedCustomer?.name || customer?.isDecrypted),
    };
  }, [summary?.customer, customer, decryptedCustomer]);

  if (!customer) return null;

  const metrics = summary?.metrics;

  function exportSummaryCsv() {
    if (!summary) return;
    const headings = [
      "Customer Name",
      "Customer Email",
      "Invoice ID",
      "Billing Period",
      "Status",
      "Overdue",
      "Line Items",
      "Due Date",
      "Amount (INR)",
    ];
    const rows = (summary.recentInvoices || []).map((inv) => [
      resolvedIdentity.name,
      resolvedIdentity.email,
      inv._id,
      inv.period,
      inv.status,
      inv.isOverdue ? "YES" : "NO",
      inv.lineItemsCount || 0,
      inv.dueDate ? String(inv.dueDate).slice(0, 10) : "",
      (Number(inv.totalPaise || 0) / 100).toFixed(2),
    ]);
    if (!rows.length) {
      rows.push([
        resolvedIdentity.name,
        resolvedIdentity.email,
        "",
        "",
        "NO_INVOICES",
        "NO",
        0,
        "",
        "0.00",
      ]);
    }
    downloadCsvFile({
      filename: `ledgerguard-customer-${customer._id.slice(-6)}-statement.csv`,
      headings,
      rows,
    });
  }

  return (
    <dialog
      ref={dialogRef}
      closedby="any"
      aria-labelledby={titleId}
      className="m-auto w-full max-w-3xl overflow-hidden rounded-3xl border border-ivory-300 bg-white p-0 text-ink-900 shadow-modal print:max-w-none print:border-0 print:shadow-none"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ivory-200 bg-forest-900 px-6 py-4 text-ivory-50 print:bg-white print:text-ink-950">
        <div className="flex items-center gap-3 min-w-0">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-forest-700 bg-forest-800 text-jade-300 print:hidden">
            <ReceiptText size={19} aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <p className="text-[10px] font-bold uppercase tracking-widest text-champagne-300 print:text-ink-500">
              Customer Account Statement
            </p>
            <h1 id={titleId} className="truncate font-display text-base font-extrabold">
              {resolvedIdentity.name}
            </h1>
          </div>
        </div>

        <div className="flex items-center gap-2 print:hidden">
          <button
            type="button"
            onClick={exportSummaryCsv}
            disabled={!summary}
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border border-forest-700 bg-forest-800 px-3 py-1.5 text-xs font-semibold text-ivory-100 transition hover:bg-forest-750 disabled:opacity-50"
          >
            <Download size={13} aria-hidden="true" /> CSV
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            disabled={!summary}
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl bg-jade-600 px-3 py-1.5 text-xs font-bold text-white transition hover:bg-jade-500 disabled:opacity-50"
          >
            <Printer size={13} aria-hidden="true" /> Print
          </button>
          <button
            type="button"
            autoFocus
            onClick={() => dialogRef.current?.close()}
            className="grid min-h-[36px] min-w-[36px] place-items-center rounded-lg p-1.5 text-ink-300 transition hover:bg-forest-800 hover:text-white"
            aria-label="Close customer billing summary"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="max-h-[80vh] space-y-5 overflow-y-auto p-6 text-xs print:max-h-none print:overflow-visible">
        {loading ? (
          <div className="py-12 text-center text-ink-500">Loading customer billing posture…</div>
        ) : error ? (
          <div className="flex items-center gap-2 rounded-xl border border-rose-300 bg-rose-50 p-3 text-rose-800" role="alert">
            <AlertCircle size={15} aria-hidden="true" />
            <span>{error}</span>
          </div>
        ) : summary && metrics ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-ivory-200 bg-ivory-50 p-4">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-display text-sm font-bold text-ink-950">{resolvedIdentity.name}</span>
                  {resolvedIdentity.encrypted && (
                    <span
                      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[9px] font-bold uppercase ${
                        resolvedIdentity.decrypted
                          ? "border-jade-300 bg-jade-50 text-jade-800"
                          : "border-champagne-300 bg-champagne-50 text-champagne-800"
                      }`}
                    >
                      {resolvedIdentity.decrypted ? (
                        <ShieldCheck size={10} aria-hidden="true" />
                      ) : (
                        <LockKeyhole size={10} aria-hidden="true" />
                      )}
                      {resolvedIdentity.decrypted ? "ZK Decrypted" : "ZK Locked"}
                    </span>
                  )}
                </div>
                <p className="mt-1 text-ink-600">
                  {resolvedIdentity.email || (resolvedIdentity.encrypted && !resolvedIdentity.decrypted ? "Encrypted email" : "No email registered")}
                </p>
              </div>
              <div className="text-left sm:text-right">
                <p className="font-mono text-[11px] text-ink-500">Customer ID: {summary.customer._id}</p>
                <p className="mt-0.5 text-[11px] text-ink-500">
                  Metered Usage: <span className="font-mono font-semibold text-ink-800">{metrics.totalUsageUnits.toLocaleString()} units</span> ({formatMoney(metrics.totalUsagePaise)})
                </p>
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <article className="rounded-xl border border-jade-200 bg-jade-50/70 p-3.5">
                <p className="text-[10px] font-extrabold uppercase tracking-wider text-jade-800">Collected</p>
                <p className="mt-1 font-mono text-base font-extrabold text-jade-950">{formatMoney(metrics.paidPaise)}</p>
                <p className="mt-0.5 text-[11px] text-jade-800">{metrics.paidCount} paid invoice{metrics.paidCount === 1 ? "" : "s"}</p>
              </article>
              <article className="rounded-xl border border-champagne-300 bg-champagne-50/70 p-3.5">
                <p className="text-[10px] font-extrabold uppercase tracking-wider text-champagne-900">Open Balance</p>
                <p className="mt-1 font-mono text-base font-extrabold text-ink-950">{formatMoney(metrics.openBalancePaise)}</p>
                <p className="mt-0.5 text-[11px] text-ink-700">{metrics.openCount} open invoice{metrics.openCount === 1 ? "" : "s"}</p>
              </article>
              <article
                className={`rounded-xl border p-3.5 ${
                  metrics.overdueCount > 0 ? "border-rose-300 bg-rose-50" : "border-ivory-300 bg-ivory-50"
                }`}
              >
                <p className={`text-[10px] font-extrabold uppercase tracking-wider ${metrics.overdueCount > 0 ? "text-rose-800" : "text-ink-500"}`}>
                  Overdue
                </p>
                <p className={`mt-1 font-mono text-base font-extrabold ${metrics.overdueCount > 0 ? "text-rose-900" : "text-ink-900"}`}>
                  {formatMoney(metrics.overduePaise)}
                </p>
                <p className={`mt-0.5 text-[11px] ${metrics.overdueCount > 0 ? "text-rose-700" : "text-ink-500"}`}>
                  {metrics.overdueCount} past due
                </p>
              </article>
              <article className="rounded-xl border border-ivory-300 bg-white p-3.5">
                <p className="text-[10px] font-extrabold uppercase tracking-wider text-ink-500">Monthly Recurring</p>
                <p className="mt-1 font-mono text-base font-extrabold text-ink-950">
                  {formatMoney(metrics.monthlyRecurringCommitmentPaise)}
                </p>
                <p className="mt-0.5 text-[11px] text-ink-600">
                  {metrics.activeSubscriptionsCount} active sub{metrics.activeSubscriptionsCount === 1 ? "" : "s"}
                </p>
              </article>
            </div>

            {summary.subscriptions?.length > 0 && (
              <section className="space-y-2">
                <h2 className="flex items-center gap-1.5 font-display text-xs font-extrabold uppercase tracking-wider text-ink-700">
                  <Repeat size={13} aria-hidden="true" /> Subscriptions ({summary.subscriptions.length})
                </h2>
                <div className="divide-y divide-ivory-200 rounded-2xl border border-ivory-200 bg-white">
                  {summary.subscriptions.map((sub) => (
                    <div key={sub._id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
                      <div>
                        <p className="font-semibold text-ink-900">{sub.planNameSnapshot}</p>
                        <p className="font-mono text-[11px] text-ink-500">
                          {sub.includedQuantity} {sub.unitLabelSnapshot} × {formatMoney(sub.unitPricePaiseSnapshot)} / mo · Start {sub.startPeriod}
                          {sub.lastBilledPeriod ? ` · Last billed ${sub.lastBilledPeriod}` : ""}
                        </p>
                      </div>
                      <div className="flex items-center gap-2.5">
                        <span className="font-mono font-bold text-ink-950">
                          {formatMoney(sub.includedQuantity * sub.unitPricePaiseSnapshot)}
                        </span>
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase ${
                            sub.status === "active"
                              ? "border-jade-300 bg-jade-50 text-jade-800"
                              : sub.status === "paused"
                              ? "border-champagne-300 bg-champagne-50 text-champagne-800"
                              : "border-ivory-300 bg-ivory-200 text-ink-600"
                          }`}
                        >
                          {sub.status}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}

            <section className="space-y-2">
              <h2 className="font-display text-xs font-extrabold uppercase tracking-wider text-ink-700">
                Recent Invoices ({metrics.invoiceCount})
              </h2>
              {summary.recentInvoices?.length ? (
                <div
                  tabIndex={0}
                  role="region"
                  aria-labelledby={tableCaptionId}
                  className="overflow-x-auto rounded-2xl border border-ivory-200"
                >
                  <table className="w-full min-w-[520px] text-left">
                    <caption id={tableCaptionId} className="sr-only">
                      Recent invoices for {resolvedIdentity.name}
                    </caption>
                    <thead className="bg-ivory-100 text-[10px] font-bold uppercase tracking-wider text-ink-500">
                      <tr>
                        <th scope="col" className="px-4 py-2.5">Period</th>
                        <th scope="col" className="px-4 py-2.5">Status</th>
                        <th scope="col" className="px-4 py-2.5">Due Date</th>
                        <th scope="col" className="px-4 py-2.5 text-right">Line Items</th>
                        <th scope="col" className="px-4 py-2.5 text-right">Amount</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-ivory-200">
                      {summary.recentInvoices.map((inv) => (
                        <tr key={inv._id}>
                          <th scope="row" className="px-4 py-2.5 font-mono font-semibold text-ink-900">
                            {inv.period}
                          </th>
                          <td className="px-4 py-2.5">
                            <StatusBadge status={inv.status} isOverdue={inv.isOverdue} />
                          </td>
                          <td className="px-4 py-2.5 text-ink-600">{formatDate(inv.dueDate)}</td>
                          <td className="px-4 py-2.5 text-right font-mono text-ink-700">{inv.lineItemsCount}</td>
                          <td className="px-4 py-2.5 text-right font-mono font-bold text-ink-950">
                            {formatMoney(inv.totalPaise)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="rounded-2xl border border-ivory-200 bg-ivory-50 px-4 py-6 text-center text-ink-500">
                  No invoices have been compiled for this customer yet.
                </p>
              )}
            </section>
          </>
        ) : null}
      </div>
    </dialog>
  );
}
