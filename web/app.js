import {
  fetchShopeeSiteConfig,
  findSite,
  findSiteChannels,
  calculateChargeableWeight,
  calculateChannelShipping,
  calculatePricing,
  parseCsvRows,
  batchCalculatePricing,
  toCsv,
  formatRateRule,
  diffWorkbooks,
  formatDiffMarkdown,
} from '../src/core/index.js';

const FX_DEFAULTS = {
  MY: { fx: 0.58, comm: 25, tx: 5, tech: 5, fixed: 0.54 },
  TH: { fx: 4.8, comm: 22.47, tx: 3, tech: 3, fixed: 0 },
  SG: { fx: 0.19, comm: 15, tx: 3, tech: 3, fixed: 0 },
  PH: { fx: 8.0, comm: 15, tx: 2.24, tech: 0, fixed: 0 },
  VN: { fx: 3500, comm: 15, tx: 4, tech: 0, fixed: 0 },
  TW: { fx: 4.5, comm: 12, tx: 2, tech: 0, fixed: 0 },
};

const state = {
  apiData: null,
  parsedWb: null,
  diffOldWb: null,
  diffNewWb: null,
  lastDiff: null,
  lastBatchCsv: '',
};

const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Tabs
document.querySelectorAll('.tab').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((t) => t.classList.remove('active'));
    document.querySelectorAll('.panel').forEach((p) => p.classList.remove('active'));
    btn.classList.add('active');
    $(`tab-${btn.dataset.tab}`).classList.add('active');
  });
});

function resetBatch() {
  state.lastBatchCsv = '';
  $('batch-result-card').classList.add('hidden');
  $('btn-batch-download').classList.add('hidden');
  $('batch-message').textContent = '';
}

function clearResults(message) {
  $('calc-results').classList.add('hidden');
  $('calc-empty').classList.remove('hidden');
  $('calc-empty').textContent = message;
  $('channel-compare-table').querySelector('tbody').replaceChildren();
}

function applySiteDefaults() {
  const def = FX_DEFAULTS[$('calc-site').value];
  for (const key of ['fx', 'comm', 'tx', 'tech', 'fixed']) {
    $(`calc-${key}`).value = def?.[key] ?? '';
  }
  $('calc-at-price').value = '';
}

async function syncApi() {
  const badge = $('api-badge');
  const btn = $('btn-sync-api');
  const siteSel = $('calc-site');
  const prev = siteSel.value;
  const selection = ['cargo', 'channel', 'zone'].map((id) => $(`calc-${id}`).selectedOptions[0]?.text);
  state.apiData = null;
  $('batch-selection').textContent = '尚未选定费率';
  resetBatch();
  clearResults('正在获取费率…');
  for (const id of ['btn-sync-api', 'calc-site', 'calc-date', 'calc-cargo', 'calc-channel', 'calc-zone', 'btn-batch-run']) {
    $(id).disabled = true;
  }
  badge.className = 'badge badge-info';
  badge.textContent = '同步中…';
  try {
    const date = $('calc-date').value || undefined;
    const data = await fetchShopeeSiteConfig({ date, baseUrl: '/api/shopee-sls' });
    state.apiData = data;
    badge.className = 'badge badge-ok';
    badge.textContent = `已同步 ${data.date}（${data.sites.length} 站）`;
    siteSel.replaceChildren(...data.sites.map((s) => new Option(`${s.cnName} (${s.code} · ${s.currency})`, s.code)));
    siteSel.value = data.sites.some((s) => s.code === prev) ? prev : data.sites[0].code;
    if (prev !== siteSel.value) applySiteDefaults();
    populateCargoSelectors(selection);
    recomputeCalc();
  } catch (err) {
    state.apiData = null;
    badge.className = 'badge badge-danger';
    badge.textContent = `同步失败：${err.message}`;
    clearResults('费率不可用，请重新同步。Excel 解析与对比仍可使用。');
  } finally {
    btn.disabled = false;
    $('calc-date').disabled = false;
    for (const id of ['calc-site', 'calc-cargo', 'calc-channel', 'calc-zone', 'btn-batch-run']) {
      $(id).disabled = !state.apiData;
    }
  }
}

$('btn-sync-api').addEventListener('click', syncApi);
$('calc-date').addEventListener('change', syncApi);

