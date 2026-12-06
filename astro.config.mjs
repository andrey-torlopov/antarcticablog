import { defineConfig } from 'astro/config';

export default defineConfig({
  output: 'static',
  site: process.env.PUBLIC_SITE_URL || undefined,
  // Astro checks trailing slashes before Vite proxies extensionless API requests in dev.
  trailingSlash: process.env.ATLAS_ACCOUNT_ORIGIN && process.env.NODE_ENV !== 'production' ? 'ignore' : 'always',
  vite: {
    server: {
      proxy: process.env.ATLAS_ACCOUNT_ORIGIN ? {
        '/api/account': {target: process.env.ATLAS_ACCOUNT_ORIGIN, changeOrigin: false}
      } : undefined
    }
  },
  devToolbar: { enabled: false },
  server: { host: '0.0.0.0', port: 4321 }
});
