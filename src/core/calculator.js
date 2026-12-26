/**
 * Pure ESM Shopee SLS shipping fee & cross-border pricing calculator.
 * Zero Node.js dependencies — runs identically in Node.js and browsers.
 */

function numberInput(value, field, positive = false) {
  const n = Number(value);
  if (value == null || String(value).trim() === '' || !Number.isFinite(n) || (positive ? n <= 0 : n < 0)) {
    throw new Error(`${field} must be ${positive ? '>' : '>='} 0`);
  }
  return n;
}

function ceilUnit(value) {
  const nearest = Math.round(value);
  return nearest > 0 && Math.abs(value - nearest) <= Number.EPSILON * value * 4
    ? nearest : Math.ceil(value);
}

export const round2 = (value) => {
  const cents = Number(value) * 100;
  return Math.round(cents + Number.EPSILON * Math.abs(cents)) / 100;
};

export const ceilCent = (value) => ceilUnit(value * 100) / 100;

export function calculateChargeableWeight({
  actualWeightG,
  lengthCm = 0,
  widthCm = 0,
  heightCm = 0,
  divisor = 6000,
}) {
  const actualRounded = Math.ceil(numberInput(actualWeightG, 'actualWeightG', true));
  const l = numberInput(lengthCm, 'lengthCm');
  const w = numberInput(widthCm, 'widthCm');
  const h = numberInput(heightCm, 'heightCm');
  const div = numberInput(divisor, 'divisor', true);
  if ((l || w || h) && !(l && w && h)) throw new Error('请同时填写有效的长、宽、高');
  const volumetricWeightG = ceilUnit(l * w * h * 1000 / div);
  return {
    actualWeightG: actualRounded,
    volumetricWeightG,
    chargeableWeightG: Math.max(actualRounded, volumetricWeightG),
    usedVolumetric: volumetricWeightG > actualRounded,
    divisor: div,
  };
}

/**
 * The API uses both 40 and 40.01 for the threshold after 40 g.
 * WeightRange tiers are alternatives, while Increment bands accumulate.
 * A missing role or unmatched bracket is unknown, unlike an explicit zero.
 */
export function calculateFeeFromModes(weightG, feeModes = [], role = 'Seller') {
  const w = Math.ceil(numberInput(weightG, 'weightG', true));
  const modes = feeModes.filter((m) => m?.type === role);
  if (!modes.length) return null;
  const ranges = modes.filter((m) => m.name === 'WeightRange');
  const hasIncrement = modes.some((m) => m.name === 'Increment');
  const start = (m) => Math.max(0, Math.floor(Number(m.start_weight ?? 0)));
  const end = (m) => m.end_weight == null ? Infinity : Number(m.end_weight);
  for (const m of modes) {
    if (m.name !== 'Flat' && !(end(m) > start(m))) throw new Error('Invalid fee weight interval');
  }
  let total = 0;

  if (ranges.length) {
    const base = ranges.find((m) => w > start(m) &&
      (w <= end(m) || (ranges.length === 1 && hasIncrement)));
    if (!base) return null;
    total = numberInput(base.original_fee, 'original_fee');
  }

  for (const m of modes) {
    if (m.name === 'Flat') {
      total += numberInput(m.original_fee, 'original_fee');
    } else if (m.name === 'Increment') {
      const unit = numberInput(m.increment_unit, 'increment_unit', true);
      const amount = numberInput(m.increment_amount, 'increment_amount');
      const grams = Math.min(w, end(m)) - start(m);
      if (grams > 0) total += ceilUnit(grams / unit) * amount;
    } else if (m.name !== 'WeightRange') {
      throw new Error(`Unknown fee mode: ${m.name}`);
    }
  }
  return round2(total);
}

/**
 * Compute Seller hidden fee, Buyer shipping fee, and total seller-paid SLS shipping fee for a zone.
 */
export function calculateChannelShipping(zone, weightInput, currency = '') {
  const weight =
    typeof weightInput === 'number'
      ? calculateChargeableWeight({ actualWeightG: weightInput })
      : calculateChargeableWeight(weightInput);

  const feeModes = zone?.feeModes || zone?.fee_modes || [];
  const feeFor = (role) => {
    // Historical snapshots may contain only later increments, with no base.
    const modes = feeModes.filter((m) => m.type === role);
    if (modes.every((m) => m.name === 'Increment' && m.start_weight >= 1)) return null;
    return calculateFeeFromModes(weight.chargeableWeightG, modes, role);
  };
  const sellerHiddenFee = feeFor('Seller');
  const buyerShippingFee = feeFor('Buyer');

  return {
    ...weight,
    currency,
    sellerHiddenFee,
    buyerShippingFee,
    totalSellerShippingFee: sellerHiddenFee == null || buyerShippingFee == null
      ? null : round2(sellerHiddenFee + buyerShippingFee),
  };
}

