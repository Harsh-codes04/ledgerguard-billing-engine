import { useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  Archive,
  Boxes,
  Check,
  Download,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  X,
} from "lucide-react";
import { apiRequest } from "../api.js";
import { useAuth } from "../context/AuthContext.jsx";
import { downloadCsvFile, formatMoney, parseRupeesToPaise } from "../format.js";
import ReadOnlyRoleNotice, { canManageBilling } from "./ReadOnlyRoleNotice.jsx";

const COMMON_UNITS = ["request", "seat", "hour", "GB", "month", "transaction"];

export default function PlansPanel({ plans, onPlansChanged }) {
  const { user } = useAuth();
  const canManage = canManageBilling(user);
  const [form, setForm] = useState({ name: "", unitLabel: "unit", price: "" });
  const [planToEdit, setPlanToEdit] = useState(null);
  const [editForm, setEditForm] = useState({ name: "", unitLabel: "unit", price: "" });
  const [editError, setEditError] = useState("");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("active");
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!planToEdit) return undefined;
    const onKeyDown = (event) => {
      if (event.key === "Escape" && !busy) setPlanToEdit(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [planToEdit, busy]);

  const previewPaise = useMemo(() => {
    if (!form.price) return null;
    return parseRupeesToPaise(form.price);
  }, [form.price]);

  const editPreviewPaise = useMemo(() => {
    if (!editForm.price) return null;
    return parseRupeesToPaise(editForm.price);
  }, [editForm.price]);

  const filteredPlans = useMemo(() => {
    const query = search.trim().toLowerCase();
    return plans.filter((plan) => {
      const isActive = plan.active !== false;
      const matchesStatus =
        statusFilter === "all" ||
        (statusFilter === "active" && isActive) ||
        (statusFilter === "archived" && !isActive);
      const matchesQuery =
        !query ||
        plan.name.toLowerCase().includes(query) ||
        plan.unitLabel.toLowerCase().includes(query);
      return matchesStatus && matchesQuery;
    });
  }, [plans, search, statusFilter]);

  function openEditModal(plan) {
    setEditError("");
    setSuccess("");
    setPlanToEdit(plan);
    setEditForm({
      name: plan.name || "",
      unitLabel: plan.unitLabel || "unit",
      price: (Number(plan.unitPricePaise || 0) / 100).toFixed(2),
    });
  }

  async function savePlanEdit(event) {
    event.preventDefault();
    if (!planToEdit) return;
    setEditError("");
    setSuccess("");

    const unitPricePaise = parseRupeesToPaise(editForm.price);
    if (unitPricePaise === null) {
      setEditError("Please enter a valid price in rupees with up to 2 decimal places.");
      return;
    }

    setBusy(true);
    try {
      const data = await apiRequest(`/api/plans/${planToEdit._id}`, {
        method: "PATCH",
        body: {
          name: editForm.name.trim(),
          unitLabel: editForm.unitLabel.trim() || "unit",
          unitPricePaise,
        },
      });
      onPlansChanged(
        plans
          .map((item) => (item._id === planToEdit._id ? data.plan : item))
          .sort((left, right) => left.name.localeCompare(right.name))
      );
      setPlanToEdit(null);
      setSuccess(
        `Updated “${data.plan.name}” to ${formatMoney(data.plan.unitPricePaise)} per ${data.plan.unitLabel}.`
      );
    } catch (requestError) {
      setEditError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  function exportPlansCsv() {
    const headings = [
      "Plan ID",
      "Plan Name",
      "Billing Unit",
      "Unit Price (INR)",
      "Unit Price (Paise)",
      "Status",
      "Created At",
    ];
    const rows = filteredPlans.map((plan) => [
      plan._id,
      plan.name,
      plan.unitLabel,
      (Number(plan.unitPricePaise || 0) / 100).toFixed(2),
      plan.unitPricePaise,
      plan.active === false ? "archived" : "active",
      plan.createdAt || "",
    ]);
    downloadCsvFile({
      filename: `ledgerguard-plans-${statusFilter}-${new Date().toISOString().slice(0, 10)}.csv`,
      headings,
      rows,
    });
  }

  async function togglePlanStatus(plan) {
    const nextActive = plan.active === false;
    setError("");
    setSuccess("");
    setBusy(true);
    try {
      const data = await apiRequest(`/api/plans/${plan._id}/status`, {
        method: "PATCH",
        body: { active: nextActive },
      });
      onPlansChanged(plans.map((item) => (item._id === plan._id ? data.plan : item)));
      setSuccess(`Plan “${plan.name}” ${nextActive ? "reactivated" : "archived"}.`);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function submit(event) {
    event.preventDefault();
    setError("");
    setSuccess("");

    const unitPricePaise = parseRupeesToPaise(form.price);
    if (unitPricePaise === null) {
      setError("Please enter a valid price in rupees with up to 2 decimal places.");
      return;
    }

    setBusy(true);
    try {
      const data = await apiRequest("/api/plans", {
        method: "POST",
        body: {
          name: form.name.trim(),
          unitLabel: form.unitLabel.trim() || "unit",
          unitPricePaise,
        },
      });
      onPlansChanged(
        [...plans, data.plan].sort((left, right) =>
          left.name.localeCompare(right.name)
        )
      );
      setForm({ name: "", unitLabel: "unit", price: "" });
      setSuccess(`Plan “${data.plan.name}” saved at ${formatMoney(data.plan.unitPricePaise)} per ${data.plan.unitLabel}.`);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      {!canManage && (
        <ReadOnlyRoleNotice
          role={user?.role}
          summary={
            <>
              inspect active and archived workspace rate cards, while creating, archiving, or restoring billing plans requires{" "}
              <span className="font-mono">OrgAdmin</span> or <span className="font-mono">BillingManager</span>.
            </>
          }
        />
      )}

      <section className={`grid items-start gap-6 ${canManage ? "xl:grid-cols-[minmax(300px,0.75fr)_minmax(0,1.45fr)]" : ""}`}>
      {/* Create Rate Plan Form */}
      {canManage && (
      <form
        className="rounded-2xl border border-ivory-300 bg-white p-5 sm:p-6 shadow-card"
        onSubmit={submit}
      >
        <div className="mb-4 flex items-center justify-between">
          <div className="grid h-10 w-10 place-items-center rounded-xl bg-jade-50 border border-jade-200 text-jade-700">
            <Plus size={19} strokeWidth={2.2} />
          </div>
          <span className="rounded-full bg-ivory-200 px-2.5 py-0.5 text-[10px] font-bold text-ink-600">
            Rate Definition
          </span>
        </div>

        <h2 className="font-display text-base font-bold text-ink-950">
          Create Billing Plan
        </h2>
        <p className="mt-1 text-xs text-ink-500 leading-relaxed">
          Define the unit cost for meter tracking. Fixed recurring fees can use unit “month”.
        </p>

        {error && (
          <div className="mt-4 flex items-start gap-2 rounded-xl border border-rose-300 bg-rose-50 p-3 text-xs text-rose-800" role="alert">
            <AlertCircle size={15} className="shrink-0 mt-0.5 text-rose-600" />
            <span>{error}</span>
          </div>
        )}

        {success && (
          <div className="mt-4 flex items-start gap-2 rounded-xl border border-jade-300 bg-jade-50 p-3 text-xs text-jade-800" role="status">
            <Check size={15} className="shrink-0 mt-0.5 text-jade-600" />
            <span>{success}</span>
          </div>
        )}

        <div className="mt-5 space-y-4">
          <div>
            <label
              className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-ink-600"
              htmlFor="planName"
            >
              Plan Name <span className="text-rose-500">*</span>
            </label>
            <input
              className="w-full rounded-xl border border-ivory-300 bg-ivory-50 px-3.5 py-2.5 text-sm text-ink-900 outline-none transition placeholder:text-ink-400 focus:border-jade-600 focus:bg-white focus:ring-2 focus:ring-jade-500/20"
              id="planName"
              value={form.name}
              onChange={(event) => setForm({ ...form, name: event.target.value })}
              maxLength="100"
              placeholder="e.g. Standard API Meter"
              required
            />
          </div>

          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <label
                className="text-xs font-semibold uppercase tracking-wider text-ink-600"
                htmlFor="unitLabel"
              >
                Metered Unit <span className="text-rose-500">*</span>
              </label>
              <span className="text-[10px] text-ink-400">e.g. request, seat</span>
            </div>
            <input
              className="w-full rounded-xl border border-ivory-300 bg-ivory-50 px-3.5 py-2.5 text-sm text-ink-900 outline-none transition placeholder:text-ink-400 focus:border-jade-600 focus:bg-white focus:ring-2 focus:ring-jade-500/20"
              id="unitLabel"
              value={form.unitLabel}
              onChange={(event) => setForm({ ...form, unitLabel: event.target.value })}
              maxLength="30"
              placeholder="request, seat, GB, hour, month"
              required
            />

            {/* Quick unit suggestion chips */}
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <span className="text-[10px] text-ink-400 mr-1">Presets:</span>
              {COMMON_UNITS.map((unit) => (
                <button
                  key={unit}
                  type="button"
                  onClick={() => setForm({ ...form, unitLabel: unit })}
                  className={`rounded-lg px-2 py-0.5 text-[10px] font-medium transition ${
                    form.unitLabel === unit
                      ? "bg-jade-600 text-white"
                      : "bg-ivory-200 text-ink-600 hover:bg-ivory-300"
                  }`}
                >
                  {unit}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label
              className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-ink-600"
              htmlFor="planPrice"
            >
              Price Per Unit (₹ INR) <span className="text-rose-500">*</span>
            </label>
            <div className="relative">
              <span className="absolute left-3.5 top-2.5 text-sm font-bold text-ink-500">
                ₹
              </span>
              <input
                className="w-full rounded-xl border border-ivory-300 bg-ivory-50 py-2.5 pl-8 pr-3.5 text-sm font-mono text-ink-900 outline-none transition placeholder:text-ink-400 focus:border-jade-600 focus:bg-white focus:ring-2 focus:ring-jade-500/20"
                id="planPrice"
                type="number"
                min="0"
                step="0.01"
                value={form.price}
                onChange={(event) => setForm({ ...form, price: event.target.value })}
                placeholder="25.00"
                required
              />
            </div>

            {previewPaise !== null && (
              <p className="mt-1.5 text-[11px] text-ink-500">
                Staged rate: <span className="font-semibold text-jade-800">{formatMoney(previewPaise)}</span> per <span className="font-semibold text-ink-700">{form.unitLabel || "unit"}</span> ({previewPaise} paise)
              </p>
            )}
          </div>

          <button
            className="mt-2 flex w-full items-center justify-center gap-2 rounded-xl bg-forest-900 hover:bg-forest-850 px-4 py-2.5 text-xs font-bold text-ivory-100 transition shadow-sm disabled:cursor-wait disabled:opacity-60"
            type="submit"
            disabled={busy || !form.name.trim() || !form.price}
          >
            <Plus size={15} />
            {busy ? "Saving Plan…" : "Save Billing Plan"}
          </button>
        </div>
      </form>
      )}

      {/* Plans List Table */}
      <section className="rounded-2xl border border-ivory-300 bg-white p-5 sm:p-6 shadow-card">
        <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center border-b border-ivory-200 pb-4">
          <div>
            <p className="text-[10px] font-extrabold uppercase tracking-widest text-ink-500 font-display">
              Workspace Rate Card
            </p>
            <h2 className="mt-0.5 font-display text-base font-bold text-ink-950">
              {statusFilter === "archived"
                ? "Archived Plans"
                : statusFilter === "all"
                ? "All Billing Plans"
                : "Active Plans"}
              {search && (
                <span className="ml-2 text-xs font-normal text-ink-500">
                  ({filteredPlans.length} of {plans.length})
                </span>
              )}
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="flex items-center rounded-xl border border-ivory-300 bg-ivory-50 p-1 text-xs">
              {["active", "archived", "all"].map((tab) => (
                <button
                  key={tab}
                  type="button"
                  aria-pressed={statusFilter === tab}
                  onClick={() => setStatusFilter(tab)}
                  className={`rounded-lg px-2.5 py-1 text-xs font-semibold capitalize transition ${
                    statusFilter === tab
                      ? "bg-white text-ink-950 shadow-sm"
                      : "text-ink-500 hover:text-ink-800"
                  }`}
                >
                  {tab}
                </button>
              ))}
            </div>
            {/* Search bar */}
            <div className="relative w-full sm:w-52">
            <Search
              size={15}
              className="absolute left-3 top-1/2 -translate-y-1/2 text-ink-400"
              aria-hidden="true"
            />
            <input
              className="w-full rounded-xl border border-ivory-300 bg-ivory-50 py-2 pl-9 pr-8 text-xs text-ink-900 outline-none transition placeholder:text-ink-400 focus:border-jade-600 focus:bg-white focus:ring-2 focus:ring-jade-500/20"
              type="search"
              placeholder="Search plans or units…"
              aria-label="Search plans"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch("")}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-ink-400 hover:text-ink-700"
                aria-label="Clear search"
              >
                <X size={14} />
              </button>
            )}
            </div>
            <button
              type="button"
              onClick={exportPlansCsv}
              disabled={!filteredPlans.length}
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-xl border border-ivory-300 bg-white px-3 py-1.5 text-xs font-semibold text-ink-700 shadow-sm transition hover:bg-ivory-200 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Download size={13} aria-hidden="true" />
              <span>Export CSV</span>
            </button>
          </div>
        </div>

        {filteredPlans.length > 0 ? (
          <div className="divide-y divide-ivory-200">
            {filteredPlans.map((plan) => (
              <article
                key={plan._id}
                className="flex flex-wrap items-center justify-between gap-3 py-3.5 first:pt-3 last:pb-1 group"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-jade-50 border border-jade-200 text-sm font-bold text-jade-800">
                    ₹
                  </span>
                  <div className="min-w-0">
                    <p className="truncate font-semibold text-sm text-ink-950">
                      {plan.name}
                    </p>
                    <p className="text-xs text-ink-500 flex items-center gap-2 mt-0.5">
                      <span className="inline-flex items-center rounded-md bg-ivory-200 px-2 py-0.5 text-[10px] font-semibold text-ink-700">
                        Per {plan.unitLabel}
                      </span>
                      <span className="font-mono text-[10px] text-ink-400">
                        ID: {plan._id.slice(-6)}
                      </span>
                      {plan.active === false && (
                        <span className="rounded-full border border-ivory-400 bg-ivory-200 px-2 py-0.5 text-[10px] font-bold uppercase text-ink-600">
                          Archived
                        </span>
                      )}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2.5">
                  <div className="text-right">
                    <p className="font-mono font-bold text-base text-ink-950">
                      {formatMoney(plan.unitPricePaise)}
                    </p>
                    <p className="text-[10px] text-ink-400 uppercase tracking-wider font-semibold">
                      /{plan.unitLabel}
                    </p>
                  </div>
                  {canManage && (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => openEditModal(plan)}
                        className="grid h-8 w-8 place-items-center rounded-lg text-ink-400 transition hover:bg-jade-50 hover:text-jade-700 disabled:opacity-50"
                        aria-label={`Edit plan ${plan.name}`}
                        title="Edit plan rate or details"
                      >
                        <Pencil size={14} />
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => togglePlanStatus(plan)}
                        className={`inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-[11px] font-semibold transition disabled:opacity-50 ${
                          plan.active === false
                            ? "border-jade-300 bg-jade-50 text-jade-800 hover:bg-jade-100"
                            : "border-ivory-300 bg-white text-ink-600 hover:bg-ivory-100"
                        }`}
                        title={plan.active === false ? "Reactivate plan" : "Archive plan"}
                      >
                        {plan.active === false ? <RotateCcw size={12} /> : <Archive size={12} />}
                        <span>{plan.active === false ? "Restore" : "Archive"}</span>
                      </button>
                    </div>
                  )}
                </div>
              </article>
            ))}
          </div>
        ) : (
          <div className="py-16 text-center">
            <div className="mx-auto grid h-12 w-12 place-items-center rounded-2xl bg-ivory-200 text-ink-400">
              <Boxes size={22} />
            </div>
            <p className="mt-3 text-sm font-semibold text-ink-800">
              {search
                ? "No matching rate plans"
                : statusFilter === "archived"
                ? "No archived billing plans"
                : "No billing plans created yet"}
            </p>
            <p className="mt-1 text-xs text-ink-500 max-w-sm mx-auto">
              {search
                ? `No plan matches “${search}”. Try another keyword or clear search.`
                : statusFilter === "archived"
                ? "Archived rate plans will appear here if you retire older pricing tiers."
                : "Create your first billing plan with the rate card form on the left."}
            </p>
            {search && (
              <button
                type="button"
                onClick={() => setSearch("")}
                className="mt-3 text-xs font-semibold text-jade-700 hover:underline"
              >
                Clear filter
              </button>
            )}
          </div>
        )}
      </section>
      </section>

      {planToEdit && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-plan-title"
        >
          <button
            type="button"
            aria-label="Close edit plan dialog"
            className="fixed inset-0 bg-forest-950/60 backdrop-blur-sm"
            onClick={() => !busy && setPlanToEdit(null)}
          />
          <form
            onSubmit={savePlanEdit}
            className="relative w-full max-w-md space-y-4 rounded-2xl border border-ivory-300 bg-white p-6 shadow-modal"
          >
            <div className="flex items-center justify-between">
              <h3 id="edit-plan-title" className="font-display text-base font-bold text-ink-950">
                Edit Billing Plan
              </h3>
              <button
                type="button"
                onClick={() => !busy && setPlanToEdit(null)}
                aria-label="Close"
                className="rounded-lg p-1 text-ink-400 hover:bg-ivory-200 hover:text-ink-700"
              >
                <X size={16} />
              </button>
            </div>
            <p className="text-xs leading-relaxed text-ink-500">
              Changes apply to future metered usage and new subscriptions. Existing usage records, subscriptions, and invoices preserve their snapshotted historical rate.
            </p>
            {editError && (
              <div className="flex items-start gap-2 rounded-xl border border-rose-300 bg-rose-50 p-3 text-xs text-rose-800" role="alert">
                <AlertCircle size={15} className="mt-0.5 shrink-0 text-rose-600" />
                <span>{editError}</span>
              </div>
            )}
            <div>
              <label className="mb-1 block text-xs font-semibold uppercase tracking-wider text-ink-600" htmlFor="edit-plan-name">
                Plan Name
              </label>
              <input
                id="edit-plan-name"
                value={editForm.name}
                onChange={(e) => setEditForm({ ...editForm, name: e.target.value })}
                maxLength="100"
                required
                className="w-full rounded-xl border border-ivory-300 bg-ivory-50 px-3.5 py-2 text-sm outline-none focus:border-jade-600 focus:bg-white"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold uppercase tracking-wider text-ink-600" htmlFor="edit-plan-unit">
                Metered Unit
              </label>
              <input
                id="edit-plan-unit"
                value={editForm.unitLabel}
                onChange={(e) => setEditForm({ ...editForm, unitLabel: e.target.value })}
                maxLength="30"
                required
                className="w-full rounded-xl border border-ivory-300 bg-ivory-50 px-3.5 py-2 text-sm outline-none focus:border-jade-600 focus:bg-white"
              />
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                {COMMON_UNITS.map((unit) => (
                  <button
                    key={unit}
                    type="button"
                    onClick={() => setEditForm({ ...editForm, unitLabel: unit })}
                    className={`rounded-lg px-2 py-0.5 text-[10px] font-medium transition ${
                      editForm.unitLabel === unit
                        ? "bg-jade-600 text-white"
                        : "bg-ivory-200 text-ink-600 hover:bg-ivory-300"
                    }`}
                  >
                    {unit}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold uppercase tracking-wider text-ink-600" htmlFor="edit-plan-price">
                Price Per Unit (₹ INR)
              </label>
              <div className="relative">
                <span className="absolute left-3.5 top-2 text-sm font-bold text-ink-500">₹</span>
                <input
                  id="edit-plan-price"
                  type="number"
                  min="0"
                  step="0.01"
                  value={editForm.price}
                  onChange={(e) => setEditForm({ ...editForm, price: e.target.value })}
                  required
                  className="w-full rounded-xl border border-ivory-300 bg-ivory-50 py-2 pl-8 pr-3.5 font-mono text-sm outline-none focus:border-jade-600 focus:bg-white"
                />
              </div>
              {editPreviewPaise !== null && (
                <p className="mt-1.5 text-[11px] text-ink-500">
                  Updated rate: <span className="font-semibold text-jade-800">{formatMoney(editPreviewPaise)}</span> per{" "}
                  <span className="font-semibold text-ink-700">{editForm.unitLabel || "unit"}</span> ({editPreviewPaise} paise)
                </p>
              )}
            </div>
            <div className="flex justify-end gap-2.5 pt-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => setPlanToEdit(null)}
                className="rounded-xl border border-ivory-300 px-3.5 py-2 text-xs font-semibold text-ink-700 hover:bg-ivory-200 transition disabled:opacity-60"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy || !editForm.name.trim() || !editForm.price}
                className="rounded-xl bg-forest-900 hover:bg-forest-850 px-4 py-2 text-xs font-bold text-ivory-100 transition disabled:opacity-60"
              >
                {busy ? "Saving…" : "Save Rate"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
