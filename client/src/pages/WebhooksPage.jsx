import { useEffect, useState } from "react";
import {
  AlertCircle,
  Check,
  Copy,
  KeyRound,
  Pause,
  Play,
  Plus,
  Send,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Webhook,
} from "lucide-react";
import { apiRequest } from "../api.js";
import ReadOnlyRoleNotice, { canManageBilling } from "../components/ReadOnlyRoleNotice.jsx";
import { useAuth } from "../context/AuthContext.jsx";

const AVAILABLE_EVENTS = [
  "usage.ingested",
  "invoice.created",
  "invoice.sent",
  "payment.recorded",
  "subscription.billed",
];

export default function WebhooksPage() {
  const { user, workspaceSocket } = useAuth();
  const canManage = canManageBilling(user);
  const [endpoints, setEndpoints] = useState([]);
  const [name, setName] = useState("");
  const [targetUrl, setTargetUrl] = useState("");
  const [selectedEvents, setSelectedEvents] = useState(["invoice.created", "payment.recorded", "usage.ingested"]);
  const [testEventById, setTestEventById] = useState({});
  const [secretReveal, setSecretReveal] = useState(null);
  const [copiedSecret, setCopiedSecret] = useState(false);
  const [lastDelivery, setLastDelivery] = useState(null);
  const [verificationResult, setVerificationResult] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    apiRequest("/api/webhooks", { signal: controller.signal })
      .then((data) => {
        setEndpoints(data.endpoints || []);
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
    const refresh = (event) => {
      if (event.resource === "webhooks") setRefreshKey((key) => key + 1);
    };
    workspaceSocket.on("workspace:changed", refresh);
    return () => workspaceSocket.off("workspace:changed", refresh);
  }, [workspaceSocket]);

  function toggleEvent(evName) {
    setSelectedEvents((current) =>
      current.includes(evName) ? current.filter((item) => item !== evName) : [...current, evName]
    );
  }

  async function createEndpoint(event) {
    event.preventDefault();
    setError("");
    setSuccess("");
    setSecretReveal(null);
    setCopiedSecret(false);
    setBusy(true);
    try {
      const data = await apiRequest("/api/webhooks", {
        method: "POST",
        body: { name: name.trim(), targetUrl: targetUrl.trim(), events: selectedEvents },
      });
      setEndpoints((current) => [data.endpoint, ...current]);
      if (data.signingSecret) {
        setSecretReveal({ secret: data.signingSecret, endpointName: data.endpoint.name, rotated: false });
      }
      setName("");
      setTargetUrl("");
      setSuccess(`Webhook endpoint “${data.endpoint.name}” registered.`);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function rotateSecret(endpoint) {
    setError("");
    setSuccess("");
    setCopiedSecret(false);
    setBusy(true);
    try {
      const data = await apiRequest(`/api/webhooks/${endpoint._id}/rotate-secret`, {
        method: "POST",
        body: {},
      });
      setEndpoints((current) => current.map((item) => (item._id === endpoint._id ? data.endpoint : item)));
      setSecretReveal({ secret: data.signingSecret, endpointName: data.endpoint.name, rotated: true });
      if (lastDelivery?.endpoint?._id === endpoint._id) {
        setVerificationResult(null);
      }
      setSuccess(`Rotated signing secret for “${data.endpoint.name}”. Previous secret is now invalid.`);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function copyRevealedSecret() {
    if (!secretReveal?.secret || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(secretReveal.secret);
      setCopiedSecret(true);
    } catch {
      setCopiedSecret(false);
    }
  }

  async function toggleEndpointStatus(endpoint) {
    const nextActive = endpoint.active === false;
    setError("");
    setSuccess("");
    setBusy(true);
    try {
      const data = await apiRequest(`/api/webhooks/${endpoint._id}/status`, {
        method: "PATCH",
        body: { active: nextActive },
      });
      setEndpoints((current) => current.map((item) => (item._id === endpoint._id ? data.endpoint : item)));
      setSuccess(`Webhook endpoint “${endpoint.name}” ${nextActive ? "resumed" : "paused"}.`);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function testSimulatedDelivery(endpoint) {
    setError("");
    setSuccess("");
    setVerificationResult(null);
    setBusy(true);
    const chosenEvent = testEventById[endpoint._id] || endpoint.events?.[0] || "invoice.created";
    try {
      const data = await apiRequest(`/api/webhooks/${endpoint._id}/test`, {
        method: "POST",
        body: { eventType: chosenEvent },
      });
      setEndpoints((current) => current.map((item) => (item._id === endpoint._id ? data.endpoint : item)));
      setLastDelivery(data);
      setSuccess(data.note);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function verifyLastDelivery() {
    if (!lastDelivery?.endpoint?._id || !lastDelivery?.delivery) return;
    setVerifying(true);
    setError("");
    try {
      const result = await apiRequest(`/api/webhooks/${lastDelivery.endpoint._id}/verify`, {
        method: "POST",
        body: {
          payload: lastDelivery.delivery.payload,
          signatureHeader: lastDelivery.delivery.signatureHeader,
        },
      });
      setVerificationResult(result);
    } catch (requestError) {
      setVerificationResult({ valid: false, reason: requestError.message });
    } finally {
      setVerifying(false);
    }
  }

  async function removeEndpoint(endpoint) {
    setError("");
    setSuccess("");
    try {
      await apiRequest(`/api/webhooks/${endpoint._id}`, { method: "DELETE" });
      setEndpoints((current) => current.filter((item) => item._id !== endpoint._id));
      setSuccess(`Removed webhook endpoint “${endpoint.name}”.`);
    } catch (requestError) {
      setError(requestError.message);
    }
  }

  return (
    <div className="space-y-7">
      <section className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div>
          <div className="inline-flex items-center gap-2 text-[10px] font-extrabold uppercase tracking-[0.2em] text-jade-700">
            <Webhook size={14} /> Outbound Integrations &amp; Sandbox
          </div>
          <h1 className="mt-1 font-display text-2xl font-extrabold tracking-tight text-ink-950 sm:text-3xl">
            Webhook Delivery Simulator
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-ink-500">
            Register tenant-scoped webhook endpoints, toggle active delivery state, inspect HMAC-SHA256 signing headers, and verify event signatures without making external network calls.
          </p>
        </div>
        <span className="inline-flex items-center gap-2 rounded-full border border-champagne-300 bg-champagne-50 px-3 py-1 text-xs font-bold text-champagne-800">
          Simulator Mode · Local Delivery Preview
        </span>
      </section>

      <div className="rounded-2xl border border-champagne-300 bg-champagne-50/70 p-4 text-xs text-champagne-900">
        <div className="flex items-start gap-2.5">
          <ShieldAlert size={16} className="mt-0.5 shrink-0 text-champagne-700" />
          <p>
            <span className="font-bold">Simulator Notice:</span> Test deliveries sign payloads with your endpoint’s HMAC-SHA256 secret hash and record delivery metadata locally without contacting external hosts. Inbound Cloudify usage metering is available at <span className="font-mono font-semibold">POST /api/usage/ingest</span> and in the Invoices Cloudify Simulator.
          </p>
        </div>
      </div>

      {!canManage && (
        <ReadOnlyRoleNotice
          role={user?.role}
          summary={
            <>
              inspect configured endpoints and delivery metadata, while endpoint creation, pause/resume, and test deliveries require{" "}
              <span className="font-mono">OrgAdmin</span> or <span className="font-mono">BillingManager</span>.
            </>
          }
        />
      )}

      {(error || success) && (
        <div
          className={`flex items-center gap-2 rounded-2xl border p-4 text-sm ${
            error ? "border-rose-300 bg-rose-50 text-rose-800" : "border-jade-300 bg-jade-50 text-jade-800"
          }`}
          role="status"
        >
          {error ? <AlertCircle size={16} className="shrink-0" /> : <Check size={16} className="shrink-0" />}
          <span>{error || success}</span>
        </div>
      )}

      {secretReveal?.secret && (
        <div className="rounded-2xl border border-jade-300 bg-jade-50 p-4 text-xs text-jade-950" role="status">
          <p className="font-bold">
            {secretReveal.rotated
              ? `Rotated Webhook Signing Secret for “${secretReveal.endpointName}” (save this now):`
              : `One-Time Webhook Signing Secret for “${secretReveal.endpointName}” (save this now):`}
          </p>
          <div className="mt-2 flex items-center justify-between gap-2 rounded-xl border border-jade-200 bg-white px-3 py-2 font-mono">
            <span className="truncate">{secretReveal.secret}</span>
            <button
              type="button"
              onClick={copyRevealedSecret}
              className="inline-flex shrink-0 items-center gap-1 text-[11px] font-bold text-jade-800 hover:underline"
            >
              {copiedSecret ? <Check size={12} /> : <Copy size={12} />}
              {copiedSecret ? "Copied" : "Copy"}
            </button>
          </div>
        </div>
      )}

      <div className={`grid items-start gap-6 ${canManage ? "xl:grid-cols-[minmax(300px,0.8fr)_minmax(0,1.4fr)]" : ""}`}>
        {canManage && (
          <form className="space-y-4 rounded-2xl border border-ivory-300 bg-white p-5 sm:p-6 shadow-card" onSubmit={createEndpoint}>
            <h2 className="font-display text-base font-bold text-ink-950">Register Webhook Endpoint</h2>
            <div>
              <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-ink-600" htmlFor="wh-name">
                Endpoint Name
              </label>
              <input
                id="wh-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Cloudify ERP Listener"
                required
                className="w-full rounded-xl border border-ivory-300 bg-ivory-50 px-3.5 py-2.5 text-sm outline-none focus:border-jade-600 focus:bg-white"
              />
            </div>
            <div>
              <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-ink-600" htmlFor="wh-url">
                Target URL
              </label>
              <input
                id="wh-url"
                type="url"
                value={targetUrl}
                onChange={(e) => setTargetUrl(e.target.value)}
                placeholder="https://example.com/webhooks/ledgerguard"
                required
                className="w-full rounded-xl border border-ivory-300 bg-ivory-50 px-3.5 py-2.5 text-sm outline-none focus:border-jade-600 focus:bg-white"
              />
            </div>
            <div>
              <p className="mb-1.5 text-xs font-semibold uppercase tracking-wider text-ink-600">Subscribed Events</p>
              <div className="flex flex-wrap gap-1.5">
                {AVAILABLE_EVENTS.map((ev) => (
                  <button
                    key={ev}
                    type="button"
                    onClick={() => toggleEvent(ev)}
                    className={`rounded-lg px-2.5 py-1 text-[11px] font-mono font-semibold transition ${
                      selectedEvents.includes(ev)
                        ? "bg-jade-600 text-white"
                        : "bg-ivory-200 text-ink-600 hover:bg-ivory-300"
                    }`}
                  >
                    {ev}
                  </button>
                ))}
              </div>
            </div>
            <button
              type="submit"
              disabled={busy || !selectedEvents.length}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-forest-900 hover:bg-forest-850 px-4 py-2.5 text-xs font-bold text-ivory-100 transition disabled:opacity-60"
            >
              <Plus size={15} /> {busy ? "Saving…" : "Create Endpoint"}
            </button>
          </form>
        )}

        <section className="space-y-4 rounded-2xl border border-ivory-300 bg-white p-5 sm:p-6 shadow-card">
          <h2 className="font-display text-base font-bold text-ink-950">Configured Endpoints</h2>
          {loading ? (
            <p className="py-8 text-center text-xs text-ink-500">Loading webhook endpoints…</p>
          ) : endpoints.length ? (
            <div className="divide-y divide-ivory-200">
              {endpoints.map((ep) => {
                const isActive = ep.active !== false;
                const endpointEvents = ep.events?.length ? ep.events : ["invoice.created"];
                const selectedTestEvent = testEventById[ep._id] || endpointEvents[0];

                return (
                  <article key={ep._id} className="space-y-2.5 py-3.5 first:pt-1 last:pb-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <p className="font-semibold text-sm text-ink-950">{ep.name}</p>
                          <span
                            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase ${
                              isActive
                                ? "border-jade-300 bg-jade-50 text-jade-800"
                                : "border-ivory-400 bg-ivory-200 text-ink-600"
                            }`}
                          >
                            <span className={`h-1.5 w-1.5 rounded-full ${isActive ? "bg-jade-600" : "bg-ink-400"}`} />
                            {isActive ? "Active" : "Paused"}
                          </span>
                        </div>
                        <p className="truncate font-mono text-xs text-ink-500">{ep.targetUrl}</p>
                      </div>
                      {canManage && (
                        <div className="flex flex-wrap items-center gap-2">
                          <select
                            aria-label={`Select event to simulate for ${ep.name}`}
                            value={selectedTestEvent}
                            onChange={(e) => setTestEventById((current) => ({ ...current, [ep._id]: e.target.value }))}
                            disabled={busy || !isActive}
                            className="rounded-xl border border-ivory-300 bg-ivory-50 px-2.5 py-1.5 font-mono text-[11px] font-semibold text-ink-800 outline-none focus:border-jade-600 disabled:opacity-50"
                          >
                            {endpointEvents.map((ev) => (
                              <option key={ev} value={ev}>{ev}</option>
                            ))}
                          </select>
                          <button
                            type="button"
                            onClick={() => testSimulatedDelivery(ep)}
                            disabled={busy || !isActive}
                            title={isActive ? "Generate signed simulated event payload" : "Resume endpoint to simulate delivery"}
                            className="inline-flex items-center gap-1.5 rounded-xl border border-jade-300 bg-jade-50 px-3 py-1.5 text-xs font-bold text-jade-900 hover:bg-jade-100 transition disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            <Send size={12} /> Simulate Delivery
                          </button>
                          <button
                            type="button"
                            onClick={() => toggleEndpointStatus(ep)}
                            disabled={busy}
                            className="inline-flex items-center gap-1 rounded-xl border border-ivory-300 bg-ivory-50 px-2.5 py-1.5 text-xs font-semibold text-ink-700 hover:bg-ivory-200 transition disabled:opacity-50"
                            aria-label={isActive ? `Pause ${ep.name}` : `Resume ${ep.name}`}
                          >
                            {isActive ? <Pause size={12} /> : <Play size={12} />}
                            <span>{isActive ? "Pause" : "Resume"}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => rotateSecret(ep)}
                            disabled={busy}
                            title="Rotate HMAC signing secret (invalidates previous secret)"
                            aria-label={`Rotate signing secret for ${ep.name}`}
                            className="inline-flex items-center gap-1 rounded-xl border border-champagne-300 bg-champagne-50 px-2.5 py-1.5 text-xs font-semibold text-champagne-900 hover:bg-champagne-100 transition disabled:opacity-50"
                          >
                            <KeyRound size={12} />
                            <span>Rotate Secret</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => removeEndpoint(ep)}
                            className="grid h-8 w-8 place-items-center rounded-lg text-ink-400 hover:bg-rose-50 hover:text-rose-600 transition"
                            aria-label={`Remove ${ep.name}`}
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-ink-500">
                      <span className="font-mono">Secret: {ep.signingSecretPreview}</span>
                      <span>·</span>
                      <span>{ep.events?.join(", ")}</span>
                      {ep.lastDelivery?.deliveryId && (
                        <>
                          <span>·</span>
                          <span className="font-mono text-jade-800">
                            Last: {ep.lastDelivery.eventType} (HTTP {ep.lastDelivery.statusCode || 200})
                          </span>
                        </>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          ) : (
            <p className="py-10 text-center text-xs text-ink-500">
              No webhook endpoints registered yet. Add one on the left to simulate signed event delivery.
            </p>
          )}

          {lastDelivery && (
            <div className="rounded-xl border border-ivory-300 bg-forest-950 p-4 text-xs text-ivory-100 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-bold uppercase tracking-wider text-jade-300">
                <span>Simulated Delivery Payload · {lastDelivery.delivery.eventType}</span>
                <span>{lastDelivery.delivery.deliveryId}</span>
              </div>
              <p className="font-mono text-[11px] text-champagne-300 break-all">
                X-LedgerGuard-Signature: {lastDelivery.delivery.signatureHeader}
              </p>
              <pre className="max-h-40 overflow-auto rounded-lg bg-forest-900 p-2.5 font-mono text-[11px] text-ivory-200">
                {JSON.stringify(lastDelivery.delivery.payload, null, 2)}
              </pre>
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <button
                  type="button"
                  onClick={verifyLastDelivery}
                  disabled={verifying}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-jade-500/40 bg-jade-600/20 px-3 py-1.5 text-[11px] font-bold text-jade-200 hover:bg-jade-600/30 transition disabled:opacity-50"
                >
                  <ShieldCheck size={13} />
                  {verifying ? "Verifying HMAC…" : "Verify HMAC Signature"}
                </button>
                {verificationResult && (
                  <span
                    className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                      verificationResult.valid
                        ? "bg-jade-500/20 text-jade-300"
                        : "bg-rose-500/20 text-rose-300"
                    }`}
                    role="status"
                  >
                    {verificationResult.valid
                      ? `HMAC-SHA256 verified (t=${verificationResult.timestamp})`
                      : verificationResult.reason}
                  </span>
                )}
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