function fillOptions(id, items, previous, preferred) {
  const select = $(id);
  select.replaceChildren(...items.map((item, i) => new Option(item.cnName, String(i))));
  const index = items.findIndex((item) => item.cnName === previous);
  if (index >= 0) select.selectedIndex = index;
  else if (preferred >= 0) select.selectedIndex = preferred;
}

function populateCargoSelectors(selection = []) {
  const items = findSite(state.apiData, $('calc-site').value)?.cargoTypes || [];
  fillOptions('calc-cargo', items, selection[0], items.findIndex((c) => c.name === 'Normal' || c.cnName === '普货'));
  populateChannelSelectors(selection);
}

function populateChannelSelectors(selection = []) {
  const items = getSelectedZone().ct?.channels || [];
  fillOptions('calc-channel', items, selection[1], items.findIndex((ch) => /standard|标准/i.test(ch.cnName)));
  populateZoneSelectors(selection);
}

function populateZoneSelectors(selection = []) {
  fillOptions('calc-zone', getSelectedZone().ch?.zones || [], selection[2]);
}

function getSelectedZone() {
  const site = findSite(state.apiData, $('calc-site').value);
  const ct = site?.cargoTypes[$('calc-cargo').selectedIndex];
  const ch = ct?.channels[$('calc-channel').selectedIndex];
  const zone = ch?.zones[$('calc-zone').selectedIndex];
  return { site, ct, ch, zone };
}

function field(id) {
  const input = $(`calc-${id}`);
  return input.value === '' ? NaN : input.valueAsNumber;
}

function getWeightInput() {
  return {
    actualWeightG: field('weight'),
    lengthCm: Number($('calc-length').value),
    widthCm: Number($('calc-width').value),
    heightCm: Number($('calc-height').value),
  };
}

function getPricingConfig() {
  return {
    sourceCostCny: field('cost'),
    domesticFreightCny: field('domestic'),
    fxRate: field('fx'),
    commissionRate: field('comm') / 100,
    transactionFeeRate: field('tx') / 100,
    techSupportFeeRate: field('tech') / 100,
    fixedOrderFeeLocal: field('fixed'),
    targetMarginRate: field('margin') / 100,
    discountRate: field('discount'),
    atSalePrice: $('calc-at-price').value !== '' ? field('at-price') : null,
  };
}

function recomputeCalc() {
  resetBatch();
  const { site, ct, ch, zone } = getSelectedZone();
  $('batch-selection').textContent = zone
    ? [site.code, ct.cnName, ch.cnName, zone.cnName, state.apiData.date].join(' · ')
    : '尚未选定费率';
  try {
    renderCalc(site, ct, ch, zone);
  } catch (err) {
    $('weight-note').textContent = err.message;
    clearResults('请检查重量、尺寸与渠道费率。');
  }
}

