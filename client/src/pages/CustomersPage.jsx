import { useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  Building2,
  Check,
  Download,
  LockKeyhole,
  Mail,
  Pencil,
  Plus,
  ReceiptText,
  Search,
  ShieldCheck,
  Trash2,
  UsersRound,
  X,
} from "lucide-react";
import { apiRequest } from "../api.js";
import CustomerBillingModal from "../components/CustomerBillingModal.jsx";
import ReadOnlyRoleNotice, { canManageBilling } from "../components/ReadOnlyRoleNotice.jsx";
import { useAuth } from "../context/AuthContext.jsx";
import { useVault } from "../context/VaultContext.jsx";
import { downloadCsvFile } from "../format.js";

export default function CustomersPage() {
  const { user, workspaceSocket } = useAuth();
  const canManage = canManageBilling(user);
  const { isUnlocked, encrypt, decrypt, blindIndex } = useVault();
  const [customers, setCustomers] = useState([]);
  const [decryptedById, setDecryptedById] = useState({});
  const [fields, setFields] = useState({ name: "", email: "" });
  const [search, setSearch] = useState("");
  const [blindLookupQuery, setBlindLookupQuery] = useState("");
  const [activeBlindTag, setActiveBlindTag] = useState("");
  const [notice, setNotice] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [customerToDelete, setCustomerToDelete] = useState(null);
  const [customerToEdit, setCustomerToEdit] = useState(null);
  const [summaryCustomer, setSummaryCustomer] = useState(null);
  const [editFields, setEditFields] = useState({ name: "", email: "" });
  const [deletingId, setDeletingId] = useState(null);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    const query = activeBlindTag ? `?blindIndex=${encodeURIComponent(activeBlindTag)}` : "";
    apiRequest(`/api/customers${query}`, { signal: controller.signal })
      .then((data) => setCustomers(data.customers || []))
      .catch((error) => {
        if (error.name !== "AbortError") setNotice({ type: "error", text: error.message });
      })
      .finally(() => setLoading(false));
    return () => controller.abort();
  }, [refreshKey, activeBlindTag]);

  useEffect(() => {
    if (!workspaceSocket) return undefined;
    const refreshCustomers = (event) => {
      if (event.resource === "customers") setRefreshKey((key) => key + 1);
    };
    workspaceSocket.on("workspace:changed", refreshCustomers);
    return () => workspaceSocket.off("workspace:changed", refreshCustomers);
  }, [workspaceSocket]);

  useEffect(() => {
    let active = true;
    if (!isUnlocked) {
      setDecryptedById({});
      setActiveBlindTag("");
      return undefined;
    }

    const encryptedRows = customers.filter((item) => item.encryptedEnvelope?.ciphertextBase64);
    if (!encryptedRows.length) return undefined;

    Promise.all(
      encryptedRows.map(async (item) => {
        try {
          const plain = await decrypt(
            item.encryptedEnvelope.ciphertextBase64,
            item.encryptedEnvelope.ivBase64
          );
          return [item._id, plain];
        } catch {
          return [item._id, { decryptError: true }];
        }
      })
    ).then((entries) => {
      if (active) setDecryptedById(Object.fromEntries(entries));
    });

    return () => { active = false; };
  }, [customers, isUnlocked, decrypt]);

  const resolvedCustomers = useMemo(() => {
    return customers.map((customer) => {
      const hasEnvelope = Boolean(customer.encryptedEnvelope?.ciphertextBase64);
      const decrypted = decryptedById[customer._id];
      const displayName = hasEnvelope
        ? decrypted?.name || (decrypted?.decryptError ? "Encrypted Customer (Wrong Vault Passphrase)" : "Encrypted Customer (Unlock Vault to view)")
        : customer.name;
      const displayEmail = hasEnvelope ? (decrypted?.email || "") : (customer.email || "");
      return {
        ...customer,
        hasEnvelope,
        isDecrypted: Boolean(decrypted?.name),
        displayName,
        displayEmail,
      };
    });
  }, [customers, decryptedById]);

  const filteredCustomers = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return resolvedCustomers;
    return resolvedCustomers.filter(
      (customer) =>
        `${customer.displayName} ${customer.displayEmail}`.toLowerCase().includes(query)
    );
  }, [resolvedCustomers, search]);

  const customersWithEmailCount = useMemo(() => {
    return resolvedCustomers.filter((c) => Boolean(c.displayEmail)).length;
  }, [resolvedCustomers]);

  async function buildCustomerRequestPayload(rawName, rawEmail) {
    const cleanName = rawName.trim();
    const cleanEmail = rawEmail.trim().toLowerCase();
    if (!isUnlocked) {
      return { cleanName, payload: { name: cleanName, email: cleanEmail } };
    }
    const encrypted = await encrypt({ name: cleanName, email: cleanEmail });
    const hmacIndex = await blindIndex(cleanEmail || cleanName);
    return {
      cleanName,
      payload: {
        name: "Encrypted Customer",
        email: "",
        encryptedEnvelope: {
          version: 1,
          ciphertextBase64: encrypted.ciphertextBase64,
          ivBase64: encrypted.ivBase64,
          blindIndex: hmacIndex,
        },
      },
    };
  }

  async function addCustomer(event) {
    event.preventDefault();
    setNotice(null);
    setSaving(true);
    try {
      const { cleanName, payload } = await buildCustomerRequestPayload(fields.name, fields.email);
      const data = await apiRequest("/api/customers", {
        method: "POST",
        body: payload,
      });
      setCustomers((current) =>
        [...current, data.customer].sort((a, b) => a.name.localeCompare(b.name))
      );
      setFields({ name: "", email: "" });
      setNotice({
        type: "success",
        text: isUnlocked
          ? `“${cleanName}” was encrypted in your browser and saved cleanly.`
          : `“${data.customer.name}” was successfully added to your workspace.`,
      });
    } catch (error) {
      setNotice({ type: "error", text: error.message });
    } finally {
      setSaving(false);
    }
  }

  function openEditModal(customer) {
    setCustomerToEdit(customer);
    setEditFields({
      name: customer.hasEnvelope ? (customer.isDecrypted ? customer.displayName : "") : customer.name,
      email: customer.displayEmail || "",
    });
  }

  async function saveCustomerEdit(event) {
    event.preventDefault();
    if (!customerToEdit) return;
    setNotice(null);
    setSaving(true);
    try {
      const { cleanName, payload } = await buildCustomerRequestPayload(editFields.name, editFields.email);
      const data = await apiRequest(`/api/customers/${customerToEdit._id}`, {
        method: "PATCH",
        body: payload,
      });
      setCustomers((current) =>
        current
          .map((item) => (item._id === customerToEdit._id ? data.customer : item))
          .sort((a, b) => a.name.localeCompare(b.name))
      );
      setCustomerToEdit(null);
      setNotice({
        type: "success",
        text: isUnlocked
          ? `“${cleanName}” was updated and encrypted with your browser vault.`
          : `Updated “${data.customer.name}”.`,
      });
    } catch (error) {
      setNotice({ type: "error", text: error.message });
    } finally {
      setSaving(false);
    }
  }

  async function runBlindIndexLookup(event) {
    event.preventDefault();
    const cleanQuery = blindLookupQuery.trim();
    if (!cleanQuery || !isUnlocked) return;
    setNotice(null);
    try {
      const tag = await blindIndex(cleanQuery);
      setActiveBlindTag(tag);
    } catch (error) {
      setNotice({ type: "error", text: error.message });
    }
  }

  function clearBlindIndexLookup() {
    setBlindLookupQuery("");
    setActiveBlindTag("");
  }

  function exportCustomersCsv() {
    const headings = ["Customer ID", "Name", "Email", "ZK Encrypted", "Blind Index", "Created At"];
    const rows = filteredCustomers.map((customer) => [
      customer._id,
      customer.hasEnvelope && !customer.isDecrypted ? "Encrypted Customer" : customer.displayName,
      customer.displayEmail || "",
      customer.hasEnvelope ? "YES" : "NO",
      customer.encryptedEnvelope?.blindIndex || "",
      customer.createdAt || "",
    ]);
    downloadCsvFile({
      filename: `ledgerguard-customers-${new Date().toISOString().slice(0, 10)}.csv`,
      headings,
      rows,
    });
  }

  async function confirmRemoveCustomer() {
    if (!customerToDelete) return;
    setNotice(null);
    setDeletingId(customerToDelete._id);
    try {
      await apiRequest(`/api/customers/${customerToDelete._id}`, { method: "DELETE" });
      setCustomers((current) => current.filter((item) => item._id !== customerToDelete._id));
      setNotice({ type: "success", text: `Removed “${customerToDelete.name}” from this workspace.` });
      setCustomerToDelete(null);
    } catch (error) {
      setNotice({ type: "error", text: error.message });
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <div className="space-y-7">
      {/* Header bar */}
      <section className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div>
          <div className="inline-flex items-center gap-2 text-[10px] font-extrabold uppercase tracking-[0.2em] text-jade-700">
            <span>Workspace Directory</span>
          </div>
          <h1 className="mt-1 font-display text-2xl sm:text-3xl font-extrabold tracking-tight text-ink-950">
            Customer Accounts
          </h1>
          <p className="mt-1 text-sm text-ink-500 max-w-xl">
            Register billable client organizations and associates to track plan subscriptions and metered usage.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="inline-flex items-center gap-2 rounded-xl border border-ivory-300 bg-white px-3.5 py-2 text-xs font-semibold text-ink-700 shadow-card">
            <UsersRound size={16} className="text-jade-700" />
            <span>{customers.length} total customers</span>
          </div>
          <div className="inline-flex items-center gap-2 rounded-xl border border-ivory-300 bg-white px-3.5 py-2 text-xs font-semibold text-ink-700 shadow-card">
            <Mail size={16} className="text-champagne-600" />
            <span>{customersWithEmailCount} with email</span>
          </div>
        </div>
      </section>

      {/* Notice Alert */}
      {notice && (
        <div
          className={`flex items-start justify-between gap-3 rounded-2xl border p-4 text-sm ${
            notice.type === "error"
              ? "border-rose-300 bg-rose-50 text-rose-800"
              : "border-jade-300 bg-jade-50 text-jade-800"
          }`}
          role="status"
        >
          <div className="flex items-center gap-2">
            {notice.type === "error" ? (
              <AlertCircle size={16} className="shrink-0 text-rose-700" />
            ) : (
              <Check size={16} className="shrink-0 text-jade-700" />
            )}
            <span>{notice.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="text-ink-400 hover:text-ink-700 transition"
            aria-label="Dismiss notice"
          >
            <X size={16} />
          </button>
        </div>
      )}

      {!canManage && (
        <ReadOnlyRoleNotice
          role={user?.role}
          summary={
            <>
              inspect workspace customer accounts and decrypt zero-knowledge records when the Vault is unlocked, while creating, editing, or removing customers requires{" "}
              <span className="font-mono">OrgAdmin</span> or <span className="font-mono">BillingManager</span>.
            </>
          }
        />
      )}

      {/* Main Grid: Add Customer Form + Directory Table */}
      <section className={`grid items-start gap-6 ${canManage ? "xl:grid-cols-[minmax(300px,0.75fr)_minmax(0,1.45fr)]" : ""}`}>
        {/* Customer Creation Form */}
        {canManage && (
        <form
          className="rounded-2xl border border-ivory-300 bg-white p-5 sm:p-6 shadow-card"
          onSubmit={addCustomer}
        >
          <div className="mb-4 flex items-center justify-between">
            <div className="grid h-10 w-10 place-items-center rounded-xl bg-jade-50 border border-jade-200 text-jade-700">
              <Plus size={19} strokeWidth={2.2} />
            </div>
            <span className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold ${isUnlocked ? "bg-jade-50 text-jade-800 border border-jade-200" : "bg-ivory-200 text-ink-500"}`}>
              {isUnlocked ? "ZK Encrypted Mode" : "Standard Mode"}
            </span>
          </div>

          <h2 className="font-display text-base font-bold text-ink-950">
            Add Customer Profile
          </h2>
          <p className="mt-1 text-xs text-ink-500 leading-relaxed">
            Specify client company name and optional billing email address.
          </p>

          <div className="mt-5 space-y-4">
            <div>
              <label
                className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-ink-600"
                htmlFor="customer-name"
              >
                Customer Name <span className="text-rose-500">*</span>
              </label>
              <input
                className="w-full rounded-xl border border-ivory-300 bg-ivory-50 px-3.5 py-2.5 text-sm text-ink-900 outline-none transition placeholder:text-ink-400 focus:border-jade-600 focus:bg-white focus:ring-2 focus:ring-jade-500/20"
                id="customer-name"
                value={fields.name}
                onChange={(event) => setFields({ ...fields, name: event.target.value })}
                maxLength="120"
                placeholder="e.g. Hyperion Systems Ltd"
                required
              />
            </div>

            <div>
              <label
                className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-ink-600"
                htmlFor="customer-email"
              >
                Billing Email <span className="font-normal text-ink-400">(optional)</span>
              </label>
              <div className="relative">
                <Mail className="absolute left-3.5 top-3 text-ink-400" size={16} />
                <input
                  className="w-full rounded-xl border border-ivory-300 bg-ivory-50 py-2.5 pl-10 pr-3.5 text-sm text-ink-900 outline-none transition placeholder:text-ink-400 focus:border-jade-600 focus:bg-white focus:ring-2 focus:ring-jade-500/20"
                  id="customer-email"
                  type="email"
                  value={fields.email}
                  onChange={(event) => setFields({ ...fields, email: event.target.value })}
                  maxLength="254"
                  placeholder="billing@company.com"
                />
              </div>
            </div>

            <button
              className="mt-2 flex w-full items-center justify-center gap-2 rounded-xl bg-forest-900 hover:bg-forest-850 px-4 py-2.5 text-xs font-bold text-ivory-100 transition shadow-sm disabled:cursor-wait disabled:opacity-60"
              type="submit"
              disabled={saving || !fields.name.trim()}
            >
              <Plus size={15} />
              {saving ? "Saving Customer…" : "Add to Workspace"}
            </button>
          </div>
        </form>
        )}

        {/* Customer Directory Table */}
        <section className="rounded-2xl border border-ivory-300 bg-white p-5 sm:p-6 shadow-card">
          <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center border-b border-ivory-200 pb-4">
            <div>
              <p className="text-[10px] font-extrabold uppercase tracking-widest text-ink-500 font-display">
                All Workspace Records
              </p>
              <h2 className="mt-0.5 font-display text-base font-bold text-ink-950">
                Customer List
                {search && (
                  <span className="ml-2 text-xs font-normal text-ink-500">
                    ({filteredCustomers.length} of {customers.length})
                  </span>
                )}
              </h2>
            </div>

            {/* Search & Export Toolbar */}
            <div className="flex flex-wrap items-center gap-2.5">
              <search className="relative w-full sm:w-60">
                <Search
                  size={15}
                  className="absolute left-3 top-1/2 -translate-y-1/2 text-ink-400"
                  aria-hidden="true"
                />
                <input
                  className="w-full rounded-xl border border-ivory-300 bg-ivory-50 py-2 pl-9 pr-8 text-xs text-ink-900 outline-none transition placeholder:text-ink-400 focus:border-jade-600 focus:bg-white focus:ring-2 focus:ring-jade-500/20"
                  type="search"
                  placeholder="Filter loaded list…"
                  aria-label="Filter loaded customers by name or email"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
                {search && (
                  <button
                    type="button"
                    onClick={() => setSearch("")}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-ink-400 hover:text-ink-700"
                    aria-label="Clear filter"
                  >
                    <X size={14} />
                  </button>
                )}
              </search>
              <button
                type="button"
                onClick={exportCustomersCsv}
                disabled={!filteredCustomers.length}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border border-ivory-300 bg-white px-3 py-1.5 text-xs font-semibold text-ink-700 shadow-sm transition hover:bg-ivory-200 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Download size={13} aria-hidden="true" />
                <span>Export CSV</span>
              </button>
            </div>
          </div>

          {isUnlocked && (
            <search className="mt-4 rounded-xl border border-jade-200 bg-jade-50/50 p-3.5">
              <form
                onSubmit={runBlindIndexLookup}
                className="flex flex-col gap-2.5 sm:flex-row sm:items-end"
                aria-labelledby="zk-blind-lookup-label"
              >
                <div className="flex-1">
                  <label
                    id="zk-blind-lookup-label"
                    htmlFor="zk-blind-lookup"
                    className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-jade-900"
                  >
                    <ShieldCheck size={13} aria-hidden="true" />
                    ZK Blind-Index Server Lookup
                  </label>
                  <p id="zk-blind-help" className="mt-0.5 text-[11px] text-ink-600">
                    Hashes an exact email (or name if blank) into HMAC-SHA256 in browser RAM before querying the server.
                  </p>
                  <input
                    id="zk-blind-lookup"
                    name="blindLookup"
                    type="search"
                    aria-describedby="zk-blind-help"
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    value={blindLookupQuery}
                    onChange={(event) => setBlindLookupQuery(event.target.value)}
                    placeholder="Exact billing email (e.g. billing@acme.com)"
                    className="mt-1.5 w-full rounded-xl border border-jade-200 bg-white px-3 py-2 text-xs text-ink-900 outline-none transition placeholder:text-ink-400 focus:border-jade-600 focus:ring-2 focus:ring-jade-500/20"
                  />
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="submit"
                    disabled={!blindLookupQuery.trim() || loading}
                    className="inline-flex min-h-[36px] items-center justify-center rounded-xl bg-jade-700 px-3.5 py-2 text-xs font-bold text-white transition hover:bg-jade-800 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    Lookup Tag
                  </button>
                  {activeBlindTag && (
                    <button
                      type="button"
                      onClick={clearBlindIndexLookup}
                      className="inline-flex min-h-[36px] items-center justify-center rounded-xl border border-ivory-300 bg-white px-3 py-2 text-xs font-semibold text-ink-700 transition hover:bg-ivory-100"
                    >
                      Show All
                    </button>
                  )}
                </div>
              </form>
              {activeBlindTag && (
                <p className="mt-2 font-mono text-[11px] text-jade-900" role="status" aria-live="polite">
                  Server matched blind index <span className="font-bold">{activeBlindTag.slice(0, 16)}…</span> ({customers.length} record{customers.length === 1 ? "" : "s"}).
                </p>
              )}
            </search>
          )}

          {loading ? (
            <div className="py-16 text-center">
              <div className="mx-auto h-7 w-7 animate-spin rounded-full border-2 border-ivory-400 border-t-jade-600" />
              <p className="mt-3 text-xs text-ink-500">Loading workspace customers…</p>
            </div>
          ) : filteredCustomers.length > 0 ? (
            <div className="divide-y divide-ivory-200">
              {filteredCustomers.map((customer) => {
                const initials = customer.displayName
                  .split(/\s+/)
                  .slice(0, 2)
                  .map((p) => p[0])
                  .join("")
                  .toUpperCase();

                return (
                  <article
                    key={customer._id}
                    className="flex flex-wrap items-center justify-between gap-3 py-3.5 first:pt-3 last:pb-1 group"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-ivory-200 border border-ivory-300 text-xs font-bold text-ink-700 font-display">
                        {initials || "C"}
                      </span>
                      <div className="min-w-0">
                        <p className="flex items-center gap-2 truncate font-semibold text-sm text-ink-950">
                          <span className="truncate">{customer.displayName}</span>
                          {customer.hasEnvelope && (
                            <span
                              className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[9px] font-bold uppercase ${
                                customer.isDecrypted
                                  ? "border-jade-300 bg-jade-50 text-jade-800"
                                  : "border-champagne-300 bg-champagne-50 text-champagne-800"
                              }`}
                            >
                              {customer.isDecrypted ? <ShieldCheck size={10} /> : <LockKeyhole size={10} />}
                              {customer.isDecrypted ? "ZK Encrypted" : "Locked"}
                            </span>
                          )}
                        </p>
                        <p className="truncate text-xs text-ink-500 flex items-center gap-1.5 mt-0.5">
                          {customer.displayEmail ? (
                            <span>{customer.displayEmail}</span>
                          ) : (
                            <span className="italic text-ink-400">
                              {customer.hasEnvelope && !customer.isDecrypted ? "Encrypted email" : "No email registered"}
                            </span>
                          )}
                          <span className="text-ivory-400">·</span>
                          <span className="font-mono text-[10px] text-ink-400">
                            ID: {customer._id.slice(-6)}
                          </span>
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setSummaryCustomer(customer)}
                        aria-label={`View billing summary for ${customer.displayName}`}
                        className="inline-flex min-h-[32px] items-center gap-1.5 rounded-lg border border-ivory-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-ink-700 transition hover:bg-ivory-100"
                      >
                        <ReceiptText size={13} aria-hidden="true" />
                        <span>Summary</span>
                      </button>
                      {canManage && (
                        <>
                          <button
                            className="grid h-8 w-8 place-items-center rounded-lg text-ink-400 transition hover:bg-jade-50 hover:text-jade-700 disabled:cursor-not-allowed disabled:opacity-40"
                            type="button"
                            disabled={customer.hasEnvelope && !customer.isDecrypted}
                            onClick={() => openEditModal(customer)}
                            aria-label={`Edit customer ${customer.displayName}`}
                            title={
                              customer.hasEnvelope && !customer.isDecrypted
                                ? "Unlock Vault to edit encrypted customer"
                                : isUnlocked && !customer.hasEnvelope
                                ? "Edit & encrypt with Vault"
                                : "Edit customer"
                            }
                          >
                            <Pencil size={14} />
                          </button>
                          <button
                            className="grid h-8 w-8 place-items-center rounded-lg text-ink-400 transition hover:bg-rose-50 hover:text-rose-600 focus-visible:ring-2 focus-visible:ring-rose-500/20"
                            type="button"
                            onClick={() => setCustomerToDelete(customer)}
                            aria-label={`Remove customer ${customer.displayName}`}
                            title="Remove customer"
                          >
                            <Trash2 size={15} />
                          </button>
                        </>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          ) : (
            <div className="py-16 text-center">
              <div className="mx-auto grid h-12 w-12 place-items-center rounded-2xl bg-ivory-200 text-ink-400">
                <UsersRound size={22} />
              </div>
              <p className="mt-3 text-sm font-semibold text-ink-800">
                {search || activeBlindTag ? "No matching customers found" : "No customers registered yet"}
              </p>
              <p className="mt-1 text-xs text-ink-500 max-w-sm mx-auto">
                {activeBlindTag
                  ? "No encrypted customer matched that exact HMAC-SHA256 blind index tag."
                  : search
                  ? `No customer matches the query “${search}”. Check spelling or clear search.`
                  : "Add your first client profile using the form to start tracking subscriptions and usage."}
              </p>
              {(search || activeBlindTag) && (
                <button
                  type="button"
                  onClick={() => {
                    setSearch("");
                    if (activeBlindTag) clearBlindIndexLookup();
                  }}
                  className="mt-3 text-xs font-semibold text-jade-700 hover:underline"
                >
                  {activeBlindTag ? "Show all customers" : "Clear filter"}
                </button>
              )}
            </div>
          )}
        </section>
      </section>

      {/* Edit Customer Modal */}
      {customerToEdit && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div
            className="fixed inset-0 bg-forest-950/60 backdrop-blur-sm"
            onClick={() => setCustomerToEdit(null)}
          />
          <form
            onSubmit={saveCustomerEdit}
            className="relative w-full max-w-md space-y-4 rounded-2xl border border-ivory-300 bg-white p-6 shadow-modal"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-ink-950">
                Edit Customer Profile
              </h3>
              <span className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold ${isUnlocked ? "bg-jade-50 text-jade-800 border border-jade-200" : "bg-ivory-200 text-ink-600"}`}>
                {isUnlocked ? "ZK Encrypted Save" : "Plaintext Save"}
              </span>
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold uppercase tracking-wider text-ink-600" htmlFor="edit-customer-name">
                Customer Name
              </label>
              <input
                id="edit-customer-name"
                value={editFields.name}
                onChange={(e) => setEditFields({ ...editFields, name: e.target.value })}
                maxLength="120"
                required
                className="w-full rounded-xl border border-ivory-300 bg-ivory-50 px-3.5 py-2 text-sm outline-none focus:border-jade-600 focus:bg-white"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold uppercase tracking-wider text-ink-600" htmlFor="edit-customer-email">
                Billing Email
              </label>
              <input
                id="edit-customer-email"
                type="email"
                value={editFields.email}
                onChange={(e) => setEditFields({ ...editFields, email: e.target.value })}
                maxLength="254"
                placeholder="billing@company.com"
                className="w-full rounded-xl border border-ivory-300 bg-ivory-50 px-3.5 py-2 text-sm outline-none focus:border-jade-600 focus:bg-white"
              />
            </div>
            <div className="flex justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setCustomerToEdit(null)}
                className="rounded-xl border border-ivory-300 px-3.5 py-2 text-xs font-semibold text-ink-700 hover:bg-ivory-200 transition"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving || !editFields.name.trim()}
                className="rounded-xl bg-forest-900 hover:bg-forest-850 px-4 py-2 text-xs font-bold text-ivory-100 transition disabled:opacity-60"
              >
                {saving ? "Saving…" : "Save Changes"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {customerToDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div
            className="fixed inset-0 bg-forest-950/60 backdrop-blur-sm"
            onClick={() => setCustomerToDelete(null)}
          />
          <div className="relative w-full max-w-md rounded-2xl border border-ivory-300 bg-white p-6 shadow-modal">
            <h3 className="font-display text-base font-bold text-ink-950">
              Remove Customer?
            </h3>
            <p className="mt-2 text-xs leading-relaxed text-ink-600">
              Are you sure you want to remove <span className="font-bold text-ink-900">{customerToDelete.displayName || customerToDelete.name}</span> from this workspace?
              Existing invoices will retain historical snapshot data.
            </p>
            <div className="mt-5 flex justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setCustomerToDelete(null)}
                className="rounded-xl border border-ivory-300 px-3.5 py-2 text-xs font-semibold text-ink-700 hover:bg-ivory-200 transition"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={confirmRemoveCustomer}
                disabled={deletingId === customerToDelete._id}
                className="rounded-xl bg-rose-600 hover:bg-rose-700 px-4 py-2 text-xs font-bold text-white transition disabled:opacity-60"
              >
                {deletingId === customerToDelete._id ? "Removing…" : "Confirm Removal"}
              </button>
            </div>
          </div>
        </div>
      )}

      {summaryCustomer && (
        <CustomerBillingModal
          customer={summaryCustomer}
          onClose={() => setSummaryCustomer(null)}
        />
      )}
    </div>
  );
}
