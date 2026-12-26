#!/usr/bin/env node
/**
 * shopee-sls CLI — Parse, diff, health-check, API-check, and calculate Shopee SLS rates.
 */

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  parseShopeeWorkbook,
  diffWorkbooks,
  diffApiSnapshots,
  compareWorkbookWithApi,
  formatDiffMarkdown,
  fetchShopeeSiteConfig,
  findSiteChannels,
  calculateChargeableWeight,
  calculateChannelShipping,
  calculatePricing,
} from '../core/index.js';
import { startServer } from '../server/index.js';

const HELP = `shopee-sls-toolkit (v0.1.0) — Shopee SLS 运费表解析 + 藏价计算/对比工具

用法 (Usage):
  shopee-sls parse <file.xlsx> [--site MY] [--no-health] [--json]
      解析官方《跨境物流成本（藏价）计算工具》.xlsx 并体检公式错误

  shopee-sls diff <old.xlsx> <new.xlsx> [--site MY] [--md] [--json]
      对比新旧两份官方 Excel，区分「卖家藏价变动」与「仅买家运费变动」

  shopee-sls api-check [--date YYYY-MM-DD] [--compare-date YYYY-MM-DD] [--excel <file.xlsx>] [--site MY] [--json]
      拉取 Shopee 官方定价模拟器接口，对比历史日期或本地 Excel 差异与缺失渠道

  shopee-sls calc --site MY --weight 250 [options]
      计算指定站点/渠道的 SLS 藏价、买家运费及反推售价
      选项:
        --dims 20x15x10      包裹长宽高 (cm)，与实重自动取大
        --divisor 6000       体积重除数 (默认 6000)
        --cargo 普货         货物类型过滤 (默认全部)
        --channel 标准       渠道名称关键词过滤
        --zone KV            区域筛选（KV 不含 Non-KV）
        --cost 12.5          采购价 (CNY)
        --domestic 3         国内运费 (CNY)
        --fx 0.58            汇率 (1 CNY = ? 当地货币)
        --commission 0.25    平台佣金率 (小数)
        --transaction 0.05   交易手续费率 (小数)
        --tech 0.05          技术支持费率 (小数)
        --fixed 0.54         每单固定平台费 (当地货币)
        --margin 0.12        目标利润率 (占售价比例)
        --discount 0.5       折扣率 (例如 0.5 表示 5 折，用于反推标价)
        --at-price 35        给定拟售价，正向测算利润
        --date YYYY-MM-DD    指定官方费率生效日期
        --json               输出 JSON 格式

  shopee-sls serve [--port 4173]
      启动本地 Web 界面与 Shopee API 代理服务

免责声明: 本工具不随仓库分发任何官方 .xlsx 文件，所有费率仅供参考，最终结算以 Shopee 卖家中心为准。
`;

function parseDims(raw) {
  if (!raw) return { lengthCm: 0, widthCm: 0, heightCm: 0 };
  const parts = String(raw).toLowerCase().split(/[x×*,]/).map((n) => Number(n.trim()));
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n) || n <= 0)) {
    throw new Error(`Invalid --dims "${raw}", expected LxWxH (e.g. 20x15x10)`);
  }
  return { lengthCm: parts[0], widthCm: parts[1], heightCm: parts[2] };
}

function readWorkbookFile(filePath, { runHealthCheck = true } = {}) {
  const abs = path.resolve(filePath);
  if (!fs.existsSync(abs)) {
    throw new Error(`File not found: ${abs}`);
  }
  const buf = fs.readFileSync(abs);
  return parseShopeeWorkbook(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength), {
    fileName: path.basename(abs),
    runHealthCheck,
  });
}

