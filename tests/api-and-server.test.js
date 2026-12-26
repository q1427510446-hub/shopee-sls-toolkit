import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { startServer } from '../src/server/index.js';
import { DEFAULT_SHOPEE_API_URL, fetchShopeeSiteConfig, findSiteChannels } from '../src/core/api-client.js';

const payload = {
  code: 200000,
  data: {
    date: '2026-09-08',
    site_info: [{
      name: 'MY', currency_unit: 'MYR',
      cargo_types: [{ name: 'Normal', channels: [{ name: 'Sea Shipping',
        zones: [{ name: 'Zone KV', fee_modes: [{ type: 'Buyer', name: 'Flat', original_fee: 0 }] }],
      }] }],
    }],
  },
};

test('API client replaces the date once and retains zero amounts', async () => {
  const api = await fetchShopeeSiteConfig({
    baseUrl: '/api/shopee-sls?src=cli&date=2025-01-01', date: '2026-09-08',
    fetchImpl: async (url, opts) => {
      assert.equal(url, '/api/shopee-sls?src=cli&date=2026-09-08');
      assert.ok(opts.signal instanceof AbortSignal);
      return Response.json(payload);
    },
  });
  assert.equal(findSiteChannels(api, 'my')[0].feeModes[0].original_fee, 0);
});

test('API errors, invalid JSON, invalid dates and empty site lists reject', async () => {
  const request = (response) => fetchShopeeSiteConfig({ fetchImpl: async () => response });
  await assert.rejects(request(new Response('', { status: 503 })), /HTTP 503/);
  await assert.rejects(request(new Response('<html>')), /JSON/);
  await assert.rejects(request(Response.json({ code: 60001 })), /60001/);
  await assert.rejects(request(Response.json({ code: 200000 })), /站点/);
  await assert.rejects(fetchShopeeSiteConfig({ date: '2026-02-30', fetchImpl: async () => null }), /date/);
});

test('loopback proxy keeps query strings, handles upstream errors and rejects invalid requests', async (t) => {
  const requests = [];
  let upstream = () => Response.json(payload);
  const server = await startServer({
    port: 0,
    fetchImpl: async (url) => {
      requests.push(url);
      return upstream();
    },
  });
  t.after(async () => {
    const closed = once(server, 'close');
    server.close();
    await closed;
  });
  const root = 'http://127.0.0.1:' + server.address().port;
  const route = root + '/api/shopee-sls';
  const query = '?date=2026-09-08&extra=a%26b';
  assert.deepEqual(await (await fetch(route + query)).json(), payload);
  assert.equal((await fetch(route, { method: 'POST' })).status, 405);
  assert.equal((await fetch(route + '?date=2026-02-29')).status, 400);
  assert.equal((await fetch(route + '?date=2026-01-01&date=2026-01-02')).status, 400);
  assert.deepEqual(requests, [DEFAULT_SHOPEE_API_URL + query]);
  assert.equal((await fetch(root + '/%zz')).status, 400);
  assert.equal((await fetch(root + '/..%2Fpackage.json')).status, 403);
  for (const [handler, status] of [
    [() => new Response('busy', { status: 429 }), 429],
    [() => new Response('<html>'), 502],
    [() => { throw new Error('offline'); }, 502],
    [() => { throw new DOMException('slow', 'TimeoutError'); }, 504],
  ]) {
    upstream = handler;
    const res = await fetch(route);
    assert.equal(res.status, status);
    assert.equal((await res.json()).code, status);
    assert.equal(res.headers.get('cache-control'), 'no-store');
  }
  upstream = () => Response.json({ code: 60001, msg: 'unavailable' });
  assert.equal((await (await fetch(route)).json()).code, 60001);
});
