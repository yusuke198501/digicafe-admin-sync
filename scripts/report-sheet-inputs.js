import { sheetsRead } from './sheets-read.js';

const text = value => String(value ?? '').trim();
const normalize = value => text(value).replace(/[\s_]/g, '');
const quote = title => `'${title.replace(/'/g, "''")}'`;

export async function loadReportSheetInputs(sheets, spreadsheetId, sheetNames, idMapCandidates) {
  const metadata = await sheetsRead(() => sheets.spreadsheets.get({
    spreadsheetId, fields: 'sheets.properties(title)',
  }, { retry: false }));
  const titles = (metadata.data.sheets ?? []).map(sheet => sheet.properties?.title).filter(Boolean);
  const idMapSheet = titles.find(title => idMapCandidates.some(candidate => normalize(candidate) === normalize(title)));
  if (!idMapSheet) throw new Error(`名前・ID対応表が見つかりません。確認済みタブ: ${titles.join(', ')}`);
  for (const title of sheetNames) {
    if (!titles.includes(title)) throw new Error(`更新先シートが見つかりません: ${title}`);
  }
  // One request for the name map and all destinations; use only this run's snapshot.
  const response = await sheetsRead(() => sheets.spreadsheets.values.batchGet({
    spreadsheetId,
    ranges: [`${quote(idMapSheet)}!A:B`, ...sheetNames.map(title => `${quote(title)}!A:BF`)],
    valueRenderOption: 'FORMATTED_VALUE',
  }, { retry: false }));
  const ranges = response.data.valueRanges;
  if (!Array.isArray(ranges) || ranges.length !== sheetNames.length + 1) {
    throw new Error('対応表・振分表の一括読み取り結果が不完全です。');
  }
  const nameToId = new Map((ranges[0].values ?? []).slice(1)
    .filter(row => row[0] && row[1]).map(row => [text(row[1]), text(row[0])]));
  const valuesBySheet = new Map(sheetNames.map((title, index) => [title, ranges[index + 1].values ?? []]));
  return { nameToId, valuesBySheet };
}