async function cmdParse(args) {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      site: { type: 'string' },
      json: { type: 'boolean', default: false },
      'no-health': { type: 'boolean', default: false },
    },
  });
  const file = positionals[0];
  if (positionals.length > 1) throw new Error('Expected one input workbook');
  if (!file) throw new Error('Missing <file.xlsx>. Run `shopee-sls --help` for usage.');

  const wb = readWorkbookFile(file, { runHealthCheck: !values['no-health'] });
  const siteFilter = values.site ? values.site.toUpperCase() : '';
  const rates = siteFilter ? wb.rates.filter((r) => r.siteCode === siteFilter) : wb.rates;
  if (!rates.length) throw new Error(`Excel 中没有站点 ${siteFilter} 的费率`);

  if (values.json) {
    console.log(JSON.stringify({ ...wb, rates }, null, 2));
    return;
  }

  console.log(`文件: ${wb.fileName}`);
  console.log(`工作表数: ${wb.sheetCount} | 最新变更日期: ${wb.latestChangelogDate || '未知'} | 解析耗时: ${wb.elapsedMs}ms`);
  console.log(`解析费率行: ${rates.length}${siteFilter ? ` (筛选站点: ${siteFilter})` : ''}`);
  console.log('\n最近 5 条变更日志:');
  for (const e of wb.changelog.slice().sort((a, b) => b.date.localeCompare(a.date)).slice(0, 5)) {
    console.log(`  [${e.date}] ${e.target}: ${e.change}`);
  }
  if (rates.length) {
    console.log('\n费率概览:');
    for (const r of rates.slice(0, 40)) {
      console.log(
        `  ${r.siteCode} | ${r.section} | ${r.channel} | ${r.zone} | 藏价:${r.sellerFirstRule || '-'} (例:${r.sampleSellerFee ?? '-'}) | 买家:${r.buyerFirstRule || '-'} (例:${r.sampleBuyerFee ?? '-'})`
      );
    }
    if (rates.length > 40) console.log(`  ... 其余 ${rates.length - 40} 行请加 --site 或 --json 查看`);
  }
  if (wb.healthIssues.length) {
    console.log(`\n⚠️ 各表前 46 行（不含目录和费率汇总）缓存错误 (${wb.healthIssues.length} 项):`);
    for (const h of wb.healthIssues) {
      console.log(`  - ${h.sheet} 列 ${h.column} (${h.columnHeader}): ${h.count} 个 ${h.errorType} (首处 ${h.firstCell})`);
    }
  } else if (!values['no-health']) {
    console.log('\n✅ 各表前 46 行（不含目录和费率汇总）未检测到缓存错误。');
  }
}

async function cmdDiff(args) {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      site: { type: 'string' },
      md: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
    },
  });
  const [oldFile, newFile] = positionals;
  if (positionals.length > 2 || (values.md && values.json)) throw new Error('Expected two files and one output format');
  if (!oldFile || !newFile) {
    throw new Error('Missing <old.xlsx> <new.xlsx>. Run `shopee-sls --help` for usage.');
  }

  const oldWb = readWorkbookFile(oldFile, { runHealthCheck: false });
  const newWb = readWorkbookFile(newFile, { runHealthCheck: true });
  if (values.site && ![...oldWb.rates, ...newWb.rates].some((r) => r.siteCode === values.site.toUpperCase())) {
    throw new Error(`Excel 中没有站点 ${values.site} 的费率`);
  }
  const diff = diffWorkbooks(oldWb, newWb, { siteFilter: values.site || '' });

  if (values.json) {
    console.log(JSON.stringify(diff, null, 2));
    return;
  }
  console.log(formatDiffMarkdown(diff));
}

