import { useCallback, useEffect, useState } from "react";
import {
  AlertCircle,
  Check,
  FlaskConical,
  KeyRound,
  Lock,
  LockKeyhole,
  Shield,
  ShieldAlert,
  ShieldCheck,
  X,
} from "lucide-react";
import { useAuth } from "../context/AuthContext.jsx";
import { useVault } from "../context/VaultContext.jsx";

const emptyDiagnostic = { ciphertext: "", plaintext: "", error: "", complete: false };

export default function VaultModal({ open, onClose }) {
  const { tenant } = useAuth();
  const { isUnlocked, unlockVault, lockVault, encrypt, decrypt } = useVault();
  const [passphrase, setPassphrase] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [diagnostic, setDiagnostic] = useState(emptyDiagnostic);

  const handleClose = useCallback(() => {
    setPassphrase("");
    setDiagnostic(emptyDiagnostic);
    onClose();
  }, [onClose]);

  useEffect(() => {
    if (!open) return;
    setPassphrase("");
    setError("");
    setDiagnostic(emptyDiagnostic);
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const handleKeyDown = (event) => {
      if (event.key === "Escape") handleClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, handleClose]);

  useEffect(() => {
    if (!isUnlocked) setDiagnostic(emptyDiagnostic);
  }, [isUnlocked]);

  if (!open) return null;

  async function handleUnlock(event) {
    event.preventDefault();
    setError("");
    setBusy(true);
    try {
      await unlockVault(passphrase);
      setPassphrase("");
    } catch (unlockError) {
      setError(unlockError.message);
    } finally {
      setBusy(false);
    }
  }

  async function runRoundTrip() {
    setError("");
    setDiagnostic(emptyDiagnostic);
    setBusy(true);
    try {
      const sample = {
        purpose: "LedgerGuard Browser Cryptographic Verification",
        scope: `Workspace: ${tenant?.name || "Local"}`,
        timestamp: new Date().toISOString(),
        algorithm: "AES-GCM-256 (PBKDF2-derived)",
      };
      const encrypted = await encrypt(sample);
      const decrypted = await decrypt(encrypted.ciphertextBase64, encrypted.ivBase64);
      if (JSON.stringify(sample) !== JSON.stringify(decrypted)) {
        throw new Error("Decrypted diagnostic sample failed parity validation.");
      }

      setDiagnostic({
        ciphertext: encrypted.ciphertextBase64,
        plaintext: JSON.stringify(decrypted, null, 2),
        error: "",
        complete: true,
      });
    } catch (diagnosticError) {
      setDiagnostic({ ...emptyDiagnostic, error: diagnosticError.message });
    } finally {
      setBusy(false);
    }
  }

  function handleLock() {
    lockVault();
    setPassphrase("");
    setError("");
    setDiagnostic(emptyDiagnostic);
  }

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center overflow-y-auto p-4 sm:p-6">
      {/* Backdrop */}
      <button
        className="fixed inset-0 bg-forest-950/70 backdrop-blur-sm transition-opacity"
        type="button"
        aria-label="Close vault dialog"
        onClick={handleClose}
      />

      <section
        className="relative my-auto w-full max-w-2xl overflow-hidden rounded-3xl border border-ivory-300 bg-white shadow-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="vault-modal-title"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-ivory-200 bg-ivory-50/80 px-6 py-5">
          <div className="flex items-start gap-3.5">
            <span
              className={`grid h-11 w-11 shrink-0 place-items-center rounded-2xl border ${
                isUnlocked
                  ? "bg-jade-50 border-jade-300 text-jade-700"
                  : "bg-champagne-50 border-champagne-300 text-champagne-700"
              }`}
            >
              {isUnlocked ? <ShieldCheck size={22} /> : <KeyRound size={22} />}
            </span>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-[10px] font-extrabold uppercase tracking-widest text-ink-500 font-display">
                  {tenant?.name || "Workspace"} Diagnostic Tool
                </span>
                <span className="rounded-full bg-champagne-100 text-champagne-800 border border-champagne-200 px-2 py-0.5 text-[9px] font-bold uppercase">
                  Browser Demo
                </span>
              </div>
              <h2
                className="mt-1 font-display text-lg sm:text-xl font-extrabold text-ink-950"
                id="vault-modal-title"
              >
                {isUnlocked
                  ? "Browser Demo Vault: Active Keys in Memory"
                  : "Derive Workspace Cryptographic Keys"}
              </h2>
              <p className="mt-0.5 text-xs text-ink-500">
                PBKDF2 key derivation and Web Crypto sandbox. Keys never leave browser RAM.
              </p>
            </div>
          </div>

          <button
            className="rounded-xl p-2 text-ink-400 hover:bg-ivory-200 hover:text-ink-700 transition"
            type="button"
            aria-label="Close dialog"
            onClick={handleClose}
          >
            <X size={18} />
          </button>
        </div>

        {/* Body Content */}
        <div className="space-y-6 px-6 py-6">
          {/* Transparent Scope Disclaimer */}
          <div className="rounded-2xl border border-champagne-300/80 bg-champagne-50/70 p-4 text-xs text-champagne-900 leading-relaxed">
            <div className="flex items-start gap-2.5">
              <ShieldAlert size={16} className="text-champagne-700 shrink-0 mt-0.5" />
              <div>
                <p className="font-bold text-champagne-950">
                  Zero-Knowledge Client Encryption Scope
                </p>
                <p className="mt-1">
                  This vault derives non-extractable PBKDF2 (310,000 iterations), AES-GCM-256, and HMAC-SHA256 keys in browser RAM. When unlocked, newly created customers and invoices encrypt sensitive names, emails, and notes client-side inside <span className="font-mono">encryptedEnvelope</span> before leaving your browser (plus SHA-256 amount commitments on invoices). Legacy or demo records created while locked remain plaintext.
                </p>
              </div>
            </div>
          </div>

          {!isUnlocked ? (
            <form className="space-y-3.5" onSubmit={handleUnlock}>
              <div>
                <label
                  className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-ink-700"
                  htmlFor="vault-passphrase"
                >
                  Workspace Encryption Passphrase
                </label>
                <input
                  className="w-full rounded-xl border border-ivory-300 bg-ivory-50 px-4 py-2.5 text-sm text-ink-900 outline-none transition placeholder:text-ink-400 focus:border-jade-600 focus:bg-white focus:ring-2 focus:ring-jade-500/20"
                  id="vault-passphrase"
                  type="password"
                  autoComplete="off"
                  minLength="12"
                  value={passphrase}
                  onChange={(event) => setPassphrase(event.target.value)}
                  placeholder="Enter a passphrase (at least 12 characters)"
                  required
                  autoFocus
                />
                <p className="mt-1.5 text-[11px] leading-normal text-ink-500">
                  The passphrase is used locally to compute salt-derived PBKDF2 keys. It is never transmitted across the network.
                </p>
              </div>

              {error && (
                <div className="flex items-start gap-2 rounded-xl border border-rose-300 bg-rose-50 p-3 text-xs text-rose-800" role="alert">
                  <AlertCircle size={15} className="shrink-0 mt-0.5 text-rose-600" />
                  <span>{error}</span>
                </div>
              )}

              <button
                className="w-full rounded-xl bg-forest-900 hover:bg-forest-850 px-4 py-2.5 text-xs font-bold text-ivory-100 transition shadow-sm disabled:cursor-wait disabled:opacity-60"
                type="submit"
                disabled={busy || passphrase.length < 12 || !tenant?.vaultSalt}
              >
                {busy ? "Deriving PBKDF2 keys in browser…" : "Derive Session Keys"}
              </button>

              {!tenant?.vaultSalt && (
                <p className="text-xs text-rose-600">
                  Workspace key salt missing. Refresh your active session and retry.
                </p>
              )}
            </form>
          ) : (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-2xl border border-jade-300 bg-jade-50 p-4">
              <div className="flex items-center gap-3">
                <span className="grid h-9 w-9 place-items-center rounded-xl bg-jade-600 text-white">
                  <Check size={18} strokeWidth={2.5} />
                </span>
                <div>
                  <p className="font-bold text-sm text-jade-950">
                    Session Keys Derived
                  </p>
                  <p className="text-xs text-jade-800">
                    Non-extractable AES-GCM-256 and HMAC-SHA256 instances active in browser RAM.
                  </p>
                </div>
              </div>

              <button
                className="rounded-xl border border-jade-400 bg-white px-3.5 py-1.5 text-xs font-bold text-jade-900 hover:bg-jade-100/60 transition shadow-sm self-start sm:self-auto shrink-0"
                type="button"
                onClick={handleLock}
              >
                Lock Vault
              </button>
            </div>
          )}

          {/* Diagnostic Round-Trip Section */}
          <section
            className="rounded-2xl border border-ivory-300 bg-ivory-50/80 p-5 space-y-4"
            aria-labelledby="vault-diagnostic-heading"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-white border border-ivory-300 text-ink-700 shadow-sm">
                  <FlaskConical size={18} />
                </span>
                <div>
                  <h3
                    className="font-display text-sm font-bold text-ink-950"
                    id="vault-diagnostic-heading"
                  >
                    Client-Side Round-Trip Diagnostic
                  </h3>
                  <p className="mt-0.5 text-xs text-ink-500 leading-relaxed">
                    Test encrypting a structured payload in browser RAM and decrypting it with the active key.
                  </p>
                </div>
              </div>

              <button
                className="inline-flex items-center gap-1.5 rounded-xl border border-ivory-300 bg-white px-3.5 py-2 text-xs font-semibold text-ink-800 hover:bg-ivory-200 transition shadow-sm disabled:cursor-not-allowed disabled:opacity-50 shrink-0"
                type="button"
                onClick={runRoundTrip}
                disabled={!isUnlocked || busy}
              >
                <FlaskConical size={13} />
                <span>{busy ? "Running…" : "Run Diagnostic"}</span>
              </button>
            </div>

            {diagnostic.error && (
              <div className="flex items-start gap-2 rounded-xl border border-rose-300 bg-rose-50 p-3 text-xs text-rose-800" role="alert">
                <AlertCircle size={15} className="shrink-0 mt-0.5 text-rose-600" />
                <span>{diagnostic.error}</span>
              </div>
            )}

            {diagnostic.complete && (
              <div className="space-y-3 pt-2 border-t border-ivory-200">
                <p className="flex items-center gap-2 text-xs font-bold text-jade-800">
                  <Check size={15} strokeWidth={2.5} className="text-jade-600" />
                  AES-GCM encryption and decryption round-trip verified successfully.
                </p>

                <div>
                  <p className="mb-1 text-[10px] font-extrabold uppercase tracking-wider text-ink-500">
                    Encrypted Ciphertext (Base64)
                  </p>
                  <pre className="max-h-24 overflow-auto rounded-xl bg-forest-950 p-3 font-mono text-[11px] leading-relaxed text-jade-300 border border-forest-800">
                    {diagnostic.ciphertext}
                  </pre>
                </div>

                <div>
                  <p className="mb-1 text-[10px] font-extrabold uppercase tracking-wider text-ink-500">
                    Decrypted Sample Payload
                  </p>
                  <pre className="max-h-32 overflow-auto rounded-xl border border-ivory-300 bg-white p-3 font-mono text-[11px] leading-relaxed text-ink-800">
                    {diagnostic.plaintext}
                  </pre>
                </div>
              </div>
            )}
          </section>
        </div>
      </section>
    </div>
  );
}
