// https://nuxt.com/docs/api/configuration/nuxt-config
const apiProxyTarget = process.env.API_PROXY_TARGET || 'http://localhost:3000'

export default defineNuxtConfig({
  compatibilityDate: '2025-07-15',
  devtools: { enabled: false },
  ssr: false,
  devServer: {
    port: 3001,
  },
  css: ['~/assets/css/theme.css'],
  modules: ['@tailwindcss/vite'],
  app: {
    head: {
      link: [
        { rel: 'preconnect', href: 'https://fonts.googleapis.com' },
        { rel: 'preconnect', href: 'https://fonts.gstatic.com', crossorigin: '' },
        {
          rel: 'stylesheet',
          href: 'https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@500;600;700;800&display=swap',
        },
      ],
      script: [
        { src: 'https://kit.fontawesome.com/e7cf439639.js', crossorigin: 'anonymous' }
      ]
    }
  },
  runtimeConfig: {
    public: {
      apiBaseUrl: '',
      cartoKey: '',
    },
  },
  vite: {
    optimizeDeps: {
      include: ['three', 'leaflet'],
    },
    server: {
      proxy: {
        '/api': {
          target: apiProxyTarget,
          changeOrigin: true,
          configure: (proxy) => {
            proxy.on('error', (err, req, res) => {
              const code = (err as NodeJS.ErrnoException).code || 'UNKNOWN'
              const method = req.method || 'UNKNOWN'
              const url = req.url || ''
              const hint = code === 'ENOTFOUND'
                ? `Cannot resolve proxy target host "${apiProxyTarget}". Check API_PROXY_TARGET (default: http://localhost:3000).`
                : code === 'ECONNREFUSED'
                  ? `Nothing is listening at "${apiProxyTarget}". Verify the backend server is running.`
                  : `Verify the backend server is running and reachable at "${apiProxyTarget}".`

              console.error(
                `[dev-proxy] ${method} ${url} -> ${apiProxyTarget} failed (${code}): ${err.message}\n` +
                `[dev-proxy] Hint: ${hint}`
              )

              if ('writeHead' in res && !res.headersSent && !res.writableEnded) {
                res.writeHead(502, { 'Content-Type': 'application/json' })
                res.end(JSON.stringify({ error: 'Backend unreachable', code: 'PROXY_UNREACHABLE' }))
              }
            })
          },
        }
      }
    }
  }
})
