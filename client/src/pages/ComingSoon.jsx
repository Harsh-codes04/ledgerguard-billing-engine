import { ArrowLeft, Clock, FileClock, ShieldAlert, Webhook } from "lucide-react";
import { Link, useLocation } from "react-router-dom";

export default function ComingSoon() {
  const location = useLocation();
  const rawSlug = location.pathname.split("/").filter(Boolean).at(-1) || "";
  const normalized = rawSlug.toLowerCase();

  const featureDetails = {
    webhooks: {
      title: "Webhook Delivery Engine",
      icon: Webhook,
      tag: "Under Development",
      summary:
        "Automated outbound HTTP webhook notifications for workspace events including invoice generation, payment status transitions, and customer threshold alerts with HMAC signature verification.",
      statusNote:
        "The webhooks dispatch service is scheduled on the product roadmap and is not yet implemented. No active endpoints are listening or sending events.",
    },
    audit: {
      title: "Cryptographic Audit Ledger",
      icon: FileClock,
      tag: "Under Development",
      summary:
        "Tamper-evident, hash-chained transaction log designed to provide verifiable sequencing of billing events, plan modifications, and rate changes across tenant workspaces.",
      statusNote:
        "The cryptographic audit ledger is in specification review and is not yet implemented in this release.",
    },
  };

  const details =
    featureDetails[normalized] || {
      title: rawSlug ? rawSlug.replaceAll("-", " ") : "Roadmap Feature",
      icon: Clock,
      tag: "Roadmap Milestone",
      summary:
        "This module is planned for a future product milestone. No functional billing or cryptographic behavior is active in this area.",
      statusNote: "Navigation placeholder only. Not currently implemented.",
    };

  const IconComponent = details.icon;

  return (
    <div className="py-6 sm:py-12">
      <section className="mx-auto max-w-2xl rounded-3xl border border-ivory-300 bg-white p-6 sm:p-10 text-center shadow-card space-y-6">
        <span className="mx-auto grid h-16 w-16 place-items-center rounded-2xl bg-ivory-200 border border-ivory-300 text-ink-700">
          <IconComponent size={28} strokeWidth={1.8} />
        </span>

        <div>
          <div className="inline-flex items-center gap-1.5 rounded-full border border-champagne-300 bg-champagne-50 px-3 py-1 text-[10px] font-extrabold uppercase tracking-wider text-champagne-800">
            <span>{details.tag}</span>
          </div>
          <h1 className="mt-3 font-display text-2xl sm:text-3xl font-extrabold capitalize tracking-tight text-ink-950">
            {details.title}
          </h1>
          <p className="mx-auto mt-3 max-w-lg text-sm leading-relaxed text-ink-600">
            {details.summary}
          </p>
        </div>

        <div className="rounded-2xl border border-ivory-300 bg-ivory-50 p-4 text-xs text-ink-600 leading-relaxed max-w-lg mx-auto">
          <p className="font-semibold text-ink-800 mb-1">Implementation Status</p>
          <p>{details.statusNote}</p>
        </div>

        <div className="pt-2">
          <Link
            to="/"
            className="inline-flex items-center gap-2 rounded-xl bg-forest-900 hover:bg-forest-850 px-4 py-2.5 text-xs font-bold text-ivory-100 transition shadow-sm"
          >
            <ArrowLeft size={15} /> Return to Dashboard
          </Link>
        </div>
      </section>
    </div>
  );
}
