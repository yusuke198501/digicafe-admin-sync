export const POINT_ACTIVITY_HEADERS = ['男性ログイン付与Pt', '男性消費Pt'];

export async function enablePointActivityColumns(sheets, spreadsheetId, width) {
  if (width >= 87) {
    const result = await sheets.spreadsheets.values.get({spreadsheetId, range:"'シート8'!CH1:CI1"});
    return POINT_ACTIVITY_HEADERS.every((label, i) => result.data.values?.[0]?.[i] === label);
  }
  if (width !== 85) return false;
  const sheetId = 1467610996;
  await sheets.spreadsheets.batchUpdate({spreadsheetId, requestBody:{requests:[
    {appendDimension:{sheetId, dimension:'COLUMNS', length:2}},
    {updateCells:{start:{sheetId, rowIndex:0, columnIndex:85}, rows:[{values:POINT_ACTIVITY_HEADERS.map(stringValue=>({userEnteredValue:{stringValue}}))}], fields:'userEnteredValue'}},
  ]}});
  return true;
}