function renderCalc(site, ct, ch, zone) {
  const weightInput = getWeightInput();
  const w = calculateChargeableWeight(weightInput);
  $('weight-note').textContent = w.volumetricWeightG > 0
    ? `计费重：${w.chargeableWeightG}g（实重 ${w.actualWeightG}g / 体积重 ${w.volumetricWeightG}g${w.usedVolumetric ? '，已按体积重计费' : ''}）`
    : `计费重：${w.chargeableWeightG}g（未填尺寸，按实重计算）`;

  if (!site || !zone) return clearResults('请选择有效的站点、渠道和区域。');
  const money = (v) => v == null ? '未知' : `${site.currency} ${v.toFixed(2)}`;
  $('calc-empty').classList.add('hidden');
  $('calc-results').classList.remove('hidden');
  $('at-price-box').classList.add('hidden');

  const cfg = getPricingConfig();
  const shipping = calculateChannelShipping(zone, weightInput, site.currency);
  let pricing = null;
  let pricingError = '';
  try {
    if (shipping.sellerHiddenFee == null) throw new Error('API 缺少卖家费率，无法估价');
    if (!Number.isFinite(cfg.fxRate)) throw new Error('请填写本站汇率和平台费用');
    pricing = calculatePricing({ ...cfg, sellerHiddenFee: shipping.sellerHiddenFee });
  } catch (err) {
    pricingError = err.message;
  }

  $('kpi-seller').textContent = money(shipping.sellerHiddenFee);
  $('kpi-buyer').textContent = money(shipping.buyerShippingFee);

  if (pricing) {
    $('kpi-breakeven').textContent = `${site.currency} ${pricing.breakEvenSalePrice}`;
    $('kpi-target').textContent = `${site.currency} ${pricing.targetSalePrice}`;
    $('kpi-list').textContent = `${site.currency} ${pricing.targetListPrice}`;
    $('kpi-profit').textContent = `${site.currency} ${pricing.targetProfitLocal} (¥${pricing.targetProfitCny})`;

    if (pricing.atSalePrice != null) {
      const box = $('at-price-box');
      box.classList.remove('hidden');
      box.textContent = `拟售价 ${site.currency} ${pricing.atSalePrice} → 扣平台费 ${site.currency} ${pricing.atSalePlatformFeeLocal}，利润 ${site.currency} ${pricing.atSaleProfitLocal}（¥${pricing.atSaleProfitCny}，利润率 ${(pricing.atSaleMarginRate * 100).toFixed(1)}%）`;
    } else {
      $('at-price-box').classList.add('hidden');
    }

    $('calc-breakdown').textContent =
      `成本构成：采购 ${site.currency} ${pricing.sourceCostLocal} + 国内 ${site.currency} ${pricing.domesticFreightLocal} + 藏价 ${site.currency} ${shipping.sellerHiddenFee} + 固定费 ${site.currency} ${pricing.fixedOrderFeeLocal} = ${site.currency} ${pricing.totalLocalCost} | 合计平台扣点：${(pricing.totalPlatformFeeRate * 100).toFixed(2)}%`;
  } else {
    $('kpi-breakeven').textContent = '-';
    $('kpi-target').textContent = '-';
    $('kpi-list').textContent = '-';
    $('kpi-profit').textContent = '-';
    $('calc-breakdown').textContent = `定价参数错误：${pricingError}`;
  }

  // Compare all channels in selected site
  const allChannels = findSiteChannels(state.apiData, site.code);
  const tbody = $('channel-compare-table').querySelector('tbody');
  tbody.innerHTML = allChannels
    .map((item) => {
      const s = calculateChannelShipping(item, weightInput, site.currency);
      let be = '-';
      let tg = '-';
      try {
        const p = calculatePricing({ ...cfg, sellerHiddenFee: s.sellerHiddenFee });
        be = `${site.currency} ${p.breakEvenSalePrice}`;
        tg = `${site.currency} ${p.targetSalePrice}`;
      } catch {
        /* ignore */
      }
      const isSelected = item.cargoType === ct.cnName && item.channel === ch?.cnName && item.zone === zone.cnName;
      return `<tr class="${isSelected ? 'active-row' : ''}">
        <td>${escapeHtml(item.cargoType)}</td>
        <td>${escapeHtml(item.channel)}</td>
        <td>${escapeHtml(item.zone)}</td>
        <td><strong>${escapeHtml(money(s.sellerHiddenFee))}</strong></td>
        <td>${escapeHtml(money(s.buyerShippingFee))}</td>
        <td>${escapeHtml(money(s.totalSellerShippingFee))}</td>
        <td>${escapeHtml(be)}</td>
        <td>${escapeHtml(tg)}</td>
      </tr>`;
    })
    .join('');
}

$('calc-site').addEventListener('change', () => {
  applySiteDefaults();
  populateCargoSelectors();
  recomputeCalc();
});
$('calc-cargo').addEventListener('change', () => {
  populateChannelSelectors();
  recomputeCalc();
});
$('calc-channel').addEventListener('change', () => {
  populateZoneSelectors();
  recomputeCalc();
});
$('calc-zone').addEventListener('change', recomputeCalc);

[
  'calc-weight', 'calc-length', 'calc-width', 'calc-height',
  'calc-cost', 'calc-domestic', 'calc-fx', 'calc-comm',
  'calc-tx', 'calc-tech', 'calc-fixed', 'calc-margin',
  'calc-discount', 'calc-at-price',
].forEach((id) => $(id).addEventListener('input', recomputeCalc));

