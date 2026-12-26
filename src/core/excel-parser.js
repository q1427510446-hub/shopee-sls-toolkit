/**
 * Pure ESM parser & health-checker for Shopee official SLS Excel workbooks
 * ("跨境物流成本（藏价）计算工具*.xlsx").
 *
 * Uses SheetJS with bounded sheet selection & sheetRows for fast parsing of 30MB+ workbooks.
 */

import * as XLSX from 'xlsx/xlsx.mjs';

const SUMMARY_SHEET = '物流成本价格详解';
const CHANGELOG_SHEET = '运费变更目录';
const SUMMARY_ROWS = 350;
const HEALTH_ROWS = 46;

const ERROR_TOKENS = new Set(['#N/A', '#VALUE!', '#REF!', '#NAME?', '#DIV/0!', '#NUM!', '#NULL!']);

const SITE_CODE_MAP = [
  ['新加坡', 'SG'],
  ['马来西亚', 'MY'],
  ['泰国', 'TH'],
  ['越南', 'VN'],
  ['菲律宾', 'PH'],
  ['台湾', 'TW'],
  ['印尼', 'ID'],
  ['巴西', 'BR'],
  ['墨西哥', 'MX'],
  ['智利', 'CL'],
  ['哥伦比亚', 'CO'],
  ['阿根廷', 'AR'],
  ['柬埔寨', 'KH'],
  ['波兰', 'PL'],
  ['西班牙', 'ES'],
  ['法国', 'FR'],
];

