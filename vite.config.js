import { defineConfig } from 'vite';
import { handleApiProxy } from './src/server/index.js';

export default defineConfig({
  root: 'web',
  base: './',
  build: {
    outDir: '../dist',
    emptyOutDir: true,
    target: 'es2022',
  },
  server: { host: '127.0.0.1', port: 5173 },
  plugins: [{
    name: 'shopee-sls-proxy',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = new URL(req.url, 'http://127.0.0.1');
        if (url.pathname !== '/api/shopee-sls') return next();
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.writeHead(405, { Allow: 'GET, HEAD' });
          return res.end();
        }
        return handleApiProxy(url, res);
      });
    },
  }],
});
