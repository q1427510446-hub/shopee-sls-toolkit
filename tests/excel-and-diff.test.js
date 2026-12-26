import test from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import {
  parseShopeeWorkbook, diffWorkbooks, diffApiSnapshots,
  compareWorkbookWithApi, formatDiffMarkdown,
} from '../src/core/index.js';

const MY = '马来西亚 （MYR）';
const SEA = 'Doorstep Delivery (International Sea Shipping) (海运经济渠道)';
const STANDARD = 'Standard Doorstep Delivery (International) (标准渠道)';
const row = (site, channel, zone, seller, buyer) =>
  [null, site, channel, zone, seller, null, '续重 S', buyer, '续重 B', '首重', null, '续重', seller, buyer, seller + buyer];

function workbook(rows, { merges = [], log = [], hidden = [], date1904 = false } = {}) {
  const book = XLSX.utils.book_new();
  const summary = XLSX.utils.aoa_to_sheet(rows);
  summary['!merges'] = merges.map((m) => XLSX.utils.decode_range(m));
  XLSX.utils.book_append_sheet(book, summary, '物流成本价格详解');
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(log), '运费变更目录');
  book.Workbook = { WBProps: { date1904 } };
  for (const name of hidden) {
    const ws = XLSX.utils.aoa_to_sheet([['site']]);
    ws.G11 = { t: 's', v: '示例' };
    ws.G13 = { t: 's', v: '#N/A' };
    ws.G14 = { t: 'e', v: 42, f: 'NA()' };
    ws.AS13 = { t: 'e', v: 15 };
    ws.A14 = { t: 'e', v: 23 };
    ws.B15 = { t: 'e', v: 29 };
    ws.C46 = { t: 'e', v: 7 };
    ws.C47 = { t: 'e', v: 7 };
    ws['!ref'] = 'A1:AS47';
    XLSX.utils.book_append_sheet(book, ws, name);
    XLSX.utils.book_set_sheet_visibility(book, name, 1);
  }
  return XLSX.write(book, { bookType: 'xlsx', type: 'array' });
}

test('vertical merges are bounded by each column, across zones and across channels', () => {
  const data = workbook([
    [null, '默认价格表'],
    row(MY, 'Self Collection', 'Zone KV', 3, 0),
    [null, null, null, 'Zone Non-KV'],
    [null, null, null, 'Zone B', null, null, null, 8, null, null, null, null, null, 8, 11],
    [null, null, 'Another', '-', null, null, null, 1],
  ], { merges: ['B2:B5', 'C2:C4', 'E2:F5', 'G2:G5', 'H2:H3', 'I2:I4', 'J2:K3',
    'L2:L3', 'M2:M5', 'N2:N3', 'O2:O3'] });
  const { rates } = parseShopeeWorkbook(new Uint8Array(data));
  assert.equal(rates.length, 4);
  assert.deepEqual(rates[1], { ...rates[0], row: 3, zone: 'Zone Non-KV' });
  assert.equal(rates[2].siteCode, 'MY');
  assert.equal(rates[2].currency, 'MYR');
  assert.equal(rates[2].channel, 'Self Collection');
  assert.equal(rates[2].sellerFirstRule, '3');
  assert.equal(rates[2].sellerStepRule, '续重 S');
  assert.equal(rates[2].buyerFirstRule, '8');
  assert.equal(rates[2].buyerStepRule, '续重 B');
  assert.equal(rates[1].sampleBuyerFee, 0);
  assert.equal(rates[1].sampleTotalFee, 3);
  assert.equal(rates[3].sampleSellerFee, 3);
  assert.equal(rates[3].sampleBuyerFee, null);
  assert.equal(rates[3].buyerStepRule, '');
});

test('SG sea subrows stay together, heavy sample uses 2kg and light table is excluded', () => {
  const sea = row('新加坡(SGD)', 'Doorstep Delivery (Sea Shipping)', '-', 4.2, 0);
  sea[4] = '重量加体积';
  sea[12] = '4.2 （假设包裹重量200克）';
  const { rates } = parseShopeeWorkbook(workbook([
    sea, [,,,, '轻包', 3.4, '每千克 0.4'], [,,,, '大包', 14.61, '每千克 0.7'],
    [,,,, '体积', 0.8, '每档 0.8'], row(MY, SEA, 'Zone KV', 3, 0),
    [null, '重货价格表'], row(MY, STANDARD, 'Zone B', 23, 19),
    [null, '轻货价格表-已下线'], row('台湾(TWD)', '轻小件', '-', 1, 1),
  ], { merges: ['B1:B4', 'C1:C4', 'D1:D4', 'H1:I4', 'M1:M4', 'N1:N4', 'O1:O4'] }));
  assert.equal(rates.length, 3);
  assert.equal(rates[0].sampleSellerFee, 4.2);
  assert.match(rates[0].sellerFirstRule, /轻包 3.4.*大包 14.61.*体积 0.8/);
  assert.match(rates[0].sellerStepRule, /每档 0.8/);
  assert.equal(rates[1].siteCode, 'MY');
  assert.equal(rates[1].sampleSellerFee, 3);
  assert.equal(rates[1].sellerFirstRule, '3');
  assert.equal(rates[2].sampleWeightG, 2000);
});

