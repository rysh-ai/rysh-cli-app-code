import { resolve } from 'path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  main: {
    plugins: [
      // electron-builder packs no node_modules: every runtime dependency is bundled (bundledDeps.test.ts)
      externalizeDepsPlugin({
        exclude: ['electron-updater', 'ws'],
      }),
    ],
    // ws is bundled, and vite's production build turns its optional native helpers (bufferutil, utf-8-validate)
    // into empty objects, so ws would call bufferUtil.mask (undefined) on every frame of 48+ bytes. Tell the bundled
    // ws not to load them; it uses its own JS code instead (LAN-WS-MASK, founder demo bug 12-21, wsBundle.test.ts).
    define: {
      'process.env.WS_NO_BUFFER_UTIL': JSON.stringify('1'),
      'process.env.WS_NO_UTF_8_VALIDATE': JSON.stringify('1'),
    },
    build: {
      outDir: 'dist/electron',
      lib: {
        entry: resolve(__dirname, 'electron/main.ts'),
      },
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      outDir: 'dist/preload',
      lib: {
        entry: resolve(__dirname, 'electron/preload.ts'),
      },
    },
  },
  renderer: {
    root: '.',
    build: {
      outDir: 'dist/renderer',
      rollupOptions: {
        input: resolve(__dirname, 'index.html'),
      },
    },
    plugins: [react()],
    server: {
      port: 5173,
    },
  },
})