async function cmdApiCheck(args) {
  const { values } = parseArgs({
    args,
    options: {
      date: { type: 'string' },
      'compare-date': { type: 'string' },
      excel: { type: 'string' },
      site: { type: 'string' },
      json: { type: 'boolean', default: false },
    },
  });

  const apiNow = await fetchShopeeSiteConfig({ date: values.date });
  const output = { apiDate: apiNow.date, siteCount: apiNow.sites.length };

  if (values['compare-date']) {
    const apiOld = await fetchShopeeSiteConfig({ date: values['compare-date'] });
    output.apiDiff = diffApiSnapshots(apiOld, apiNow, { siteFilter: values.site || '' });
  }

  if (values.excel) {
    const wb = readWorkbookFile(values.excel, { runHealthCheck: false });
    if (values.site && !wb.rates.some((r) => r.siteCode === values.site.toUpperCase())) {
      throw new Error(`Excel 中没有站点 ${values.site} 的费率`);
    }
    output.excelVsApi = compareWorkbookWithApi(wb, apiNow, { siteFilter: values.site || '' });
  }

  if (values.site && !values.excel && !findSiteChannels(apiNow, values.site).length && !output.apiDiff?.totalChanges) {
    throw new Error(`Shopee API 中没有站点 ${values.site} 的费率`);
  }
  if (values.json) {
    console.log(JSON.stringify(output, null, 2));
    return;
  }

  console.log(`Shopee 官方定价模拟器 API 日期: ${apiNow.date} (共 ${apiNow.sites.length} 个站点)`);
  if (output.apiDiff) {
    const d = output.apiDiff;
    console.log(`\n=== API 日期对比: ${d.oldDate} → ${d.newDate} (变化 ${d.totalChanges} 项) ===`);
    for (const c of d.changes) {
      const missing = ['beforeSeller', 'beforeBuyer', 'afterSeller', 'afterBuyer']
        .filter((key) => c[key]?.length === 0);
      const note = missing.length ? `（缺少 ${missing.join('、')} 费率，无法确认实际金额变化）` : '';
      console.log(`  [${c.changeType}] ${c.siteCode} | ${c.cargoType} | ${c.channel} | ${c.zone}${note}`);
    }
  }
  if (output.excelVsApi) {
    const x = output.excelVsApi;
    console.log(`\n=== 本地 Excel (${x.excelFile}, ${x.excelLatestDate}) vs API (${x.apiDate}) ===`);
    console.log(`一致项: ${x.matchedCount} | 金额差异: ${x.sampleDiscrepancies.length} | API 缺失渠道/区域: ${x.apiMissingChannels.length} | 缺少样例或费率: ${x.unverifiedSamples.length}`);
    if (x.sampleDiscrepancies.length) {
      console.log('\n⚠️ 金额差异（可能 API 滞后于公告）:');
      for (const d of x.sampleDiscrepancies) {
        console.log(
          `  - ${d.siteCode} | ${d.channel} | ${d.zone} (${d.sampleWeightG}g): 藏价 Excel=${d.excelSellerFee ?? '未知'} vs API=${d.apiSellerFee ?? '未知'} | 买家 Excel=${d.excelBuyerFee ?? '未知'} vs API=${d.apiBuyerFee ?? '未知'}`
        );
      }
    }
    if (x.unverifiedSamples.length) {
      console.log('\n缺少样例或费率，无法完整核验:');
      for (const m of x.unverifiedSamples) {
        console.log(`  - ${m.siteCode} | ${m.section} | ${m.channel} | ${m.zone}`);
      }
    }
    if (x.apiMissingChannels.length) {
      console.log('\nℹ️ API 中未包含的渠道/站点（无法仅靠 API 校验）:');
      for (const m of x.apiMissingChannels) {
        console.log(`  - ${m.siteCode} | ${m.section} | ${m.channel}${m.zone ? ` | ${m.zone}` : ''} (${m.reason})`);
      }
    }
  }
}

