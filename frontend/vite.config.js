import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

const localHttpsPfx = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '.local-https', 'server.pfx')
const useLocalHttps = process.env.SARI_POS_HTTPS === '1'

if (useLocalHttps && !fs.existsSync(localHttpsPfx)) {
  throw new Error('Local HTTPS certificate not found. Run "npm run setup:phone-https" first.')
}

export default defineConfig(({ mode }) => {
  const buildEnv = loadEnv(mode, process.cwd(), '')
  const previewFlag = buildEnv.VITE_GROSARI_PREVIEW === 'true'
  const testUrl = 'https://vxwhzjvgeymgvzmfpgyg.supabase.co'
  const configuredUrl = (buildEnv.VITE_SUPABASE_URL || '').trim().replace(/\/$/, '')
  if (mode === 'preview' && (!previewFlag || configuredUrl !== testUrl || buildEnv.VITE_ENABLE_HOSTED_BUSINESS_OPERATIONS === 'true')) {
    throw new Error('Preview builds require VITE_GROSARI_PREVIEW=true, the approved TEST Supabase URL, and hosted business operations disabled.')
  }
  if (mode !== 'preview' && previewFlag) {
    throw new Error('VITE_GROSARI_PREVIEW=true is allowed only with an explicit Vite preview build mode.')
  }
  return {
  server: {
    host: useLocalHttps ? (process.env.SARI_POS_PHONE_HOST || '0.0.0.0') : '127.0.0.1',
    ...(useLocalHttps ? { https: { pfx: fs.readFileSync(localHttpsPfx) } } : {}),
    ...(useLocalHttps ? {
      hmr: {
        protocol: 'wss',
        host: process.env.SARI_POS_PHONE_HOST,
        clientPort: 5174,
      },
    } : {}),
    proxy: {
      '/api': {
        target: buildEnv.VITE_API_PROXY_TARGET || process.env.VITE_API_PROXY_TARGET || 'http://127.0.0.1:5000',
        changeOrigin: false,
        configure(proxy) {
          proxy.on('error', (_error, _request, response) => {
            if (!response.headersSent) {
              response.writeHead(503, { 'Content-Type': 'application/json' })
              response.end(JSON.stringify({ message: 'The API is unavailable. Check the configured API server and retry.' }))
            }
          })
        },
      },
    },
  },
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['grosari-logo.png', 'icons/grosari-icon-192-v2.png', 'icons/grosari-icon-512-v2.png'],
      manifest: {
        name: 'Grosari POS – Sari-Sari Store & Grocery POS System',
        short_name: 'Grosari POS',
        description: 'Offline-ready sari-sari store and grocery point of sale',
        theme_color: '#047857',
        background_color: '#f8fafc',
        display: 'standalone',
        start_url: '/',
        icons: [
          { src: '/icons/grosari-icon-192-v2.png', sizes: '192x192', type: 'image/png' },
          { src: '/icons/grosari-icon-512-v2.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' }
        ]
      },
      workbox: {
        skipWaiting: true,
        clientsClaim: true,
        cleanupOutdatedCaches: true,
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/api/],
        globPatterns: ['**/*.{js,css,html,svg,png,woff2}']
      }
    })
  ],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined
          if (id.includes('node_modules/react/') || id.includes('node_modules/react-dom/') || id.includes('node_modules/react-router') || id.includes('node_modules/scheduler/')) return 'vendor-react'
          if (id.includes('node_modules/lucide-react')) return 'vendor-icons'
          if (id.includes('node_modules/recharts')) return 'vendor-recharts'
          if (id.includes('node_modules/d3-') || id.includes('node_modules/victory-vendor')) return 'vendor-charts-core'
          if (id.includes('node_modules/tesseract.js')) return 'vendor-ocr'
          if (id.includes('node_modules/jspdf/')) return 'vendor-jspdf'
          if (id.includes('node_modules/jspdf-autotable') || id.includes('node_modules/html2canvas') || id.includes('node_modules/dompurify') || id.includes('node_modules/canvg')) return 'vendor-pdf-extras'
          if (id.includes('node_modules/@zxing')) return 'vendor-scanner'
          if (id.includes('node_modules/dexie')) return 'vendor-dexie'
          return undefined
        },
      },
    },
  },
  test: { environment: 'node', setupFiles: ['./src/test/setup.js'] }
  }
})
