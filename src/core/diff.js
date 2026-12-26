/**
 * Diff engine for comparing:
 *  1. Two Shopee Excel workbooks (old vs new)
 *  2. Two Shopee API snapshots (old date vs new date)
 *  3. A parsed Excel workbook vs live Shopee API snapshot
 */

import { calculateChannelShipping } from './calculator.js';

function normKeyPart(s) {
  return String(s ?? '')
    .replace(/\r?\n/g, ' ')
    .replace(/[（）]/g, (m) => (m === '（' ? '(' : ')'))
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function rateKey(r) {
  return [
    normKeyPart(r.section),
    normKeyPart(r.siteCode),
    normKeyPart(r.channel),
    normKeyPart(r.zone),
  ].join('||');
}

function sameVal(a, b) {
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) < 1e-4;
  if (a == null || b == null) return a == null && b == null;
  return normKeyPart(a) === normKeyPart(b);
}

/**
 * Diff two parsed Shopee workbooks.
 */
export function diffWorkbooks(oldWb, newWb, { siteFilter = '' } = {}) {
  const filter = siteFilter ? siteFilter.toUpperCase() : '';
  const addedSheets = newWb.sheetNames.filter((s) => !oldWb.sheetNames.includes(s));
  const removedSheets = oldWb.sheetNames.filter((s) => !newWb.sheetNames.includes(s));

  const oldLogKeys = new Set(
    (oldWb.changelog || []).map((e) => `${e.date}||${normKeyPart(e.target)}||${normKeyPart(e.change)}`)
  );
  const addedChangelog = (newWb.changelog || []).filter(
    (e) => !oldLogKeys.has(`${e.date}||${normKeyPart(e.target)}||${normKeyPart(e.change)}`)
  );

  const oldMap = new Map();
  for (const r of oldWb.rates || []) {
    if (filter && r.siteCode !== filter) continue;
    oldMap.set(rateKey(r), r);
  }
  const newMap = new Map();
  for (const r of newWb.rates || []) {
    if (filter && r.siteCode !== filter) continue;
    newMap.set(rateKey(r), r);
  }

  const rateChanges = [];
  const allKeys = new Set([...oldMap.keys(), ...newMap.keys()]);

  for (const k of allKeys) {
    const o = oldMap.get(k);
    const n = newMap.get(k);
    if (!o && n) {
      rateChanges.push({
        changeType: 'added',
        section: n.section,
        siteCode: n.siteCode,
        siteName: n.siteName,
        currency: n.currency,
        channel: n.channel,
        zone: n.zone,
        before: null,
        after: n,
      });
      continue;
    }
    if (o && !n) {
      rateChanges.push({
        changeType: 'removed',
        section: o.section,
        siteCode: o.siteCode,
        siteName: o.siteName,
        currency: o.currency,
        channel: o.channel,
        zone: o.zone,
        before: o,
        after: null,
      });
      continue;
    }

    const sellerChanged =
      !sameVal(o.sellerFirstRule, n.sellerFirstRule) ||
      !sameVal(o.sellerStepRule, n.sellerStepRule) ||
      !sameVal(o.sampleSellerFee, n.sampleSellerFee);

    const buyerChanged =
      !sameVal(o.buyerFirstRule, n.buyerFirstRule) ||
      !sameVal(o.buyerStepRule, n.buyerStepRule) ||
      !sameVal(o.sampleBuyerFee, n.sampleBuyerFee);

    if (sellerChanged || buyerChanged) {
      rateChanges.push({
        changeType:
          sellerChanged && buyerChanged
            ? 'both'
            : sellerChanged
              ? 'seller_hidden_fee'
              : 'buyer_shipping_fee',
        section: n.section,
        siteCode: n.siteCode,
        siteName: n.siteName,
        currency: n.currency,
        channel: n.channel,
        zone: n.zone,
        before: o,
        after: n,
      });
    }
  }

  rateChanges.sort((a, b) => {
    const order = { both: 0, seller_hidden_fee: 1, buyer_shipping_fee: 2, added: 3, removed: 4 };
    return (
      (order[a.changeType] ?? 9) - (order[b.changeType] ?? 9) ||
      a.siteCode.localeCompare(b.siteCode) ||
      a.channel.localeCompare(b.channel) ||
      a.zone.localeCompare(b.zone)
    );
  });

  const summary = {
    sellerHiddenFeeChanges: rateChanges.filter(
      (c) => c.changeType === 'seller_hidden_fee' || c.changeType === 'both'
    ).length,
    buyerOnlyChanges: rateChanges.filter((c) => c.changeType === 'buyer_shipping_fee').length,
    addedRows: rateChanges.filter((c) => c.changeType === 'added').length,
    removedRows: rateChanges.filter((c) => c.changeType === 'removed').length,
    totalChanges: rateChanges.length,
  };

  return {
    siteFilter: filter,
    oldFile: oldWb.fileName,
    newFile: newWb.fileName,
    oldLatestDate: oldWb.latestChangelogDate,
    newLatestDate: newWb.latestChangelogDate,
    addedSheets,
    removedSheets,
    addedChangelog,
    summary,
    rateChanges,
    healthIssues: newWb.healthIssues || [],
  };
}