test('changelog normalizes serial and text dates without treating invalid dates as valid', () => {
  const rows = [row(MY, SEA, '-', 3, 0)];
  const log = [[null, 46281, 'AR', '调整'], [null, '2026/9/8', 'MY', '更新'],
    ['2026-2-3', 'TH', '更新'], [null, '2026年3月4日', 'SG', '更新'], [null, '2026-02-30', 'XX', '错误']];
  const result = parseShopeeWorkbook(workbook(rows, { log }));
  assert.equal(result.latestChangelogDate, '2026-09-16');
  assert.deepEqual(result.changelog.map((r) => r.date), ['2026-09-16', '2026-09-08', '2026-02-03', '2026-03-04']);
  assert.equal(parseShopeeWorkbook(workbook(rows, {
    log: [[null, 46281 - 1462, 'AR', '调整']], date1904: true,
  })).latestChangelogDate, '2026-09-16');
});

test('hidden sheet errors include cached Excel error types and text, bounded to 46 rows', () => {
  const hidden = ['马来西亚', '马来西亚-空运重货海运大件'];
  const data = workbook([row(MY, SEA, '-', 3, 0)], { hidden });
  const { healthIssues } = parseShopeeWorkbook(data);
  for (const sheet of hidden) {
    const issues = healthIssues.filter((item) => item.sheet === sheet);
    assert.deepEqual(issues.map((item) => item.errorType).sort(),
      ['#N/A', '#VALUE!', '#REF!', '#NAME?', '#DIV/0!'].sort());
    assert.deepEqual(issues.find((item) => item.column === 'G'), {
      sheet, column: 'G', columnHeader: '示例', errorType: '#N/A', count: 2, firstCell: 'G13',
    });
    assert.equal(issues.find((item) => item.column === 'AS').firstCell, 'AS13');
    assert.equal(issues.find((item) => item.column === 'C').count, 1);
  }
  assert.deepEqual(parseShopeeWorkbook(data, { runHealthCheck: false }).healthIssues, []);
  assert.throws(() => parseShopeeWorkbook(new TextEncoder().encode('not a workbook')), /缺少工作表/);
});

test('workbook diff separates seller, buyer, both, added and removed and renders changed steps', () => {
  const th = row('泰国(THB)', 'Standard', 'Zone A', 20, 23);
  const ar = row('阿根廷(ARS)', 'Expreso estándar', '-', 10957, 0);
  const old = parseShopeeWorkbook(workbook([
    th, ar, row(MY, SEA, 'KV', 3, 1.5), row(MY, 'Both', '-', 1, 2),
    row(MY, 'Removed', '-', 1, 0), row(MY, 'Step|only', '-', 1, 2),
  ], { hidden: ['old'] }));
  const step = row(MY, 'Step|only', '-', 1, 2);
  step[8] = 'changed | step';
  const next = parseShopeeWorkbook(workbook([
    th, row('阿根廷(ARS)', 'Expreso estándar', '-', 12029, 0), row(MY, SEA, 'KV', 3, 0),
    row(MY, 'Both', '-', 3, 4), row('柬埔寨(KHR)', 'New', 'A1', 2, 3), step,
  ], { hidden: ['柬埔寨'], log: [[null, '2026/9/16', 'AR', '更新']] }));
  const diff = diffWorkbooks(old, next);
  assert.deepEqual(diff.summary, {
    sellerHiddenFeeChanges: 2, buyerOnlyChanges: 2, addedRows: 1, removedRows: 1, totalChanges: 6,
  });
  assert.deepEqual(diff.addedSheets, ['柬埔寨']);
  assert.deepEqual(diff.removedSheets, ['old']);
  assert.deepEqual(diff.rateChanges.map((r) => r.changeType),
    ['both', 'seller_hidden_fee', 'buyer_shipping_fee', 'buyer_shipping_fee', 'added', 'removed']);
  assert.equal(diff.rateChanges.find((c) => c.channel === SEA).changeType, 'buyer_shipping_fee');
  assert.equal(diffWorkbooks(old, next, { siteFilter: 'th' }).summary.totalChanges, 0);
  const md = formatDiffMarkdown(diff);
  for (const token of ['2026-09-16', 'Step\\|only', 'changed \\| step', '10957', '12029', 'G13', '柬埔寨']) {
    assert.ok(md.includes(token), token);
  }
  assert.doesNotMatch(md, /undefined|null/);
  assert.match(formatDiffMarkdown(diffWorkbooks(next, next)), /未发现费率变化/);
});

