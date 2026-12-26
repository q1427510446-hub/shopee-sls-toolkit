import { parseShopeeWorkbook } from '../src/core/excel-parser.js';

self.onmessage = async ({ data: { file, runHealthCheck } }) => {
  try {
    const workbook = parseShopeeWorkbook(await file.arrayBuffer(), { fileName: file.name, runHealthCheck });
    self.postMessage({ workbook });
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
