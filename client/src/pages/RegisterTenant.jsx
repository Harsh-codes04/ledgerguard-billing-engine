import { useState } from "react";
import { ArrowRight, Building2, Eye, EyeOff, LockKeyhole, Mail, Shield, User } from "lucide-react";
import { Link, useNavigate } from "react-router-dom";
import { useAuth } from "../context/AuthContext.jsx";

export default function RegisterTenant() {
  const { registerTenant, sessionError } = useAuth();
  const navigate = useNavigate();
  const [fields, setFields] = useState({ fullName: "", tenantName: "", email: "", password: "" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [showPassword, setShowPassword] = useState(false);

  async function submit(event) {
    event.preventDefault();
    setError("");
    setBusy(true);
    try {
      await registerTenant(fields);
      navigate("/", { replace: true });
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="relative grid min-h-screen place-items-center bg-forest-950 px-4 py-12 text-ivory-100 sm:px-6">
      {/* Ambient background glows */}
      <div className="pointer-events-none absolute -right-20 -top-20 h-96 w-96 rounded-full bg-jade-700/10 blur-[100px]" />
      <div className="pointer-events-none absolute -left-20 -bottom-20 h-96 w-96 rounded-full bg-champagne-600/5 blur-[120px]" />

      <section className="relative w-full max-w-lg rounded-3xl border border-forest-800 bg-forest-900/95 p-7 shadow-2xl shadow-forest-950/80 sm:p-9 backdrop-blur-sm">
        {/* Header brand mark */}
        <div className="mb-7 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <span className="grid h-11 w-11 place-items-center rounded-2xl bg-forest-800 border border-forest-700 text-jade-400">
              <Shield size={22} strokeWidth={2.2} />
            </span>
            <div>
              <p className="font-display font-extrabold text-base tracking-tight text-ivory-50">
                Ledger<span className="text-jade-400">Guard</span>
              </p>
              <p className="text-[11px] text-ink-400">Multi-Workspace Billing</p>
            </div>
          </div>
          <span className="rounded-full border border-champagne-500/20 bg-champagne-500/10 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-champagne-300">
            Setup
          </span>
        </div>

        <div className="mb-6">
          <p className="text-[10px] font-extrabold uppercase tracking-[0.2em] text-jade-400">
            Organization Provisioning
          </p>
          <h1 className="mt-1 text-2xl font-display font-extrabold tracking-tight text-ivory-50">
            Create an organization workspace
          </h1>
          <p className="mt-1.5 text-xs leading-relaxed text-ink-300">
            Initialize an isolated workspace for your customers, billing tiers, and invoices.
          </p>
        </div>

        <form className="space-y-4" onSubmit={submit}>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-ink-300" htmlFor="register-full-name">
                Administrator Name
              </label>
              <div className="relative">
                <User className="absolute left-3.5 top-3.5 text-ink-500" size={16} />
                <input
                  className="w-full rounded-xl border border-forest-750 bg-forest-950/80 py-2.5 pl-10 pr-3.5 text-sm text-ivory-100 outline-none transition placeholder:text-ink-600 focus:border-jade-500 focus:ring-2 focus:ring-jade-500/20"
                  id="register-full-name"
                  autoComplete="name"
                  maxLength="120"
                  value={fields.fullName}
                  onChange={(event) => setFields({ ...fields, fullName: event.target.value })}
                  placeholder="e.g. Alex Vance"
                  required
                />
              </div>
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-ink-300" htmlFor="register-tenant-name">
                Workspace Name
              </label>
              <div className="relative">
                <Building2 className="absolute left-3.5 top-3.5 text-ink-500" size={16} />
                <input
                  className="w-full rounded-xl border border-forest-750 bg-forest-950/80 py-2.5 pl-10 pr-3.5 text-sm text-ivory-100 outline-none transition placeholder:text-ink-600 focus:border-jade-500 focus:ring-2 focus:ring-jade-500/20"
                  id="register-tenant-name"
                  maxLength="100"
                  value={fields.tenantName}
                  onChange={(event) => setFields({ ...fields, tenantName: event.target.value })}
                  placeholder="e.g. Acme Corp"
                  required
                />
              </div>
            </div>
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-ink-300" htmlFor="register-email">
              Work Email
            </label>
            <div className="relative">
              <Mail className="absolute left-3.5 top-3.5 text-ink-500" size={16} />
              <input
                className="w-full rounded-xl border border-forest-750 bg-forest-950/80 py-2.5 pl-10 pr-4 text-sm text-ivory-100 outline-none transition placeholder:text-ink-600 focus:border-jade-500 focus:ring-2 focus:ring-jade-500/20"
                id="register-email"
                type="email"
                autoComplete="email"
                maxLength="254"
                value={fields.email}
                onChange={(event) => setFields({ ...fields, email: event.target.value })}
                placeholder="name@company.com"
                required
              />
            </div>
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-ink-300" htmlFor="register-password">
              Password
            </label>
            <div className="relative">
              <LockKeyhole className="absolute left-3.5 top-3.5 text-ink-500" size={16} />
              <input
                className="w-full rounded-xl border border-forest-750 bg-forest-950/80 py-2.5 pl-10 pr-11 text-sm text-ivory-100 outline-none transition placeholder:text-ink-600 focus:border-jade-500 focus:ring-2 focus:ring-jade-500/20"
                id="register-password"
                type={showPassword ? "text" : "password"}
                autoComplete="new-password"
                minLength="8"
                maxLength="72"
                value={fields.password}
                onChange={(event) => setFields({ ...fields, password: event.target.value })}
                placeholder="At least 8 characters"
                required
              />
              <button
                className="absolute right-3.5 top-1/2 -translate-y-1/2 text-ink-400 hover:text-ivory-100 transition p-0.5"
                type="button"
                onClick={() => setShowPassword((visible) => !visible)}
                aria-label={showPassword ? "Hide password" : "Show password"}
              >
                {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </div>
            <span className="mt-1 block text-[11px] text-ink-500">
              Must be between 8 and 72 characters.
            </span>
          </div>

          {(error || sessionError) && (
            <p className="rounded-xl border border-rose-500/30 bg-rose-950/40 p-3 text-xs leading-relaxed text-rose-300" role="alert">
              {error || sessionError}
            </p>
          )}

          <button
            className="mt-2 flex w-full items-center justify-center gap-2 rounded-xl bg-jade-600 hover:bg-jade-500 px-4 py-3 text-sm font-bold text-white transition shadow-lg shadow-jade-950/40 disabled:cursor-wait disabled:opacity-60"
            type="submit"
            disabled={busy}
          >
            {busy ? "Provisioning workspace…" : "Create Organization Workspace"}
            <ArrowRight size={16} />
          </button>
        </form>

        <div className="mt-6 pt-5 border-t border-forest-800 text-center">
          <p className="text-xs text-ink-400">
            Already have an active account?{" "}
            <Link className="font-semibold text-jade-300 hover:text-jade-200 transition" to="/login">
              Sign in to workspace
            </Link>
          </p>
        </div>
      </section>
    </main>
  );
}
