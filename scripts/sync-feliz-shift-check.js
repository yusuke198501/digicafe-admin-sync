import { pathToFileURL } from 'node:url';
import { google } from 'googleapis';
import { sheetsRead } from './sheets-read.js';
import { previousReportDay } from './shift-check-results.js';
import { FELIZ_HEADERS, locateFelizShiftCheck, buildFelizShiftCheckResult } from './feliz-shift-check-results.js';

export async function updateFelizShiftCheck({ sheets, spreadsheetId, day, dryRun = false }) {
  const metadata = await sheetsRead(() => sheets.spreadsheets.get({ spreadsheetId,
    fields: 'sheets.properties(title,gridProperties(rowCount,columnCount))',
  }));
  const grid = name => metadata.data.sheets.find(s => s.properties.title === name)?.properties.gridProperties;
  const source = grid('目標＆振分'), target = grid('シフトチェック');
  if (!source || source.columnCount < 106 || !target || target.columnCount < 17) throw new Error('Feliz集計元または更新先の構成が不正です。');
  const inputs = await sheetsRead(() => sheets.spreadsheets.values.batchGet({ spreadsheetId,
    ranges: [`'目標＆振分'!A1:B${source.rowCount}`, `'シフトチェック'!B1:Q${target.rowCount}`], valueRenderOption: 'UNFORMATTED_VALUE',
  }));
  const [dates, destination] = inputs.data.valueRanges.map(r => r.values || []);
  if (destination[0]?.[13] !== FELIZ_HEADERS[0] || destination[0]?.[14] !== FELIZ_HEADERS[1]
    || ![FELIZ_HEADERS[2], 'Feliz結果受信数'].includes(destination[0]?.[15])) throw new Error('O〜Q列の見出しが変更されています。');
  const layout = locateFelizShiftCheck(dates, destination, day);
  const block = await sheetsRead(() => sheets.spreadsheets.values.get({ spreadsheetId,
    range: `'目標＆振分'!A${layout.blockRow}:DB${layout.end}`, valueRenderOption: 'UNFORMATTED_VALUE',
  }));
  const result = buildFelizShiftCheckResult(block.data.values || [], layout);
  const cells = await sheetsRead(() => sheets.spreadsheets.get({ spreadsheetId, ranges: ["'シフトチェック'!O1:Q1", result.range],
    fields: 'sheets.data.rowData.values(dataValidation)',
  }));
  if (cells.data.sheets?.some(s => s.data?.some(d => d.rowData?.some(r => r.values?.some(c => c.dataValidation))))) throw new Error('Feliz更新先に入力規則があります。');
  if (dryRun) return { ...result, written: false };
  await sheets.spreadsheets.values.batchUpdate({ spreadsheetId, requestBody: { valueInputOption: 'USER_ENTERED', data: [
    { range: "'シフトチェック'!O1:Q1", values: [FELIZ_HEADERS] },
    { range: result.range, values: result.values },
  ] } });
  const verified = await sheetsRead(() => sheets.spreadsheets.values.get({ spreadsheetId, range: result.range, valueRenderOption: 'UNFORMATTED_VALUE' }));
  if (!result.expected.every((n, i) => verified.data.values?.[0]?.[i] === n)) throw new Error('O〜Q列の書込後の照合に失敗しました。再書込は行いません。');
  return { ...result, written: true };
}

async function main() {
  const day = previousReportDay(process.env.REPORT_DATE);
  const spreadsheetId = process.env.PREVIOUS_RESULTS_SPREADSHEET_ID || '11Zoev9Sptv3x6kxx00i8BoVk8jaWPNcKiuJ_oh_xde8';
  const auth = new google.auth.GoogleAuth({ credentials: JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON), scopes: ['https://www.googleapis.com/auth/spreadsheets'] });
  const sheets = google.sheets({ version: 'v4', auth });
  const result = await updateFelizShiftCheck({ sheets, spreadsheetId, day, dryRun: process.env.SHIFT_CHECK_DRY_RUN === '1' });
  console.log(`${day.iso} Feliz11名 ${result.range}: 時間=${result.expected[0]}, 送信=${result.expected[1]}, グロス=${result.expected[2]} (${result.written ? '更新・照合済み' : '読取のみ'})`);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch(error => {
  console.error(error.message); process.exit(1);
});
