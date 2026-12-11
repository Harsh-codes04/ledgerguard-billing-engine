import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowRight,
  Calendar,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Cloud,
  CreditCard,
  Download,
  FileCheck2,
  Lock,
  LockKeyhole,
  Pencil,
  Play,
  Plus,
  Receipt,
  ReceiptText,
  RefreshCw,
  Repeat,
  RotateCcw,
  Search,
  Send,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import { apiRequest } from "../api.js";
import { useAuth } from "../context/AuthContext.jsx";
import { useVault } from "../context/VaultContext.jsx";
import { computeCommitment } from "../crypto/zkVault.js";
import { downloadCsvFile, formatMoney } from "../format.js";
import InvoiceStatementModal from "./InvoiceStatementModal.jsx";
import ReadOnlyRoleNotice, { canManageBilling } from "./ReadOnlyRoleNotice.jsx";

function currentPeriod() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

function adjustPeriod(periodStr, deltaMonths) {
  const [yearStr, monthStr] = periodStr.split("-");
  const year = Number(yearStr);
  const month = Number(monthStr) - 1; // 0-indexed
  const date = new Date(year, month + deltaMonths, 1);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

function formatPeriodLabel(periodStr) {
  if (!periodStr) return "";
  const [yearStr, monthStr] = periodStr.split("-");
  const monthNames = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
  ];
  const monthIndex = Number(monthStr) - 1;
  return `${monthNames[monthIndex] || monthStr} ${yearStr}`;
}