/**
 * Full cross-border pricing calculation (break-even, target sale price, list price, optional forward check).
 */
export function calculatePricing({
  sourceCostCny,
  domesticFreightCny = 0,
  fxRate,
  sellerHiddenFee = 0,
  buyerShippingIncluded = 0,
  commissionRate = 0,
  transactionFeeRate = 0,
  techSupportFeeRate = 0,
  fixedOrderFeeLocal = 0,
  targetMarginRate = 0.15,
  discountRate = 1.0,
  atSalePrice = null,
}) {
  const costCny = numberInput(sourceCostCny, 'sourceCostCny');
  const domesticCny = numberInput(domesticFreightCny, 'domesticFreightCny');
  const fx = numberInput(fxRate, 'fxRate', true);
  discountRate = numberInput(discountRate, 'discountRate', true);
  targetMarginRate = numberInput(targetMarginRate, 'targetMarginRate');
  if (discountRate > 1) throw new Error('discountRate must be in (0, 1]');

  const totalPlatformFeeRate =
    numberInput(commissionRate, 'commissionRate') +
    numberInput(transactionFeeRate, 'transactionFeeRate') +
    numberInput(techSupportFeeRate, 'techSupportFeeRate');

  if (totalPlatformFeeRate >= 1) throw new Error('Total platform fee rate must be < 1');
  const netRate = 1 - totalPlatformFeeRate;
  if (totalPlatformFeeRate + targetMarginRate >= 1) {
    throw new Error('targetMarginRate must be < 1 - totalPlatformFeeRate');
  }

  const sourceCostLocal = round2(costCny * fx);
  const domesticFreightLocal = round2(domesticCny * fx);
  const shippingLocal = round2(numberInput(sellerHiddenFee, 'sellerHiddenFee') +
    numberInput(buyerShippingIncluded, 'buyerShippingIncluded'));
  const fixedLocal = round2(numberInput(fixedOrderFeeLocal, 'fixedOrderFeeLocal'));
  const totalLocalCost = round2(sourceCostLocal + domesticFreightLocal + shippingLocal + fixedLocal);

  const breakEvenSalePrice = ceilCent(totalLocalCost / netRate);
  const targetSalePrice = ceilCent(totalLocalCost / (netRate - targetMarginRate));
  const targetListPrice = ceilCent(targetSalePrice / discountRate);
  const targetPlatformFeeLocal = round2(targetSalePrice * totalPlatformFeeRate);
  const targetProfitLocal = round2(targetSalePrice - targetPlatformFeeLocal - totalLocalCost);
  const targetProfitCny = round2(targetProfitLocal / fx);
  const targetActualMarginRate = targetSalePrice > 0
    ? Math.round(targetProfitLocal / targetSalePrice * 10000) / 10000 : 0;

  const result = {
    fxRate: fx,
    sourceCostLocal,
    domesticFreightLocal,
    shippingLocal,
    fixedOrderFeeLocal: fixedLocal,
    totalLocalCost,
    totalPlatformFeeRate: Math.round(totalPlatformFeeRate * 10000) / 10000,
    netRate: Math.round(netRate * 10000) / 10000,
    targetMarginRate,
    discountRate,
    breakEvenSalePrice,
    targetSalePrice,
    targetListPrice,
    targetPlatformFeeLocal,
    targetProfitLocal,
    targetProfitCny,
    targetActualMarginRate,
  };

  if (atSalePrice != null && atSalePrice !== '') {
    const sp = round2(numberInput(atSalePrice, 'atSalePrice', true));
    if (!sp) throw new Error('atSalePrice must be at least 0.01 after rounding');
    const atSalePlatformFeeLocal = round2(sp * totalPlatformFeeRate);
    const atSaleProfitLocal = round2(sp - atSalePlatformFeeLocal - totalLocalCost);
    Object.assign(result, {
      atSalePrice: sp,
      atSalePlatformFeeLocal,
      atSaleProfitLocal,
      atSaleProfitCny: round2(atSaleProfitLocal / fx),
      atSaleMarginRate: Math.round(atSaleProfitLocal / sp * 10000) / 10000,
    });
  }

  return result;
}