// Helper for drag-and-drop file pickers
function bindDropzone(dropId, inputId, onFile) {
  const dz = $(dropId);
  const inp = $(inputId);
  const processFile = async (file) => {
    if (!file || inp.disabled) return;
    inp.disabled = true;
    try {
      await onFile(file);
    } finally {
      inp.value = '';
      inp.disabled = false;
    }
  };
  dz.addEventListener('click', (e) => {
    if (e.target !== inp) inp.click();
  });
  dz.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      inp.click();
    }
  });
  dz.addEventListener('dragover', (e) => {
    e.preventDefault();
    dz.classList.add('dragover');
  });
  dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
  dz.addEventListener('drop', (e) => {
    e.preventDefault();
    dz.classList.remove('dragover');
    const file = e.dataTransfer?.files?.[0];
    processFile(file);
  });
  inp.addEventListener('change', () => {
    const file = inp.files?.[0];
    processFile(file);
  });
}

function readWorkbook(file, runHealthCheck) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./workbook-worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }) => {
      worker.terminate();
      if (data.error) reject(new Error(data.error));
      else resolve(data.workbook);
    };
    worker.onerror = (event) => {
      worker.terminate();
      reject(new Error(event.message || '解析进程启动失败'));
    };
    worker.postMessage({ file, runHealthCheck });
  });
}

