import { useState } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import {
  Boxes,
  FileClock,
  KeyRound,
  LayoutDashboard,
  LogOut,
  LockKeyhole,
  Menu,
  ReceiptText,
  Shield,
  ShieldCheck,
  UsersRound,
  Webhook,
  X,
  Sparkles,
} from "lucide-react";
import TeamModal from "./TeamModal.jsx";
import VaultModal from "./VaultModal.jsx";
import { useAuth } from "../context/AuthContext.jsx";
import { useVault } from "../context/VaultContext.jsx";

const navigation = [
  { label: "Overview", to: "/", icon: LayoutDashboard, end: true },
  { label: "Customers", to: "/customers", icon: UsersRound },
  { label: "Plans & Metering", to: "/plans", icon: Boxes },
  { label: "Invoices", to: "/invoices", icon: ReceiptText },
  { label: "Payment Ledger", to: "/payments", icon: FileClock },
  { label: "Webhooks", to: "/webhooks", icon: Webhook },
  { label: "Audit Ledger", to: "/audit", icon: ShieldCheck },
];

export default function Layout() {
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [vaultModalOpen, setVaultModalOpen] = useState(false);
  const [teamModalOpen, setTeamModalOpen] = useState(false);
  const { user, tenant, logout } = useAuth();
  const { isUnlocked, lockVault } = useVault();
  const location = useLocation();
  const navigate = useNavigate();

  const currentPage = navigation.find((item) => item.to === location.pathname);
  const pageTitle = currentPage?.label || "Workspace";
  const userInitials = (user?.fullName || "LG")
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0])
    .join("")
    .toUpperCase();

  async function handleLogout() {
    lockVault();
    try {
      await logout();
    } catch {
      // Clear local session state even if network call times out
    }
    navigate("/login", { replace: true });
  }

  return (
    <div className="min-h-screen bg-ivory-100 text-ink-900 lg:flex selection:bg-jade-100 selection:text-jade-900">
      {/* Mobile nav overlay */}
      {mobileNavOpen && (
        <button
          type="button"
          className="fixed inset-0 z-40 bg-forest-950/75 backdrop-blur-sm lg:hidden transition-opacity"
          aria-label="Close navigation"
          onClick={() => setMobileNavOpen(false)}
        />
      )}

      {/* Sidebar Navigation */}
      <aside
        className={`${
          mobileNavOpen ? "fixed" : "hidden"
        } inset-y-0 left-0 z-50 flex h-screen w-72 shrink-0 flex-col bg-forest-900 text-ivory-100 border-r border-forest-800 shadow-2xl lg:sticky lg:top-0 lg:z-auto lg:flex lg:w-64 print:hidden`}
      >
        {/* Brand header */}
        <div className="flex h-20 items-center justify-between border-b border-forest-800/80 px-6">
          <Link
            className="flex items-center gap-2.5 font-display text-lg font-extrabold tracking-tight text-ivory-50 group"
            to="/"
            onClick={() => setMobileNavOpen(false)}
          >
            <span className="grid h-8 w-8 place-items-center rounded-xl bg-forest-800 border border-forest-700 text-jade-400 group-hover:border-jade-500/40 transition">
              <Shield size={17} strokeWidth={2.2} />
            </span>
            <span>
              Ledger<span className="text-jade-400">Guard</span>
            </span>
          </Link>
          <button
            className="rounded-xl p-2 text-ink-400 hover:bg-forest-800 hover:text-ivory-50 lg:hidden transition"
            type="button"
            aria-label="Close navigation"
            onClick={() => setMobileNavOpen(false)}
          >
            <X size={19} />
          </button>
        </div>

        {/* Active Workspace Scope Pill */}
        <div className="px-5 pt-5 pb-2">
          <div className="rounded-xl border border-forest-800 bg-forest-850 p-3 text-xs">
            <div className="flex items-center justify-between gap-1 text-[10px] font-bold uppercase tracking-wider text-ink-400">
              <span>Active Workspace</span>
              <span className="rounded bg-champagne-500/15 px-1.5 py-0.5 text-[9px] font-bold text-champagne-300">
                {tenant?.planTier || "STARTER"}
              </span>
            </div>
            <p className="mt-1.5 truncate font-display font-bold text-sm text-ivory-50">
              {tenant?.name || "Workspace"}
            </p>
          </div>
        </div>

        {/* Section Heading */}
        <div className="px-5 pb-2 pt-4 text-[10px] font-extrabold uppercase tracking-[0.2em] text-ink-400">
          Navigation
        </div>

        {/* Main Nav Items */}
        <nav className="flex-1 space-y-1 px-3" aria-label="Main navigation">
          {navigation.map(({ label, to, icon: Icon, end, soon }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              onClick={() => setMobileNavOpen(false)}
              className={({ isActive }) =>
                `group flex items-center gap-3 rounded-xl px-3.5 py-2.5 text-[13px] font-medium transition ${
                  isActive
                    ? "bg-jade-600/15 text-jade-300 font-semibold ring-1 ring-inset ring-jade-500/30 shadow-sm"
                    : "text-ink-300 hover:bg-forest-800/60 hover:text-ivory-50"
                }`
              }
            >
              <Icon
                size={16}
                strokeWidth={2}
                className="shrink-0 transition group-hover:scale-105"
              />
              <span className="flex-1">{label}</span>
              {soon ? (
                <span className="rounded-md border border-forest-750 bg-forest-850 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-ink-400">
                  Soon
                </span>
              ) : null}
            </NavLink>
          ))}
        </nav>

        {/* Vault Demo Box */}
        <div className="m-4 rounded-2xl border border-forest-800 bg-forest-850/80 p-4">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-ink-400">
              <KeyRound size={12} className="text-champagne-400" /> Demo Vault
            </span>
            <span
              className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[9px] font-bold uppercase ${
                isUnlocked
                  ? "bg-jade-500/15 text-jade-300 border border-jade-500/20"
                  : "bg-forest-800 text-ink-400 border border-forest-750"
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  isUnlocked ? "bg-jade-400 animate-pulse" : "bg-ink-500"
                }`}
              />
              {isUnlocked ? "Ready" : "Locked"}
            </span>
          </div>
          <p className="mt-2 text-xs leading-relaxed text-ink-300">
            {isUnlocked
              ? "Browser keys derived in memory for local diagnostics."
              : "Demo tool for PBKDF2 local key derivation."}
          </p>
          <button
            type="button"
            onClick={() => setVaultModalOpen(true)}
            className="mt-3 w-full rounded-xl border border-forest-750 bg-forest-800 hover:bg-forest-750 py-1.5 text-xs font-semibold text-ivory-200 transition"
          >
            {isUnlocked ? "Manage keys" : "Open vault sandbox"}
          </button>
        </div>
      </aside>

      {/* Main Workspace Frame */}
      <div className="min-w-0 flex-1 flex flex-col">
        {/* Top Header */}
        <header className="sticky top-0 z-30 flex min-h-[72px] items-center justify-between gap-4 border-b border-ivory-300 bg-ivory-50/90 px-4 backdrop-blur-md sm:px-7 lg:px-8 print:hidden">
          <div className="flex items-center gap-3">
            <button
              className="rounded-xl border border-ivory-300 bg-white p-2 text-ink-600 hover:bg-ivory-200 lg:hidden transition"
              type="button"
              aria-label="Open navigation"
              onClick={() => setMobileNavOpen(true)}
            >
              <Menu size={19} />
            </button>
            <div>
              <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-ink-500">
                Workspace Console
              </p>
              <h1 className="mt-0.5 text-base font-display font-extrabold text-ink-950">
                {pageTitle}
              </h1>
            </div>
          </div>

          {/* Right Header Badges & Actions */}
          <div className="flex min-w-0 items-center gap-2 sm:gap-3">
            {user?.role === "OrgAdmin" && (
              <button
                type="button"
                onClick={() => setTeamModalOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-ivory-300 bg-white px-3 py-1.5 text-xs font-semibold text-ink-700 hover:bg-ivory-200 transition shadow-sm"
                title="Manage Workspace Team & Roles"
              >
                <UsersRound size={14} className="text-jade-700" />
                <span className="hidden sm:inline">Team</span>
              </button>
            )}
            {/* Vault Status Pill */}
            <button
              className={`inline-flex items-center gap-2 rounded-xl border px-3 py-1.5 text-xs font-bold transition shadow-sm ${
                isUnlocked
                  ? "border-jade-300 bg-jade-50 text-jade-800 hover:bg-jade-100/70"
                  : "border-champagne-300 bg-champagne-50 text-champagne-800 hover:bg-champagne-100/70"
              }`}
              type="button"
              onClick={() => setVaultModalOpen(true)}
              aria-expanded={vaultModalOpen}
              title="Browser Vault Demo Status"
            >
              {isUnlocked ? (
                <ShieldCheck size={14} className="text-jade-700" />
              ) : (
                <LockKeyhole size={14} className="text-champagne-700" />
              )}
              <span className="hidden sm:inline">Demo Vault:</span>
              <span>{isUnlocked ? "Unlocked" : "Locked"}</span>
            </button>

            {/* User & Workspace Profile Pill */}
            <div className="hidden md:flex items-center gap-2.5 rounded-xl border border-ivory-300 bg-white px-3 py-1.5 shadow-sm">
              <span className="grid h-7 w-7 place-items-center rounded-lg bg-forest-900 text-[11px] font-bold text-ivory-50">
                {userInitials}
              </span>
              <div className="text-left text-xs leading-tight">
                <p className="max-w-[130px] truncate font-bold text-ink-900">
                  {user?.fullName}
                </p>
                <p className="max-w-[130px] truncate text-[10px] text-ink-500">
                  {user?.role || "Member"} · {tenant?.name}
                </p>
              </div>
            </div>

            {/* Logout button */}
            <button
              className="inline-flex items-center gap-1.5 rounded-xl border border-ivory-300 bg-white px-3 py-1.5 text-xs font-semibold text-ink-700 transition hover:border-rose-300 hover:bg-rose-50 hover:text-rose-700 shadow-sm"
              type="button"
              onClick={handleLogout}
              title="Sign out of current workspace"
            >
              <LogOut size={14} />
              <span className="hidden sm:inline">Sign out</span>
            </button>
          </div>
        </header>

        {/* Mobile Workspace Info Banner */}
        <div className="flex items-center justify-between gap-3 border-b border-ivory-300 bg-white px-4 py-2 sm:px-7 md:hidden">
          <div className="min-w-0">
            <p className="truncate text-xs font-bold text-ink-900">
              {tenant?.name}{" "}
              <span className="font-normal text-ink-500">
                · {tenant?.planTier}
              </span>
            </p>
            <p className="truncate text-[11px] text-ink-500">{user?.fullName}</p>
          </div>
          <span className="rounded-md border border-jade-200 bg-jade-50 px-2 py-0.5 text-[10px] font-bold uppercase text-jade-800">
            {user?.role}
          </span>
        </div>

        {/* Page Content Outlet */}
        <main className="mx-auto w-full max-w-[1380px] flex-1 px-4 py-7 sm:px-6 sm:py-8 lg:px-8">
          <Outlet />
        </main>

        {/* Footer */}
        <footer className="border-t border-ivory-300/80 bg-ivory-50 px-6 py-4 text-center text-xs text-ink-500">
          <div className="mx-auto flex max-w-[1380px] flex-col sm:flex-row items-center justify-between gap-2">
            <p className="font-medium">
              LedgerGuard · Multi-Workspace Billing Engine
            </p>
            <p className="text-[11px] text-ink-400">
              Records scoped strictly to {tenant?.name || "your organization"}
            </p>
          </div>
        </footer>
      </div>

      {/* Vault Diagnostic Modal */}
      <VaultModal open={vaultModalOpen} onClose={() => setVaultModalOpen(false)} />
      {user?.role === "OrgAdmin" && (
        <TeamModal open={teamModalOpen} onClose={() => setTeamModalOpen(false)} />
      )}
    </div>
  );
}
