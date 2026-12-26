# Changelog

All notable changes to `shopee-sls-toolkit` are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-12-27

### Added
- **Isomorphic Core Library (`src/core/`)** — Zero Node.js built-in imports; single runtime dependency (`xlsx@0.20.3`):
  - `excel-parser.js`: Fast bounded parsing of official Shopee SLS workbooks (30MB+ workbooks parsed in ~2.8s), vertical merged-cell carry-forward, Singapore sea multi-subrow handling, deprecated light-cargo table cutoff, Excel serial/text changelog date normalization, and cached formula error health checks (`#N/A`, `#VALUE!`, `#REF!`, `#NAME?`, `#DIV/0!`) including hidden site sheets.
  - `calculator.js`: Volumetric vs. actual chargeable weight, full Shopee fee primitives (`Flat`, `WeightRange`, `Increment`, multi-band and disjoint tiers), reverse break-even/target/list pricing, forward `atSalePrice` profit evaluation, RFC-4180 CSV parser, batch pricing with error row isolation, and CSV export with formula-injection protection.
  - `api-client.js`: Client for the Shopee Pricing Simulator API with timeout, strict date validation, HTTP/JSON/business error handling, and normalized multi-site schema.
  - `diff.js`: `diffWorkbooks` (`seller_hidden_fee`, `buyer_shipping_fee`, `both`, `added`, `removed`), `diffApiSnapshots`, `compareWorkbookWithApi` (catching API lag and missing channels without cross-channel mismatches), and escaped Markdown report export.
- **CLI (`src/cli/index.js`)**: `parse`, `diff`, `api-check`, `calc`, and `serve` commands with `--json` / `--md` output modes.
- **Local Loopback Server (`src/server/index.js`)**: Serves built `dist/` with realpath traversal protection and proxies `/api/shopee-sls` to the fixed Shopee upstream with query validation and clean error statuses.
- **Web UI (`web/`)**: Responsive vanilla JS interface built with Vite featuring 4 local-first tabs (Calculator with all-channel comparison, Excel Parser & Health Check via Web Worker, Dual-Workbook Diff with Markdown copy, and Batch CSV Pricing with download).
- **Testing & CI**:
  - 32 automated tests using `node:test` (`tests/calculator.test.js`, `tests/excel-and-diff.test.js`, `tests/api-and-server.test.js`) with synthetic in-memory `.xlsx` fixtures and mocked API responses.
  - GitHub Actions CI workflow (`.github/workflows/ci.yml`) running on Node.js 20 and 22 with spreadsheet-file guardrail, `npm ci`, `npm test`, `npm run build`, and `npm pack --dry-run`.
- **Documentation**: Bilingual README (`README.md` / `README.en.md`), MIT `LICENSE`, and this changelog.

### Security
- Pinned `xlsx` to official SheetJS CDN release `0.20.3` (resolving advisories present in npm's legacy `0.18.5`).
- Added CSV formula-injection neutralization and loopback-only static file path boundary enforcement.
- Enforced strict no-official-workbook repository hygiene via `.gitignore` and CI checks.

### Verification Notes
- Verified read-only against external official Shopee workbooks (`20260604` and `V2.0 20260908`), confirming MY/TH/AR/KH/VN diffs, cached formula errors (`#N/A`, `#VALUE!`, `#REF!`), and API discrepancy detection (MY sea shipping buyer fee lag & missing API channels). No official workbooks are included in this repository.