/** Parse CSV records, including escaped quotes and newlines inside fields. */
export function parseCsvRows(csvText) {
  const text = String(csvText ?? '').replace(/^\uFEFF/, '');
  const rows = [];
  let headers;
  let cells = [];
  let field = '';
  let quoted = false;
  let closed = false;

  for (let i = 0; i <= text.length; i++) {
    const ch = text[i] ?? '\n';
    if (quoted) {
      if (ch !== '"') field += ch;
      else if (text[i + 1] === '"') {
        field += '"';
        i++;
      } else {
        quoted = false;
        closed = true;
      }
    } else if (ch === ',' || ch === '\n' || ch === '\r') {
      cells.push(closed ? field : field.trim());
      field = '';
      closed = false;
      if (ch === ',') continue;
      if (ch === '\r' && text[i + 1] === '\n') i++;
      if (cells.length > 1 || cells[0]) {
        if (!headers) {
          headers = cells.map((s) => s.trim());
          if (headers.includes('') || new Set(headers).size !== headers.length) {
            throw new Error('CSV 表头为空或重复');
          }
        } else {
          if (cells.length > headers.length) throw new Error(`CSV 第 ${rows.length + 2} 条记录列数过多`);
          rows.push(Object.fromEntries(headers.map((key, j) => [key, cells[j] ?? ''])));
        }
      }
      cells = [];
    } else if (ch === '"' && !field.trim() && !closed) {
      field = '';
      quoted = true;
    } else if (ch === '"' || (closed && !/\s/.test(ch))) {
      throw new Error('CSV 引号格式错误');
    } else if (!closed) {
      field += ch;
    }
  }
  if (quoted) throw new Error('CSV 引号未闭合');
  return rows;
}

/**
 * Batch calculate shipping + pricing for CSV rows.
 * Supported column names (flexible aliases):
 *   sku / name, cost_cny / cost, weight_g / weight, length_cm, width_cm, height_cm, domestic_cny, sale_price
 */
export function batchCalculatePricing(rows, { zone, currency = '', pricingConfig = {} }) {
  return rows.map((row, idx) => {
    const sku = row.sku || row.SKU || row.name || `ROW-${idx + 1}`;
    const cost = row.cost_cny ?? row.sourceCostCny ?? row.cost;
    const weightG = Number(row.weight_g ?? row.weight ?? row.actualWeightG ?? 0);
    const lengthCm = Number(row.length_cm ?? row.length ?? 0);
    const widthCm = Number(row.width_cm ?? row.width ?? 0);
    const heightCm = Number(row.height_cm ?? row.height ?? 0);
    const domesticCny =
      row.domestic_cny !== undefined && row.domestic_cny !== ''
        ? Number(row.domestic_cny)
        : pricingConfig.domesticFreightCny ?? 0;
    const atSalePrice =
      row.sale_price !== undefined && row.sale_price !== '' ? Number(row.sale_price) : null;

    try {
      const costCny = numberInput(cost, 'cost_cny');
      const shipping = calculateChannelShipping(
        zone,
        { actualWeightG: weightG, lengthCm, widthCm, heightCm, divisor: pricingConfig.divisor ?? 6000 },
        currency
      );
      if (shipping.sellerHiddenFee == null) throw new Error('API 缺少卖家费率');
      const pricing = calculatePricing({
        ...pricingConfig,
        sourceCostCny: costCny,
        domesticFreightCny: domesticCny,
        sellerHiddenFee: shipping.sellerHiddenFee,
        buyerShippingIncluded: pricingConfig.includeBuyerShipping ? shipping.buyerShippingFee : 0,
        atSalePrice,
      });
      return {
        sku,
        costCny,
        actualWeightG: shipping.actualWeightG,
        volumetricWeightG: shipping.volumetricWeightG,
        chargeableWeightG: shipping.chargeableWeightG,
        usedVolumetric: shipping.usedVolumetric,
        currency,
        sellerHiddenFee: shipping.sellerHiddenFee,
        buyerShippingFee: shipping.buyerShippingFee,
        breakEvenSalePrice: pricing.breakEvenSalePrice,
        targetSalePrice: pricing.targetSalePrice,
        targetListPrice: pricing.targetListPrice,
        targetProfitLocal: pricing.targetProfitLocal,
        targetProfitCny: pricing.targetProfitCny,
        atSalePrice: pricing.atSalePrice ?? '',
        atSaleProfitLocal: pricing.atSaleProfitLocal ?? '',
        atSaleMarginPct:
          pricing.atSaleMarginRate != null ? round2(pricing.atSaleMarginRate * 100) : '',
        error: '',
      };
    } catch (err) {
      return { sku, error: err.message };
    }
  });
}

export function toCsv(records) {
  if (!records || !records.length) return '';
  const headers = [...new Set(records.flatMap((r) => Object.keys(r)))];
  const esc = (v) => {
    let s = v == null ? '' : String(v);
    // Prevent text values such as SKU names from being interpreted as formulas.
    if (typeof v === 'string' && /^\s*[=+@-]/.test(s)) s = "'" + s;
    return /^[\s]|[",\r\n]|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [headers.map(esc).join(','), ...records.map((r) => headers.map((h) => esc(r[h])).join(','))].join('\n');
}
