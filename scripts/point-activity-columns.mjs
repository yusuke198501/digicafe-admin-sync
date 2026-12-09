export const POINT_ACTIVITY_HEADERS = ['男性ログイン付与Pt', '男性消費Pt'];
const POINT_BALANCE_HEADERS = ['当日ログイン男性保有Pt','当日ログイン男性のPt保有人数'];

export async function enablePointBalanceColumns(sheets,spreadsheetId,width) {
  if(width>=89){
    const result=await sheets.spreadsheets.values.get({spreadsheetId,range:"'シート8'!CJ1:CK1"});
    return POINT_BALANCE_HEADERS.every((label,i)=>result.data.values?.[0]?.[i]===label);
  }
  if(width!==87)return false;
  const sheetId=1467610996;
  await sheets.spreadsheets.batchUpdate({spreadsheetId,requestBody:{requests:[
    {appendDimension:{sheetId,dimension:'COLUMNS',length:2}},
    {updateCells:{start:{sheetId,rowIndex:0,columnIndex:87},rows:[{values:POINT_BALANCE_HEADERS.map(stringValue=>({userEnteredValue:{stringValue}}))}],fields:'userEnteredValue'}},
  ]}});
  return true;
}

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