async function cmdCalc(args) {
  const { values } = parseArgs({
    args,
    options: {
      site: { type: 'string', default: 'MY' },
      weight: { type: 'string' },
      dims: { type: 'string' },
      divisor: { type: 'string', default: '6000' },
      cargo: { type: 'string' },
      channel: { type: 'string' },
      zone: { type: 'string' },
      cost: { type: 'string' },
      domestic: { type: 'string' },
      fx: { type: 'string' },
      commission: { type: 'string' },
      transaction: { type: 'string' },
      tech: { type: 'string' },
      fixed: { type: 'string' },
      margin: { type: 'string' },
      discount: { type: 'string' },
      'at-price': { type: 'string' },
      date: { type: 'string' },
      json: { type: 'boolean', default: false },
    },
  });

  if (!values.weight) throw new Error('Missing --weight <grams>.');
  const dims = parseDims(values.dims);
  const weightInput = {
    actualWeightG: Number(values.weight),
    ...dims,
    divisor: Number(values.divisor),
  };

  calculateChargeableWeight(weightInput);
  const pricingRequested = ['cost', 'fx', 'domestic', 'commission', 'transaction', 'tech', 'fixed',
    'margin', 'discount', 'at-price'].some((key) => values[key] != null);
  if (pricingRequested && (values.cost == null || values.fx == null)) {
    throw new Error('Pricing requires both --cost and --fx');
  }
  const api = await fetchShopeeSiteConfig({ date: values.date });
  let channels = findSiteChannels(api, values.site);
  if (!channels.length) throw new Error(`Site "${values.site}" not found in Shopee API.`);

  if (values.cargo) {
    const q = values.cargo.toLowerCase();
    channels = channels.filter((c) => c.cargoType.toLowerCase().includes(q) || c.cargoTypeCode.toLowerCase().includes(q));
  }
  if (values.channel) {
    const q = values.channel.toLowerCase();
    channels = channels.filter((c) => c.channel.toLowerCase().includes(q) || c.channelEn.toLowerCase().includes(q));
  }
  if (values.zone) {
    const q = values.zone.toLowerCase();
    const zone = (name) => name.toLowerCase().replace(/^zone\s*/, '').replace(/[（(].*$/, '').trim();
    channels = channels.filter((c) => zone(c.zone) === zone(q));
  }

  if (!channels.length) throw new Error('No channels match --cargo, --channel and --zone');
  const results = channels.map((ch) => {
    const shipping = calculateChannelShipping(ch, weightInput, ch.currency);
    let pricing = null;
    if (values.cost != null && shipping.sellerHiddenFee != null) {
      pricing = calculatePricing({
        sourceCostCny: values.cost,
        domesticFreightCny: values.domestic,
        fxRate: values.fx,
        sellerHiddenFee: shipping.sellerHiddenFee,
        commissionRate: values.commission,
        transactionFeeRate: values.transaction,
        techSupportFeeRate: values.tech,
        fixedOrderFeeLocal: values.fixed,
        targetMarginRate: values.margin,
        discountRate: values.discount,
        atSalePrice: values['at-price'] != null ? Number(values['at-price']) : null,
      });
    }
    return {
      siteCode: ch.siteCode,
      cargoType: ch.cargoType,
      channel: ch.channel,
      zone: ch.zone,
      shipping,
      pricing,
    };
  });

  if (values.json) {
    console.log(JSON.stringify({ apiDate: api.date, results }, null, 2));
    return;
  }

  console.log(`Shopee SLS 测算 | 站点: ${values.site.toUpperCase()} | API 日期: ${api.date}`);
  if (results.length) {
    const w = results[0].shipping;
    console.log(
      `计费重: ${w.chargeableWeightG}g (实重 ${w.actualWeightG}g / 体积重 ${w.volumetricWeightG}g${w.usedVolumetric ? '，已按体积重计费' : ''})`
    );
  }
  console.log('');
  const money = (v) => v == null ? '未知' : v.toFixed(2);
  for (const r of results) {
    const s = r.shipping;
    let line = `  [${r.cargoType}] ${r.channel} | ${r.zone} → 藏价: ${s.currency} ${money(s.sellerHiddenFee)} | 买家运费: ${s.currency} ${money(s.buyerShippingFee)} | 合计: ${s.currency} ${money(s.totalSellerShippingFee)}`;
    if (r.pricing) {
      const p = r.pricing;
      line += `\n      保本价: ${s.currency} ${money(p.breakEvenSalePrice)} | 目标折后价: ${s.currency} ${money(p.targetSalePrice)} | 标价(÷${p.discountRate}): ${s.currency} ${money(p.targetListPrice)} | 目标利润: ${s.currency} ${money(p.targetProfitLocal)} (¥${money(p.targetProfitCny)})`;
      if (p.atSalePrice != null) {
        line += `\n      拟售价 ${s.currency} ${money(p.atSalePrice)} → 利润: ${s.currency} ${money(p.atSaleProfitLocal)} (¥${money(p.atSaleProfitCny)}, ${(p.atSaleMarginRate * 100).toFixed(1)}%)`;
      }
    }
    console.log(line);
  }
}

async function cmdServe(args) {
  const { values } = parseArgs({
    args,
    options: {
      port: { type: 'string', default: '4173' },
    },
  });
  await startServer({ port: Number(values.port) });
}

async function main() {
  const argv = process.argv.slice(2);
  if (!argv.length || argv[0] === '--help' || argv[0] === '-h' || argv[0] === 'help') {
    console.log(HELP);
    return;
  }
  const [cmd, ...rest] = argv;
  if (cmd === 'parse') await cmdParse(rest);
  else if (cmd === 'diff') await cmdDiff(rest);
  else if (cmd === 'api-check') await cmdApiCheck(rest);
  else if (cmd === 'calc') await cmdCalc(rest);
  else if (cmd === 'serve') await cmdServe(rest);
  else {
    console.error(`Unknown command: ${cmd}\nRun \`shopee-sls --help\` for usage.`);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(`Error: ${err.message}`);
  process.exitCode = 1;
});
