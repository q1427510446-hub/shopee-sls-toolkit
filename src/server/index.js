import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_SHOPEE_API_URL, validateApiDate } from '../core/api-client.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST_DIR = path.resolve(__dirname, '../../dist');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function sendError(res, status, msg) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify({ code: status, msg }));
}

export async function handleApiProxy(reqUrl, res, fetchImpl = globalThis.fetch) {
  const dates = reqUrl.searchParams.getAll('date');
  try {
    if (dates.length > 1) throw new Error('Only one date is allowed');
    if (dates.length) validateApiDate(dates[0]);
  } catch (err) {
    return sendError(res, 400, err.message);
  }

  try {
    const upstream = await fetchImpl(DEFAULT_SHOPEE_API_URL + reqUrl.search, {
      headers: { Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    });
    if (!upstream.ok) {
      await upstream.body?.cancel();
      return sendError(res, upstream.status >= 400 ? upstream.status : 502, 'Shopee API request failed');
    }
    const body = await upstream.json();
    if (typeof body?.code !== 'number') return sendError(res, 502, 'Invalid Shopee API response');
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(JSON.stringify(body));
  } catch (err) {
    const timeout = err.name === 'TimeoutError';
    sendError(res, timeout ? 504 : 502, timeout ? 'Shopee API timed out' : 'Invalid or unavailable Shopee API response');
  }
}

async function serveFile(pathname, req, res) {
  if (pathname === '/') pathname = '/index.html';
  if (/[\\:\0]/.test(pathname) || pathname.split('/').includes('..')) {
    return sendError(res, 403, 'Forbidden');
  }
  const root = await fs.realpath(DIST_DIR).catch(() => null);
  if (!root) return sendError(res, 503, 'Web UI not built yet. Run npm run build first.');
  const file = await fs.realpath(path.join(root, pathname));
  const relative = path.relative(root, file);
  if (relative.startsWith('..') || path.isAbsolute(relative)) return sendError(res, 403, 'Forbidden');
  const type = MIME_TYPES[path.extname(file).toLowerCase()];
  if (!type || !(await fs.stat(file)).isFile()) return sendError(res, 404, 'Not found');
  const content = await fs.readFile(file);
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': content.length });
  res.end(req.method === 'HEAD' ? undefined : content);
}

export function startServer({ port = 4173, fetchImpl = globalThis.fetch } = {}) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.setHeader('Allow', 'GET, HEAD');
        return sendError(res, 405, 'Method not allowed');
      }
      try {
        const url = new URL(req.url, 'http://127.0.0.1');
        const pathname = decodeURIComponent(url.pathname);
        if (pathname === '/api/shopee-sls') return await handleApiProxy(url, res, fetchImpl);
        await serveFile(pathname, req, res);
      } catch (err) {
        if (err instanceof URIError || err.code === 'ERR_INVALID_URL') return sendError(res, 400, 'Invalid URL');
        if (['ENOENT', 'ENOTDIR'].includes(err.code)) return sendError(res, 404, 'Not found');
        sendError(res, 500, 'Failed to serve file');
      }
    });

    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      console.log(`shopee-sls-toolkit server listening at http://127.0.0.1:${server.address().port}`);
      resolve(server);
    });
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const portIdx = process.argv.indexOf('--port');
  const port = Number(portIdx >= 0 ? process.argv[portIdx + 1] : process.env.PORT ?? 4173);
  startServer({ port }).catch((err) => {
    console.error(`Server error: ${err.message}`);
    process.exitCode = 1;
  });
}
