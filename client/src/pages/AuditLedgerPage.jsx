import { useEffect, useState } from "react";
import {
  AlertCircle,
  Check,
  FileClock,
  Link2,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import { apiRequest } from "../api.js";
import { useAuth } from "../context/AuthContext.jsx";

function formatTimestamp(value) {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}

export default function AuditLedgerPage() {
  const { workspaceSocket, realtimeStatus } = useAuth();
  const [events, setEvents] = useState([]);
  const [verification, setVerification] = useState(null);
  const [loading, setLoading] = useState(true);
  const [verifying, setVerifying] = useState(false);
  const [error, setError] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    apiRequest("/api/audit", { signal: controller.signal })
      .then((data) => {
        setEvents(data.events || []);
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
    const refreshAudit = () => setRefreshKey((key) => key + 1);
    workspaceSocket.on("workspace:changed", refreshAudit);
    return () => workspaceSocket.off("workspace:changed", refreshAudit);
  }, [workspaceSocket]);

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

  const rsaVerifiedCount = events.filter((item) => item.payloadSignatureVerified).length;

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
          <p className="text-xs font-semibold uppercase tracking-wider text-ink-500">Audit Events (latest 100)</p>
          <p className="mt-1 font-display text-2xl font-extrabold text-ink-950">{loading ? "…" : events.length}</p>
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
        <div className="flex items-center justify-between gap-3 border-b border-ivory-200 px-5 py-4 sm:px-6">
          <div>
            <h2 className="font-display text-base font-bold text-ink-950">Hash-Chained Event Log</h2>
            <p className="mt-0.5 text-xs text-ink-500">Scoped strictly to this tenant database</p>
          </div>
          <FileClock size={18} className="text-ink-400" />
        </div>

        {loading ? (
          <div className="p-12 text-center text-sm text-ink-500">Loading cryptographic audit log…</div>
        ) : events.length ? (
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
                {events.map((event) => (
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
          </div>
        ) : (
          <div className="px-6 py-14 text-center">
            <span className="mx-auto grid h-12 w-12 place-items-center rounded-2xl border border-ivory-300 bg-ivory-100 text-ink-500">
              <FileClock size={21} />
            </span>
            <h3 className="mt-4 font-display text-sm font-bold text-ink-900">No audit events recorded yet</h3>
            <p className="mx-auto mt-1 max-w-sm text-xs leading-relaxed text-ink-500">
              Create a customer, plan, usage event, or invoice to start building this workspace’s tamper-evident SHA-256 chain.
            </p>
          </div>
        )}
      </section>
    </div>
  );
}