function normalizeFeeModes(feeModes, role) {
  return (feeModes || [])
    .filter((m) => m.type === role)
    .map((m) => ({
      name: m.name,
      start_weight: m.start_weight == null ? null : Number(m.start_weight),
      end_weight: m.end_weight == null ? null : Number(m.end_weight),
      original_fee: m.original_fee == null ? null : Number(m.original_fee),
      increment_unit: m.increment_unit == null ? null : Number(m.increment_unit),
      increment_amount: m.increment_amount == null ? null : Number(m.increment_amount),
    }))
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
}

/**
 * Diff two Shopee Pricing Simulator API snapshots.
 */
export function diffApiSnapshots(oldApi, newApi, { siteFilter = '' } = {}) {
  const filter = siteFilter ? siteFilter.toUpperCase() : '';
  const flatten = (api) => {
    const map = new Map();
    for (const s of api?.sites || []) {
      if (filter && s.code.toUpperCase() !== filter) continue;
      for (const ct of s.cargoTypes || []) {
        for (const ch of ct.channels || []) {
          for (const z of ch.zones || []) {
            const key = [
              s.code,
              normKeyPart(ct.cnName || ct.name),
              normKeyPart(ch.cnName || ch.name),
              normKeyPart(z.cnName || z.name),
            ].join('||');
            map.set(key, {
              siteCode: s.code,
              siteName: s.cnName,
              currency: s.currency,
              cargoType: ct.cnName || ct.name,
              channel: ch.cnName || ch.name,
              zone: z.cnName || z.name,
              feeModes: z.feeModes,
            });
          }
        }
      }
    }
    return map;
  };

  const oldMap = flatten(oldApi);
  const newMap = flatten(newApi);
  const changes = [];

  for (const k of new Set([...oldMap.keys(), ...newMap.keys()])) {
    const o = oldMap.get(k);
    const n = newMap.get(k);
    if (!o && n) {
      changes.push({ changeType: 'added', ...n, before: null, after: n.feeModes });
      continue;
    }
    if (o && !n) {
      changes.push({ changeType: 'removed', ...o, before: o.feeModes, after: null });
      continue;
    }
    const beforeSeller = normalizeFeeModes(o.feeModes, 'Seller');
    const afterSeller = normalizeFeeModes(n.feeModes, 'Seller');
    const beforeBuyer = normalizeFeeModes(o.feeModes, 'Buyer');
    const afterBuyer = normalizeFeeModes(n.feeModes, 'Buyer');
    const seller = JSON.stringify(beforeSeller) !== JSON.stringify(afterSeller);
    const buyer = JSON.stringify(beforeBuyer) !== JSON.stringify(afterBuyer);
    if (seller || buyer) {
      changes.push({
        changeType: seller && buyer ? 'both' : seller ? 'seller_hidden_fee' : 'buyer_shipping_fee',
        siteCode: n.siteCode,
        siteName: n.siteName,
        currency: n.currency,
        cargoType: n.cargoType,
        channel: n.channel,
        zone: n.zone,
        beforeSeller,
        afterSeller,
        beforeBuyer,
        afterBuyer,
      });
    }
  }

  return {
    oldDate: oldApi?.date || '',
    newDate: newApi?.date || '',
    totalChanges: changes.length,
    changes,
  };
}