// Tab 2: Excel parser
bindDropzone('parse-drop', 'parse-file', async (file) => {
  state.parsedWb = null;
  for (const id of ['parse-health-card', 'parse-rates-card', 'parse-log-card']) $(id).classList.add('hidden');
  const sum = $('parse-summary');
  sum.classList.remove('hidden');
  sum.innerHTML = `<span class="badge badge-info">正在本地解析 ${escapeHtml(file.name)}...</span>`;
  try {
    const wb = await readWorkbook(file, true);
    state.parsedWb = wb;

    sum.innerHTML = `<div class="summary-bar">
      <span class="badge badge-ok">解析完成（${wb.elapsedMs}ms）</span>
      <span class="badge badge-muted">${wb.sheetCount} 个工作表</span>
      <span class="badge badge-muted">最新变更：${escapeHtml(wb.latestChangelogDate || '未知')}</span>
      <span class="badge badge-muted">${wb.rates.length} 条费率记录</span>
      ${wb.healthIssues.length
        ? `<span class="badge badge-danger">发现 ${wb.healthIssues.length} 组缓存错误</span>`
        : '<span class="badge badge-ok">抽查未发现缓存错误</span>'}
    </div>`;

    if (wb.healthIssues.length) {
      $('parse-health-card').classList.remove('hidden');
      $('parse-health-list').innerHTML = wb.healthIssues
        .map(
          (h) =>
            `<li>工作表 <strong>${escapeHtml(h.sheet)}</strong> 列 <code>${h.column}</code>（${escapeHtml(h.columnHeader)}）：发现 <strong>${h.count}</strong> 个 <code>${escapeHtml(h.errorType)}</code>（首处 <code>${h.firstCell}</code>）</li>`
        )
        .join('');
    } else {
      $('parse-health-card').classList.add('hidden');
    }

    const sites = [...new Set(wb.rates.map((r) => r.siteCode))];
    const sel = $('parse-site-filter');
    sel.innerHTML =
      '<option value="">全部站点</option>' +
      sites.map((s) => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join('');

    $('parse-rates-card').classList.remove('hidden');
    renderParsedRates();

    $('parse-log-card').classList.remove('hidden');
    $('parse-log-table').querySelector('tbody').innerHTML = wb.changelog
      .slice(-20)
      .reverse()
      .map(
        (e) =>
          `<tr><td><code>${escapeHtml(e.date)}</code></td><td>${escapeHtml(e.target)}</td><td>${escapeHtml(e.change)}</td></tr>`
      )
      .join('');
  } catch (err) {
    sum.innerHTML = `<span class="badge badge-danger">解析失败：${escapeHtml(err.message)}</span>`;
  }
});

function renderParsedRates() {
  const wb = state.parsedWb;
  if (!wb) return;
  const f = $('parse-site-filter').value;
  const rows = f ? wb.rates.filter((r) => r.siteCode === f) : wb.rates;
  $('parse-rates-table').querySelector('tbody').innerHTML = rows
    .map(
      (r) => `<tr>
        <td>${escapeHtml(r.section)}</td>
        <td><strong>${escapeHtml(r.siteCode)}</strong> ${escapeHtml(r.currency)}</td>
        <td>${escapeHtml(r.channel)}</td>
        <td>${escapeHtml(r.zone)}</td>
        <td>${escapeHtml(r.sellerFirstRule || '-')} ${escapeHtml(r.sellerStepRule || '')}</td>
        <td>${r.sampleSellerFee ?? '-'}</td>
        <td>${escapeHtml(r.buyerFirstRule || '-')} ${escapeHtml(r.buyerStepRule || '')}</td>
        <td>${r.sampleBuyerFee ?? '-'}</td>
      </tr>`
    )
    .join('');
}

$('parse-site-filter').addEventListener('change', renderParsedRates);

// Tab 3: Diff
async function loadDiffFile(which, file) {
  const label = $(`diff-${which}-name`);
  if (which === 'old') state.diffOldWb = null;
  else state.diffNewWb = null;
  state.lastDiff = null;
  $('btn-run-diff').disabled = true;
  for (const id of ['diff-summary', 'diff-result-card', 'btn-copy-md']) $(id).classList.add('hidden');
  label.textContent = `解析中: ${file.name}...`;
  try {
    const wb = await readWorkbook(file, which === 'new');
    if (which === 'old') state.diffOldWb = wb;
    else state.diffNewWb = wb;
    label.textContent = `${file.name}（最新变更: ${wb.latestChangelogDate || '未知'}，${wb.elapsedMs}ms）`;
    $('btn-run-diff').disabled = !(state.diffOldWb && state.diffNewWb);
  } catch (err) {
    label.textContent = `解析失败: ${err.message}`;
  }
}

bindDropzone('diff-old-drop', 'diff-old-file', (f) => loadDiffFile('old', f));
bindDropzone('diff-new-drop', 'diff-new-file', (f) => loadDiffFile('new', f));

function renderDiff() {
  const diff = state.lastDiff;
  if (!diff) return;
  const onlySeller = $('diff-only-seller').checked;
  const siteF = $('diff-site-filter').value;

  const list = diff.rateChanges.filter((c) => {
    if (siteF && c.siteCode !== siteF) return false;
    if (onlySeller && c.changeType !== 'seller_hidden_fee' && c.changeType !== 'both') return false;
    return true;
  });

  const tagMap = {
    seller_hidden_fee: ['badge-danger', '🔴 卖家藏价变动'],
    both: ['badge-danger', '🔴 双方变动'],
    buyer_shipping_fee: ['badge-warn', '🟡 仅买家运费'],
    added: ['badge-ok', '🟢 新增'],
    removed: ['badge-muted', '⚪ 移除'],
  };

  $('diff-table').querySelector('tbody').innerHTML = list.length
    ? list
        .map((c) => {
          const [cls, txt] = tagMap[c.changeType] || ['badge-muted', c.changeType];
          const sOld = formatRateRule(c.before, 'seller');
          const sNew = formatRateRule(c.after, 'seller');
          const bOld = formatRateRule(c.before, 'buyer');
          const bNew = formatRateRule(c.after, 'buyer');
          return `<tr>
            <td><span class="badge ${cls}">${txt}</span></td>
            <td><strong>${escapeHtml(c.siteCode)}</strong> ${escapeHtml(c.section)}</td>
            <td>${escapeHtml(c.channel)}</td>
            <td>${escapeHtml(c.zone)}</td>
            <td>${escapeHtml(sOld)} → <strong>${escapeHtml(sNew)}</strong></td>
            <td>${escapeHtml(bOld)} → <strong>${escapeHtml(bNew)}</strong></td>
          </tr>`;
        })
        .join('')
    : '<tr><td colspan="6" style="text-align:center;color:#047857;">✅ 当前筛选范围内无费率变化</td></tr>';
}

$('btn-run-diff').addEventListener('click', () => {
  if (!state.diffOldWb || !state.diffNewWb) return;
  const diff = diffWorkbooks(state.diffOldWb, state.diffNewWb);
  state.lastDiff = diff;

  $('diff-summary').classList.remove('hidden');
  $('diff-summary').innerHTML = `<div class="summary-bar">
    <span class="badge badge-muted">共 ${diff.summary.totalChanges} 处变化</span>
    <span class="badge badge-danger">卖家藏价变动 ${diff.summary.sellerHiddenFeeChanges}</span>
    <span class="badge badge-warn">仅买家运费变动 ${diff.summary.buyerOnlyChanges}</span>
    <span class="badge badge-ok">新增 ${diff.summary.addedRows}</span>
    <span class="badge badge-muted">移除 ${diff.summary.removedRows}</span>
    ${diff.addedSheets.length ? `<span class="badge badge-info">新增工作表: ${escapeHtml(diff.addedSheets.join('、'))}</span>` : ''}
    ${diff.healthIssues.length ? `<span class="badge badge-danger">新表缓存错误 ${diff.healthIssues.length} 组</span>` : ''}
  </div>`;

  const sites = [...new Set([...state.diffOldWb.rates, ...state.diffNewWb.rates].map((c) => c.siteCode))];
  $('diff-site-filter').innerHTML =
    '<option value="">全部站点</option>' +
    sites.map((s) => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join('');

  $('diff-result-card').classList.remove('hidden');
  $('btn-copy-md').classList.remove('hidden');
  renderDiff();
});

$('diff-only-seller').addEventListener('change', renderDiff);
$('diff-site-filter').addEventListener('change', renderDiff);
$('btn-copy-md').addEventListener('click', async () => {
  if (!state.lastDiff) return;
  try {
    await navigator.clipboard.writeText(formatDiffMarkdown(state.lastDiff));
    $('btn-copy-md').textContent = '已复制完整报告';
  } catch {
    $('btn-copy-md').textContent = '复制失败，请允许使用剪贴板';
  }
  setTimeout(() => ($('btn-copy-md').textContent = '复制完整 Markdown 报告'), 1800);
});

// Tab 4: Batch CSV
$('batch-csv').addEventListener('input', resetBatch);
$('btn-batch-run').addEventListener('click', () => {
  resetBatch();
  const { site, zone } = getSelectedZone();
  if (!site || !zone) {
    $('batch-message').textContent = '请先同步费率并选择渠道。';
    return;
  }
  let rows;
  try {
    rows = parseCsvRows($('batch-csv').value);
    if (!rows.length) throw new Error('请输入表头和至少一条数据');
  } catch (error) {
    $('batch-message').textContent = error.message;
    return;
  }
  const results = batchCalculatePricing(rows, {
    zone,
    currency: site.currency,
    pricingConfig: getPricingConfig(),
  });
  state.lastBatchCsv = toCsv(results);

  $('batch-result-card').classList.remove('hidden');
  $('btn-batch-download').classList.remove('hidden');
  $('batch-table').querySelector('tbody').innerHTML = results
    .map((r) => {
      if (r.error) {
        return `<tr><td>${escapeHtml(r.sku)}</td><td colspan="8" style="color:#b91c1c;">${escapeHtml(r.error)}</td></tr>`;
      }
      const wLabel = r.usedVolumetric
        ? `${r.chargeableWeightG} <span class="badge badge-info">体积重</span>`
        : String(r.chargeableWeightG);
      const atCol =
        r.atSalePrice !== ''
          ? `${escapeHtml(r.currency)} ${r.atSaleProfitLocal} (${r.atSaleMarginPct}%)`
          : '-';
      return `<tr>
        <td><strong>${escapeHtml(r.sku)}</strong></td>
        <td>${r.costCny}</td>
        <td>${wLabel}</td>
        <td>${escapeHtml(r.currency)} ${r.sellerHiddenFee}</td>
        <td>${escapeHtml(r.currency)} ${r.breakEvenSalePrice}</td>
        <td><strong>${escapeHtml(r.currency)} ${r.targetSalePrice}</strong></td>
        <td>${escapeHtml(r.currency)} ${r.targetListPrice}</td>
        <td>¥${r.targetProfitCny}</td>
        <td>${atCol}</td>
      </tr>`;
    })
    .join('');
});

$('btn-batch-download').addEventListener('click', () => {
  if (!state.lastBatchCsv) return;
  const blob = new Blob(['\uFEFF' + state.lastBatchCsv], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `shopee-sls-batch-${$('calc-site').value}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
});

// Auto-sync official API on page load
syncApi();