const zone = (cnName, seller, buyer) => ({
  cnName,
  feeModes: [
    { type: 'Seller', name: 'Flat', original_fee: seller },
    { type: 'Buyer', name: 'Flat', original_fee: buyer },
  ],
});
const site = (code, channels) => ({ code, cargoTypes: [{ name: 'Normal', cnName: '普货', channels }] });

test('API snapshots compare effective prices independently of date metadata, order and numeric strings', () => {
  const snapshot = (date, zones) => ({ date, sites: [site('MY', [{ cnName: STANDARD, zones }])] });
  const before = snapshot('2026-06-04', [zone('A', 1, 2), zone('B', 1, 2), zone('C', 1, 2),
    zone('D', 0, 1), zone('E', 1, 0)]);
  const unchanged = zone('E', '1', '0');
  unchanged.feeModes.reverse();
  unchanged.feeModes[0].effective_date = '2026-09-16';
  const after = snapshot('2026-09-16', [zone('A', 1, 0), zone('B', 2, 2), zone('C', 2, 3),
    unchanged, zone('F', 1, 1)]);
  const diff = diffApiSnapshots(before, after, { siteFilter: 'my' });
  assert.equal(diff.totalChanges, 5);
  assert.deepEqual(diff.changes.map((c) => c.changeType),
    ['buyer_shipping_fee', 'seller_hidden_fee', 'both', 'removed', 'added']);
  assert.equal(diff.changes[0].afterBuyer[0].original_fee, 0);
  assert.equal(diffApiSnapshots(before, after, { siteFilter: 'TH' }).totalChanges, 0);
});

test('API comparison never substitutes standard for sea, mainland for HK or B1 for B2', () => {
  const api = { sites: [
    site('MY', [
      { cnName: STANDARD, zones: [zone('Zone KV', 3, 4.9)] },
      { cnName: SEA, zones: [zone('Zone KV', 3, 1.5)] },
    ]),
    site('TH', [{ cnName: 'Express International Delivery (特快渠道 - 内地)', zones: [zone('Zone A', 20, 40)] }]),
    site('VN', [{ cnName: 'Standard', zones: [zone('Zone B1', 2, 17), zone('Zone B2', 2, 30)] }]),
  ] };
  const wb = parseShopeeWorkbook(workbook([
    row(MY, SEA, 'Zone KV', 3, 0), row(MY, 'SPX Express Lockers', 'Zone KV', 3, 0),
    row('泰国(THB)', 'Express International Delivery (特快渠道 - 香港)', 'Zone A', 40, 40),
    row('越南(VND)', 'Standard', 'Zone B2', 2, 30),
    [null, '重货价格表'], row('泰国(THB)', 'International Delivery Bulky', 'Zone A', 0, 128),
  ]));
  const result = compareWorkbookWithApi(wb, api);
  assert.equal(result.matchedCount, 1);
  assert.equal(result.sampleDiscrepancies.length, 1);
  assert.equal(result.sampleDiscrepancies[0].type, 'buyer_shipping_fee');
  assert.equal(result.sampleDiscrepancies[0].excelBuyerFee, 0);
  assert.equal(result.sampleDiscrepancies[0].apiBuyerFee, 1.5);
  assert.deepEqual(result.apiMissingChannels.map((r) => r.channel),
    ['SPX Express Lockers', 'Express International Delivery (特快渠道 - 香港)', 'International Delivery Bulky']);
  assert.equal(compareWorkbookWithApi(wb, api, { siteFilter: 'th' }).apiMissingChannels.length, 2);
});

test('a one-cent change is visible and unknown amounts never count as matches', () => {
  const incomplete = zone('Zone B', 3, 0);
  incomplete.feeModes.pop();
  const api = { sites: [site('MY', [{ cnName: STANDARD, zones: [zone('A', 3.01, 0), incomplete] }])] };
  const wb = parseShopeeWorkbook(workbook([row(MY, STANDARD, 'A', 3, 0), row(MY, STANDARD, 'B', 3, 0)]));
  const result = compareWorkbookWithApi(wb, api);
  assert.equal(result.sampleDiscrepancies[0].type, 'seller_hidden_fee');
  assert.equal(result.unverifiedSamples.length, 1);
  assert.equal(result.matchedCount, 0);
});
