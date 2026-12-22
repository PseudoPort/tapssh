import { useEffect, useState } from 'react'
import type { HostKeyFingerprint, KnownHost } from '@tapssh/shared'

export interface HostFingerprintDialogProps {
  fingerprint: HostKeyFingerprint
  /** null = first time we've seen this host. */
  knownHost: KnownHost | null
  /** Whether the stored fingerprint differs from the new one. */
  mismatch: boolean
  /** Worker-supplied countdown (ms). Decrements visually. */
  expiresInMs: number
  onTrust: () => void
  onReject: () => void
}

export function HostFingerprintDialog({
  fingerprint,
  knownHost,
  mismatch,
  expiresInMs,
  onTrust,
  onReject,
}: HostFingerprintDialogProps) {
  const [remainingMs, setRemainingMs] = useState(expiresInMs)
  useEffect(() => {
    setRemainingMs(expiresInMs)
    const start = Date.now()
    const t = setInterval(() => {
      const left = expiresInMs - (Date.now() - start)
      setRemainingMs(Math.max(0, left))
    }, 250)
    return () => clearInterval(t)
  }, [expiresInMs])

  const seconds = Math.ceil(remainingMs / 1000)

  return (
    <div className="absolute inset-0 z-50 flex items-end justify-center bg-black/60 sm:items-center">
      <div
        className={`flex max-h-full w-full max-w-md flex-col rounded-t-2xl border p-4 shadow-xl sm:rounded-2xl ${
          mismatch
            ? 'border-rose-700 bg-rose-950/80'
            : 'border-[var(--tap-border)] bg-[var(--tap-bg-elev)]'
        }`}
      >
        <div className="min-h-0 overflow-y-auto">
          <div className="mb-3 flex items-center gap-2">
            <span className="text-xl">{mismatch ? '⚠️' : '🔑'}</span>
            <h2 className="text-base font-semibold">
              {mismatch ? 'Host key mismatch' : 'Verify host fingerprint'}
            </h2>
          </div>

          {mismatch ? (
            <div className="mb-3 space-y-2 text-sm text-rose-100">
              <p className="font-medium">
                The fingerprint for {fingerprint.hostId} has changed since you last connected.
              </p>
              <p className="text-rose-200/80">
                This could mean the server was reinstalled, or that someone is intercepting your connection.
                Do not continue unless you can verify the new fingerprint with the server administrator.
              </p>
            </div>
          ) : (
            <p className="mb-3 text-sm text-[var(--tap-text-mute)]">
              First time connecting to <span className="font-mono text-[var(--tap-text)]">{fingerprint.hostId}</span>. Confirm the fingerprint matches what the server admin published.
            </p>
          )}

          <FingerprintBlock label="New fingerprint" fp={fingerprint} accent={mismatch ? 'rose' : 'sky'} />
          {mismatch && knownHost && (
            <div className="mt-2">
              <FingerprintBlock
                label={`Stored (trusted ${formatDate(knownHost.trustedAt)})`}
                fp={{
                  hostId: knownHost.id,
                  algorithm: knownHost.algorithm,
                  sha256: knownHost.sha256,
                  sha256Colons: colonize(knownHost.sha256),
                  openssh: knownHost.openssh,
                }}
                accent="amber"
              />
            </div>
          )}
        </div>

        <div className="shrink-0">
          <p className="mt-3 text-[11px] text-[var(--tap-text-mute)]">
            Auto-rejecting in <span className="font-mono">{seconds}s</span>
          </p>

          <div className="mt-3 grid grid-cols-2 gap-2">
            <button
              type="button"
              className="rounded-md border border-[var(--tap-border)] bg-[var(--tap-bg)] py-2 text-sm font-medium active:bg-slate-800/40"
              onClick={onReject}
            >
              Reject
            </button>
            <button
              type="button"
              className={`rounded-md py-2 text-sm font-medium ${
                mismatch
                  ? 'border border-rose-500 bg-rose-900/60 text-rose-50 active:bg-rose-800/70'
                  : 'border border-sky-500 bg-sky-900/60 text-sky-50 active:bg-sky-800/70'
              }`}
              onClick={onTrust}
            >
              {mismatch ? 'Trust new key' : 'Trust and connect'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

function FingerprintBlock({
  label,
  fp,
  accent,
}: {
  label: string
  fp: HostKeyFingerprint
  accent: 'sky' | 'rose' | 'amber'
}) {
  const accentClass =
    accent === 'sky'
      ? 'border-sky-700/60 bg-sky-950/40 text-sky-100'
      : accent === 'rose'
        ? 'border-rose-700/60 bg-rose-950/40 text-rose-100'
        : 'border-amber-700/60 bg-amber-950/40 text-amber-100'
  return (
    <div className={`rounded-md border p-2 text-[12px] ${accentClass}`}>
      <p className="mb-1 text-[10px] uppercase tracking-wide opacity-70">{label}</p>
      <p className="break-all font-mono">{fp.openssh}</p>
      <p className="mt-1 break-all font-mono opacity-70">{fp.sha256Colons}</p>
      <p className="mt-1 text-[11px] opacity-70">algorithm: {fp.algorithm}</p>
    </div>
  )
}

function colonize(hex: string): string {
  return hex.match(/.{1,2}/g)?.join(':') ?? hex
}

function formatDate(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString()
  } catch {
    return iso
  }
}
