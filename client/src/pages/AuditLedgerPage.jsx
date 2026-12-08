import { useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  Check,
  Download,
  FileClock,
  FileJson,
  Link2,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  X,
} from "lucide-react";
import { apiRequest } from "../api.js";
import { useAuth } from "../context/AuthContext.jsx";
import { downloadCsvFile, downloadJsonFile } from "../format.js";

const RESOURCE_FILTERS = ["all", "customers", "plans", "subscriptions", "usage", "invoices", "payments", "webhooks", "team", "workspace"];

function formatTimestamp(value) {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}

function buildAuditQuery({ resourceFilter, payloadAuthFilter, beforeSequence } = {}) {
  const params = new URLSearchParams();
  params.set("limit", "50");
  if (resourceFilter && resourceFilter !== "all") params.set("resource", resourceFilter);
  if (payloadAuthFilter && payloadAuthFilter !== "all") params.set("payloadAuth", payloadAuthFilter);
  if (beforeSequence) params.set("beforeSequence", String(beforeSequence));
  return `?${params.toString()}`;
}

export default function AuditLedgerPage() {
  const { workspaceSocket, realtimeStatus } = useAuth();
  const [events, setEvents] = useState([]);
  const [resourceFilter, setResourceFilter] = useState("all");
  const [payloadAuthFilter, setPayloadAuthFilter] = useState("all");
  const [hasMore, setHasMore] = useState(false);
  const [nextBeforeSequence, setNextBeforeSequence] = useState(null);
  const [search, setSearch] = useState("");
  const [verification, setVerification] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [error, setError] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    const query = buildAuditQuery({ resourceFilter, payloadAuthFilter });
    apiRequest(`/api/audit${query}`, { signal: controller.signal })
      .then((data) => {
        setEvents(data.events || []);
        setHasMore(Boolean(data.hasMore));
        setNextBeforeSequence(data.nextBeforeSequence ?? null);
        setError("");
      })
      .catch((requestError) => {
        if (requestError.name !== "AbortError") setError(requestError.message);
      })
      .finally(() => setLoading(false));
    return () => controller.abort();
  }, [refreshKey, resourceFilter, payloadAuthFilter]);

  async function loadOlderEvents() {
    if (!hasMore || !nextBeforeSequence || loadingMore) return;
    setLoadingMore(true);
    setError("");
    try {
      const query = buildAuditQuery({
        resourceFilter,
        payloadAuthFilter,
        beforeSequence: nextBeforeSequence,
      });
      const data = await apiRequest(`/api/audit${query}`);
      setEvents((current) => {
        const seen = new Set(current.map((item) => item._id));
        const appended = (data.events || []).filter((item) => !seen.has(item._id));
        return [...current, ...appended];
      });
      setHasMore(Boolean(data.hasMore));
      setNextBeforeSequence(data.nextBeforeSequence ?? null);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setLoadingMore(false);
    }
  }

  useEffect(() => {
    if (!workspaceSocket) return undefined;
    const refreshAudit = () => setRefreshKey((key) => key + 1);
    workspaceSocket.on("workspace:changed", refreshAudit);
    return () => workspaceSocket.off("workspace:changed", refreshAudit);
  }, [workspaceSocket]);

  const filteredEvents = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return events;
    return events.filter((event) =>
      `${event.sequence} ${event.action} ${event.resource} ${event.actorEmail} ${event.actorRole} ${event.requestId} ${event.entryHash}`
        .toLowerCase()
        .includes(q)
    );
  }, [events, search]);

  async function verifyChain() {
    setVerifying(true);
    setError("");
    try {
      const result = await apiRequest("/api/audit/verify");
      setVerification(result);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setVerifying(false);
    }
  }

  function exportAuditCsv() {
    const headings = [
      "Sequence",
      "Action",
      "Resource",
      "Actor Email",
      "Actor Role",
      "RSA Verified",
      "Request ID",
      "Previous Hash",
      "Entry Hash",
      "Recorded At",
    ];
    const rows = filteredEvents.map((ev) => [
      ev.sequence,
      ev.action,
      ev.resource,
      ev.actorEmail,
      ev.actorRole,
      ev.payloadSignatureVerified ? "YES" : "NO",
      ev.requestId || "",
      ev.prevHash,
      ev.entryHash,
      ev.recordedAt,
    ]);
    downloadCsvFile({
      filename: `ledgerguard-audit-${new Date().toISOString().slice(0, 10)}.csv`,
      headings,
      rows,
    });
  }

  function exportAuditJson() {
    downloadJsonFile({
      filename: `ledgerguard-audit-chain-${new Date().toISOString().slice(0, 10)}.json`,
      data: {
        exportedAt: new Date().toISOString(),
        resourceFilter,
        payloadAuthFilter,
        chainVerification: verification,
        events: filteredEvents,
      },
    });
  }

  const rsaVerifiedCount = filteredEvents.filter((item) => item.payloadSignatureVerified).length;

  return (
    <div className="space-y-7">
      <section className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div>
          <p className="inline-flex items-center gap-2 text-[10px] font-extrabold uppercase tracking-[0.2em] text-jade-700">
            <ShieldCheck size={14} /> Tamper-evident workspace history
          </p>
          <h1 className="mt-1 font-display text-2xl font-extrabold tracking-tight text-ink-950 sm:text-3xl">
            Cryptographic Audit Ledger
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-ink-500">
            Every billing mutation in this workspace is linked into a SHA-256 hash chain with request-ID tracing and RSA payload verification status.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={verifyChain}
            disabled={verifying || loading}
            className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-xl bg-forest-900 hover:bg-forest-850 px-4 py-2 text-xs font-bold text-ivory-100 shadow-sm transition disabled:opacity-60"
          >
            <Link2 size={14} />
            {verifying ? "Verifying Chain…" : "Verify Hash Chain"}
          </button>
          <button
            type="button"
            onClick={exportAuditCsv}
            disabled={!filteredEvents.length}
            className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl border border-ivory-300 bg-white px-3.5 py-2 text-xs font-semibold text-ink-700 shadow-card transition hover:bg-ivory-100 disabled:opacity-50"
          >
            <Download size={14} /> CSV
          </button>
          <button
            type="button"
            onClick={exportAuditJson}
            disabled={!filteredEvents.length}
            className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl border border-ivory-300 bg-white px-3.5 py-2 text-xs font-semibold text-ink-700 shadow-card transition hover:bg-ivory-100 disabled:opacity-50"
          >
            <FileJson size={14} /> JSON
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

      <section className="grid gap-4 sm:grid-cols-3">
        <article className="rounded-2xl border border-ivory-300 bg-white p-5 shadow-card">
          <p className="text-xs font-semibold uppercase tracking-wider text-ink-500">Audit Events (shown)</p>
          <p className="mt-1 font-display text-2xl font-extrabold text-ink-950">{loading ? "…" : filteredEvents.length}</p>
        </article>
        <article className="rounded-2xl border border-ivory-300 bg-white p-5 shadow-card">
          <p className="text-xs font-semibold uppercase tracking-wider text-ink-500">RSA Payload Signed</p>
          <p className="mt-1 font-display text-2xl font-extrabold text-jade-800">{loading ? "…" : rsaVerifiedCount}</p>
        </article>
        <article className="rounded-2xl border border-ivory-300 bg-white p-5 shadow-card">
          <p className="text-xs font-semibold uppercase tracking-wider text-ink-500">Latest Chain Head</p>
          <p className="mt-2 truncate font-mono text-xs font-bold text-ink-900">
            {events[0]?.entryHash ? `${events[0].entryHash.slice(0, 18)}…` : "GENESIS"}
          </p>
        </article>
      </section>

      {verification && (
        <div
          className={`flex items-start gap-3 rounded-2xl border p-4 text-sm ${
            verification.valid
              ? "border-jade-300 bg-jade-50 text-jade-900"
              : "border-rose-300 bg-rose-50 text-rose-900"
          }`}
          role="status"
        >
          {verification.valid ? (
            <Check size={18} className="mt-0.5 shrink-0 text-jade-700" />
          ) : (
            <ShieldAlert size={18} className="mt-0.5 shrink-0 text-rose-700" />
          )}
          <div>
            <p className="font-bold">
              {verification.valid
                ? `Hash chain verified across ${verification.totalChecked} audit event${verification.totalChecked === 1 ? "" : "s"}.`
                : `Hash chain verification failed at sequence #${verification.brokenAtSequence}.`}
            </p>
            <p className="mt-0.5 text-xs opacity-90">
              {verification.valid
                ? `Head hash: ${verification.latestHash}`
                : verification.reason}
            </p>
          </div>
        </div>
      )}

      {error && (
        <div className="flex items-center gap-2 rounded-2xl border border-rose-300 bg-rose-50 p-4 text-sm text-rose-800" role="alert">
          <AlertCircle size={16} className="shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <section className="overflow-hidden rounded-2xl border border-ivory-300 bg-white shadow-card">
        <div className="flex flex-col gap-3 border-b border-ivory-200 px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <div>
            <h2 className="font-display text-base font-bold text-ink-950">Hash-Chained Event Log</h2>
            <p className="mt-0.5 text-xs text-ink-500">Scoped strictly to this tenant database</p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <select
              aria-label="Filter by audit resource"
              value={resourceFilter}
              onChange={(e) => setResourceFilter(e.target.value)}
              className="rounded-xl border border-ivory-300 bg-ivory-50 px-3 py-1.5 text-xs font-semibold capitalize text-ink-800 outline-none focus:border-jade-600"
            >
              {RESOURCE_FILTERS.map((resName) => (
                <option key={resName} value={resName}>
                  {resName === "all" ? "All resources" : resName}
                </option>
              ))}
            </select>
            <select
              aria-label="Filter by payload authentication"
              value={payloadAuthFilter}
              onChange={(e) => setPayloadAuthFilter(e.target.value)}
              className="rounded-xl border border-ivory-300 bg-ivory-50 px-3 py-1.5 text-xs font-semibold text-ink-800 outline-none focus:border-jade-600"
            >
              <option value="all">All payload auth</option>
              <option value="rsa">RSA Verified only</option>
              <option value="jwt">JWT Session only</option>
            </select>
            <div className="relative w-full sm:w-56">
              <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-ink-400" />
              <input
                type="search"
                aria-label="Search audit events"
                placeholder="Search action, actor, hash…"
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
          </div>
        </div>

        {loading ? (
          <div className="p-12 text-center text-sm text-ink-500">Loading cryptographic audit log…</div>
        ) : filteredEvents.length ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[780px] text-left text-xs">
              <thead className="bg-ivory-100 text-[10px] font-bold uppercase tracking-wider text-ink-500">
                <tr>
                  <th className="px-4 py-3 sm:px-6">Seq</th>
                  <th className="px-4 py-3">Action</th>
                  <th className="px-4 py-3">Actor</th>
                  <th className="px-4 py-3">Hash Chain</th>
                  <th className="px-4 py-3">Payload Auth</th>
                  <th className="px-4 py-3 sm:px-6">Recorded</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ivory-200">
                {filteredEvents.map((event) => (
                  <tr key={event._id} className="transition hover:bg-ivory-50">
                    <td className="px-4 py-3.5 font-mono font-bold text-ink-900 sm:px-6">#{event.sequence}</td>
                    <td className="px-4 py-3.5">
                      <p className="font-semibold text-ink-950">{event.action.replaceAll("_", " ")}</p>
                      <p className="mt-0.5 font-mono text-[10px] text-ink-500">
                        {event.resource} {event.requestId ? `· req:${event.requestId.slice(0, 8)}` : ""}
                      </p>
                    </td>
                    <td className="px-4 py-3.5">
                      <p className="font-medium text-ink-900">{event.actorEmail}</p>
                      <p className="text-[10px] font-semibold uppercase text-ink-500">{event.actorRole}</p>
                    </td>
                    <td className="px-4 py-3.5 font-mono text-[11px]">
                      <p className="text-jade-800">curr: {event.entryHash.slice(0, 12)}…</p>
                      <p className="text-ink-400">prev: {event.prevHash === "GENESIS" ? "GENESIS" : `${event.prevHash.slice(0, 12)}…`}</p>
                    </td>
                    <td className="px-4 py-3.5">
                      {event.payloadSignatureVerified ? (
                        <span className="inline-flex items-center gap-1 rounded-full border border-jade-300 bg-jade-50 px-2 py-0.5 text-[10px] font-bold text-jade-800">
                          <ShieldCheck size={11} /> RSA Verified
                        </span>
                      ) : (
                        <span className="inline-flex items-center rounded-full border border-ivory-300 bg-ivory-100 px-2 py-0.5 text-[10px] font-semibold text-ink-600">
                          JWT Session
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3.5 text-ink-600 sm:px-6">{formatTimestamp(event.recordedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {hasMore && (
              <div className="flex items-center justify-between border-t border-ivory-200 bg-ivory-50/70 px-5 py-3 sm:px-6">
                <span className="text-[11px] text-ink-500">
                  Showing {events.length} event{events.length === 1 ? "" : "s"} (older history available)
                </span>
                <button
                  type="button"
                  onClick={loadOlderEvents}
                  disabled={loadingMore}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-ivory-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-ink-800 shadow-sm transition hover:bg-ivory-100 disabled:opacity-60"
                >
                  {loadingMore ? "Loading…" : "Load Older Events"}
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="px-6 py-14 text-center">
            <span className="mx-auto grid h-12 w-12 place-items-center rounded-2xl border border-ivory-300 bg-ivory-100 text-ink-500">
              <FileClock size={21} />
            </span>
            <h3 className="mt-4 font-display text-sm font-bold text-ink-900">
              {search || resourceFilter !== "all" || payloadAuthFilter !== "all"
                ? "No matching audit events"
                : "No audit events recorded yet"}
            </h3>
            <p className="mx-auto mt-1 max-w-sm text-xs leading-relaxed text-ink-500">
              {search || resourceFilter !== "all" || payloadAuthFilter !== "all"
                ? "Try clearing your search query or resetting the resource and payload authentication filters."
                : "Create a customer, plan, usage event, or invoice to start building this workspace’s tamper-evident SHA-256 chain."}
            </p>
          </div>
        )}
      </section>
    </div>
  );
}
