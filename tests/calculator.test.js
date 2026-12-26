import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateChargeableWeight, calculateFeeFromModes, calculateChannelShipping,
  calculatePricing, parseCsvRows, batchCalculatePricing, toCsv,
} from '../src/core/calculator.js';

const flat = (fee, type = 'Buyer') => ({ type, name: 'Flat', original_fee: fee });
const range = (from, to, fee, type = 'Seller') => ({
  type, name: 'WeightRange', start_weight: from, end_weight: to, original_fee: fee,
});
const inc = (from, to, unit, amount, type = 'Seller') => ({
  type, name: 'Increment', start_weight: from, end_weight: to,
  increment_unit: unit, increment_amount: amount,
});
const my = [inc(0, null, 10, 0.15), range(0, 800, 4.9, 'Buyer'), inc(800.01, null, 250, 2.2, 'Buyer')];

test('actual and dimensional grams round up independently', () => {
  const dims = { lengthCm: 20, widthCm: 15, heightCm: 10 };
  assert.deepEqual(calculateChargeableWeight({ actualWeightG: 249.1, ...dims }), {
    actualWeightG: 250, volumetricWeightG: 500, chargeableWeightG: 500,
    usedVolumetric: true, divisor: 6000,
  });
  assert.equal(calculateChargeableWeight({ actualWeightG: 500, ...dims }).usedVolumetric, false);
  assert.equal(calculateChargeableWeight({ actualWeightG: 2, ...dims, divisor: 7000 }).chargeableWeightG, 429);
  assert.equal(calculateChargeableWeight({ actualWeightG: 10.001 }).chargeableWeightG, 11);
  for (const bad of [{ actualWeightG: 0 }, { divisor: 0 }, { lengthCm: 1 }, { widthCm: -1 }, { heightCm: 'x' }]) {
    assert.throws(() => calculateChargeableWeight({ actualWeightG: 2, ...bad }));
  }
});

const sg = [inc(40.01, null, 10, 0.15), flat(1.87), range(0, 40, 1.26)];
const cases = [
  ['SG', sg, [[40, 1.26], [40.01, 1.41], [50, 1.41], [51, 1.56], [200, 3.66]]],
  ['MY', my, [[200, 3], [250, 3.75]]],
  ['MY Heavy', [range(0, 100, 2.1), inc(100.01, null, 100, 1.1)], [[100, 2.1], [2000, 23]]],
  ['TH', [inc(0, null, 10, 1)], [[200, 20]]],
  ['TH Nanning', [inc(0, null, 10, 0.9)], [[200, 18]]],
  ['PH', [range(0, 50, 23), inc(50.01, null, 10, 4.5)], [[50, 23], [200, 90.5]]],
  ['PH Sea', [inc(140.01, null, 10, 1.9), range(0, 50, 23), inc(50, 140, 10, 4.5)],
    [[140, 63.5], [141, 65.4], [200, 74.9]]],
  ['VN', [inc(10.01, null, 10, 900), range(0, 10, 900)], [[10, 900], [200, 18000]]],
  ['TW', [range(0, 500, 25), inc(500, 1000, 500, 30), inc(1000.01, 2000, 500, 40),
    inc(2000.01, 2500, 500, 50), inc(2500.01, null, 500, 60)],
    [[500, 25], [501, 55], [1000, 55], [1500, 95], [2000, 135], [2500, 185], [2501, 245], [3500, 305]]],
  ['BR', [inc(100, null, 10, 0.9), inc(30, 100, 10, 1.4), range(0, 30, 5)],
    [[30, 5], [31, 6.4], [100, 14.8], [101, 15.7], [200, 23.8]]],
  ['MX', [range(0, 10, 21.2), inc(10.01, null, 10, 2.8)], [[10, 21.2], [200, 74.4]]],
  ['AR new', [range(0, 10, 4562), inc(10.01, null, 10, 393)], [[10, 4562], [11, 4955], [200, 12029]]],
  ['AR old', [range(0, 30, 1426), inc(30, 100, 10, 363), inc(100.01, 220, 10, 699), inc(220, null, 10, 377)],
    [[30, 1426], [100, 3967], [200, 10957], [220, 12355], [221, 12732]]],
];
for (const [site, modes, samples] of cases) {
  test(site + ' seller bands', () => {
    for (const [weight, expected] of samples) {
      assert.equal(calculateFeeFromModes(weight, modes), expected, weight + 'g');
    }
  });
}

test('MY buyer tiers and SG flat fee are independent of seller modes', () => {
  for (const [w, expected] of [[800, 4.9], [801, 7.1], [810, 7.1], [1050, 7.1], [1051, 9.3]]) {
    assert.equal(calculateFeeFromModes(w, my, 'Buyer'), expected);
  }
  assert.equal(calculateFeeFromModes(2000, sg, 'Buyer'), 1.87);
  assert.equal(calculateChannelShipping({ fee_modes: sg }, 200).totalSellerShippingFee, 5.53);
});

test('disjoint WeightRange selects a single tier, including open ends', () => {
  const bands = [range(200.01, null, 9), range(0, 100, 3), range(100.01, 200, 6)];
  assert.deepEqual([100, 101, 200, 201].map((g) => calculateFeeFromModes(g, bands)), [3, 6, 6, 9]);
  assert.equal(calculateFeeFromModes(101, [range(0, 100, 3)]), null);
});

