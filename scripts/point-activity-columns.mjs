import {pointSpendingLabels} from './gross-sales-report.js';

export const POINT_ACTIVITY_HEADERS = ['男性ログイン付与Pt', '男性消費Pt'];
const POINT_BALANCE_HEADERS = ['当日ログイン男性保有Pt','当日ログイン男性のPt保有人数'];
const paidSpendingHeaders=pointSpendingLabels.map(label=>'有料男性'+(label==='日記コメ'?'日記コメント':label)+'消費Pt');
const sheet="'シート8'!";

export async function storePaidSpending(sheets,spreadsheetId,width,rowNumber,timestamp,points,labels){
  const values=sheets.spreadsheets.values;
  if(width===90){
    const header=await values.get({spreadsheetId,range:sheet+'CL1'});
    if(header.data.values?.[0]?.[0]!=='入金明細集計')throw Error('シート8のCL列を確認できません。');
    const sheetId=1467610996;
    await sheets.spreadsheets.batchUpdate({spreadsheetId,requestBody:{requests:[
      {appendDimension:{sheetId,dimension:'COLUMNS',length:paidSpendingHeaders.length}},
      {updateCells:{start:{sheetId,rowIndex:0,columnIndex:90},rows:[{values:paidSpendingHeaders.map(stringValue=>({userEnteredValue:{stringValue}}))}],fields:'userEnteredValue'}},
    ]}});
  }else{
    if(width<95)throw Error('シート8の利用項目別Ptの列幅を確認できません。');
    const columns=labels??(await values.get({spreadsheetId,range:sheet+'CM1:CQ1'})).data.values?.[0]??[];
    if(paidSpendingHeaders.some((label,i)=>columns[i]!==label))
      throw Error('シート8の利用項目別Ptの列名が一致しません。');
  }
  const stamp=await values.get({spreadsheetId,range:sheet+`A${rowNumber}`,valueRenderOption:'UNFORMATTED_VALUE'});
  if(stamp.data.values?.[0]?.[0]!==timestamp)throw Error('利用項目別Ptの対象行が移動しました。');
  const range=sheet+`CM${rowNumber}:CQ${rowNumber}`;
  const result=await values.update({spreadsheetId,range,valueInputOption:'RAW',includeValuesInResponse:true,
    responseValueRenderOption:'UNFORMATTED_VALUE',requestBody:{values:[points]}});
  const saved=result.data.updatedData?.values??(await values.get({spreadsheetId,range,valueRenderOption:'UNFORMATTED_VALUE'})).data.values;
  if(points.some((point,i)=>point!==saved?.[0]?.[i]))throw Error('利用項目別Ptの書き込み後の照合に失敗しました。');
  return range;
}

export async function enablePointBalanceColumns(sheets,spreadsheetId,width,labels) {
  if(width>=89){
    const columns=labels??(await sheets.spreadsheets.values.get({spreadsheetId,range:"'シート8'!CJ1:CK1"})).data.values?.[0]??[];
    return POINT_BALANCE_HEADERS.every((label,i)=>columns[i]===label);
  }
  if(width!==87)return false;
  const sheetId=1467610996;
  await sheets.spreadsheets.batchUpdate({spreadsheetId,requestBody:{requests:[
    {appendDimension:{sheetId,dimension:'COLUMNS',length:2}},
    {updateCells:{start:{sheetId,rowIndex:0,columnIndex:87},rows:[{values:POINT_BALANCE_HEADERS.map(stringValue=>({userEnteredValue:{stringValue}}))}],fields:'userEnteredValue'}},
  ]}});
  return true;
}

export async function enablePointActivityColumns(sheets, spreadsheetId, width, labels) {
  if (width >= 87) {
    const columns=labels??(await sheets.spreadsheets.values.get({spreadsheetId,range:"'シート8'!CH1:CI1"})).data.values?.[0]??[];
    return POINT_ACTIVITY_HEADERS.every((label, i) => columns[i] === label);
  }
  if (width !== 85) return false;
  const sheetId = 1467610996;
  await sheets.spreadsheets.batchUpdate({spreadsheetId, requestBody:{requests:[
    {appendDimension:{sheetId, dimension:'COLUMNS', length:2}},
    {updateCells:{start:{sheetId, rowIndex:0, columnIndex:85}, rows:[{values:POINT_ACTIVITY_HEADERS.map(stringValue=>({userEnteredValue:{stringValue}}))}], fields:'userEnteredValue'}},
  ]}});
  return true;
}