export function normalizeText(val) {
  if (val == null) return '';
  return String(val)
    .replace(/\r?\n/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractSiteInfo(rawSiteCell) {
  const text = normalizeText(rawSiteCell);
  if (!text || text === '-') return null;
  const currencyMatch = text.match(/[（(]([A-Z]{3})[）)]/);
  const currency = currencyMatch ? currencyMatch[1] : '';
  const namePart = text.replace(/[（(][A-Z]{3}[）)]/g, '').trim();
  const hit = SITE_CODE_MAP.find(([kw]) => namePart.includes(kw));
  return {
    siteName: namePart,
    siteCode: hit ? hit[1] : namePart,
    currency,
  };
}

function formatExcelDate(val, date1904) {
  const text = normalizeText(val).replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3');
  if (/^\d{5}(?:\.\d+)?$/.test(text)) {
    const parsed = XLSX.SSF.parse_date_code(Number(text), { date1904 });
    if (parsed) return [parsed.y, parsed.m, parsed.d].map((v) => String(v).padStart(2, '0')).join('-');
  }
  const match = text.match(/^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})(?:日|$|[T\s])/);
  if (!match) return '';
  const [, y, m, d] = match;
  const iso = `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  const date = new Date(iso);
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(iso) ? iso : '';
}

function parseNumberOrNull(val) {
  const match = normalizeText(val).replace(/,/g, '').match(/^-?\d+(?:\.\d+)?(?=\s|[（(]|$)/);
  return match ? Math.round(Number(match[0]) * 10000) / 10000 : null;
}

// Anchor at A1 even when the first populated cell is B2. Only carry down
// the left edge of each merge, never across adjacent fee columns.
function tableRows(ws, lastColumn) {
  if (!ws?.['!ref']) return [];
  const end = XLSX.utils.decode_range(ws['!ref']).e;
  const rows = XLSX.utils.sheet_to_json(ws, {
    header: 1,
    range: { s: { r: 0, c: 0 }, e: { r: Math.min(end.r, SUMMARY_ROWS - 1), c: lastColumn } },
    defval: '',
  });
  for (const { s, e } of ws['!merges'] || []) {
    if (s.c > lastColumn) continue;
    for (let r = s.r + 1; r <= e.r && r < rows.length; r++) {
      rows[r][s.c] = rows[s.r][s.c];
    }
  }
  return rows;
}

function parseChangelog(ws, date1904) {
  const entries = [];
  tableRows(ws, 3).forEach((row, i) => {
    const dateB = formatExcelDate(row[1], date1904);
    const offset = dateB ? 1 : 0;
    const date = dateB || formatExcelDate(row[0], date1904);
    const target = normalizeText(row[offset + 1]);
    const change = normalizeText(row[offset + 2]);
    if (date && (target || change)) entries.push({ row: i + 1, date, target, change });
  });
  return entries;
}

function parseSummarySheet(ws) {
  const rows = tableRows(ws, 14);
  const records = [];
  let section = '默认价格表';

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const [, siteText, channel, zone, e, f, g, h, buyerStep, j, k, l] = row.map(normalizeText);
    if (siteText.includes('轻货价格表')) break;
    if (['默认价格表', '特货价格表', '重货价格表'].includes(siteText)) {
      section = siteText;
      continue;
    }
    if (!channel || channel === '渠道' || channel === '物流方案' || siteText === '站点' ||
        /^(\*|注|If requesting)/.test(siteText)) continue;
    const site = extractSiteInfo(siteText);
    if (!site) continue;

    // SG sea shipping and TW bulky delivery have multiple rules for one
    // vertically merged channel and zone. Retain each band on the same record.
    const details = {
      sellerFirstRule: [e, f].filter(Boolean).join(' '),
      sellerStepRule: g,
      buyerFirstRule: h,
      buyerStepRule: buyerStep,
      totalFirstRule: [j, k].filter(Boolean).join(' '),
      totalStepRule: l,
    };
    const previous = records.at(-1);
    if (previous && previous.section === section && previous.siteCode === site.siteCode &&
        previous.channel === channel && previous.zone === (zone || '-') &&
        !ws[`C${i + 1}`]?.v && !ws[`D${i + 1}`]?.v) {
      for (const [key, rule] of Object.entries(details)) {
        if (rule && !previous[key].split('；').includes(rule)) {
          previous[key] = [previous[key], rule].filter(Boolean).join('；');
        }
      }
      continue;
    }

    records.push({
      row: i + 1,
      section,
      ...site,
      channel,
      zone: zone || '-',
      ...details,
      sampleWeightG: section === '重货价格表' ? 2000 : 200,
      sampleSellerFee: parseNumberOrNull(row[12]),
      sampleBuyerFee: parseNumberOrNull(row[13]),
      sampleTotalFee: parseNumberOrNull(row[14]),
    });
  }

  return records;
}

function runFormulaHealthCheck(workbook, sheetNames) {
  const issues = [];
  for (const name of sheetNames) {
    const ws = workbook.Sheets[name];
    if (!ws || !ws['!ref']) continue;

    const colCounts = new Map();

    // Detail headers occupy rows 11 and 12.
    const getHeader = (c) => {
      const parts = [];
      for (const hr of [10, 11]) {
        const cell = ws[XLSX.utils.encode_cell({ r: hr, c })];
        if (cell && cell.v != null && normalizeText(cell.v)) {
          parts.push(normalizeText(cell.v));
        }
      }
      return parts.join(' / ') || XLSX.utils.encode_col(c);
    };

    for (const [addr, cell] of Object.entries(ws)) {
      if (addr.startsWith('!')) continue;
      const token = normalizeText(cell.t === 'e' ? cell.w : cell.v);
      if (!ERROR_TOKENS.has(token)) continue;
      const { c, r } = XLSX.utils.decode_cell(addr);
      if (r >= HEALTH_ROWS) continue;
      const key = `${c}:${token}`;
      if (!colCounts.has(key)) {
        colCounts.set(key, {
          sheet: name,
          column: XLSX.utils.encode_col(c),
          columnHeader: getHeader(c),
          errorType: token,
          count: 0,
          firstCell: addr,
        });
      }
      colCounts.get(key).count++;
    }

    for (const issue of colCounts.values()) {
      issues.push(issue);
    }
  }
  return issues;
}

/**
 * Parse a Shopee official shipping cost Excel workbook from ArrayBuffer / Uint8Array / Buffer.
 */
export function parseShopeeWorkbook(data, { fileName = 'workbook.xlsx', runHealthCheck = true } = {}) {
  const t0 = performance.now();
  const input = data instanceof Uint8Array ? data : new Uint8Array(data);
  // SheetJS inflates the entire ZIP even with bookSheets. Reuse one archive
  // for both passes, with separate row limits for tables and site sheets.
  const zip = input[0] === 0x50 && input[1] === 0x4b ? XLSX.CFB.read(input, { type: 'array' }) : null;
  const readSheets = (sheets, sheetRows) => {
    const options = { sheets, sheetRows, cellHTML: false, cellFormula: false };
    return zip ? XLSX.parse_zip(zip, options) : XLSX.read(input, { ...options, type: 'array' });
  };
  const summary = readSheets([SUMMARY_SHEET, CHANGELOG_SHEET], SUMMARY_ROWS);
  const sheetNames = summary.SheetNames;
  if (!summary.Sheets[SUMMARY_SHEET]) throw new Error(`缺少工作表「${SUMMARY_SHEET}」`);
  const changelog = parseChangelog(summary.Sheets[CHANGELOG_SHEET], summary.Workbook?.WBProps?.date1904);
  const rates = parseSummarySheet(summary.Sheets[SUMMARY_SHEET]);
  if (!rates.length) throw new Error(`「${SUMMARY_SHEET}」未找到可识别的费率行`);

  const healthSheets = sheetNames.filter((n) => n !== CHANGELOG_SHEET && n !== SUMMARY_SHEET);
  const healthIssues = runHealthCheck && healthSheets.length
    ? runFormulaHealthCheck(readSheets(healthSheets, HEALTH_ROWS), healthSheets)
    : [];
  const elapsedMs = Math.round(performance.now() - t0);
  const latestChangelogDate = changelog.reduce(
    (max, e) => (e.date > max ? e.date : max),
    ''
  );

  return {
    fileName,
    sheetCount: sheetNames.length,
    sheetNames,
    latestChangelogDate,
    changelog,
    rates,
    healthIssues,
    elapsedMs,
  };
}
