import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App';
import MobileApp from './MobileApp';
import { AuthGate } from './AuthGate';
import { pickMobileUI } from './utils/pickMobileUI';
import { serverBaseFromWindow } from './utils/serverBase';
import { isRelayPath, onRelayEnded, relayModeFromLocation, startRelayRoutes } from './utils/relayMode';

// FL-3: rysh.ai's /fleet page sets the sandbox relay base on window before loading this bundle.
serverBaseFromWindow();

// Which React tree mounts (desktop App vs mobile drill-down) is decided once at
// startup; the selection rules and their precedence live with the function in
// ./utils/pickMobileUI.
const isMobile = pickMobileUI();

const root = createRoot(document.getElementById('root')!);

// WEB-FULL a R2: the relay serves this bundle on its own origin at /relay/<share id>#t=<ticket>. Relay mode must be on
// before anything renders; a missing, spent or refused ticket, or a relay session that ends (401), shows only this
// plain page, never the app.
function relayEnded(): void {
  root.render(
    <StrictMode>
      <p>This relay session has ended. Open the session again from rysh.ai.</p>
    </StrictMode>
  );
}

// AuthGate wraps both trees: in browser mode it holds the app back until the
// server says this browser is authorized, and shows the login form when the
// workspace has a `##rysh web auth` login and our token is missing or expired.
// In Electron it is a pass-through.
function renderApp(): void {
  root.render(
    <StrictMode>
      <AuthGate>{isMobile ? <MobileApp /> : <App />}</AuthGate>
    </StrictMode>
  );
}

if (isRelayPath()) {
  onRelayEnded(relayEnded);
  // REMOTE-ROUTE b: the page's route set (its relay route, proven by the host's tag) is set before the socket dials.
  relayModeFromLocation().then((on) => (on ? startRelayRoutes().then(renderApp, renderApp) : relayEnded()), relayEnded);
} else {
  renderApp();
}