test('missing API roles and truncated historical tiers do not price as zero', () => {
  const incomplete = calculateChannelShipping({ feeModes: [flat(0), inc(100, 220, 10, 699)] }, 200);
  assert.equal(incomplete.sellerHiddenFee, null);
  assert.equal(incomplete.buyerShippingFee, 0);
  assert.equal(incomplete.totalSellerShippingFee, null);
  assert.equal(calculateFeeFromModes(100, [flat(0)]), null);
  assert.throws(() => calculateFeeFromModes(-1, sg), /weightG/);
  assert.throws(() => calculateFeeFromModes(100, [inc(0, null, 0, 4)]), /increment_unit/);
  assert.throws(() => calculateFeeFromModes(100, [flat(null, 'Seller')]), /original_fee/);
});

const pricing = {
  sourceCostCny: 12.5, domesticFreightCny: 3, fxRate: 0.58, sellerHiddenFee: 3.75,
  commissionRate: 0.25, transactionFeeRate: 0.05, techSupportFeeRate: 0.05, fixedOrderFeeLocal: 0.54,
  targetMarginRate: 0.12, discountRate: 0.5,
};

test('reverse pricing rounds up to cents and forward pricing reconciles with the fee', () => {
  const p = calculatePricing({ ...pricing, atSalePrice: 35 });
  assert.equal(p.totalLocalCost, 13.28);
  assert.equal(p.breakEvenSalePrice, 20.44);
  assert.equal(p.targetSalePrice, 25.06);
  assert.equal(p.targetListPrice, 50.12);
  assert.equal(p.targetProfitLocal, 3.01);
  assert.equal(p.atSalePlatformFeeLocal, 12.25);
  assert.equal(p.atSaleProfitLocal, 9.47);
  assert.equal(p.atSaleProfitCny, 16.33);
  assert.equal(p.atSaleMarginRate, 0.2706);
  assert.equal(calculatePricing({ ...pricing, atSalePrice: p.targetSalePrice }).atSaleProfitLocal, p.targetProfitLocal);
  assert.equal(calculatePricing({ ...pricing, buyerShippingIncluded: 4.9 }).totalLocalCost, 18.18);
  assert.equal(calculatePricing({ sourceCostCny: 0.07, fxRate: 1, targetMarginRate: 0 }).targetSalePrice, 0.07);
  const half = calculatePricing({ sourceCostCny: 0, fxRate: 1, commissionRate: 0.5, atSalePrice: 1.01 });
  assert.equal(half.atSalePlatformFeeLocal, 0.51);
  assert.equal(half.atSaleProfitLocal, 0.5);
});

test('invalid price and rate inputs are rejected', () => {
  for (const invalid of [
    { sourceCostCny: '' }, { sourceCostCny: -1 }, { fxRate: 0 }, { fxRate: Infinity },
    { sellerHiddenFee: null }, { domesticFreightCny: -2 }, { fixedOrderFeeLocal: NaN },
    { commissionRate: -0.1 }, { commissionRate: 0.95 }, { transactionFeeRate: 'x' },
    { targetMarginRate: -0.1 }, { targetMarginRate: 0.65 }, { discountRate: 0 },
    { discountRate: 1.01 }, { atSalePrice: 0 }, { atSalePrice: 'bad' },
  ]) assert.throws(() => calculatePricing({ ...pricing, ...invalid }), Error, JSON.stringify(invalid));
});

test('CSV supports BOM, CRLF, escaped quotes, commas and quoted newlines', () => {
  const csv = '\uFEFFsku,cost_cny,weight_g\r\n"ABC, ""XL""\r\nv2",12.5,250\r\n\r\n';
  const rows = [{ sku: 'ABC, "XL"\r\nv2', cost_cny: '12.5', weight_g: '250' }];
  assert.deepEqual(parseCsvRows(csv), rows);
  assert.deepEqual(parseCsvRows(toCsv(rows)), rows);
  assert.deepEqual(parseCsvRows('sku,cost\n'), []);
  assert.equal(toCsv([]), '');
  assert.throws(() => parseCsvRows('sku,cost\n"invalid,5'), /引号/);
  assert.throws(() => parseCsvRows('sku,sku\n1,2'), /表头/);
  assert.throws(() => parseCsvRows('sku,cost\na,1,2'), /列数/);
});

test('batch isolates invalid rows, exports all fields, and keeps numeric losses numeric', () => {
  const rows = parseCsvRows('sku,cost,weight,sale_price\nbad,,100,\n"item,1",12.5,250,35\n=1+1,5,0,');
  const results = batchCalculatePricing(rows, { zone: { feeModes: my }, currency: 'MYR', pricingConfig: pricing });
  assert.match(results[0].error, /cost/);
  assert.equal(results[1].targetListPrice, 50.12);
  assert.equal(results[1].atSaleProfitLocal, 9.47);
  assert.match(results[2].error, /Weight/);
  const output = parseCsvRows(toCsv(results));
  assert.equal(output[1].targetSalePrice, '25.06');
  assert.equal(output[2].sku, "'=1+1");
  assert.equal(toCsv([{ profit: -5 }]), 'profit\n-5');
  const [dim] = batchCalculatePricing([{ weight: 250, cost: 12.5, length: 20, width: 15, height: 10 }],
    { zone: { feeModes: my }, pricingConfig: { ...pricing, includeBuyerShipping: true } });
  assert.equal(dim.chargeableWeightG, 500);
  assert.equal(dim.sellerHiddenFee, 7.5);
  assert.equal(dim.targetSalePrice, 41.38);
});
