import { Eye } from "lucide-react";

/**
 * Determine whether the signed-in workspace user can create or mutate billing records.
 */
export function canManageBilling(user) {
  return user?.role === "OrgAdmin" || user?.role === "BillingManager";
}

/**
 * Accessible banner informing Auditor users that mutation actions are disabled in read-only mode.
 */
export default function ReadOnlyRoleNotice({ role, summary }) {
  return (
    <div
      className="flex items-start gap-2.5 rounded-2xl border border-ivory-300 bg-ivory-50 p-4 text-xs text-ink-700"
      role="note"
    >
      <Eye size={15} className="mt-0.5 shrink-0 text-jade-700" />
      <p>
        <span className="font-bold text-ink-950">Read-Only Auditor View:</span>{" "}
        Your role (<span className="font-mono font-semibold">{role || "Auditor"}</span>) can {summary}
      </p>
    </div>
  );
}
