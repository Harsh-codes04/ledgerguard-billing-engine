import { useEffect, useState } from "react";
import {
  AlertCircle,
  Check,
  Copy,
  Plus,
  Send,
  ShieldAlert,
  Trash2,
  Webhook,
} from "lucide-react";
import { apiRequest } from "../api.js";
import { useAuth } from "../context/AuthContext.jsx";

const AVAILABLE_EVENTS = [
  "usage.ingested",
  "invoice.created",
  "invoice.sent",
  "payment.recorded",
  "subscription.billed",
];

export default function WebhooksPage() {
  const { workspaceSocket } = useAuth();
  const [endpoints, setEndpoints] = useState([]);
  const [name, setName] = useState("");
  const [targetUrl, setTargetUrl] = useState("");
  const [selectedEvents, setSelectedEvents] = useState(["invoice.created", "payment.recorded", "usage.ingested"]);
  const [createdSecret, setCreatedSecret] = useState("");
  const [lastDelivery, setLastDelivery] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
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
    setCreatedSecret("");
    setBusy(true);
    try {
      const data = await apiRequest("/api/webhooks", {
        method: "POST",
        body: { name: name.trim(), targetUrl: targetUrl.trim(), events: selectedEvents },
      });
      setEndpoints((current) => [data.endpoint, ...current]);
      setCreatedSecret(data.signingSecret || "");
      setName("");
      setTargetUrl("");
      setSuccess(`Webhook endpoint “${data.endpoint.name}” registered.`);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function testSimulatedDelivery(endpoint) {
    setError("");
    setSuccess("");
    setBusy(true);
    try {
      const data = await apiRequest(`/api/webhooks/${endpoint._id}/test`, {
        method: "POST",
        body: { eventType: endpoint.events?.[0] || "invoice.created" },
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
            <Webhook size={14} /> Outbound Integrations & Sandbox
          </div>
          <h1 className="mt-1 font-display text-2xl font-extrabold tracking-tight text-ink-950 sm:text-3xl">
            Webhook Delivery Simulator
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-ink-500">
            Register tenant-scoped webhook endpoints, inspect HMAC-SHA256 signing headers, and test simulated event deliveries without making external network calls.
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

      {createdSecret && (
        <div className="rounded-2xl border border-jade-300 bg-jade-50 p-4 text-xs text-jade-950">
          <p className="font-bold">One-Time Webhook Signing Secret (save this now):</p>
          <div className="mt-2 flex items-center justify-between gap-2 rounded-xl border border-jade-200 bg-white px-3 py-2 font-mono">
            <span className="truncate">{createdSecret}</span>
            <button
              type="button"
              onClick={() => navigator.clipboard?.writeText(createdSecret)}
              className="inline-flex items-center gap-1 text-[11px] font-bold text-jade-800 hover:underline"
            >
              <Copy size={12} /> Copy
            </button>
          </div>
        </div>
      )}

      <div className="grid items-start gap-6 xl:grid-cols-[minmax(300px,0.8fr)_minmax(0,1.4fr)]">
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

        <section className="space-y-4 rounded-2xl border border-ivory-300 bg-white p-5 sm:p-6 shadow-card">
          <h2 className="font-display text-base font-bold text-ink-950">Configured Endpoints</h2>
          {loading ? (
            <p className="py-8 text-center text-xs text-ink-500">Loading webhook endpoints…</p>
          ) : endpoints.length ? (
            <div className="divide-y divide-ivory-200">
              {endpoints.map((ep) => (
                <article key={ep._id} className="space-y-2 py-3.5 first:pt-1 last:pb-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-semibold text-sm text-ink-950">{ep.name}</p>
                      <p className="truncate font-mono text-xs text-ink-500">{ep.targetUrl}</p>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => testSimulatedDelivery(ep)}
                        disabled={busy}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-jade-300 bg-jade-50 px-3 py-1.5 text-xs font-bold text-jade-900 hover:bg-jade-100 transition"
                      >
                        <Send size={12} /> Simulate Delivery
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
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-[11px] text-ink-500">
                    <span className="font-mono">Secret: {ep.signingSecretPreview}</span>
                    <span>·</span>
                    <span>{ep.events?.join(", ")}</span>
                  </div>
                </article>
              ))}
            </div>
          ) : (
            <p className="py-10 text-center text-xs text-ink-500">
              No webhook endpoints registered yet. Add one on the left to simulate signed event delivery.
            </p>
          )}

          {lastDelivery && (
            <div className="rounded-xl border border-ivory-300 bg-forest-950 p-4 text-xs text-ivory-100 space-y-2">
              <div className="flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-jade-300">
                <span>Simulated Delivery Payload</span>
                <span>{lastDelivery.delivery.deliveryId}</span>
              </div>
              <p className="font-mono text-[11px] text-champagne-300 break-all">
                X-LedgerGuard-Signature: {lastDelivery.delivery.signatureHeader}
              </p>
              <pre className="max-h-40 overflow-auto rounded-lg bg-forest-900 p-2.5 font-mono text-[11px] text-ivory-200">
                {JSON.stringify(lastDelivery.delivery.payload, null, 2)}
              </pre>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
