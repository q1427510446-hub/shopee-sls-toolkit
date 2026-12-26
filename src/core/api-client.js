/**
 * Shopee Pricing Simulator public API client.
 * Works in Node.js 20+ (global fetch) and in browsers (via dev/serve proxy).
 */

export const DEFAULT_SHOPEE_API_URL =
  'https://solutions.shopee.cn/sellers/pricing-simulator/api/sls/site-config';

export function formatTodayDate(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function normalizeApiSiteConfig(rawJson) {
  const date = rawJson?.data?.date || '';
  const siteInfo = rawJson?.data?.site_info;
  if (!Array.isArray(siteInfo) || !siteInfo.length) throw new Error('Shopee API 未返回站点费率');
  const sites = siteInfo.map((site) => ({
    code: site.name,
    cnName: site.cn_name || site.name,
    currency: site.currency_unit || '',
    currencySymbol: site.currency_symbol || '',
    description: site.description || '',
    cargoTypes: (site.cargo_types || []).map((ct) => ({
      name: ct.name,
      cnName: ct.cn_name || ct.name,
      channels: (ct.channels || []).map((ch) => ({
        name: ch.name,
        cnName: ch.cn_name || ch.name,
        zones: (ch.zones || []).map((z) => ({
          name: z.name,
          cnName: z.cn_name || z.name,
          feeModes: (z.fee_modes || []).map((fm) => ({
            type: fm.type,
            name: fm.name,
            effective_date: fm.effective_date || null,
            last_effective_date: fm.last_effective_date || null,
            start_weight: fm.start_weight ?? null,
            end_weight: fm.end_weight ?? null,
            original_fee: fm.original_fee ?? null,
            increment_unit: fm.increment_unit ?? null,
            increment_amount: fm.increment_amount ?? null,
          })),
        })),
      })),
    })),
  }));

  return {
    source: 'shopee-pricing-simulator-api',
    date,
    fetchedAt: new Date().toISOString(),
    sites,
  };
}

export function validateApiDate(date) {
  const parsed = new Date(date);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(parsed.getTime()) ||
      !parsed.toISOString().startsWith(date)) {
    throw new Error('Invalid date, expected YYYY-MM-DD');
  }
}

export async function fetchShopeeSiteConfig({
  date,
  baseUrl = DEFAULT_SHOPEE_API_URL,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (typeof fetchImpl !== 'function') {
    throw new Error('fetch is not available in this runtime');
  }
  let url = baseUrl;
  if (date) {
    validateApiDate(date);
    const [path, query] = baseUrl.split('#')[0].split('?');
    const params = new URLSearchParams(query);
    params.set('date', date);
    url = `${path}?${params}`;
  }
  const resp = await fetchImpl(url, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(20000),
  });
  if (!resp.ok) {
    throw new Error(`Shopee API HTTP ${resp.status} ${resp.statusText}`);
  }
  let json;
  try {
    json = await resp.json();
  } catch {
    throw new Error('Shopee API 返回的内容不是有效的 JSON');
  }
  if (json?.code !== 200000) {
    throw new Error(`Shopee API error code ${json?.code}: ${json?.msg || 'unknown error'}`);
  }
  return normalizeApiSiteConfig(json);
}

export function listSites(apiData) {
  return (apiData?.sites || []).map((s) => ({
    code: s.code,
    cnName: s.cnName,
    currency: s.currency,
    currencySymbol: s.currencySymbol,
  }));
}

export function findSite(apiData, siteCode) {
  const code = String(siteCode || '').toUpperCase();
  return (apiData?.sites || []).find((s) => s.code.toUpperCase() === code) || null;
}

export function findSiteChannels(apiData, siteCode) {
  const site = findSite(apiData, siteCode);
  if (!site) return [];
  const flat = [];
  for (const ct of site.cargoTypes) {
    for (const ch of ct.channels) {
      for (const z of ch.zones) {
        flat.push({
          siteCode: site.code,
          siteCnName: site.cnName,
          currency: site.currency,
          currencySymbol: site.currencySymbol,
          cargoType: ct.cnName,
          cargoTypeCode: ct.name,
          channel: ch.cnName,
          channelEn: ch.name,
          zone: z.cnName,
          feeModes: z.feeModes,
        });
      }
    }
  }
  return flat;
}
