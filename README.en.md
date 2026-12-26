# shopee-sls-toolkit

[简体中文](README.md) | **English**

A lightweight, local-first open-source toolkit for parsing Shopee SLS cross-border shipping rate Excel workbooks, diffing workbook versions, checking discrepancies against Shopee's Pricing Simulator API, and calculating seller hidden shipping fees and selling prices. Works as a Web UI, CLI, and isomorphic ESM library.

> **No official Shopee workbooks are bundled or distributed with this repository.** Bring your own `.xlsx` file from Shopee's official channels, or sync live reference rates from the Pricing Simulator API.

## Quick Start

Requires **Node.js >= 20** and npm. Installing dependencies requires access to npm and the [SheetJS CDN](https://docs.sheetjs.com/docs/getting-started/installation/nodejs/) (pinned to `xlsx@0.20.3`).

```bash
npm ci
npm run dev
```

Open [http://127.0.0.1:5173/](http://127.0.0.1:5173/). The calculator syncs rates from the Shopee Pricing Simulator API via the local proxy. Choose your site, cargo type, channel, and zone, then enter weight and costs. Pre-filled exchange rates, fees, and commissions are for demonstration only — replace them with your store's actual values.

- **Excel Parser & Health Check**: Parses workbooks locally inside the browser using a Web Worker (no uploads). Displays first-weight, step-weight, sample fees, changelog dates, and cached formula error checks.
- **Workbook Diff**: Drop old and new `.xlsx` files to compare changes by site or filter strictly to **seller hidden fee** updates. One-click copy exports a full Markdown report.
- **Batch CSV Pricing**: Reuses the calculator's selected channel and fee settings. Invalid rows are isolated in the `error` column without blocking the rest of the batch.

No Excel or CSV files leave your machine. Offline Excel parsing and diffing continue to work without internet access. To run the production build locally (Ctrl+C to stop):

```bash
npm run build
npm run serve
```

Then open [http://127.0.0.1:4173/](http://127.0.0.1:4173/).

## CLI Usage

Run from the repository root using paths to workbook files stored **outside** the repository:

```powershell
$old = 'D:\Rates\old.xlsx'
$new = 'D:\Rates\new.xlsx'

node src/cli/index.js --help
node src/cli/index.js parse "$new" --site MY
node src/cli/index.js parse "$new" --no-health --json
node src/cli/index.js diff "$old" "$new" --md
node src/cli/index.js diff "$old" "$new" --site TH --json
node src/cli/index.js api-check --excel "$new" --site MY
node src/cli/index.js api-check --compare-date 2026-06-04 --date 2026-09-16
node src/cli/index.js calc --site MY --weight 810 --cargo 普货 --channel 标准 --zone KV
node src/cli/index.js calc --site MY --weight 250 --cost 12.5 --domestic 3 --fx 0.58 --commission 0.25 --transaction 0.05 --tech 0.05 --fixed 0.54 --margin 0.12 --discount 0.5 --at-price 35
node src/cli/index.js serve --port 4173
```

`parse` and `diff` only read local files. `api-check` and `calc` require network access. Pass `--json` for machine-readable output. With `diff --site`, only rate change rows are filtered; sheet additions, changelog entries, and health checks cover the whole workbook.

| Change Type | Meaning |
| --- | --- |
| `seller_hidden_fee` | Only seller hidden shipping fee rules or samples changed |
| `buyer_shipping_fee` | Only buyer shipping fee rules or samples changed |
| `both` | Both seller and buyer rules or samples changed |
| `added` / `removed` | A channel/zone row was added or removed |

## Calculation Rules

- **Chargeable weight**: Actual weight in grams, dimensions in cm (`--dims 20x15x10 --divisor 6000`). Volumetric weight = `ceil(L * W * H * 1000 / divisor)`, compared against `ceil(actualWeightG)`. Generic volumetric formula does not replace special volume-priced sea channels.
- **Currency & rates**: Source cost and domestic freight are in CNY; `--fx` is local currency per 1 CNY. Fixed order fee and `--at-price` are in local currency. CLI/SDK accept decimal rates (e.g. `0.25` for 25%); Web UI inputs take percentages. A 50% discount factor is `0.5`.
- **Cost & reverse pricing**: Total cost = converted source cost + converted domestic freight + seller hidden fee + fixed order fee (buyer shipping is excluded by default). Platform fee rate = commission + transaction + tech support. Break-even = `cost / (1 - platformRate)`. Target sale price = `cost / (1 - platformRate - targetMargin)`. List price = `targetSalePrice / discountRate`. Prices round up to 2 decimals.
- **Batch CSV**: Requires at least `cost_cny` and `weight_g`. Dimensions must either all be blank or all be provided. Blank `domestic_cny` falls back to the calculator setting.

```csv
sku,cost_cny,weight_g,length_cm,width_cm,height_cm,domestic_cny,sale_price
ITEM-01,12.5,250,20,15,10,3,35
ITEM-02,9,200,,,,,25
```

## JS SDK

Import directly in ESM scripts inside this repository (or in Vite apps with `{ baseUrl: '/api/shopee-sls' }`):

```js
import {
  fetchShopeeSiteConfig,
  findSiteChannels,
  calculateChannelShipping,
  calculatePricing,
} from 'shopee-sls-toolkit';

const api = await fetchShopeeSiteConfig();
const zone = findSiteChannels(api, 'MY').find((z) =>
  z.cargoTypeCode === 'Normal' && z.channel.includes('标准渠道') && z.zone === 'Zone KV'
);
if (!zone) throw new Error('Channel/zone not found');

const shipping = calculateChannelShipping(zone, 250, zone.currency);
if (shipping.sellerHiddenFee == null) throw new Error('Missing seller rate rule');

const pricing = calculatePricing({
  sourceCostCny: 12.5,
  domesticFreightCny: 3,
  fxRate: 0.58,
  sellerHiddenFee: shipping.sellerHiddenFee,
  fixedOrderFeeLocal: 0.54,
  commissionRate: 0.25,
  transactionFeeRate: 0.05,
  techSupportFeeRate: 0.05,
  targetMarginRate: 0.12,
  discountRate: 0.5,
  atSalePrice: 35,
});
console.log(api.date, shipping, pricing);
```

`parseShopeeWorkbook(bytes)` accepts `ArrayBuffer`, `Uint8Array`, or Node `Buffer`. Pass results to `diffWorkbooks(oldBook, newBook)`, `compareWorkbookWithApi(newBook, api)`, `formatDiffMarkdown(diff)`, and `diffApiSnapshots(oldApi, api)`.

## Scope & Limitations

- Reads the first 350 rows of the summary (`物流成本价格详解`) and changelog (`运费变更目录`) sheets, stopping before the deprecated light-cargo table. Latest changelog date comes from the workbook contents and may differ from the filename.
- Formula health checks scan the first 46 rows of site sheets (including hidden sheets), grouped by sheet, column, and error token (`#N/A`, `#VALUE!`, `#REF!`, `#NAME?`, `#DIV/0!`). Only cached values/error text are inspected; formulas are not recalculated.
- Excel vs. API comparison checks sample weights (`200g` default/special, `2000g` heavy) matched by cargo type, channel, and zone. Missing API channels appear under `apiMissingChannels`, and unverifiable samples under `unverifiedSamples`. Missing values are never treated as zero/free.
- API snapshot diffs compare actual fee rules independent of order and date-only metadata changes. Historical API responses may return truncated bands for some regions; pricing refuses to run if seller base rules are missing.

## Architecture & Testing

- `src/core/`: Pure isomorphic ESM library (only runtime dependency: SheetJS `xlsx@0.20.3`).
- `src/cli/`: Zero-dependency CLI using `node:util` `parseArgs`.
- `src/server/`: Loopback-only static server for `dist/` plus fixed-upstream `/api/shopee-sls` proxy.
- `web/`: Vanilla JS frontend with a dedicated Web Worker (`web/workbook-worker.js`) built via Vite.

```bash
npm test
npm run build
```

All tests use Node's built-in `node:test` runner with synthetic in-memory workbooks and mocked API responses — no internet connection or official Excel files required.

## Disclaimer & License

Unofficial community tool — not affiliated with Shopee. No official Shopee `.xlsx` files are included or redistributed. Only open workbooks from trusted sources and never commit official files to the repository. All fee and pricing outputs are estimates; actual settlements in Shopee Seller Center govern.

Licensed under the [MIT License](LICENSE).
