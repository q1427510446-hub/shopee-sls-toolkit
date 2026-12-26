# shopee-sls-toolkit

**简体中文** | [English](README.en.md)

在本地解析 Shopee 跨境物流成本表，对比新旧费率，并用定价模拟器接口估算卖家藏价、买家运费和商品售价。支持网页、命令行和 ESM 模块。

A local toolkit for comparing Shopee SLS workbooks, checking API rates and estimating shipping and selling prices. No official workbooks are included.

## 快速开始

需要 Node.js 20 或更高版本及 npm。安装时需要访问 npm 和 [SheetJS 官方 CDN](https://docs.sheetjs.com/docs/getting-started/installation/nodejs/)。

```powershell
npm ci
npm run dev
```

打开 [本地开发页](http://127.0.0.1:5173/)。计算器会同步官方模拟器接口。选择站点、货物类型、渠道和区域后，输入实重与成本。汇率、税费和佣金预填值仅用于演示，请按店铺实际情况填写。

- **Excel 解析与体检** 在浏览器本地读取工作簿，显示各区域的首重、续重、示例金额及变更日期。
- **新旧运费表 Diff** 分别选择两份表，按站点或卖家藏价变动筛选。复制按钮导出完整 Markdown 报告。
- **CSV 批量算价** 复用计算器的渠道和费率。单行错误会写入结果的 `error` 列，不影响其余行。

网页不会上传 Excel 或 CSV。离线时仍可使用本地 Excel 解析和对比。要运行生产构建，请执行以下命令并打开 [本地服务](http://127.0.0.1:4173/)。按 Ctrl+C 停止。

```powershell
npm run build
npm run serve
```

## CLI

在仓库根目录运行。将示例中的文件路径替换为自己电脑上的**仓库外**路径。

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

`parse` 和 `diff` 只读本地文件。`api-check` 和 `calc` 需要联网。用 `--json` 获取结构化结果。工作簿对比的 `--site` 只筛选费率行，工作表、变更日志和体检保留整本范围。

| 费率变化 | 含义 |
| --- | --- |
| `seller_hidden_fee` | 仅卖家藏价改变 |
| `buyer_shipping_fee` | 仅买家运费改变 |
| `both` | 双方规则或示例金额都改变 |
| `added` / `removed` | 新增或移除一条渠道区域记录 |

## 计算口径

- 实重用克，尺寸用厘米。可加 `--dims 20x15x10 --divisor 6000`。体积重为长 × 宽 × 高 × 1000 ÷ 除数，向上取整到克，再和向上取整后的实重取大。此通用算法无法替代单独按体积收费的渠道规则。
- 采购价和国内运费用人民币，`--fx` 表示每 1 CNY 可兑换的当地货币。固定单费和拟售价用当地货币。CLI 和 SDK 的费率用小数，网页百分比栏填百分数。五折的折后系数均为 `0.5`。
- 成本包括换算后的采购价、国内运费、卖家藏价和固定单费。默认不把买家运费计入卖家成本。平台费率为佣金、交易费和技术支持费率之和。
- 保本价 = 成本 ÷ (1 − 平台费率)。目标折后价 = 成本 ÷ (1 − 平台费率 − 目标利润率)。标价 = 目标折后价 ÷ 折后系数。反推价格向上取到小数点后两位。`--at-price` 用于核算给定售价下的利润。
- CSV 至少提供 `cost_cny`、`weight_g`。尺寸可全部留空，填写时需长宽高齐全。空白 `domestic_cny` 沿用计算器设置。

```csv
sku,cost_cny,weight_g,length_cm,width_cm,height_cm,domestic_cny,sale_price
ITEM-01,12.5,250,20,15,10,3,35
ITEM-02,9,200,,,,,25
```

## JS SDK

在仓库内的 ESM 脚本可直接导入包名。浏览器通过 Vite 使用时，将请求参数设为 `{ baseUrl: '/api/shopee-sls' }`。

```js
import {
  fetchShopeeSiteConfig, findSiteChannels, calculateChannelShipping, calculatePricing,
} from 'shopee-sls-toolkit';

const api = await fetchShopeeSiteConfig();
const zone = findSiteChannels(api, 'MY').find((z) =>
  z.cargoTypeCode === 'Normal' && z.channel.includes('标准渠道') && z.zone === 'Zone KV'
);
if (!zone) throw new Error('未找到指定渠道和区域');

const shipping = calculateChannelShipping(zone, 250, zone.currency);
if (shipping.sellerHiddenFee == null) throw new Error('缺少卖家费率');
const pricing = calculatePricing({
  sourceCostCny: 12.5, domesticFreightCny: 3, fxRate: 0.58,
  sellerHiddenFee: shipping.sellerHiddenFee, fixedOrderFeeLocal: 0.54,
  commissionRate: 0.25, transactionFeeRate: 0.05, techSupportFeeRate: 0.05,
  targetMarginRate: 0.12, discountRate: 0.5, atSalePrice: 35,
});
console.log(api.date, shipping, pricing);
```

`parseShopeeWorkbook(bytes)` 接收 `ArrayBuffer`、`Uint8Array` 或 Node Buffer。解析结果可传给 `diffWorkbooks(oldBook, newBook)` 和 `compareWorkbookWithApi(newBook, api)`。用 `formatDiffMarkdown(diff)` 生成报告，用 `diffApiSnapshots(oldApi, api)` 比较两次接口返回的规则。

## 数据范围与限制

- 读取「物流成本价格详解」和「运费变更目录」前 350 行，遇到已下线的轻货价格表即停止提取费率。最新变更日期取目录中最大的有效日期，可能与文件名不同。
- 体检只扫描其余工作表前 46 行，包含隐藏表，按工作表、列和错误类型分组。只读已保存的错误值和错误文本，不重算公式。
- Excel 与 API 按货类、渠道、区域比较示例金额，默认和特货为 200g，重货为 2000g。示例一致仅代表该重量。接口缺少渠道或区域时列入 `apiMissingChannels`，缺少可核验金额时列入 `unverifiedSamples`。缺失费用显示为未知，不能据此判断免费。
- API 快照按实际返回的费率规则对比，忽略排列顺序和单纯的日期元数据变化。历史接口可能只返回部分阶梯。缺少卖家基础费率时不计算售价。

## 结构与测试

`src/core/` 是浏览器和 Node.js 共用的 ESM 核心，运行依赖仅为 SheetJS `xlsx`。`src/cli/` 提供命令行，`src/server/` 在回环地址提供 `dist/` 静态文件和固定上游的 `/api/shopee-sls` 代理。`web/` 使用原生 JavaScript 与 Web Worker，开发和构建使用 Vite。

```powershell
npm test
npm run build
```

测试使用 Node 内置测试框架、内存生成的工作簿和模拟接口，无需联网或官方 Excel 文件。

## 免责声明与许可

本项目为非官方工具，不附带或分发 Shopee 官方工作簿。请只打开可信来源的文件，勿将官方表格放入仓库。所有费用和定价结果仅供估算，实际扣费和结算以 Shopee 卖家中心为准。

代码采用 [MIT 许可](LICENSE)。
