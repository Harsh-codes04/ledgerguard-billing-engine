import { useEffect, useState } from "react";
import { AlertCircle, Check, Plus, UsersRound, X } from "lucide-react";
import { apiRequest } from "../api.js";

export default function TeamModal({ open, onClose }) {
  const [members, setMembers] = useState([]);
  const [form, setForm] = useState({ fullName: "", email: "", password: "", role: "BillingManager" });
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    setError("");
    setSuccess("");
    apiRequest("/api/auth/team")
      .then((data) => setMembers(data.members || []))
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false));
  }, [open]);

  if (!open) return null;

  async function invite(event) {
    event.preventDefault();
    setError("");
    setSuccess("");
    setSaving(true);
    try {
      const data = await apiRequest("/api/auth/invite", {
        method: "POST",
        body: {
          fullName: form.fullName.trim(),
          email: form.email.trim(),
          password: form.password,
          role: form.role,
        },
      });
      setMembers((current) => [...current, { ...data.user, _id: data.user.id }]);
      setForm({ fullName: "", email: "", password: "", role: "BillingManager" });
      setSuccess(`Invited ${data.user.fullName} as ${data.user.role}.`);
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center overflow-y-auto p-4 sm:p-6">
      <button
        type="button"
        onClick={onClose}
        aria-label="Close team modal"
        className="fixed inset-0 bg-forest-950/70 backdrop-blur-sm"
      />
      <section className="relative my-auto w-full max-w-2xl overflow-hidden rounded-3xl border border-ivory-300 bg-white shadow-modal">
        <div className="flex items-center justify-between border-b border-ivory-200 bg-ivory-50 px-6 py-5">
          <div className="flex items-center gap-3">
            <span className="grid h-10 w-10 place-items-center rounded-xl border border-jade-300 bg-jade-50 text-jade-700">
              <UsersRound size={20} />
            </span>
            <div>
              <h2 className="font-display text-lg font-extrabold text-ink-950">Workspace Team & RBAC Access</h2>
              <p className="text-xs text-ink-500">Invite BillingManager or read-only Auditor members to this organization.</p>
            </div>
          </div>
          <button type="button" onClick={onClose} className="rounded-xl p-2 text-ink-400 hover:bg-ivory-200" aria-label="Close">
            <X size={18} />
          </button>
        </div>

        <div className="space-y-6 p-6">
          {(error || success) && (
            <div className={`flex items-center gap-2 rounded-xl border p-3 text-xs ${error ? "border-rose-300 bg-rose-50 text-rose-800" : "border-jade-300 bg-jade-50 text-jade-800"}`}>
              {error ? <AlertCircle size={15} /> : <Check size={15} />}
              <span>{error || success}</span>
            </div>
          )}

          <form onSubmit={invite} className="grid gap-3 rounded-2xl border border-ivory-200 bg-ivory-50 p-4 sm:grid-cols-2">
            <input
              value={form.fullName}
              onChange={(e) => setForm({ ...form, fullName: e.target.value })}
              placeholder="Full name"
              required
              className="rounded-xl border border-ivory-300 bg-white px-3 py-2 text-xs outline-none focus:border-jade-600"
            />
            <input
              type="email"
              value={form.email}
              onChange={(e) => setForm({ ...form, email: e.target.value })}
              placeholder="Work email"
              required
              className="rounded-xl border border-ivory-300 bg-white px-3 py-2 text-xs outline-none focus:border-jade-600"
            />
            <input
              type="password"
              minLength="8"
              maxLength="72"
              value={form.password}
              onChange={(e) => setForm({ ...form, password: e.target.value })}
              placeholder="Temporary password (8+ chars)"
              required
              className="rounded-xl border border-ivory-300 bg-white px-3 py-2 text-xs outline-none focus:border-jade-600"
            />
            <div className="flex gap-2">
              <select
                value={form.role}
                onChange={(e) => setForm({ ...form, role: e.target.value })}
                className="flex-1 rounded-xl border border-ivory-300 bg-white px-3 py-2 text-xs outline-none focus:border-jade-600"
              >
                <option value="BillingManager">BillingManager</option>
                <option value="Auditor">Auditor (Read-Only)</option>
              </select>
              <button
                type="submit"
                disabled={saving}
                className="inline-flex items-center gap-1 rounded-xl bg-forest-900 px-3.5 py-2 text-xs font-bold text-ivory-100 hover:bg-forest-850 disabled:opacity-60"
              >
                <Plus size={13} /> Invite
              </button>
            </div>
          </form>

          <div className="divide-y divide-ivory-200 max-h-60 overflow-y-auto">
            {loading ? (
              <p className="py-6 text-center text-xs text-ink-500">Loading workspace members…</p>
            ) : (
              members.map((m) => (
                <div key={m._id || m.id} className="flex items-center justify-between py-2.5 text-xs">
                  <div>
                    <p className="font-semibold text-ink-950">{m.fullName}</p>
                    <p className="text-ink-500">{m.email}</p>
                  </div>
                  <span className="rounded-full border border-jade-200 bg-jade-50 px-2.5 py-0.5 text-[10px] font-bold text-jade-800">
                    {m.role}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
