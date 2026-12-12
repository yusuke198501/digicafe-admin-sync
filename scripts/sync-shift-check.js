import { pathToFileURL } from 'node:url';
import { google } from 'googleapis';
import { loginToReport } from './sync-mailnum2.js';
import { networkRetry } from './network-retry.js';
import { sheetsRead } from './sheets-read.js';
import { previousReportDay, parseBroadcastCharacters, locateShiftCheck, buildShiftCheckResult } from './shift-check-results.js';

export async function updateShiftCheck({ sheets, spreadsheetId, day, fetchHtml, dryRun = false }) {
  const metadata = await sheetsRead(() => sheets.spreadsheets.get({ spreadsheetId,
    fields: 'sheets.properties(title,gridProperties(rowCount,columnCount))',
  }));
  const grid = name => metadata.data.sheets.find(s => s.properties.title === name)?.properties.gridProperties;
  const sourceGrid = grid('目標＆振分'), targetGrid = grid('シフトチェック');
  if (!sourceGrid || sourceGrid.columnCount < 106 || !targetGrid || targetGrid.columnCount < 13) throw new Error('集計元または更新先の構成が不正です。');
  const inputs = await sheetsRead(() => sheets.spreadsheets.values.batchGet({ spreadsheetId,
    ranges: [`'目標＆振分'!A1:B${sourceGrid.rowCount}`, `'シフトチェック'!B1:M${targetGrid.rowCount}`], valueRenderOption: 'UNFORMATTED_VALUE',
  }));
  const [sourceDates, destinationRows] = inputs.data.valueRanges.map(r => r.values || []);
  if (!['結果時間','結果送信数','結果受信数'].every((label, i) => [label, `DC${label}`].includes(destinationRows[0]?.[i + 8]))
    || !['結果同報配信数','結果同報配信キャラ数','DC結果同報配信数','DC結果同報配信キャラ数'].includes(destinationRows[0]?.[11])) throw new Error('J〜M列の見出しが変更されています。');
  const layout = locateShiftCheck(sourceDates, destinationRows, day);
  const block = await sheetsRead(() => sheets.spreadsheets.values.get({ spreadsheetId,
    range: `'目標＆振分'!AX${layout.blockRow}:DB${layout.end}`, valueRenderOption: 'UNFORMATTED_VALUE',
  }));
  const cells = await sheetsRead(() => sheets.spreadsheets.get({ spreadsheetId, ranges: [`'シフトチェック'!J${layout.row}:M${layout.row}`],
    fields: 'sheets.data.rowData.values(dataValidation,userEnteredValue)',
  }));
  if (cells.data.sheets?.some(s => s.data?.some(d => d.rowData?.some(r => r.values?.some(c => c.dataValidation))))) throw new Error('更新先に入力規則があります。変更しません。');
  const broadcast = parseBroadcastCharacters(await fetchHtml(day), day);
  const result = buildShiftCheckResult(block.data.values || [], layout, broadcast.total);
  if (dryRun) return { ...result, people: broadcast.people, written: false };
  await sheets.spreadsheets.values.batchUpdate({ spreadsheetId, requestBody: { valueInputOption: 'USER_ENTERED', data: [
    { range: "'シフトチェック'!M1", values: [[destinationRows[0][11].startsWith('DC') ? 'DC結果同報配信キャラ数' : '結果同報配信キャラ数']] },
    { range: result.range, values: result.values },
  ] } });
  const reread = await sheetsRead(() => sheets.spreadsheets.values.get({ spreadsheetId, range: result.range, valueRenderOption: 'UNFORMATTED_VALUE' }));
  if (!result.expected.every((n, i) => reread.data.values?.[0]?.[i] === n)) throw new Error('J〜M列の書込後の照合に失敗しました。再書込は行いません。');
  return { ...result, written: true };
}

async function main() {
  const day = previousReportDay(process.env.REPORT_DATE);
  const spreadsheetId = process.env.PREVIOUS_RESULTS_SPREADSHEET_ID || '11Zoev9Sptv3x6kxx00i8BoVk8jaWPNcKiuJ_oh_xde8';
  const auth = new google.auth.GoogleAuth({ credentials: JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON), scopes: ['https://www.googleapis.com/auth/spreadsheets'] });
  const sheets = google.sheets({ version: 'v4', auth });
  const fetchHtml = async date => {
    const client = await loginToReport();
    const query = new URLSearchParams({ sex: '1', sort: 'times', mail_start: date.iso, mail_end: date.iso,
      code: '', frm: '', created_at_start: date.iso, created_at_end: date.iso, disp_type: '', folder_rcv_source: 'point', account_scope: 'all', sum: '集計' });
    const response = await networkRetry('DC shift check daily report', () => client.get(`https://log.digicafe.jp/partner/mailnum_uf?${query}`));
    if (response.status !== 200) throw new Error(`DC日次集計の取得失敗（HTTP ${response.status}）`);
    return response.data;
  };
  const result = await updateShiftCheck({ sheets, spreadsheetId, day, fetchHtml, dryRun: process.env.SHIFT_CHECK_DRY_RUN === '1' });
  console.log(`${day.iso} DC18名 ${result.range}: 時間=${result.expected[0]}, 送信=${result.expected[1]}, 受信=${result.expected[2]}, 配信キャラ=${result.expected[3]} (${result.written ? '更新・照合済み' : '読取のみ'})`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch(error => {
  console.error(error.message);
  process.exit(1);
});
