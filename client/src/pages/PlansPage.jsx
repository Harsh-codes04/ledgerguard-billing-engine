import { useEffect, useMemo, useState } from "react";
import { Boxes, Calculator, Layers, TrendingUp } from "lucide-react";
import { apiRequest } from "../api.js";
import { useAuth } from "../context/AuthContext.jsx";
import { formatMoney } from "../format.js";
import PlansPanel from "../components/PlansPanel.jsx";

export default function PlansPage() {
  const { workspaceSocket } = useAuth();
  const [plans, setPlans] = useState([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    apiRequest("/api/plans?includeArchived=true", { signal: controller.signal })
      .then((data) => setPlans(data.plans || []))
      .catch((requestError) => {
        if (requestError.name !== "AbortError") setError(requestError.message);
      })
      .finally(() => setLoading(false));
    return () => controller.abort();
  }, [refreshKey]);

  useEffect(() => {
    if (!workspaceSocket) return undefined;
    const refreshPlans = (event) => {
      if (event.resource === "plans") setRefreshKey((key) => key + 1);
    };
    workspaceSocket.on("workspace:changed", refreshPlans);
    return () => workspaceSocket.off("workspace:changed", refreshPlans);
  }, [workspaceSocket]);

  const stats = useMemo(() => {
    const activePlans = plans.filter((p) => p.active !== false);
    if (!activePlans.length) return { activeCount: 0, totalUnits: 0, avgPaise: 0 };
    const distinctUnits = new Set(activePlans.map((p) => p.unitLabel?.toLowerCase().trim())).size;
    const avgPaise = Math.round(
      activePlans.reduce((acc, p) => acc + (p.unitPricePaise || 0), 0) / activePlans.length
    );
    return { activeCount: activePlans.length, totalUnits: distinctUnits, avgPaise };
  }, [plans]);

  return (
    <div className="space-y-7">
      {/* Header bar */}
      <section className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div>
          <div className="inline-flex items-center gap-2 text-[10px] font-extrabold uppercase tracking-[0.2em] text-jade-700">
            <span>Rate Card & Metering</span>
          </div>
          <h1 className="mt-1 font-display text-2xl sm:text-3xl font-extrabold tracking-tight text-ink-950">
            Plans & Metering Rates
          </h1>
          <p className="mt-1 text-sm text-ink-500 max-w-xl">
            Configure unit price schedules for subscriptions, compute allocations, and per-event metric consumption.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="inline-flex items-center gap-2 rounded-xl border border-ivory-300 bg-white px-3.5 py-2 text-xs font-semibold text-ink-700 shadow-card">
            <Boxes size={16} className="text-jade-700" />
            <span>{stats.activeCount} active plans</span>
          </div>
          <div className="inline-flex items-center gap-2 rounded-xl border border-ivory-300 bg-white px-3.5 py-2 text-xs font-semibold text-ink-700 shadow-card">
            <Layers size={16} className="text-champagne-600" />
            <span>{stats.totalUnits} distinct billing units</span>
          </div>
        </div>
      </section>

      {error && (
        <div className="rounded-2xl border border-rose-300 bg-rose-50 p-4 text-sm text-rose-800" role="alert">
          {error}
        </div>
      )}

      {loading ? (
        <div className="rounded-2xl border border-ivory-300 bg-white p-14 text-center shadow-card">
          <div className="mx-auto h-7 w-7 animate-spin rounded-full border-2 border-ivory-400 border-t-jade-600" />
          <p className="mt-3 text-xs text-ink-500">Loading rate plans from workspace…</p>
        </div>
      ) : (
        <PlansPanel plans={plans} onPlansChanged={setPlans} />
      )}
    </div>
  );
}
