import path from "path"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import react from "@vitejs/plugin-react"
import { defineConfig, type Plugin } from "vite"
import { VitePWA } from 'vite-plugin-pwa'
import { createRelayMiddleware } from './server/node.mjs'

const require = createRequire(import.meta.url)
// yt-dlp-wasm starts from a memory snapshot that fits only the Pyodide build it shipped with.
const pyodideDir = path.dirname(require.resolve('pyodide/package.json', {
  paths: [path.dirname(require.resolve('@project516/yt-dlp-wasm/package.json'))],
}))
const pyodideFiles: Record<string, string> = {
  'pyodide.mjs': 'text/javascript',
  'pyodide.asm.mjs': 'text/javascript',
  'pyodide.asm.wasm': 'application/wasm',
  'python_stdlib.zip': 'application/zip',
  'pyodide-lock.json': 'application/json',
}

// Serves Pyodide from node_modules in dev, copies it into dist/pyodide for production, and mounts the
// relay at /ytdlp-proxy so localhost dev and preview work without a separate relay process.
function ytdlpAssets(): Plugin {
  return {
    name: 'wwit-ytdlp-assets',
    // Connect strips the mount prefix from req.url and leaves the query, which is all the relay reads.
    configureServer(server) {
      server.middlewares.use('/ytdlp-proxy', createRelayMiddleware())
      server.middlewares.use((req, res, next) => {
        const name = (req.url || '').split('?')[0].replace('/pyodide/', '')
        if (!(req.url || '').startsWith('/pyodide/') || !pyodideFiles[name]) return next()
        res.setHeader('Content-Type', pyodideFiles[name])
        res.setHeader('Cache-Control', 'no-cache')
        res.end(readFileSync(path.join(pyodideDir, name)))
      })
    },
    configurePreviewServer(server) {
      server.middlewares.use('/ytdlp-proxy', createRelayMiddleware())
    },
    generateBundle() {
      for (const name of Object.keys(pyodideFiles)) {
        this.emitFile({ type: 'asset', fileName: `pyodide/${name}`, source: readFileSync(path.join(pyodideDir, name)) })
      }
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  base: './',
  build: {
    rollupOptions: {
      input: {
        // The entry chunk takes its name from this key, and verify-ui.mjs looks for assets/index-*.js.
        index: path.resolve(__dirname, 'index.html'),
        'audio-checks': path.resolve(__dirname, 'audio-checks.html'),
      },
    },
  },
  plugins: [
    react(),
    ytdlpAssets(),
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: 'script',
      includeAssets: ['icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png', 'icons/favicon-32.png', 'icons/favicon-16.png', 'icons/apple-touch-icon.png', 'brand/logo.svg'],
      manifest: {
        name: 'WWIT — Whose World Is This?',
        short_name: 'WWIT',
        description: 'A browser-native two-deck party mixer with local WASM audio DSP and in-browser YouTube audio acquisition.',
        theme_color: '#050505',
        background_color: '#050505',
        display: 'standalone',
        orientation: 'any',
        start_url: './',
        scope: './',
        icons: [
          { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icons/icon-maskable-512.png', sizes: '512x512', purpose: 'maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,png,ttf,webmanifest,txt}'],
        globIgnores: ['pyodide/**', 'audio-checks.html', 'assets/snapshot-*', 'assets/acquireFake-*', 'assets/audio-checks-*', 'assets/browser-*', 'assets/worker-*'],
        navigateFallback: 'index.html',
        runtimeCaching: [
          {
            urlPattern: /^https:\/\/(?:[a-z0-9-]+\.)*(?:youtube\.com|youtube-nocookie\.com|ytimg\.com|googlevideo\.com)\//,
            handler: 'NetworkOnly',
          },
        ],
      },
    }),
  ],
  optimizeDeps: {
    // Its worker and memory snapshot must be bundled as source, not pre-bundled.
    exclude: ['@project516/yt-dlp-wasm'],
  },
  server: {
    port: 3000,
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
});
