import { useEffect, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Download,
  LockKeyhole,
  Printer,
  ReceiptText,
  ShieldAlert,
  ShieldCheck,
  X,
} from "lucide-react";
import { apiRequest } from "../api.js";
import { useVault } from "../context/VaultContext.jsx";
import { computeCommitment } from "../crypto/zkVault.js";
import { formatMoney } from "../format.js";

function formatDate(value) {
  if (!value) return "—";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return "—";
  return parsed.toLocaleDateString(undefined, { dateStyle: "medium", timeZone: "UTC" });
}

const emptyZkState = {
  customerName: "",
  customerEmail: "",
  commitmentState: "none",
};

export default function InvoiceStatementModal({ invoice, onClose }) {
  const { isUnlocked, decrypt } = useVault();
  const [statement, setStatement] = useState(null);
  const [zkState, setZkState] = useState(emptyZkState);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!invoice?._id) return undefined;
    const handleKeyDown = (event) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [invoice?._id, onClose]);

  useEffect(() => {
    if (!invoice?._id) return undefined;
    const controller = new AbortController();
    setLoading(true);
    setError("");
    setStatement(null);
    setZkState(emptyZkState);
    apiRequest(`/api/invoices/${invoice._id}/statement`, { signal: controller.signal })
      .then((data) => setStatement(data.statement || null))
      .catch((requestError) => {
        if (requestError.name !== "AbortError") setError(requestError.message);
      })
      .finally(() => setLoading(false));
    return () => controller.abort();
  }, [invoice?._id]);

  useEffect(() => {
    let active = true;
    if (!statement) {
      setZkState(emptyZkState);
      return undefined;
    }

    const invoiceEnvelope = statement.encryptedEnvelope?.ciphertextBase64
      ? statement.encryptedEnvelope
      : invoice?.encryptedEnvelope;
    const customerEnvelope = statement.customer?.encryptedEnvelope;
    const hasZkData = Boolean(
      statement.amountCommitment ||
      invoiceEnvelope?.ciphertextBase64 ||
      customerEnvelope?.ciphertextBase64
    );

    if (!hasZkData) {
      setZkState(emptyZkState);
      return undefined;
    }

    if (!isUnlocked) {
      setZkState({
        customerName: "",
        customerEmail: "",
        commitmentState: "locked",
      });
      return undefined;
    }

    (async () => {
      let resolvedName = "";
      let resolvedEmail = "";
      let commitmentNonce = "";
      let decryptFailed = false;

      if (invoiceEnvelope?.ciphertextBase64 && invoiceEnvelope?.ivBase64) {
        try {
          const plainInvoice = await decrypt(invoiceEnvelope.ciphertextBase64, invoiceEnvelope.ivBase64);
          if (plainInvoice?.customerName) resolvedName = plainInvoice.customerName;
          if (plainInvoice?.commitmentNonce) commitmentNonce = plainInvoice.commitmentNonce;
        } catch {
          decryptFailed = true;
        }
      }

      if (customerEnvelope?.ciphertextBase64 && customerEnvelope?.ivBase64) {
        try {
          const plainCustomer = await decrypt(customerEnvelope.ciphertextBase64, customerEnvelope.ivBase64);
          if (!resolvedName && plainCustomer?.name) resolvedName = plainCustomer.name;
          if (plainCustomer?.email) resolvedEmail = plainCustomer.email;
        } catch {
          decryptFailed = true;
        }
      }

      let commitmentState = "none";
      if (statement.amountCommitment) {
        if (decryptFailed) {
          commitmentState = "error";
        } else if (commitmentNonce) {
          try {
            const expected = await computeCommitment(statement.totalPaise, commitmentNonce);
            commitmentState =
              expected.toLowerCase() === statement.amountCommitment.toLowerCase()
                ? "verified"
                : "mismatch";
          } catch {
            commitmentState = "mismatch";
          }
        } else {
          commitmentState = "unverified";
        }
      } else if (decryptFailed) {
        commitmentState = "error";
      }

      if (active) {
        setZkState({
          customerName: resolvedName,
          customerEmail: resolvedEmail,
          commitmentState,
        });
      }
    })();

    return () => {
      active = false;
    };
  }, [statement, invoice?.encryptedEnvelope, isUnlocked, decrypt]);

  if (!invoice) return null;

  const customerName =
    zkState.customerName ||
    invoice.displayCustomerName ||
    statement?.customer?.name ||
    invoice.customerNameSnapshot;
  const customerEmail = zkState.customerEmail || statement?.customer?.email || "";

  function commitmentSummaryText() {
    if (!statement?.amountCommitment) return "";
    if (zkState.commitmentState === "verified") return "VERIFIED (browser SHA-256 commitment match)";
    if (zkState.commitmentState === "mismatch") return "MISMATCH (amount or envelope tampered)";
    if (zkState.commitmentState === "locked") return "LOCKED (unlock vault to verify)";
    if (zkState.commitmentState === "error") return "DECRYPT_ERROR (wrong vault passphrase)";
    return "UNVERIFIED (no commitment nonce in envelope)";
  }

  function downloadTextStatement() {
    if (!statement) return;
    const lines = [
      `LEDGERGUARD BILLING STATEMENT`,
      `Statement #: ${statement.statementNumber}`,
      `Workspace:   ${statement.workspaceName} (${statement.workspaceTier})`,
      `Customer:    ${customerName}`,
      ...(customerEmail ? [`Email:       ${customerEmail}`] : []),
      `Period:      ${statement.period}`,
      `Status:      ${statement.status.toUpperCase()}${statement.isOverdue ? " (OVERDUE)" : ""}`,
      `Sent Date:   ${formatDate(statement.sentAt)}`,
      `Due Date:    ${formatDate(statement.dueDate)}`,
      ``,
      `LINE ITEMS`,
      ...(statement.lineItems || []).map(
        (line) => `- ${line.description}: ${line.quantity} ${line.unitLabel} x ${formatMoney(line.unitPricePaise)} = ${formatMoney(line.lineTotalPaise)}`
      ),
      ``,
      `TOTAL:       ${formatMoney(statement.totalPaise)}`,
      ...(statement.paymentReceipt
        ? [
            `PAID RECEIPT: ${statement.paymentReceipt.ledgerEntryId} (${formatDate(statement.paymentReceipt.recordedAt)})`,
          ]
        : []),
      ...(statement.amountCommitment
        ? [
            `COMMITMENT:  ${statement.amountCommitment}`,
            `ZK CHECK:    ${commitmentSummaryText()}`,
          ]
        : []),
    ];
    const blob = new Blob([lines.join("\r\n")], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${statement.statementNumber}.txt`;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center overflow-y-auto p-4 sm:p-6">
      <button
        type="button"
        onClick={onClose}
        aria-label="Close billing statement"
        className="fixed inset-0 bg-forest-950/70 backdrop-blur-sm print:hidden"
      />
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="statement-modal-title"
        className="relative my-auto w-full max-w-2xl overflow-hidden rounded-3xl border border-ivory-300 bg-white shadow-modal print:border-0 print:shadow-none"
      >
        <div className="flex items-center justify-between border-b border-ivory-200 bg-forest-900 px-6 py-4 text-ivory-50 print:bg-white print:text-ink-950">
          <div className="flex items-center gap-3">
            <span className="grid h-10 w-10 place-items-center rounded-xl bg-forest-800 border border-forest-700 text-jade-300 print:hidden">
              <ReceiptText size={19} />
            </span>
            <div>
              <p className="text-[10px] font-bold uppercase tracking-widest text-champagne-300 print:text-ink-500">
                Workspace Billing Statement
              </p>
              <h3 id="statement-modal-title" className="font-display text-base font-extrabold">
                {statement?.statementNumber || `Invoice #${invoice._id.slice(-6)}`}
              </h3>
            </div>
          </div>
          <div className="flex items-center gap-2 print:hidden">
            <button
              type="button"
              onClick={downloadTextStatement}
              disabled={!statement}
              className="inline-flex items-center gap-1.5 rounded-xl border border-forest-700 bg-forest-800 hover:bg-forest-750 px-3 py-1.5 text-xs font-semibold text-ivory-100 transition disabled:opacity-50"
            >
              <Download size={13} /> Download
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              disabled={!statement}
              className="inline-flex items-center gap-1.5 rounded-xl bg-jade-600 hover:bg-jade-500 px-3 py-1.5 text-xs font-bold text-white transition disabled:opacity-50"
            >
              <Printer size={13} /> Print
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-ink-300 hover:bg-forest-800"
              aria-label="Close"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        <div className="space-y-5 p-6 text-xs">
          {loading ? (
            <div className="py-12 text-center text-ink-500">Loading billing statement…</div>
          ) : error ? (
            <div className="flex items-center gap-2 rounded-xl border border-rose-300 bg-rose-50 p-3 text-rose-800" role="alert">
              <AlertCircle size={15} />
              <span>{error}</span>
            </div>
          ) : statement ? (
            <>
              <div className="grid gap-4 rounded-2xl border border-ivory-200 bg-ivory-50 p-4 sm:grid-cols-2">
                <div>
                  <p className="text-[10px] font-bold uppercase tracking-wider text-ink-500">Billed To</p>
                  <p className="mt-1 flex flex-wrap items-center gap-2 text-sm font-bold text-ink-950">
                    <span>{customerName}</span>
                    {statement.customer.encrypted && (
                      <span
                        className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[9px] font-bold uppercase ${
                          zkState.customerName
                            ? "border-jade-300 bg-jade-50 text-jade-800"
                            : "border-champagne-300 bg-champagne-50 text-champagne-800"
                        }`}
                      >
                        {zkState.customerName ? <ShieldCheck size={10} /> : <LockKeyhole size={10} />}
                        {zkState.customerName ? "ZK Decrypted" : "ZK Locked"}
                      </span>
                    )}
                  </p>
                  {customerEmail && (
                    <p className="text-ink-600">{customerEmail}</p>
                  )}
                  <p className="mt-1 font-mono text-[10px] text-ink-400">
                    Customer ID: {statement.customer.id}
                  </p>
                </div>
                <div className="space-y-1 sm:text-right">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-ink-500">Issuer &amp; Cycle</p>
                  <p className="font-semibold text-ink-950">{statement.workspaceName}</p>
                  <p className="font-mono text-ink-700">Cycle: {statement.period} · Status: {statement.status.toUpperCase()}{statement.isOverdue ? " (OVERDUE)" : ""}</p>
                  <p className="text-ink-500">
                    Sent: {formatDate(statement.sentAt)} · Due: {formatDate(statement.dueDate)}
                  </p>
                </div>
              </div>

              <div className="overflow-x-auto rounded-2xl border border-ivory-200">
                <table className="w-full text-left">
                  <thead className="bg-ivory-100 text-[10px] font-bold uppercase tracking-wider text-ink-500">
                    <tr>
                      <th className="px-4 py-2.5">Description</th>
                      <th className="px-4 py-2.5 text-right">Quantity</th>
                      <th className="px-4 py-2.5 text-right">Unit Rate</th>
                      <th className="px-4 py-2.5 text-right">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-ivory-200">
                    {(statement.lineItems || []).map((line, index) => (
                      <tr key={`${statement.invoiceId}-${index}`}>
                        <td className="px-4 py-2.5 font-semibold text-ink-900">{line.description}</td>
                        <td className="px-4 py-2.5 text-right font-mono text-ink-700">
                          {line.quantity} {line.unitLabel}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono text-ink-700">
                          {formatMoney(line.unitPricePaise)}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono font-bold text-ink-950">
                          {formatMoney(line.lineTotalPaise)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="border-t-2 border-ivory-300 bg-ivory-50 font-bold text-ink-950">
                      <td className="px-4 py-3 text-sm" colSpan={3}>Total Amount</td>
                      <td className="px-4 py-3 text-right font-mono text-base text-jade-800">
                        {formatMoney(statement.totalPaise)}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>

              {statement.paymentReceipt && (
                <div className="flex items-start gap-2.5 rounded-xl border border-jade-300 bg-jade-50 p-3 text-jade-900">
                  <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-jade-700" />
                  <div>
                    <p className="font-bold">Payment Settled</p>
                    <p className="mt-0.5 font-mono text-[11px]">
                      Ledger Entry: {statement.paymentReceipt.ledgerEntryId} · {formatMoney(statement.paymentReceipt.amountPaise)} · {formatDate(statement.paymentReceipt.recordedAt)}
                    </p>
                  </div>
                </div>
              )}

              {statement.amountCommitment && (
                <div
                  className={`flex items-start gap-2.5 rounded-xl border p-3 ${
                    zkState.commitmentState === "verified"
                      ? "border-jade-300 bg-jade-50 text-jade-900"
                      : zkState.commitmentState === "mismatch" || zkState.commitmentState === "error"
                      ? "border-rose-300 bg-rose-50 text-rose-900"
                      : zkState.commitmentState === "locked"
                      ? "border-champagne-300 bg-champagne-50 text-champagne-900"
                      : "border-ivory-300 bg-ivory-50 text-ink-700"
                  }`}
                  role="status"
                >
                  {zkState.commitmentState === "verified" ? (
                    <ShieldCheck size={16} className="mt-0.5 shrink-0 text-jade-700" />
                  ) : zkState.commitmentState === "mismatch" || zkState.commitmentState === "error" ? (
                    <ShieldAlert size={16} className="mt-0.5 shrink-0 text-rose-700" />
                  ) : zkState.commitmentState === "locked" ? (
                    <LockKeyhole size={15} className="mt-0.5 shrink-0 text-champagne-700" />
                  ) : (
                    <ShieldCheck size={15} className="mt-0.5 shrink-0 text-jade-700" />
                  )}
                  <div className="min-w-0">
                    <p className="font-semibold">
                      {zkState.commitmentState === "verified"
                        ? "Zero-Knowledge SHA-256 Amount Commitment Verified"
                        : zkState.commitmentState === "mismatch"
                        ? "Amount Commitment Verification Failed"
                        : zkState.commitmentState === "error"
                        ? "Unable to Decrypt Statement Envelope"
                        : zkState.commitmentState === "locked"
                        ? "Zero-Knowledge SHA-256 Amount Commitment (Vault Locked)"
                        : "Zero-Knowledge SHA-256 Amount Commitment"}
                    </p>
                    <p className="mt-0.5 text-[11px] opacity-90">
                      {zkState.commitmentState === "verified"
                        ? "Decrypted nonce and invoice total match the server-stored SHA-256 commitment."
                        : zkState.commitmentState === "mismatch"
                        ? "The invoice total does not match the commitment created with the decrypted nonce."
                        : zkState.commitmentState === "error"
                        ? "Check your workspace vault passphrase to verify this commitment and reveal customer details."
                        : zkState.commitmentState === "locked"
                        ? "Unlock the workspace vault to reveal encrypted customer details and cryptographically verify this commitment."
                        : "Commitment hash stored on server."}
                    </p>
                    <p className="mt-1 break-all font-mono text-[10px] opacity-80">
                      {statement.amountCommitment}
                    </p>
                  </div>
                </div>
              )}
            </>
          ) : null}
        </div>
      </section>
    </div>
  );
}
