import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// Standalone rather than an extension of an existing config, deliberately:
// electron.vite.config.ts exports an electron-vite config (main/preload/renderer
// sections), which is not a plain Vite config vitest can consume, and
// vite.web.config.ts is the *web build* — its outDir writes into
// rysh-cli/internal/web/static, and importing vitest/config there would make a
// production build depend on the test toolchain. Neither carries anything the
// renderer tests need (no aliases, no define, no envPrefix) beyond the React
// plugin, so this duplicates one line instead of coupling a build to tests.
export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}', 'electron/facetime.test.ts', 'electron/meetingPermissions.test.ts', 'electron/meetingZoomTeams.test.ts', 'electron/webPaneBootstrap.test.ts', 'electron/webPaneLoadError.test.ts', 'electron/webPanePermissions.test.ts', 'electron/webPaneRemote.test.ts', 'electron/remoteSession.test.ts', 'electron/remoteLifecycle.test.ts', 'electron/webPaneRemoteManager.test.ts', 'electron/instanceManager.test.ts', 'electron/defaultWorkspace.test.ts', 'electron/meetingReport.test.ts', 'electron/sidecarQuit.test.ts', 'electron/sidecarNoPattern.test.ts', 'electron/sidecarReaper.test.ts', 'electron/remoteSetup.test.ts', 'electron/artifactFetch.test.ts', 'electron/artifactBelt.test.ts', 'electron/webRequestListeners.test.ts', 'electron/usageHistory.test.ts', 'electron/controlSecret.test.ts', 'electron/lanPin.test.ts', 'electron/lanDoor.test.ts', 'electron/lanRealSocket.test.ts', 'electron/lanBridge.test.ts', 'electron/lanWs.test.ts', 'electron/lanApi.test.ts', 'electron/lanRequest.test.ts', 'electron/lanFetchBridge.test.ts', 'electron/lanLinkAgree.test.ts', 'electron/sidecarControlSecret.test.ts', 'electron/daemonRegistryMode.test.ts', 'electron/sidecarStartFailure.test.ts', 'electron/companyConnect.test.ts', 'electron/companyConnectServer.test.ts', 'electron/sandboxDesktop.test.ts', 'electron/updateLog.test.ts', 'electron/linkLaunch.test.ts', 'electron/connectFile.test.ts', 'electron/updateLocation.test.ts', 'electron/updaterAllowed.test.ts', 'electron/bundledDeps.test.ts', 'electron/wsBundle.test.ts', 'electron/needsYouNotify.test.ts', 'electron/privatePath.test.ts', 'electron/externalLink.test.ts', 'electron/menuManager.test.ts', 'electron/loginEnv.test.ts', 'electron/sidecarLoginEnv.test.ts', 'electron/connectFileAsync.test.ts', 'electron/bootOrder.test.ts', 'scripts/verify/*.test.ts'],
    restoreMocks: true,
  },
});