function channelKey(name) {
  return normKeyPart(name)
    .replace(/[\s*]/g, '')
    .replace('7-11', '711')
    .replace('picklockers', 'picklocker')
    .replace(/\((标准|快速|自提柜|买家自提|买家自取|特货|特貨|spx自提柜)渠道(-重货)?\)/g, '')
    .replace(/\(((?:international)?seashipping)\)\(海运经济渠道\)/, '($1)')
    .replace('(海运经济渠道)', '(seashipping)')
    .replace('doorstepdelivery(internationalseashipping)(海运大件渠道)', 'seashipping(海运大件渠道)');
}

function zoneKey(zone) {
  const z = normKeyPart(zone).replace(/\(部分地区\)|\s/g, '').replace(/^zone/, '');
  if (['', '-', '所有地区', '全部地区', 'all'].includes(z)) return 'all';
  return z === 'nkv' ? 'non-kv' : z;
}

function cargoSection(ct) {
  if (ct.name === 'Heavy' || ['重货', '大件'].includes(ct.cnName)) return '重货价格表';
  if (ct.name === 'Special' || ct.cnName === '特货') return '特货价格表';
  return '默认价格表';
}

/** Compare only like-for-like sample weights, channels and zones. */
export function compareWorkbookWithApi(parsedWb, apiData, { siteFilter = '' } = {}) {
  const filter = siteFilter.toUpperCase();
  const sites = new Set();
  const zones = new Map();
  const key = (site, section, channel, zone) =>
    JSON.stringify([site, section, channelKey(channel), zoneKey(zone)]);

  for (const site of apiData.sites) {
    const code = site.code.toUpperCase();
    sites.add(code);
    for (const ct of site.cargoTypes) {
      for (const ch of ct.channels) {
        // MX uses the cargo label for one HK channel and "所有地区" for its name.
        const name = ch.cnName === '所有地区' ? ct.cnName : ch.cnName || ch.name;
        for (const zone of ch.zones) {
          zones.set(key(code, cargoSection(ct), name, zone.cnName || zone.name), { zone, name });
        }
      }
    }
  }

  const apiMissingChannels = [];
  const sampleDiscrepancies = [];
  const unverifiedSamples = [];
  let matchedCount = 0;

  for (const er of parsedWb.rates) {
    const { siteCode, siteName, section = '默认价格表', channel, zone } = er;
    if (filter && siteCode !== filter) continue;
    const hit = zones.get(key(siteCode, section, channel, zone));
    if (!hit) {
      apiMissingChannels.push({
        siteCode, siteName, section, channel, zone,
        reason: sites.has(siteCode) ? 'channel_or_zone_not_in_api' : 'site_not_in_api',
      });
      continue;
    }

    const sampleWeightG = er.sampleWeightG ?? (section === '重货价格表' ? 2000 : 200);
    const { sellerHiddenFee, buyerShippingFee } = calculateChannelShipping(hit.zone, sampleWeightG);
    const sample = {
      siteCode, section, channel, apiChannel: hit.name, zone, sampleWeightG,
      excelSellerFee: er.sampleSellerFee, apiSellerFee: sellerHiddenFee,
      excelBuyerFee: er.sampleBuyerFee, apiBuyerFee: buyerShippingFee,
    };
    const changed = (excel, api) => excel != null && api != null && !sameVal(excel, api);
    const seller = changed(er.sampleSellerFee, sellerHiddenFee);
    const buyer = changed(er.sampleBuyerFee, buyerShippingFee);
    if (seller || buyer) {
      sampleDiscrepancies.push({
        ...sample,
        type: seller && buyer ? 'both' : seller ? 'seller_hidden_fee' : 'buyer_shipping_fee',
      });
    } else if ([sellerHiddenFee, buyerShippingFee, er.sampleSellerFee, er.sampleBuyerFee].some((v) => v == null)) {
      unverifiedSamples.push(sample);
    } else {
      matchedCount++;
    }
  }

  return {
    excelFile: parsedWb.fileName || '',
    excelLatestDate: parsedWb.latestChangelogDate || '',
    apiDate: apiData.date || '',
    matchedCount,
    sampleDiscrepancies,
    apiMissingChannels,
    unverifiedSamples,
  };
}