function makeIdempotencyKey() {
  const bytes = window.crypto.getRandomValues(new Uint8Array(24));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function makeHexNonce(bytesCount = 16) {
  const bytes = window.crypto.getRandomValues(new Uint8Array(bytesCount));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function makeSimulatedEventId() {
  return `cld_sim_${makeHexNonce(6)}`;
}

function defaultDueDateInput(days = 15) {
  const target = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
  return target.toISOString().slice(0, 10);
}

function formatDateLabel(value) {
  if (!value) return "—";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return "—";
  return parsed.toLocaleDateString(undefined, { dateStyle: "medium", timeZone: "UTC" });
}

function isInvoiceOverdue(invoice) {
  if (!invoice || invoice.status !== "sent" || !invoice.dueDate) return false;
  return new Date(invoice.dueDate).getTime() < Date.now();
}

function InvoiceStatusPill({ status }) {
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

export default function BillingPanel({
  customers,
  plans,
  invoices,
  subscriptions = [],
  refreshSignal = 0,
  onInvoicesChanged,
  onSubscriptionsChanged,
}) {
  const { user } = useAuth();
  const canManage = canManageBilling(user);
  const { isUnlocked, encrypt, decrypt, blindIndex } = useVault();
  const [period, setPeriod] = useState(currentPeriod);
  const [customerId, setCustomerId] = useState("");
  const [planId, setPlanId] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [subQuantity, setSubQuantity] = useState("1");
  const [usageMode, setUsageMode] = useState("simulator");
  const [meterSource, setMeterSource] = useState("cloudify-api-gateway");
  const [eventId, setEventId] = useState(makeSimulatedEventId);
  const [lastEventPayload, setLastEventPayload] = useState(null);
  const [dueDate, setDueDate] = useState(() => defaultDueDateInput(15));
  const [usageRecords, setUsageRecords] = useState([]);
  const [usageEvents, setUsageEvents] = useState([]);
  const [eventSourceFilter, setEventSourceFilter] = useState("all");
  const [decryptedCustomers, setDecryptedCustomers] = useState({});
  const [decryptedInvoices, setDecryptedInvoices] = useState({});
  const [checkoutInvoice, setCheckoutInvoice] = useState(null);
  const [statementInvoice, setStatementInvoice] = useState(null);
  const [draftToDiscard, setDraftToDiscard] = useState(null);
  const [checkoutMethod, setCheckoutMethod] = useState("upi");
  const [rollbackState, setRollbackState] = useState(null);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const paymentRequestKeys = useRef(new Map());
  const [expandedInvoiceId, setExpandedInvoiceId] = useState("");
  const [invoiceSearch, setInvoiceSearch] = useState("");
  const [invoiceStatus, setInvoiceStatus] = useState("all");
  const [subscriptionStatusFilter, setSubscriptionStatusFilter] = useState("all");
  const [subscriptionToEdit, setSubscriptionToEdit] = useState(null);
  const [editSubQuantity, setEditSubQuantity] = useState("1");
  const [editSubError, setEditSubError] = useState("");
  const [invoiceForDueDate, setInvoiceForDueDate] = useState(null);
  const [dueDateInput, setDueDateInput] = useState("");
  const [dueDateError, setDueDateError] = useState("");

  useEffect(() => {
    if (!subscriptionToEdit && !invoiceForDueDate) return undefined;
    const onKeyDown = (event) => {
      if (event.key === "Escape" && !busy) {
        setSubscriptionToEdit(null);
        setInvoiceForDueDate(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [subscriptionToEdit, invoiceForDueDate, busy]);

  useEffect(() => {
    if (customers.length && !customers.some((customer) => customer._id === customerId)) {
      setCustomerId(customers[0]._id);
    }
  }, [customers, customerId]);

  useEffect(() => {
    if (plans.length && !plans.some((plan) => plan._id === planId)) {
      setPlanId(plans[0]._id);
    }
  }, [plans, planId]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    Promise.all([
      apiRequest(`/api/usage?period=${encodeURIComponent(period)}`),
      apiRequest(`/api/usage/events?period=${encodeURIComponent(period)}`),
    ])
      .then(([usageData, eventsData]) => {
        if (!active) return;
        setUsageRecords(usageData.usageRecords || []);
        setUsageEvents(eventsData.usageEvents || []);
      })
      .catch((requestError) => {
        if (active) setError(requestError.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [period, refreshSignal]);

  useEffect(() => {
    let active = true;
    if (!isUnlocked) {
      setDecryptedCustomers({});
      setDecryptedInvoices({});
      return undefined;
    }

    const encryptedCust = customers.filter((c) => c.encryptedEnvelope?.ciphertextBase64);
    if (encryptedCust.length) {
      Promise.all(
        encryptedCust.map(async (c) => {
          try {
            const plain = await decrypt(c.encryptedEnvelope.ciphertextBase64, c.encryptedEnvelope.ivBase64);
            return [c._id, plain];
          } catch {
            return [c._id, null];
          }
        })
      ).then((entries) => {
        if (active) setDecryptedCustomers(Object.fromEntries(entries));
      });
    }

    const encryptedInv = invoices.filter((inv) => inv.encryptedEnvelope?.ciphertextBase64);
    if (encryptedInv.length) {
      Promise.all(
        encryptedInv.map(async (inv) => {
          try {
            const plain = await decrypt(inv.encryptedEnvelope.ciphertextBase64, inv.encryptedEnvelope.ivBase64);
            return [inv._id, plain];
          } catch {
            return [inv._id, null];
          }
        })
      ).then((entries) => {
        if (active) setDecryptedInvoices(Object.fromEntries(entries));
      });
    }

    return () => { active = false; };
  }, [customers, invoices, isUnlocked, decrypt]);

  const resolvedCustomers = useMemo(() => {
    return customers.map((customer) => {
      const hasEnvelope = Boolean(customer.encryptedEnvelope?.ciphertextBase64);
      const plain = decryptedCustomers[customer._id];
      return {
        ...customer,
        displayName: hasEnvelope ? (plain?.name || "Encrypted Customer (Locked)") : customer.name,
      };
    });
  }, [customers, decryptedCustomers]);

  const customerNameById = useMemo(
    () => new Map(resolvedCustomers.map((customer) => [customer._id, customer.displayName])),
    [resolvedCustomers]
  );

  const selectedCustomer = useMemo(
    () => resolvedCustomers.find((c) => c._id === customerId),
    [resolvedCustomers, customerId]
  );

  const selectedPlan = useMemo(
    () => plans.find((p) => p._id === planId),
    [plans, planId]
  );

  const selectedInvoice = useMemo(
    () => invoices.find((inv) => inv.customerId === customerId && inv.period === period),
    [invoices, customerId, period]
  );

  const resolvedInvoices = useMemo(() => {
    return invoices.map((invoice) => {
      const hasEnvelope = Boolean(invoice.encryptedEnvelope?.ciphertextBase64);
      const plain = decryptedInvoices[invoice._id];
      return {
        ...invoice,
        hasEnvelope,
        isDecrypted: Boolean(plain?.customerName),
        displayCustomerName: hasEnvelope
          ? (plain?.customerName || "Encrypted Customer (Unlock Vault)")
          : invoice.customerNameSnapshot,
      };
    });
  }, [invoices, decryptedInvoices]);

  const filteredInvoices = useMemo(() => {
    const query = invoiceSearch.trim().toLowerCase();
    return resolvedInvoices.filter((invoice) => {
      const matchesSearch =
        !query ||
        `${invoice.displayCustomerName} ${invoice.period} ${invoice._id}`
          .toLowerCase()
          .includes(query);
      const matchesStatus =
        invoiceStatus === "all" ||
        (invoiceStatus === "overdue" ? isInvoiceOverdue(invoice) : invoice.status === invoiceStatus);
      return matchesSearch && matchesStatus;
    });
  }, [resolvedInvoices, invoiceSearch, invoiceStatus]);

  const draftInvoices = useMemo(
    () => resolvedInvoices.filter((invoice) => invoice.status === "draft"),
    [resolvedInvoices]
  );

  const periodDraftInvoices = useMemo(
    () => draftInvoices.filter((invoice) => invoice.period === period),
    [draftInvoices, period]
  );

  const draftInvoicesTotalPaise = useMemo(
    () => draftInvoices.reduce((sum, invoice) => sum + (invoice.totalPaise || 0), 0),
    [draftInvoices]
  );

  const monthTotalPaise = useMemo(() => {
    return usageRecords.reduce(
      (total, record) => total + record.quantity * record.unitPricePaiseSnapshot,
      0
    );
  }, [usageRecords]);

  const selectedCustomerUninvoicedRecords = useMemo(() => {
    return usageRecords.filter((r) => r.customerId === customerId);
  }, [usageRecords, customerId]);

  const selectedCustomerUninvoicedTotal = useMemo(() => {
    return selectedCustomerUninvoicedRecords.reduce(
      (total, record) => total + record.quantity * record.unitPricePaiseSnapshot,
      0
    );
  }, [selectedCustomerUninvoicedRecords]);

  const uninvoicedCustomerSummaries = useMemo(() => {
    const invoicedCustomerIds = new Set(
      invoices.filter((inv) => inv.period === period).map((inv) => inv.customerId)
    );
    const grouped = new Map();
    for (const record of usageRecords) {
      if (record.period !== period || invoicedCustomerIds.has(record.customerId)) continue;
      if (!grouped.has(record.customerId)) {
        grouped.set(record.customerId, {
          customerId: record.customerId,
          customerName: customerNameById.get(record.customerId) || record.customerNameSnapshot,
          lineCount: 0,
          totalPaise: 0,
        });
      }
      const entry = grouped.get(record.customerId);
      entry.lineCount += 1;
      entry.totalPaise += Number(record.quantity || 0) * Number(record.unitPricePaiseSnapshot || 0);
    }
    return [...grouped.values()];
  }, [usageRecords, invoices, period, customerNameById]);

  const uninvoicedPeriodTotalPaise = useMemo(
    () => uninvoicedCustomerSummaries.reduce((sum, item) => sum + item.totalPaise, 0),
    [uninvoicedCustomerSummaries]
  );

  async function addUsage(event) {
    event.preventDefault();
    setError("");
    setSuccess("");
    setBusy(true);
    try {
      if (usageMode === "simulator") {
        const payload = {
          eventId: eventId.trim(),
          source: meterSource,
          customerId,
          planId,
          period,
          quantity: Number(quantity),
          simulated: true,
        };
        const data = await apiRequest("/api/usage/ingest", {
          method: "POST",
          body: payload,
        });
        setLastEventPayload(payload);
        if (data.usageRecord) {
          setUsageRecords((current) => {
            const exists = current.some((item) => item._id === data.usageRecord._id);
            return exists
              ? current.map((item) => (item._id === data.usageRecord._id ? data.usageRecord : item))
              : [data.usageRecord, ...current];
          });
        }
        if (data.usageEvent) {
          setUsageEvents((current) => {
            const exists = current.some((item) => item._id === data.usageEvent._id);
            return exists ? current : [data.usageEvent, ...current];
          });
        }
        if (data.replayed) {
          setSuccess(
            `Idempotent replay verified: event “${data.usageEvent.eventId}” was already recorded, so period quantity stayed at ${data.usageRecord?.quantity ?? payload.quantity} ${data.usageEvent.unitLabelSnapshot}.`
          );
        } else {
          setSuccess(
            `Simulated Cloudify event “${data.usageEvent.eventId}” ingested (+${data.usageEvent.quantity} ${data.usageEvent.unitLabelSnapshot}; cycle total is now ${data.usageRecord.quantity}).`
          );
          setEventId(makeSimulatedEventId());
        }
      } else {
        const data = await apiRequest("/api/usage", {
          method: "POST",
          body: { customerId, planId, period, quantity: Number(quantity) },
        });
        setUsageRecords((current) => [data.usageRecord, ...current]);
        setSuccess(`Usage logged for ${data.usageRecord.customerNameSnapshot} (${data.usageRecord.quantity} ${data.usageRecord.unitLabelSnapshot}).`);
      }
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  function replayLastSimulatedEvent() {
    if (!lastEventPayload) return;
    setMeterSource(lastEventPayload.source);
    setCustomerId(lastEventPayload.customerId);
    setPlanId(lastEventPayload.planId);
    setQuantity(String(lastEventPayload.quantity));
    setEventId(lastEventPayload.eventId);
  }

  async function simulateCloudifyBurst() {
    setError("");
    setSuccess("");
    setBusy(true);
    try {
      const baseQty = Math.max(1, Number.parseInt(quantity, 10) || 1);
      const sources = ["cloudify-api-gateway", "cloudify-storage", meterSource];
      const events = sources.map((sourceName, index) => ({
        eventId: makeSimulatedEventId(),
        source: sourceName,
        customerId,
        planId,
        period,
        quantity: baseQty * (index + 1),
        simulated: true,
      }));
      const data = await apiRequest("/api/usage/ingest-batch", {
        method: "POST",
        body: { events },
      });
      if (data.usageRecords?.length) {
        setUsageRecords((current) => {
          const byId = new Map(current.map((item) => [item._id, item]));
          for (const rec of data.usageRecords) byId.set(rec._id, rec);
          return [...byId.values()];
        });
      }
      if (data.usageEvents?.length) {
        setUsageEvents((current) => [...data.usageEvents.slice().reverse(), ...current]);
      }
      setEventId(makeSimulatedEventId());
      setSuccess(
        `Cloudify burst batch processed: ${data.ingestedCount} ingested, ${data.replayedCount} replayed, ${data.rejectedCount} rejected.`
      );
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  const filteredUsageEvents = useMemo(() => {
    if (eventSourceFilter === "all") return usageEvents;
    return usageEvents.filter((ev) => ev.source === eventSourceFilter);
  }, [usageEvents, eventSourceFilter]);

  function exportUsageEventsCsv() {
    const headings = ["Event ID", "Source", "Customer", "Plan", "Period", "Quantity", "Unit", "Simulated", "Received At"];
    const rows = filteredUsageEvents.map((ev) => [
      ev.eventId,
      ev.source,
      customerNameById.get(ev.customerId) || ev.customerNameSnapshot,
      ev.planNameSnapshot,
      ev.period,
      ev.quantity,
      ev.unitLabelSnapshot,
      ev.simulated ? "YES" : "NO",
      ev.receivedAt || "",
    ]);
    downloadCsvFile({
      filename: `ledgerguard-usage-events-${period}-${eventSourceFilter}.csv`,
      headings,
      rows,
    });
  }

  async function removeUsage(record) {
    setError("");
    setSuccess("");
    try {
      await apiRequest(`/api/usage/${record._id}`, { method: "DELETE" });
      setUsageRecords((current) => current.filter((item) => item._id !== record._id));
      setSuccess("Metered usage record removed.");
    } catch (requestError) {
      setError(requestError.message);
    }
  }

  async function buildZkInvoiceFields({ customerName, targetPeriod, totalPaise, lineCount }) {
    const commitmentNonce = makeHexNonce(16);
    const amountCommitment = await computeCommitment(totalPaise, commitmentNonce);
    const encryptedEnvelopePayload = await encrypt({
      customerName,
      period: targetPeriod,
      commitmentNonce,
      totalPaise,
      lineCount,
    });
    const hmacIndex = await blindIndex(customerName);
    return {
      amountCommitment,
      encryptedEnvelope: {
        version: 1,
        ciphertextBase64: encryptedEnvelopePayload.ciphertextBase64,
        ivBase64: encryptedEnvelopePayload.ivBase64,
        blindIndex: hmacIndex,
      },
    };
  }

  async function generateInvoice() {
    setError("");
    setSuccess("");
    setBusy(true);
    try {
      let encryptedFields = {};
      if (isUnlocked && selectedCustomer) {
        encryptedFields = await buildZkInvoiceFields({
          customerName: selectedCustomer.displayName,
          targetPeriod: period,
          totalPaise: selectedCustomerUninvoicedTotal,
          lineCount: selectedCustomerUninvoicedRecords.length,
        });
      }
      const data = await apiRequest("/api/invoices", {
        method: "POST",
        body: { customerId, period, ...(dueDate ? { dueDate } : {}), ...encryptedFields },
      });
      onInvoicesChanged([data.invoice, ...invoices]);
      setSuccess(
        isUnlocked
          ? `Zero-knowledge draft invoice generated for ${selectedCustomer?.displayName || "customer"} (${period}) with AES-GCM envelope & SHA-256 commitment.`
          : `Draft invoice generated for ${data.invoice.customerNameSnapshot} (${period}) totaling ${formatMoney(data.invoice.totalPaise)}.`
      );
      setExpandedInvoiceId(data.invoice._id);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function generateBatchInvoices() {
    if (!uninvoicedCustomerSummaries.length) return;
    setError("");
    setSuccess("");
    setBusy(true);
    try {
      const zkMetadata = isUnlocked
        ? await Promise.all(
            uninvoicedCustomerSummaries.map(async (item) => ({
              customerId: item.customerId,
              ...(await buildZkInvoiceFields({
                customerName: item.customerName,
                targetPeriod: period,
                totalPaise: item.totalPaise,
                lineCount: item.lineCount,
              })),
            }))
          )
        : undefined;

      const data = await apiRequest("/api/invoices/generate-batch", {
        method: "POST",
        body: {
          period,
          ...(dueDate ? { dueDate } : {}),
          ...(zkMetadata?.length ? { zkMetadata } : {}),
        },
      });

      if (data.invoices?.length) {
        const createdIds = new Set(data.invoices.map((inv) => inv._id));
        onInvoicesChanged([...data.invoices, ...invoices.filter((inv) => !createdIds.has(inv._id))]);
      }

      if (data.createdCount > 0) {
        const skippedNote = data.skippedCount ? `, ${data.skippedCount} skipped` : "";
        setSuccess(
          `Compiled ${data.createdCount} ${isUnlocked ? "zero-knowledge " : ""}draft invoice${data.createdCount === 1 ? "" : "s"} for ${period} totaling ${formatMoney(data.totalPaise)}${skippedNote}.`
        );
      } else {
        setSuccess(`All customers with usage in ${period} already have invoices (${data.skippedCount} skipped).`);
      }
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function createSubscription(event) {
    event.preventDefault();
    setError("");
    setSuccess("");
    setBusy(true);
    try {
      const data = await apiRequest("/api/subscriptions", {
        method: "POST",
        body: {
          customerId,
          planId,
          includedQuantity: Number(subQuantity),
          startPeriod: period,
        },
      });
      onSubscriptionsChanged?.([data.subscription, ...subscriptions]);
      setSuccess(`Active monthly subscription created for ${selectedCustomer?.displayName || data.subscription.customerNameSnapshot}.`);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function updateSubscriptionStatus(subscription, status) {
    setError("");
    setSuccess("");
    setBusy(true);
    try {
      const data = await apiRequest(`/api/subscriptions/${subscription._id}/status`, {
        method: "PATCH",
        body: { status },
      });
      onSubscriptionsChanged?.(
        subscriptions.map((item) => (item._id === subscription._id ? data.subscription : item))
      );
      setSuccess(`Subscription updated to ${status}.`);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  function openEditSubscriptionModal(subscription) {
    setEditSubError("");
    setSuccess("");
    setSubscriptionToEdit(subscription);
    setEditSubQuantity(String(subscription.includedQuantity || 1));
  }

  async function saveSubscriptionQuantity(event) {
    event.preventDefault();
    if (!subscriptionToEdit) return;
    setEditSubError("");
    setSuccess("");
    const parsedQty = Number(editSubQuantity);
    if (!Number.isSafeInteger(parsedQty) || parsedQty < 1 || parsedQty > 100_000_000) {
      setEditSubError("Enter a whole monthly quantity greater than zero.");
      return;
    }

    setBusy(true);
    try {
      const data = await apiRequest(`/api/subscriptions/${subscriptionToEdit._id}`, {
        method: "PATCH",
        body: { includedQuantity: parsedQty },
      });
      onSubscriptionsChanged?.(
        subscriptions.map((item) => (item._id === subscriptionToEdit._id ? data.subscription : item))
      );
      const resolvedCustomer =
        customerNameById.get(subscriptionToEdit.customerId) || subscriptionToEdit.customerNameSnapshot;
      setSubscriptionToEdit(null);
      setSuccess(
        `Updated ${resolvedCustomer} · ${data.subscription.planNameSnapshot} to ${data.subscription.includedQuantity} ${data.subscription.unitLabelSnapshot}/mo.`
      );
    } catch (requestError) {
      setEditSubError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  const filteredSubscriptions = useMemo(() => {
    if (subscriptionStatusFilter === "all") return subscriptions;
    return subscriptions.filter((sub) => sub.status === subscriptionStatusFilter);
  }, [subscriptions, subscriptionStatusFilter]);

  function exportSubscriptionsCsv() {
    const headings = [
      "Subscription ID",
      "Customer",
      "Plan",
      "Monthly Quantity",
      "Unit",
      "Unit Price (INR)",
      "Monthly Estimate (INR)",
      "Status",
      "Start Period",
      "Last Billed Period",
    ];
    const rows = filteredSubscriptions.map((sub) => [
      sub._id,
      customerNameById.get(sub.customerId) || sub.customerNameSnapshot,
      sub.planNameSnapshot,
      sub.includedQuantity,
      sub.unitLabelSnapshot,
      (Number(sub.unitPricePaiseSnapshot || 0) / 100).toFixed(2),
      ((Number(sub.includedQuantity || 0) * Number(sub.unitPricePaiseSnapshot || 0)) / 100).toFixed(2),
      sub.status,
      sub.startPeriod || "",
      sub.lastBilledPeriod || "",
    ]);
    downloadCsvFile({
      filename: `ledgerguard-subscriptions-${subscriptionStatusFilter}-${new Date().toISOString().slice(0, 10)}.csv`,
      headings,
      rows,
    });
  }

  async function runRecurringCycle() {
    setError("");
    setSuccess("");
    setBusy(true);
    try {
      const summary = await apiRequest("/api/subscriptions/run-cycle", {
        method: "POST",
        body: { period },
      });
      const [usageData, eventsData, subsData] = await Promise.all([
        apiRequest(`/api/usage?period=${encodeURIComponent(period)}`),
        apiRequest(`/api/usage/events?period=${encodeURIComponent(period)}`),
        apiRequest("/api/subscriptions"),
      ]);
      setUsageRecords(usageData.usageRecords || []);
      setUsageEvents(eventsData.usageEvents || []);
      onSubscriptionsChanged?.(subsData.subscriptions || []);
      setSuccess(
        `Recurring cycle ${period}: ${summary.billedCount} subscription(s) billed, ${summary.skippedCount} skipped (already billed or locked).`
      );
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function simulateTransactionRollback(invoice) {
    setError("");
    setSuccess("");
    setRollbackState(null);
    setBusy(true);
    try {
      const data = await apiRequest(`/api/invoices/${invoice._id}/simulate-rollback`, {
        method: "POST",
        body: {},
      });
      setRollbackState(data);
      if (data.invoice) {
        onInvoicesChanged(
          invoices.map((item) => (item._id === invoice._id ? data.invoice : item))
        );
      }
      setSuccess(data.message);
    } catch (requestError) {
      setRollbackState({ rolledBack: false, message: requestError.message });
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function advanceInvoice(invoice) {
    const nextStatus = invoice.status === "draft" ? "sent" : "paid";
    setError("");
    setSuccess("");
    setBusy(true);
    try {
      let requestKey;
      if (nextStatus === "paid") {
        requestKey = paymentRequestKeys.current.get(invoice._id);
        if (!requestKey) {
          requestKey = makeIdempotencyKey();
          paymentRequestKeys.current.set(invoice._id, requestKey);
        }
      }
      const data = await apiRequest(`/api/invoices/${invoice._id}/status`, {
        method: "PATCH",
        headers: requestKey ? { "Idempotency-Key": requestKey } : undefined,
        body: { status: nextStatus },
      });
      if (nextStatus === "paid") paymentRequestKeys.current.delete(invoice._id);
      onInvoicesChanged(
        invoices.map((item) => (item._id === invoice._id ? data.invoice : item))
      );
      setCheckoutInvoice((current) => (current?._id === invoice._id ? null : current));
      setSuccess(`Invoice for ${invoice.displayCustomerName || invoice.customerNameSnapshot} marked as ${nextStatus}.`);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function sendBatchInvoices(targetPeriod = "") {
    setError("");
    setSuccess("");
    setBusy(true);
    try {
      const data = await apiRequest("/api/invoices/send-batch", {
        method: "POST",
        body: targetPeriod ? { period: targetPeriod } : {},
      });
      if (data.invoices?.length) {
        const sentById = new Map(data.invoices.map((inv) => [inv._id, inv]));
        onInvoicesChanged(invoices.map((item) => sentById.get(item._id) || item));
      }
      if (data.sentCount > 0) {
        const scopeLabel = targetPeriod ? ` for ${targetPeriod}` : "";
        setSuccess(
          `Issued ${data.sentCount} draft invoice${data.sentCount === 1 ? "" : "s"}${scopeLabel} totaling ${formatMoney(data.totalPaise)}.`
        );
      } else {
        setSuccess("No draft invoices were available to issue.");
      }
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function confirmDiscardDraft() {
    if (!draftToDiscard) return;
    setError("");
    setSuccess("");
    setBusy(true);
    try {
      await apiRequest(`/api/invoices/${draftToDiscard._id}`, {
        method: "DELETE",
      });
      onInvoicesChanged(invoices.filter((item) => item._id !== draftToDiscard._id));
      if (expandedInvoiceId === draftToDiscard._id) setExpandedInvoiceId("");
      setSuccess(
        `Draft invoice for ${draftToDiscard.displayCustomerName || draftToDiscard.customerNameSnapshot} (${draftToDiscard.period}) discarded. Billing period unlocked.`
      );
      setDraftToDiscard(null);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  function openDueDateModal(invoice) {
    setDueDateError("");
    setSuccess("");
    setInvoiceForDueDate(invoice);
    setDueDateInput(
      invoice?.dueDate ? new Date(invoice.dueDate).toISOString().slice(0, 10) : defaultDueDateInput(15)
    );
  }

  async function saveInvoiceDueDate(event) {
    event.preventDefault();
    if (!invoiceForDueDate) return;
    setDueDateError("");
    setSuccess("");
    const cleanDate = String(dueDateInput || "").trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) {
      setDueDateError("Choose a valid due date in YYYY-MM-DD format.");
      return;
    }

    setBusy(true);
    try {
      const data = await apiRequest(`/api/invoices/${invoiceForDueDate._id}/due-date`, {
        method: "PATCH",
        body: { dueDate: cleanDate },
      });
      onInvoicesChanged(
        invoices.map((item) => (item._id === invoiceForDueDate._id ? data.invoice : item))
      );
      const targetName = invoiceForDueDate.displayCustomerName || invoiceForDueDate.customerNameSnapshot;
      setInvoiceForDueDate(null);
      setSuccess(`Updated due date for ${targetName} (${data.invoice.period}) to ${formatDateLabel(data.invoice.dueDate)}.`);
    } catch (requestError) {
      setDueDateError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  function exportInvoices() {
    const headings = ["Invoice ID", "Customer", "Billing period", "Status", "Overdue", "Due date", "Total (INR)", "ZK Encrypted", "Line items"];
    const rows = filteredInvoices.map((invoice) => [
      invoice._id,
      invoice.displayCustomerName,
      invoice.period,
      invoice.status,
      isInvoiceOverdue(invoice) ? "YES" : "NO",
      invoice.dueDate ? new Date(invoice.dueDate).toISOString().slice(0, 10) : "",
      (invoice.totalPaise / 100).toFixed(2),
      invoice.hasEnvelope ? "YES" : "NO",
      (invoice.lineItems || [])
        .map((line) => `${line.description}: ${line.quantity} ${line.unitLabel}`)
        .join("; "),
    ]);
    downloadCsvFile({
      filename: `ledgerguard-invoices-${period}-${new Date().toISOString().slice(0, 10)}.csv`,
      headings,
      rows,
    });
  }

  return (
    <section className="space-y-7">
      {/* Period Selector Executive Toolbar */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-4 rounded-2xl border border-ivory-300 bg-white p-4 sm:px-6 shadow-card">
        <div className="flex items-center gap-3">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-forest-900 text-ivory-50">
            <Calendar size={18} />
          </span>
          <div>
            <p className="text-[10px] font-extrabold uppercase tracking-widest text-ink-500 font-display">
              Active Billing Cycle
            </p>
            <p className="font-display font-extrabold text-base text-ink-950">
              {formatPeriodLabel(period)}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Quick previous/next month buttons */}
          <div className="flex items-center rounded-xl border border-ivory-300 bg-ivory-50 p-1">
            <button
              type="button"
              onClick={() => setPeriod(adjustPeriod(period, -1))}
              className="rounded-lg p-1.5 text-ink-600 hover:bg-white hover:text-ink-950 transition"
              title="Previous Month"
              aria-label="Previous Month"
            >
              <ChevronLeft size={16} />
            </button>
            <input
              type="month"
              aria-label="Select billing cycle month"
              value={period}
              onChange={(event) => setPeriod(event.target.value)}
              className="border-0 bg-transparent px-2.5 py-1 text-xs font-semibold text-ink-900 outline-none cursor-pointer"
              required
            />
            <button
              type="button"
              onClick={() => setPeriod(adjustPeriod(period, 1))}
              className="rounded-lg p-1.5 text-ink-600 hover:bg-white hover:text-ink-950 transition"
              title="Next Month"
              aria-label="Next Month"
            >
              <ChevronRight size={16} />
            </button>
          </div>

          <button
            type="button"
            onClick={() => setPeriod(currentPeriod())}
            className="rounded-xl border border-ivory-300 bg-white px-3 py-1.5 text-xs font-semibold text-ink-700 hover:bg-ivory-200 transition shadow-sm"
          >
            Current Month
          </button>
        </div>
      </div>

      {/* Notice Banner */}
      {!canManage && (
        <ReadOnlyRoleNotice
          role={user?.role}
          summary={
            <>
              inspect metered usage, recurring subscriptions, invoices, and printable statements, while logging usage, running billing cycles, generating invoices, and recording payments requires{" "}
              <span className="font-mono">OrgAdmin</span> or <span className="font-mono">BillingManager</span>.
            </>
          }
        />
      )}

      {(error || success) && (
        <div
          className={`flex items-start justify-between gap-3 rounded-2xl border p-4 text-sm ${
            error
              ? "border-rose-300 bg-rose-50 text-rose-800"
              : "border-jade-300 bg-jade-50 text-jade-800"
          }`}
          role="status"
        >
          <div className="flex items-center gap-2">
            {error ? (
              <AlertCircle size={16} className="shrink-0 text-rose-700" />
            ) : (
              <Check size={16} className="shrink-0 text-jade-700" />
            )}
            <span>{error || success}</span>
          </div>
          <button
            type="button"
            onClick={() => {
              setError("");
              setSuccess("");
            }}
            className="text-ink-400 hover:text-ink-700"
            aria-label="Dismiss notice"
          >
            <X size={15} />
          </button>
        </div>
      )}

      {/* SECTION 1: Metered Usage Ledger & Entry */}
      <div className={`grid items-start gap-6 ${canManage ? "xl:grid-cols-[minmax(320px,0.8fr)_minmax(0,1.4fr)]" : ""}`}>
        {/* Record Billable Usage / Cloudify Metering Simulator Form */}
        {canManage && (
        <form
          className="rounded-2xl border border-ivory-300 bg-white p-5 sm:p-6 shadow-card"
          onSubmit={addUsage}
        >
          <div className="mb-4 flex items-center justify-between gap-2">
            <div className="grid h-10 w-10 place-items-center rounded-xl bg-champagne-50 border border-champagne-200 text-champagne-700">
              {usageMode === "simulator" ? <Cloud size={19} strokeWidth={2.2} /> : <Plus size={19} strokeWidth={2.2} />}
            </div>
            <div className="flex items-center rounded-xl border border-ivory-300 bg-ivory-50 p-1 text-[11px]">
              <button
                type="button"
                onClick={() => setUsageMode("simulator")}
                className={`rounded-lg px-2.5 py-1 font-semibold transition ${
                  usageMode === "simulator"
                    ? "bg-white text-ink-950 shadow-sm"
                    : "text-ink-500 hover:text-ink-800"
                }`}
              >
                Cloudify Simulator
              </button>
              <button
                type="button"
                onClick={() => setUsageMode("manual")}
                className={`rounded-lg px-2.5 py-1 font-semibold transition ${
                  usageMode === "manual"
                    ? "bg-white text-ink-950 shadow-sm"
                    : "text-ink-500 hover:text-ink-800"
                }`}
              >
                Manual Entry
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-display text-base font-bold text-ink-950">
              {usageMode === "simulator" ? "Cloudify Metering Simulator" : "Record Billable Usage"}
            </h2>
            {usageMode === "simulator" && (
              <span className="rounded-full border border-champagne-300 bg-champagne-50 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-champagne-800">
                Simulator
              </span>
            )}
          </div>
          <p className="mt-1 text-xs text-ink-500 leading-relaxed">
            {usageMode === "simulator"
              ? `Simulate idempotent metered events from Cloudify Storage or API Gateway for ${formatPeriodLabel(period)} without external Cloudify credentials.`
              : `Record metered consumption for ${formatPeriodLabel(period)}. The plan’s price is snapshotted immediately.`}
          </p>

          <div className="mt-5 space-y-4">
            {usageMode === "simulator" && (
              <>
                <div>
                  <label
                    className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-ink-600"
                    htmlFor="meterSource"
                  >
                    Cloudify Source Service <span className="text-rose-500">*</span>
                  </label>
                  <select
                    id="meterSource"
                    value={meterSource}
                    onChange={(event) => setMeterSource(event.target.value)}
                    className="w-full rounded-xl border border-ivory-300 bg-ivory-50 px-3.5 py-2.5 text-sm text-ink-900 outline-none transition focus:border-jade-600 focus:bg-white focus:ring-2 focus:ring-jade-500/20"
                  >
                    <option value="cloudify-api-gateway">Cloudify API Gateway (calls)</option>
                    <option value="cloudify-storage">Cloudify Object Storage (GB-month)</option>
                  </select>
                </div>

                <div>
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <label
                      className="block text-xs font-semibold uppercase tracking-wider text-ink-600"
                      htmlFor="usageEventId"
                    >
                      Idempotent Event ID <span className="text-rose-500">*</span>
                    </label>
                    <div className="flex items-center gap-2">
                      {lastEventPayload && (
                        <button
                          type="button"
                          onClick={replayLastSimulatedEvent}
                          className="inline-flex items-center gap-1 text-[11px] font-semibold text-champagne-800 hover:underline"
                          title="Reuse last ingested event ID to test idempotent replay"
                        >
                          <RotateCcw size={11} /> Replay last
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setEventId(makeSimulatedEventId())}
                        className="inline-flex items-center gap-1 text-[11px] font-semibold text-jade-700 hover:underline"
                      >
                        <RefreshCw size={11} /> New ID
                      </button>
                    </div>
                  </div>
                  <input
                    id="usageEventId"
                    type="text"
                    minLength="8"
                    maxLength="128"
                    value={eventId}
                    onChange={(event) => setEventId(event.target.value)}
                    required
                    className="w-full rounded-xl border border-ivory-300 bg-ivory-50 px-3.5 py-2 text-xs font-mono text-ink-900 outline-none transition focus:border-jade-600 focus:bg-white focus:ring-2 focus:ring-jade-500/20"
                  />
                </div>
              </>
            )}
            <div>
              <label
                className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-ink-600"
                htmlFor="usageCustomer"
              >
                Customer Account <span className="text-rose-500">*</span>
              </label>
              <select
                id="usageCustomer"
                value={customerId}
                onChange={(event) => setCustomerId(event.target.value)}
                required
                disabled={!customers.length}
                className="w-full rounded-xl border border-ivory-300 bg-ivory-50 px-3.5 py-2.5 text-sm text-ink-900 outline-none transition focus:border-jade-600 focus:bg-white focus:ring-2 focus:ring-jade-500/20 disabled:opacity-60"
              >
                {!customers.length && <option value="">No customers found — add one first</option>}
                {resolvedCustomers.map((c) => (
                  <option key={c._id} value={c._id}>
                    {c.displayName}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-ink-600"
                htmlFor="usagePlan"
              >
                Billing Plan <span className="text-rose-500">*</span>
              </label>
              <select
                id="usagePlan"
                value={planId}
                onChange={(event) => setPlanId(event.target.value)}
                required
                disabled={!plans.length}
                className="w-full rounded-xl border border-ivory-300 bg-ivory-50 px-3.5 py-2.5 text-sm text-ink-900 outline-none transition focus:border-jade-600 focus:bg-white focus:ring-2 focus:ring-jade-500/20 disabled:opacity-60"
              >
                {!plans.length && <option value="">No plans found — create one first</option>}
                {plans.map((p) => (
                  <option key={p._id} value={p._id}>
                    {p.name} · {formatMoney(p.unitPricePaise)} / {p.unitLabel}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-ink-600"
                htmlFor="usageQuantity"
              >
                Quantity Units <span className="text-rose-500">*</span>
              </label>
              <input
                id="usageQuantity"
                type="number"
                min="1"
                step="1"
                value={quantity}
                onChange={(event) => setQuantity(event.target.value)}
                required
                className="w-full rounded-xl border border-ivory-300 bg-ivory-50 px-3.5 py-2.5 text-sm font-mono text-ink-900 outline-none transition focus:border-jade-600 focus:bg-white focus:ring-2 focus:ring-jade-500/20"
              />
            </div>

            {/* Live calculation preview */}
            {selectedPlan && Number(quantity) > 0 && (
              <div className="rounded-xl border border-ivory-200 bg-ivory-50 p-3 text-xs text-ink-600">
                <div className="flex items-center justify-between">
                  <span>Unit price:</span>
                  <span className="font-mono font-semibold text-ink-900">
                    {formatMoney(selectedPlan.unitPricePaise)} / {selectedPlan.unitLabel}
                  </span>
                </div>
                <div className="mt-1 flex items-center justify-between border-t border-ivory-200 pt-1 text-ink-900 font-bold">
                  <span>Calculated row total:</span>
                  <span className="font-mono text-jade-800">
                    {formatMoney(Number(quantity) * selectedPlan.unitPricePaise)}
                  </span>
                </div>
              </div>
            )}

            {selectedInvoice && (
              <div className="rounded-xl border border-champagne-300 bg-champagne-50 p-3 text-xs text-champagne-900 leading-relaxed">
                <span className="font-bold">Notice:</span> A draft invoice already exists for this customer in {period}. Generating invoices locks usage from further modifications.
              </div>
            )}

            <button
              className="mt-2 flex w-full items-center justify-center gap-2 rounded-xl bg-forest-900 hover:bg-forest-850 px-4 py-2.5 text-xs font-bold text-ivory-100 transition shadow-sm disabled:cursor-not-allowed disabled:opacity-60"
              type="submit"
              disabled={
                busy ||
                !customers.length ||
                !plans.length ||
                Boolean(selectedInvoice)
              }
            >
              {selectedInvoice
                ? "Invoice Already Generated"
                : busy
                ? usageMode === "simulator"
                  ? "Ingesting Event…"
                  : "Recording Usage…"
                : usageMode === "simulator"
                ? "Send Simulated Usage Event"
                : "Log Usage Record"}
            </button>
            {usageMode === "simulator" && (
              <button
                type="button"
                onClick={simulateCloudifyBurst}
                disabled={busy || !customers.length || !plans.length || Boolean(selectedInvoice)}
                className="flex w-full items-center justify-center gap-2 rounded-xl border border-champagne-300 bg-champagne-50 hover:bg-champagne-100 px-4 py-2 text-xs font-bold text-champagne-900 transition disabled:cursor-not-allowed disabled:opacity-60"
              >
                <Cloud size={13} />
                Simulate Burst (3 Cloudify Events)
              </button>
            )}
          </div>
        </form>
        )}

        {/* Logged Usage for Period Table */}
        <section className="rounded-2xl border border-ivory-300 bg-white p-5 sm:p-6 shadow-card space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-ivory-200 pb-4">
            <div>
              <p className="text-[10px] font-extrabold uppercase tracking-widest text-ink-500 font-display">
                Cycle Metered Items
              </p>
              <h2 className="mt-0.5 font-display text-base font-bold text-ink-950">
                Logged Usage for {formatPeriodLabel(period)}
              </h2>
            </div>
            <span className="rounded-full bg-ivory-200 px-2.5 py-0.5 text-xs font-bold text-ink-700">
              {usageRecords.length} record{usageRecords.length === 1 ? "" : "s"}
            </span>
          </div>

          {loading ? (
            <div className="py-12 text-center">
              <div className="mx-auto h-7 w-7 animate-spin rounded-full border-2 border-ivory-400 border-t-jade-600" />
              <p className="mt-3 text-xs text-ink-500">Loading period usage…</p>
            </div>
          ) : usageRecords.length > 0 ? (
            <div className="divide-y divide-ivory-200 max-h-[360px] overflow-y-auto pr-1">
              {usageRecords.map((record) => {
                const isLocked = invoices.some(
                  (inv) =>
                    inv.customerId === record.customerId &&
                    inv.period === record.period
                );
                const subtotal =
                  record.quantity * record.unitPricePaiseSnapshot;

                return (
                  <article
                    key={record._id}
                    className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-2 last:pb-1"
                  >
                    <div className="min-w-0">
                      <p className="font-semibold text-sm text-ink-950 truncate">
                        {customerNameById.get(record.customerId) || record.customerNameSnapshot}{" "}
                        <span className="font-normal text-xs text-ink-500">
                          · {record.planNameSnapshot}
                        </span>
                      </p>
                      <p className="text-xs text-ink-500 flex items-center gap-1.5 mt-0.5">
                        <span className="font-mono text-ink-700 font-medium">
                          {record.quantity} {record.unitLabelSnapshot}
                        </span>
                        <span>×</span>
                        <span className="font-mono text-ink-600">
                          {formatMoney(record.unitPricePaiseSnapshot)}
                        </span>
                      </p>
                    </div>

                    <div className="flex items-center gap-3">
                      <span className="font-mono font-bold text-sm text-ink-950">
                        {formatMoney(subtotal)}
                      </span>

                      {isLocked ? (
                        <span
                          className="grid h-8 w-8 place-items-center rounded-lg bg-ivory-200 text-ink-400"
                          title="Locked by invoice"
                        >
                          <Lock size={14} />
                        </span>
                      ) : canManage ? (
                        <button
                          className="grid h-8 w-8 place-items-center rounded-lg text-ink-400 hover:bg-rose-50 hover:text-rose-600 transition"
                          type="button"
                          onClick={() => removeUsage(record)}
                          title="Remove usage record"
                          aria-label="Remove usage record"
                        >
                          <Trash2 size={14} />
                        </button>
                      ) : null}
                    </div>
                  </article>
                );
              })}
            </div>
          ) : (
            <div className="py-12 text-center">
              <div className="mx-auto grid h-10 w-10 place-items-center rounded-2xl bg-ivory-200 text-ink-400">
                <Receipt size={18} />
              </div>
              <p className="mt-3 text-xs font-semibold text-ink-800">
                No metered usage logged for {formatPeriodLabel(period)}
              </p>
              <p className="mt-1 text-[11px] text-ink-500 max-w-xs mx-auto">
                Select a customer and billing plan on the left to record usage units.
              </p>
            </div>
          )}

          {/* Period total & invoice generator CTA */}
          <div className="border-t border-ivory-200 pt-4 space-y-3">
            <div className="flex items-center justify-between text-xs text-ink-600">
              <span>Total period metered consumption:</span>
              <strong className="font-mono text-sm text-ink-950">
                {formatMoney(monthTotalPaise)}
              </strong>
            </div>

            {canManage && selectedCustomer && (
              <div className="rounded-xl border border-ivory-200 bg-ivory-50 p-3 flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-3">
                <div className="text-xs">
                  <p className="font-semibold text-ink-900">
                    Selected Customer: {selectedCustomer.displayName}
                  </p>
                  <p className="text-ink-500 text-[11px]">
                    {selectedCustomerUninvoicedRecords.length} metered item{selectedCustomerUninvoicedRecords.length === 1 ? "" : "s"} logged ({formatMoney(selectedCustomerUninvoicedTotal)})
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <label className="flex items-center gap-1.5 text-[11px] font-semibold text-ink-600">
                    <span>Due:</span>
                    <input
                      type="date"
                      aria-label="Invoice due date"
                      value={dueDate}
                      onChange={(event) => setDueDate(event.target.value)}
                      disabled={Boolean(selectedInvoice) && uninvoicedCustomerSummaries.length === 0}
                      className="rounded-lg border border-ivory-300 bg-white px-2 py-1 text-xs font-mono text-ink-900 outline-none focus:border-jade-600 disabled:opacity-60"
                    />
                  </label>
                  <button
                    type="button"
                    onClick={generateInvoice}
                    disabled={
                      busy ||
                      !selectedCustomerUninvoicedRecords.length ||
                      Boolean(selectedInvoice)
                    }
                    className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-jade-600 hover:bg-jade-500 px-3.5 py-2 text-xs font-bold text-white transition disabled:cursor-not-allowed disabled:opacity-50 shadow-sm shrink-0"
                  >
                    <FileCheck2 size={14} />
                    {selectedInvoice
                      ? `Invoice Created (${formatMoney(selectedInvoice.totalPaise)})`
                      : busy
                      ? "Generating…"
                      : `Generate Invoice (${formatMoney(selectedCustomerUninvoicedTotal)})`}
                  </button>
                </div>
              </div>
            )}

            {canManage && uninvoicedCustomerSummaries.length > 0 && (
              <div className="rounded-xl border border-jade-200 bg-jade-50/60 p-3 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
                <div className="text-xs">
                  <p className="font-semibold text-jade-950">
                    Batch Draft Compilation ({period})
                  </p>
                  <p className="text-[11px] text-jade-800">
                    {uninvoicedCustomerSummaries.length} uninvoiced customer{uninvoicedCustomerSummaries.length === 1 ? "" : "s"} · {formatMoney(uninvoicedPeriodTotalPaise)} ready to compile
                    {isUnlocked ? " (ZK vault active)" : ""}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={generateBatchInvoices}
                  disabled={busy}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-jade-400 bg-white hover:bg-jade-100/70 px-3.5 py-2 text-xs font-bold text-jade-900 transition shadow-sm disabled:cursor-not-allowed disabled:opacity-50 shrink-0"
                >
                  <ReceiptText size={14} aria-hidden="true" />
                  <span>
                    {busy
                      ? "Compiling…"
                      : `Compile All Drafts (${uninvoicedCustomerSummaries.length})`}
                  </span>
                </button>
              </div>
            )}

            {usageEvents.length > 0 && (
              <div className="border-t border-ivory-200 pt-3">
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[11px] font-bold uppercase tracking-wider text-ink-500">
                  <span>Recent Ingested Metered Events ({filteredUsageEvents.length})</span>
                  <div className="flex items-center gap-2 normal-case font-semibold">
                    <select
                      aria-label="Filter ingested events by source"
                      value={eventSourceFilter}
                      onChange={(e) => setEventSourceFilter(e.target.value)}
                      className="rounded-lg border border-ivory-300 bg-ivory-50 px-2 py-1 text-[11px] text-ink-800 outline-none focus:border-jade-600"
                    >
                      <option value="all">All sources</option>
                      <option value="cloudify-api-gateway">API Gateway</option>
                      <option value="cloudify-storage">Object Storage</option>
                      <option value="manual">Subscription / Manual</option>
                    </select>
                    <button
                      type="button"
                      onClick={exportUsageEventsCsv}
                      disabled={!filteredUsageEvents.length}
                      className="inline-flex items-center gap-1 rounded-lg border border-ivory-300 bg-white px-2 py-1 text-[11px] text-ink-700 hover:bg-ivory-100 disabled:opacity-50"
                    >
                      <Download size={11} /> CSV
                    </button>
                  </div>
                </div>
                <div className="max-h-36 space-y-1.5 overflow-y-auto pr-1">
                  {filteredUsageEvents.slice(0, 12).map((ev) => (
                    <div
                      key={ev._id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-ivory-200 bg-ivory-50 px-2.5 py-1.5 text-[11px]"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="rounded bg-white border border-ivory-300 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-ink-700">
                          {ev.source}
                        </span>
                        {ev.simulated && (
                          <span className="rounded bg-champagne-100 px-1.5 py-0.5 text-[9px] font-bold uppercase text-champagne-800">
                            Sim
                          </span>
                        )}
                        <span className="truncate font-mono text-ink-600">{ev.eventId}</span>
                      </div>
                      <span className="font-mono font-semibold text-ink-900">
                        +{ev.quantity} {ev.unitLabelSnapshot} ({customerNameById.get(ev.customerId) || ev.customerNameSnapshot})
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </section>
      </div>

      {/* SECTION 1.5: Recurring Subscriptions & Cycle Runner */}
      <section className="rounded-2xl border border-ivory-300 bg-white p-5 sm:p-6 shadow-card space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-ivory-200 pb-4">
          <div>
            <p className="text-[10px] font-extrabold uppercase tracking-widest text-ink-500 font-display">
              Recurring Billing Schedules
            </p>
            <h2 className="mt-0.5 font-display text-base font-bold text-ink-950">
              Customer Plan Subscriptions
              <span className="ml-2 text-xs font-normal text-ink-500">
                ({filteredSubscriptions.length}{subscriptionStatusFilter !== "all" ? ` of ${subscriptions.length}` : ""})
              </span>
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center rounded-xl border border-ivory-300 bg-ivory-50 p-1 text-xs">
              {["all", "active", "paused", "cancelled"].map((statusOption) => (
                <button
                  key={statusOption}
                  type="button"
                  aria-pressed={subscriptionStatusFilter === statusOption}
                  onClick={() => setSubscriptionStatusFilter(statusOption)}
                  className={`rounded-lg px-2.5 py-1 text-xs font-semibold capitalize transition ${
                    subscriptionStatusFilter === statusOption
                      ? "bg-white text-ink-950 shadow-sm"
                      : "text-ink-500 hover:text-ink-800"
                  }`}
                >
                  {statusOption}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={exportSubscriptionsCsv}
              disabled={!filteredSubscriptions.length}
              className="inline-flex items-center gap-1.5 rounded-xl border border-ivory-300 bg-white px-3 py-2 text-xs font-semibold text-ink-700 hover:bg-ivory-200 transition shadow-sm disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Download size={13} aria-hidden="true" />
              <span>Export CSV</span>
            </button>
            {canManage && (
              <button
                type="button"
                onClick={runRecurringCycle}
                disabled={busy || !subscriptions.some((s) => s.status === "active")}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-jade-300 bg-jade-50 hover:bg-jade-100 px-3.5 py-2 text-xs font-bold text-jade-900 transition disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Play size={13} />
                Run Monthly Cycle ({period})
              </button>
            )}
          </div>
        </div>

        {canManage && (
        <form onSubmit={createSubscription} className="grid gap-3 rounded-xl border border-ivory-200 bg-ivory-50 p-3.5 sm:grid-cols-4">
          <select
            value={customerId}
            onChange={(e) => setCustomerId(e.target.value)}
            disabled={!customers.length}
            aria-label="Subscription customer"
            className="rounded-xl border border-ivory-300 bg-white px-3 py-2 text-xs outline-none focus:border-jade-600"
          >
            {resolvedCustomers.map((c) => (
              <option key={c._id} value={c._id}>{c.displayName}</option>
            ))}
          </select>
          <select
            value={planId}
            onChange={(e) => setPlanId(e.target.value)}
            disabled={!plans.length}
            aria-label="Subscription plan"
            className="rounded-xl border border-ivory-300 bg-white px-3 py-2 text-xs outline-none focus:border-jade-600"
          >
            {plans.map((p) => (
              <option key={p._id} value={p._id}>{p.name} ({formatMoney(p.unitPricePaise)})</option>
            ))}
          </select>
          <input
            type="number"
            min="1"
            step="1"
            value={subQuantity}
            onChange={(e) => setSubQuantity(e.target.value)}
            aria-label="Included monthly units"
            placeholder="Monthly units"
            className="rounded-xl border border-ivory-300 bg-white px-3 py-2 text-xs font-mono outline-none focus:border-jade-600"
          />
          <button
            type="submit"
            disabled={busy || !customers.length || !plans.length}
            className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-forest-900 hover:bg-forest-850 px-3 py-2 text-xs font-bold text-ivory-100 transition disabled:opacity-50"
          >
            <Repeat size={13} /> Add Subscription
          </button>
        </form>
        )}

        {filteredSubscriptions.length > 0 ? (
          <div className="divide-y divide-ivory-200">
            {filteredSubscriptions.map((sub) => {
              const resolvedSubCustomer = customerNameById.get(sub.customerId) || sub.customerNameSnapshot;
              const monthlyEstimatePaise = Number(sub.includedQuantity || 0) * Number(sub.unitPricePaiseSnapshot || 0);
              return (
                <div key={sub._id} className="flex flex-wrap items-center justify-between gap-3 py-2.5 text-xs">
                  <div>
                    <p className="font-semibold text-ink-950">
                      {resolvedSubCustomer} <span className="font-normal text-ink-500">· {sub.planNameSnapshot}</span>
                    </p>
                    <p className="text-[11px] text-ink-500 font-mono">
                      {sub.includedQuantity} {sub.unitLabelSnapshot}/mo ({formatMoney(monthlyEstimatePaise)}/mo) · Start {sub.startPeriod}
                      {sub.lastBilledPeriod ? ` · Last billed ${sub.lastBilledPeriod}` : ""}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase ${
                      sub.status === "active"
                        ? "border-jade-300 bg-jade-50 text-jade-800"
                        : sub.status === "paused"
                        ? "border-champagne-300 bg-champagne-50 text-champagne-800"
                        : "border-ivory-400 bg-ivory-200 text-ink-600"
                    }`}>
                      {sub.status}
                    </span>
                    {canManage && sub.status !== "cancelled" && (
                      <button
                        type="button"
                        onClick={() => openEditSubscriptionModal(sub)}
                        disabled={busy}
                        aria-label={`Edit monthly quantity for ${resolvedSubCustomer} ${sub.planNameSnapshot}`}
                        className="inline-flex items-center gap-1 rounded-lg border border-ivory-300 bg-white px-2 py-1 text-[11px] font-semibold text-ink-700 hover:bg-ivory-200 disabled:opacity-50"
                      >
                        <Pencil size={11} aria-hidden="true" />
                        Edit Qty
                      </button>
                    )}
                    {canManage && sub.status === "active" && (
                      <button
                        type="button"
                        onClick={() => updateSubscriptionStatus(sub, "paused")}
                        disabled={busy}
                        className="rounded-lg border border-ivory-300 px-2 py-1 text-[11px] font-semibold text-ink-700 hover:bg-ivory-200 disabled:opacity-50"
                      >
                        Pause
                      </button>
                    )}
                    {canManage && sub.status === "paused" && (
                      <button
                        type="button"
                        onClick={() => updateSubscriptionStatus(sub, "active")}
                        disabled={busy}
                        className="rounded-lg border border-jade-300 bg-jade-50 px-2 py-1 text-[11px] font-semibold text-jade-800 hover:bg-jade-100 disabled:opacity-50"
                      >
                        Resume
                      </button>
                    )}
                    {canManage && sub.status !== "cancelled" && (
                      <button
                        type="button"
                        onClick={() => updateSubscriptionStatus(sub, "cancelled")}
                        disabled={busy}
                        className="rounded-lg border border-rose-200 px-2 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                      >
                        Cancel
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <p className="text-xs text-ink-500">
            {subscriptions.length > 0
              ? `No ${subscriptionStatusFilter} subscriptions in this workspace.`
              : "No recurring subscriptions yet. Attach a plan to a customer above to automate monthly usage billing."}
          </p>
        )}
      </section>

      {/* SECTION 2: Invoices Directory & Reconciliation Console */}
      <section className="rounded-2xl border border-ivory-300 bg-white p-5 sm:p-6 shadow-card space-y-5">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-ivory-200 pb-4">
          <div>
            <p className="text-[10px] font-extrabold uppercase tracking-widest text-ink-500 font-display">
              Settlement & Reconciliation
            </p>
            <h2 className="mt-0.5 font-display text-lg font-bold text-ink-950">
              Workspace Invoices
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {/* Search Input */}
            <div className="relative w-full sm:w-56">
              <Search
                size={14}
                className="absolute left-3 top-1/2 -translate-y-1/2 text-ink-400"
              />
              <input
                type="search"
                aria-label="Search invoices"
                placeholder="Search invoices…"
                value={invoiceSearch}
                onChange={(event) => setInvoiceSearch(event.target.value)}
                className="w-full rounded-xl border border-ivory-300 bg-ivory-50 py-1.5 pl-8 pr-7 text-xs text-ink-900 outline-none transition focus:border-jade-600 focus:bg-white focus:ring-2 focus:ring-jade-500/20"
              />
              {invoiceSearch && (
                <button
                  type="button"
                  onClick={() => setInvoiceSearch("")}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-ink-400 hover:text-ink-700"
                >
                  <X size={12} />
                </button>
              )}
            </div>

            {/* Status Tabs */}
            <div className="flex items-center rounded-xl border border-ivory-300 bg-ivory-50 p-1 text-xs">
              {["all", "draft", "sent", "overdue", "paid"].map((status) => (
                <button
                  key={status}
                  type="button"
                  onClick={() => setInvoiceStatus(status)}
                  className={`rounded-lg px-2.5 py-1 text-xs font-semibold capitalize transition ${
                    invoiceStatus === status
                      ? "bg-white text-ink-950 shadow-sm"
                      : "text-ink-500 hover:text-ink-800"
                  }`}
                >
                  {status}
                </button>
              ))}
            </div>

            {/* Export CSV button */}
            <button
              type="button"
              onClick={exportInvoices}
              disabled={!filteredInvoices.length}
              className="inline-flex items-center gap-1.5 rounded-xl border border-ivory-300 bg-white px-3 py-1.5 text-xs font-semibold text-ink-700 hover:bg-ivory-200 transition shadow-sm disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Download size={13} />
              <span>Export CSV</span>
            </button>
          </div>
        </div>

        {canManage && draftInvoices.length > 0 && (
          <div className="rounded-xl border border-champagne-300 bg-champagne-50/70 p-3.5 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
            <div className="text-xs">
              <p className="font-semibold text-ink-950">Draft Issuance Queue</p>
              <p className="text-[11px] text-ink-700">
                {draftInvoices.length} draft invoice{draftInvoices.length === 1 ? "" : "s"} totaling{" "}
                <span className="font-mono font-bold text-ink-950">{formatMoney(draftInvoicesTotalPaise)}</span> ready to send
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {periodDraftInvoices.length > 0 && periodDraftInvoices.length < draftInvoices.length && (
                <button
                  type="button"
                  onClick={() => sendBatchInvoices(period)}
                  disabled={busy}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-champagne-400 bg-white hover:bg-champagne-100/70 px-3.5 py-2 text-xs font-bold text-ink-900 transition shadow-sm disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Send size={13} aria-hidden="true" />
                  <span>{busy ? "Sending…" : `Send ${period} (${periodDraftInvoices.length})`}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => sendBatchInvoices("")}
                disabled={busy}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-forest-900 hover:bg-forest-850 px-3.5 py-2 text-xs font-bold text-ivory-100 transition shadow-sm disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Send size={13} aria-hidden="true" />
                <span>{busy ? "Sending…" : `Send All Drafts (${draftInvoices.length})`}</span>
              </button>
            </div>
          </div>
        )}

        {/* Invoices List */}
        {filteredInvoices.length > 0 ? (
          <div className="divide-y divide-ivory-200">
            {filteredInvoices.map((invoice) => {
              const isExpanded = expandedInvoiceId === invoice._id;
              const overdue = isInvoiceOverdue(invoice);

              return (
                <article key={invoice._id} className="py-4 first:pt-2 last:pb-2">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-ivory-200 border border-ivory-300 text-xs font-bold text-ink-700 font-display">
                        <ReceiptText size={18} />
                      </span>
                      <div className="min-w-0">
                        <p className="flex items-center gap-2 font-semibold text-sm text-ink-950 truncate">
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
                        <p className="text-xs text-ink-500 flex flex-wrap items-center gap-2 mt-0.5">
                          <span className="font-mono text-ink-700 font-medium">
                            Cycle: {invoice.period}
                          </span>
                          <span>·</span>
                          <span>{invoice.lineItems?.length || 0} line item{invoice.lineItems?.length === 1 ? "" : "s"}</span>
                          {invoice.dueDate && (
                            <>
                              <span>·</span>
                              <span className={overdue ? "font-semibold text-rose-700" : ""}>
                                Due {formatDateLabel(invoice.dueDate)}
                              </span>
                            </>
                          )}
                          <span>·</span>
                          <span className="font-mono text-[10px] text-ink-400">
                            #{invoice._id.slice(-6)}
                          </span>
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-3">
                      <span className="font-mono font-bold text-base text-ink-950">
                        {formatMoney(invoice.totalPaise)}
                      </span>

                      <InvoiceStatusPill status={invoice.status} />
                      {overdue && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-rose-300 bg-rose-50 px-2 py-0.5 text-[10px] font-bold uppercase text-rose-700">
                          Overdue
                        </span>
                      )}

                      {/* Expand details toggle */}
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedInvoiceId(isExpanded ? "" : invoice._id)
                        }
                        className="inline-flex items-center gap-1 rounded-lg border border-ivory-300 px-2.5 py-1 text-xs font-semibold text-ink-700 hover:bg-ivory-200 transition"
                        aria-expanded={isExpanded}
                      >
                        <span>{isExpanded ? "Hide" : "Details"}</span>
                        {isExpanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                      </button>

                      <button
                        type="button"
                        onClick={() => setStatementInvoice(invoice)}
                        className="inline-flex items-center gap-1 rounded-lg border border-ivory-300 bg-white px-2.5 py-1 text-xs font-semibold text-ink-700 hover:bg-ivory-200 transition"
                      >
                        <ReceiptText size={13} />
                        <span>Statement</span>
                      </button>

                      {canManage && invoice.status !== "paid" && (
                        <button
                          type="button"
                          onClick={() => openDueDateModal(invoice)}
                          disabled={busy}
                          aria-label={`Edit due date for ${invoice.displayCustomerName}`}
                          title="Update invoice due date"
                          className="inline-flex items-center gap-1 rounded-lg border border-ivory-300 bg-white px-2.5 py-1 text-xs font-semibold text-ink-700 hover:bg-ivory-200 transition disabled:opacity-60"
                        >
                          <Calendar size={13} aria-hidden="true" />
                          <span>Due Date</span>
                        </button>
                      )}

                      {canManage && invoice.status === "draft" && (
                        <button
                          type="button"
                          onClick={() => setDraftToDiscard(invoice)}
                          disabled={busy}
                          className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-white px-2.5 py-1 text-xs font-semibold text-rose-700 hover:bg-rose-50 transition disabled:opacity-60"
                          title="Discard draft invoice and unlock billing period"
                        >
                          <Trash2 size={13} />
                          <span>Discard</span>
                        </button>
                      )}

                      {/* Advance status action button */}
                      {canManage && invoice.status === "sent" && (
                        <button
                          type="button"
                          onClick={() => {
                            setRollbackState(null);
                            setCheckoutInvoice(invoice);
                          }}
                          disabled={busy}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-jade-300 bg-jade-50 hover:bg-jade-100 px-3 py-1.5 text-xs font-bold text-jade-900 transition disabled:opacity-60"
                        >
                          <CreditCard size={12} />
                          <span>Checkout Sim</span>
                        </button>
                      )}
                      {canManage && invoice.status !== "paid" && (
                        <button
                          type="button"
                          onClick={() => advanceInvoice(invoice)}
                          disabled={busy}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-forest-900 hover:bg-forest-850 px-3 py-1.5 text-xs font-bold text-ivory-100 transition shadow-sm disabled:opacity-60"
                        >
                          {invoice.status === "draft" ? (
                            <>
                              <Send size={12} />
                              <span>Mark Sent</span>
                            </>
                          ) : (
                            <>
                              <Check size={12} />
                              <span>Mark Paid</span>
                            </>
                          )}
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Expanded Itemized Breakdown Drawer */}
                  {isExpanded && (
                    <div className="mt-3 rounded-xl border border-ivory-300 bg-ivory-50/80 p-4 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-bold uppercase tracking-wider text-ink-500 border-b border-ivory-200 pb-2">
                        <span>Itemized Consumption Breakdown</span>
                        <div className="flex flex-wrap items-center gap-3 font-mono font-semibold normal-case text-ink-600">
                          {invoice.sentAt && <span>Sent: {formatDateLabel(invoice.sentAt)}</span>}
                          {invoice.dueDate && <span>Due: {formatDateLabel(invoice.dueDate)}</span>}
                          <span>Reference: {invoice._id}</span>
                        </div>
                      </div>

                      <div className="divide-y divide-ivory-200">
                        {(invoice.lineItems || []).map((line, index) => (
                          <div
                            key={`${invoice._id}-${index}`}
                            className="flex items-center justify-between py-2 text-xs"
                          >
                            <div>
                              <span className="font-semibold text-ink-900">
                                {line.description}
                              </span>
                              <span className="ml-2 text-ink-500">
                                ({line.quantity} {line.unitLabel} × {formatMoney(line.unitPricePaise)})
                              </span>
                            </div>
                            <span className="font-mono font-semibold text-ink-950">
                              {formatMoney(line.lineTotalPaise)}
                            </span>
                          </div>
                        ))}
                      </div>

                      <div className="flex items-center justify-between border-t border-ivory-300 pt-2 text-sm font-bold text-ink-950">
                        <span>Total Invoice Amount</span>
                        <span className="font-mono text-jade-900 text-base">
                          {formatMoney(invoice.totalPaise)}
                        </span>
                      </div>
                      {invoice.amountCommitment && (
                        <p className="font-mono text-[10px] text-ink-500 break-all">
                          SHA-256 Commitment: {invoice.amountCommitment}
                        </p>
                      )}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        ) : (
          <div className="py-16 text-center">
            <div className="mx-auto grid h-12 w-12 place-items-center rounded-2xl bg-ivory-200 text-ink-400">
              <ReceiptText size={22} />
            </div>
            <p className="mt-3 text-sm font-semibold text-ink-800">
              {invoiceSearch || invoiceStatus !== "all"
                ? "No matching invoices found"
                : "No invoices generated yet"}
            </p>
            <p className="mt-1 text-xs text-ink-500 max-w-sm mx-auto">
              {invoiceSearch || invoiceStatus !== "all"
                ? "Try adjusting search terms or status filters."
                : "Record customer usage in the section above and click 'Generate Invoice' to create your first draft invoice."}
            </p>
          </div>
        )}
      </section>

      {checkoutInvoice && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center p-4">
          <button
            type="button"
            onClick={() => setCheckoutInvoice(null)}
            aria-label="Close checkout simulator"
            className="fixed inset-0 bg-forest-950/70 backdrop-blur-sm"
          />
          <section className="relative w-full max-w-md overflow-hidden rounded-3xl border border-ivory-300 bg-white shadow-modal">
            <div className="flex items-center justify-between border-b border-ivory-200 bg-forest-900 px-6 py-4 text-ivory-50">
              <div>
                <p className="text-[10px] font-bold uppercase tracking-widest text-champagne-300">
                  Razorpay Sandbox Simulator
                </p>
                <h3 className="font-display text-base font-extrabold">
                  Customer Checkout Preview
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setCheckoutInvoice(null)}
                className="rounded-lg p-1.5 text-ink-300 hover:bg-forest-800"
                aria-label="Close"
              >
                <X size={16} />
              </button>
            </div>
            <div className="space-y-4 p-6 text-xs">
              <div className="rounded-xl border border-champagne-300 bg-champagne-50 p-3 text-champagne-900">
                <span className="font-bold">Simulator Only:</span> No real Razorpay API or card charge runs here. Submitting executes the idempotent payment settlement flow (<span className="font-mono">Idempotency-Key</span> + Redis lock + MongoDB transaction when <span className="font-mono">REDIS_URL</span> is configured).
              </div>
              <div className="space-y-1.5 rounded-xl border border-ivory-200 bg-ivory-50 p-3.5">
                <div className="flex justify-between">
                  <span className="text-ink-500">Customer</span>
                  <span className="font-semibold text-ink-950">{checkoutInvoice.displayCustomerName}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-ink-500">Billing Period</span>
                  <span className="font-mono text-ink-900">{checkoutInvoice.period}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-ink-500">Due Date</span>
                  <span className="text-ink-900">{formatDateLabel(checkoutInvoice.dueDate)}</span>
                </div>
                <div className="flex justify-between border-t border-ivory-200 pt-2 text-sm font-bold text-ink-950">
                  <span>Payable Total</span>
                  <span className="font-mono text-jade-800">{formatMoney(checkoutInvoice.totalPaise)}</span>
                </div>
              </div>
              <div>
                <p className="mb-1.5 font-semibold uppercase tracking-wider text-ink-600">Simulated Payment Method</p>
                <div className="grid grid-cols-3 gap-2">
                  {[
                    ["upi", "UPI"],
                    ["card", "Card"],
                    ["netbanking", "NetBanking"],
                  ].map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setCheckoutMethod(id)}
                      className={`rounded-xl border py-2 font-semibold transition ${
                        checkoutMethod === id
                          ? "border-jade-600 bg-jade-50 text-jade-900"
                          : "border-ivory-300 bg-white text-ink-700 hover:bg-ivory-100"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="space-y-2.5">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => advanceInvoice(checkoutInvoice)}
                  className="flex w-full items-center justify-center gap-2 rounded-xl bg-jade-600 hover:bg-jade-500 px-4 py-2.5 text-xs font-bold text-white transition disabled:opacity-60"
                >
                  <CreditCard size={14} />
                  {busy ? "Processing Simulated Payment…" : `Simulate ${checkoutMethod.toUpperCase()} Payment (${formatMoney(checkoutInvoice.totalPaise)})`}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => simulateTransactionRollback(checkoutInvoice)}
                  className="flex w-full items-center justify-center gap-2 rounded-xl border border-rose-300 bg-rose-50 hover:bg-rose-100 px-4 py-2 text-xs font-bold text-rose-800 transition disabled:opacity-60"
                >
                  <RotateCcw size={13} />
                  Simulate Mid-Flight Failure &amp; ACID Rollback
                </button>
              </div>
              {rollbackState && (
                <div
                  className={`rounded-xl border p-3 text-xs leading-relaxed ${
                    rollbackState.rolledBack
                      ? "border-jade-300 bg-jade-50 text-jade-900"
                      : "border-rose-300 bg-rose-50 text-rose-800"
                  }`}
                  role="status"
                >
                  <p className="font-bold">
                    {rollbackState.rolledBack
                      ? "Transaction Rollback Verified (State Preserved)"
                      : "Rollback Check"}
                  </p>
                  <p className="mt-1">{rollbackState.message}</p>
                  {rollbackState.rolledBack && (
                    <p className="mt-1 font-mono text-[10px]">
                      Status: {rollbackState.invoiceStatus} · Ledger written: {String(rollbackState.ledgerEntryWritten)} · Redis lock: {rollbackState.redisLockUsed ? "yes" : "skipped (no REDIS_URL)"}
                    </p>
                  )}
                </div>
              )}
            </div>
          </section>
        </div>
      )}

      {statementInvoice && (
        <InvoiceStatementModal
          invoice={statementInvoice}
          onClose={() => setStatementInvoice(null)}
        />
      )}

      {subscriptionToEdit && (
        <div
          className="fixed inset-0 z-[80] flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-subscription-title"
        >
          <button
            type="button"
            onClick={() => !busy && setSubscriptionToEdit(null)}
            aria-label="Close edit subscription dialog"
            className="fixed inset-0 bg-forest-950/60 backdrop-blur-sm"
          />
          <form
            onSubmit={saveSubscriptionQuantity}
            className="relative w-full max-w-md rounded-2xl border border-ivory-300 bg-white p-6 shadow-modal space-y-4"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-[10px] font-extrabold uppercase tracking-widest text-jade-700 font-display">
                  Recurring Schedule
                </p>
                <h3 id="edit-subscription-title" className="mt-0.5 font-display text-base font-bold text-ink-950">
                  Update Monthly Subscription Quantity
                </h3>
                <p className="mt-1 text-xs text-ink-500">
                  {customerNameById.get(subscriptionToEdit.customerId) || subscriptionToEdit.customerNameSnapshot} ·{" "}
                  {subscriptionToEdit.planNameSnapshot}
                </p>
              </div>
              <button
                type="button"
                onClick={() => !busy && setSubscriptionToEdit(null)}
                aria-label="Close"
                className="rounded-lg p-1.5 text-ink-400 hover:bg-ivory-200 hover:text-ink-700"
              >
                <X size={16} />
              </button>
            </div>

            {editSubError && (
              <div className="flex items-center gap-2 rounded-xl border border-rose-300 bg-rose-50 p-3 text-xs text-rose-800" role="alert">
                <AlertCircle size={14} className="shrink-0" />
                <span>{editSubError}</span>
              </div>
            )}

            <div>
              <label
                htmlFor="editSubscriptionQuantity"
                className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-ink-600"
              >
                Included Monthly Quantity ({subscriptionToEdit.unitLabelSnapshot}) <span className="text-rose-500">*</span>
              </label>
              <input
                id="editSubscriptionQuantity"
                type="number"
                min="1"
                max="100000000"
                step="1"
                value={editSubQuantity}
                onChange={(event) => setEditSubQuantity(event.target.value)}
                required
                className="w-full rounded-xl border border-ivory-300 bg-ivory-50 px-3.5 py-2.5 text-sm font-mono text-ink-900 outline-none transition focus:border-jade-600 focus:bg-white focus:ring-2 focus:ring-jade-500/20"
              />
              {Number.isSafeInteger(Number(editSubQuantity)) && Number(editSubQuantity) > 0 && (
                <p className="mt-1.5 text-[11px] text-ink-500">
                  Estimated monthly commitment:{" "}
                  <span className="font-mono font-semibold text-jade-800">
                    {formatMoney(Number(editSubQuantity) * Number(subscriptionToEdit.unitPricePaiseSnapshot || 0))}
                  </span>{" "}
                  ({formatMoney(subscriptionToEdit.unitPricePaiseSnapshot)} / {subscriptionToEdit.unitLabelSnapshot})
                </p>
              )}
            </div>

            <div className="flex justify-end gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => setSubscriptionToEdit(null)}
                disabled={busy}
                className="rounded-xl border border-ivory-300 px-3.5 py-2 text-xs font-semibold text-ink-700 hover:bg-ivory-200 transition disabled:opacity-60"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="rounded-xl bg-forest-900 hover:bg-forest-850 px-4 py-2 text-xs font-bold text-ivory-100 transition disabled:opacity-60"
              >
                {busy ? "Saving…" : "Save Quantity"}
              </button>
            </div>
          </form>
        </div>
      )}

      {invoiceForDueDate && (
        <div
          className="fixed inset-0 z-[80] flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-due-date-title"
        >
          <button
            type="button"
            onClick={() => !busy && setInvoiceForDueDate(null)}
            aria-label="Close due date dialog"
            className="fixed inset-0 bg-forest-950/60 backdrop-blur-sm"
          />
          <form
            onSubmit={saveInvoiceDueDate}
            className="relative w-full max-w-md rounded-2xl border border-ivory-300 bg-white p-6 shadow-modal space-y-4"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-[10px] font-extrabold uppercase tracking-widest text-jade-700 font-display">
                  Payment Terms
                </p>
                <h3 id="edit-due-date-title" className="mt-0.5 font-display text-base font-bold text-ink-950">
                  Update Invoice Due Date
                </h3>
                <p className="mt-1 text-xs text-ink-500">
                  {invoiceForDueDate.displayCustomerName || invoiceForDueDate.customerNameSnapshot} ·{" "}
                  <span className="font-mono">{invoiceForDueDate.period}</span> ({formatMoney(invoiceForDueDate.totalPaise)})
                </p>
              </div>
              <button
                type="button"
                onClick={() => !busy && setInvoiceForDueDate(null)}
                aria-label="Close"
                className="rounded-lg p-1.5 text-ink-400 hover:bg-ivory-200 hover:text-ink-700"
              >
                <X size={16} />
              </button>
            </div>

            {dueDateError && (
              <div className="flex items-center gap-2 rounded-xl border border-rose-300 bg-rose-50 p-3 text-xs text-rose-800" role="alert">
                <AlertCircle size={14} className="shrink-0" />
                <span>{dueDateError}</span>
              </div>
            )}

            <div>
              <label
                htmlFor="editInvoiceDueDate"
                className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-ink-600"
              >
                Due Date <span className="text-rose-500">*</span>
              </label>
              <input
                id="editInvoiceDueDate"
                type="date"
                value={dueDateInput}
                onChange={(event) => setDueDateInput(event.target.value)}
                required
                className="w-full rounded-xl border border-ivory-300 bg-ivory-50 px-3.5 py-2.5 text-sm font-mono text-ink-900 outline-none transition focus:border-jade-600 focus:bg-white focus:ring-2 focus:ring-jade-500/20"
              />
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <span className="text-[10px] text-ink-400 mr-1">Quick terms:</span>
                {[15, 30, 45].map((days) => {
                  const presetDate = defaultDueDateInput(days);
                  return (
                    <button
                      key={days}
                      type="button"
                      onClick={() => setDueDateInput(presetDate)}
                      className={`rounded-lg px-2 py-0.5 text-[10px] font-semibold transition ${
                        dueDateInput === presetDate
                          ? "bg-jade-600 text-white"
                          : "bg-ivory-200 text-ink-700 hover:bg-ivory-300"
                      }`}
                    >
                      Net-{days}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex justify-end gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => setInvoiceForDueDate(null)}
                disabled={busy}
                className="rounded-xl border border-ivory-300 px-3.5 py-2 text-xs font-semibold text-ink-700 hover:bg-ivory-200 transition disabled:opacity-60"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy || !dueDateInput}
                className="rounded-xl bg-forest-900 hover:bg-forest-850 px-4 py-2 text-xs font-bold text-ivory-100 transition disabled:opacity-60"
              >
                {busy ? "Saving…" : "Save Due Date"}
              </button>
            </div>
          </form>
        </div>
      )}

      {draftToDiscard && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-labelledby="discard-draft-title">
          <button
            type="button"
            onClick={() => setDraftToDiscard(null)}
            aria-label="Close discard draft dialog"
            className="fixed inset-0 bg-forest-950/60 backdrop-blur-sm"
          />
          <div className="relative w-full max-w-md rounded-2xl border border-ivory-300 bg-white p-6 shadow-modal">
            <h3 id="discard-draft-title" className="font-display text-base font-bold text-ink-950">
              Discard Draft Invoice?
            </h3>
            <p className="mt-2 text-xs leading-relaxed text-ink-600">
              Discarding the <span className="font-mono font-semibold text-ink-900">{draftToDiscard.period}</span> draft invoice for{" "}
              <span className="font-bold text-ink-900">{draftToDiscard.displayCustomerName || draftToDiscard.customerNameSnapshot}</span>{" "}
              ({formatMoney(draftToDiscard.totalPaise)}) will remove the draft and unlock this billing period so you can adjust metered usage and regenerate.
            </p>
            <div className="mt-5 flex justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setDraftToDiscard(null)}
                disabled={busy}
                className="rounded-xl border border-ivory-300 px-3.5 py-2 text-xs font-semibold text-ink-700 hover:bg-ivory-200 transition disabled:opacity-60"
              >
                Keep Draft
              </button>
              <button
                type="button"
                onClick={confirmDiscardDraft}
                disabled={busy}
                className="rounded-xl bg-rose-600 hover:bg-rose-700 px-4 py-2 text-xs font-bold text-white transition disabled:opacity-60"
              >
                {busy ? "Discarding…" : "Confirm Discard"}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
