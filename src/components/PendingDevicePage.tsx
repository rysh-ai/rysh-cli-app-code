/**
 * PendingDevicePage — design 119 S1: this browser signed in, and waits for the
 * owner to approve it as a device on the host. It shows the one-time code
 * (only right after signing in; the server keeps only its hash) and the exact
 * command to approve it. AuthGate polls every 3 s and swaps this screen for
 * the app once approved.
 */
export function PendingDevicePage({
  deviceId,
  code,
  codeExpiresAt,
  onSignInAgain,
}: {
  deviceId: string;
  code: string;
  codeExpiresAt: string;
  onSignInAgain: () => void;
}) {
  const until = codeExpiresAt ? new Date(codeExpiresAt) : null;
  const expired = until ? until.getTime() < Date.now() : false;
  return (
    <div className="flex items-center justify-center h-screen w-screen bg-[#1e1e1e] text-[#d4d4d4]">
      <div className="w-[360px] max-w-[90vw]">
        <div className="text-3xl font-semibold tracking-tight mb-1">rysh</div>
        <div className="text-[#8a8a8a] text-[13px] mb-6">
          This device is waiting for the owner&apos;s approval.
        </div>

        {code && !expired ? (
          <>
            <div className="text-[11px] uppercase tracking-wide text-[#8a8a8a] mb-1">Code</div>
            <div className="font-mono text-4xl tracking-[0.3em] text-[#ffffaf] mb-2">{code}</div>
            {until && (
              <div className="text-[11px] text-[#6a6a6a] mb-4">
                valid until {until.toLocaleTimeString()}
              </div>
            )}
          </>
        ) : (
          <div className="mb-4 text-[12px] text-[#8a8a8a]">
            {expired ? 'The code has expired. ' : 'The code was shown when you signed in. '}
            Sign in again for a new one.
          </div>
        )}

        <div className="text-[11px] uppercase tracking-wide text-[#8a8a8a] mb-1">Device</div>
        <div className="font-mono text-[13px] mb-4">{deviceId || 'unknown'}</div>

        <div className="text-[12px] text-[#8a8a8a] leading-relaxed mb-6">
          On the host, in any pane of this session, run:
          <div className="mt-1 px-2 py-1 bg-[#252526] border border-[#3c3c3c] rounded font-mono text-[12px] text-[#d4d4d4] break-all">
            ##rysh web devices approve {deviceId || '<id>'} {code && !expired ? code : '<code>'}
          </div>
          This page opens the session by itself once the device is approved.
        </div>

        <button
          onClick={onSignInAgain}
          className="w-full px-3 py-2 rounded text-[13px] bg-[#333] hover:bg-[#3c3c3c] text-[#d4d4d4]"
        >
          Sign in again
        </button>
      </div>
    </div>
  );
}