export function formatRateRule(rate, role) {
  if (!rate) return '—';
  const rules = [rate[`${role}FirstRule`], rate[`${role}StepRule`]].filter(Boolean).join('，');
  const sample = role === 'seller' ? rate.sampleSellerFee : rate.sampleBuyerFee;
  return `${rules || '—'}（${rate.sampleWeightG ?? 200}g 示例 ${sample ?? '—'}）`;
}

function markdownText(value) {
  return String(value ?? '').replace(/\s+/g, ' ').replace(/&/g, '&amp;')
    .replace(/</g, '&lt;').replace(/([\\|`*_[\]])/g, '\\$1');
}

/**
 * Format workbook diff result as readable Markdown.
 */
export function formatDiffMarkdown(diff) {
  const lines = [];
  lines.push(`# Shopee 运费表对比报告`);
  lines.push('');
  lines.push(`- **旧表**：${markdownText(diff.oldFile)}（最新变更：${diff.oldLatestDate || '未知'}）`);
  lines.push(`- **新表**：${markdownText(diff.newFile)}（最新变更：${diff.newLatestDate || '未知'}）`);
  lines.push(
    `- **汇总**：共 **${diff.summary.totalChanges}** 处变化（🔴 卖家藏价变动 **${diff.summary.sellerHiddenFeeChanges}**，🟡 仅买家运费变动 **${diff.summary.buyerOnlyChanges}**，新增 **${diff.summary.addedRows}**，移除 **${diff.summary.removedRows}**）`
  );

  if (diff.siteFilter) lines.push(`- 费率筛选：${markdownText(diff.siteFilter)}（工作表、日志和体检为全表范围）`);

  if (diff.addedSheets.length || diff.removedSheets.length) {
    lines.push('');
    lines.push('## 工作表变化');
    if (diff.addedSheets.length) lines.push(`- 新增：${diff.addedSheets.map(markdownText).join('、')}`);
    if (diff.removedSheets.length) lines.push(`- 移除：${diff.removedSheets.map(markdownText).join('、')}`);
  }

  if (diff.addedChangelog.length) {
    lines.push('');
    lines.push('## 新增变更日志（运费变更目录）');
    for (const e of diff.addedChangelog) {
      lines.push(`- \`${e.date}\` **${markdownText(e.target)}**：${markdownText(e.change)}`);
    }
  }

  if (diff.rateChanges.length) {
    lines.push('');
    lines.push('## 费率明细变化', '');
    lines.push('| 类型 | 站点 | 表 | 渠道 | 区域 | 卖家藏价(旧→新) | 买家运费(旧→新) |');
    lines.push('|---|---|---|---|---|---|---|');
    const tag = {
      seller_hidden_fee: '🔴 卖家藏价',
      buyer_shipping_fee: '🟡 买家运费',
      both: '🔴 双方变动',
      added: '🟢 新增',
      removed: '⚪ 移除',
    };
    for (const c of diff.rateChanges) {
      const show = (role) => {
        const before = formatRateRule(c.before, role);
        const after = formatRateRule(c.after, role);
        return before === after ? '不变' : `${before} → ${after}`;
      };
      const cells = [tag[c.changeType] || c.changeType, c.siteCode, c.section, c.channel, c.zone,
        show('seller'), show('buyer')];
      lines.push(`| ${cells.map(markdownText).join(' | ')} |`);
    }
  } else {
    lines.push('');
    lines.push('✅ 选定范围内未发现费率变化。');
  }

  if (diff.healthIssues.length) {
    lines.push('');
    lines.push('## ⚠️ 新表缓存错误（各表前 46 行，不含目录和费率汇总）');
    for (const h of diff.healthIssues) {
      lines.push(
        `- 工作表 **${markdownText(h.sheet)}** 列 \`${h.column}\`（${markdownText(h.columnHeader)}）：发现 **${h.count}** 个 \`${h.errorType}\`（首处 \`${h.firstCell}\`）`
      );
    }
  }

  return lines.join('\n');
}
