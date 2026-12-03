import { useCallback, useEffect, useState } from 'react';
import { LoginPage } from './components/LoginPage';
import { PendingDevicePage } from './components/PendingDevicePage';
import { clearToken, fetchAuthStatus, type LoginResult } from './utils/auth';

/**
 * AuthGate — decides whether to mount the app, the login form, or (design
 * 119 S1) the waiting screen of a device the owner has not approved yet.
 *
 * Browser mode only. It asks the server (GET /api/auth/status) which state we
 * are in, and re-asks when the tab becomes visible again and every few minutes
 * while it is open (every 3 s while pending). That periodic re-ask is what
 * turns an expired token back into a login page without a refresh-token
 * mechanism: the server simply stops authenticating the JWT, the next status
 * call says so, and the form comes back.
 *
 * Servers without the endpoint (or unreachable ones) report "no login
 * required", so the UI degrades to exactly its pre-login behaviour.
 */
const RECHECK_MS = 5 * 60 * 1000;
const PENDING_RECHECK_MS = 3000;

type GateState = 'checking' | 'ok' | 'login' | 'pending';

export function AuthGate({ children }: { children: React.ReactNode }) {
  // Electron never logs in: the desktop app reaches its sidecar with the
  // access token it already holds, so the gate is open from the first frame.
  const inElectron = typeof window.electronAPI !== 'undefined';
  const [state, setState] = useState<GateState>(inElectron ? 'ok' : 'checking');
  // The sign-in that made this device pending: its code is shown only here
  // and is gone after a reload (the server keeps only its hash).
  const [signIn, setSignIn] = useState<LoginResult | null>(null);
  const [deviceId, setDeviceId] = useState('');

  const check = useCallback(async () => {
    if (inElectron) return;
    const status = await fetchAuthStatus();
    if (!status.loginRequired || status.authenticated) {
      setSignIn(null);
      setState('ok');
      return;
    }
    if (status.pending) {
      // Keep the token: it is the one the owner's approval makes good.
      setDeviceId(status.deviceId || '');
      setState('pending');
      return;
    }
    // Whatever we were holding is no longer accepted — drop it so the next
    // request does not keep presenting a dead token.
    clearToken();
    setSignIn(null);
    setState('login');
  }, [inElectron]);

  useEffect(() => {
    if (inElectron) return;
    void check();
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void check();
    };
    document.addEventListener('visibilitychange', onVisibility);
    const timer = setInterval(() => void check(), state === 'pending' ? PENDING_RECHECK_MS : RECHECK_MS);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      clearInterval(timer);
    };
  }, [check, inElectron, state === 'pending']);

  // One same-origin round trip; the page background is already the app's, so
  // this reads as the page still loading rather than as a flash of empty UI.
  if (state === 'checking') return null;
  if (state === 'login') {
    return (
      <LoginPage
        onSignedIn={(r) => {
          if (r.pending) {
            setSignIn(r);
            setDeviceId(r.deviceId);
            setState('pending');
          } else {
            setState('ok');
          }
        }}
      />
    );
  }
  if (state === 'pending') {
    return (
      <PendingDevicePage
        deviceId={signIn?.deviceId || deviceId}
        code={signIn?.code || ''}
        codeExpiresAt={signIn?.codeExpiresAt || ''}
        onSignInAgain={() => {
          clearToken();
          setSignIn(null);
          setState('login');
        }}
      />
    );
  }
  return <>{children}</>;
}
