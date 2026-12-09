import * as cheerio from 'cheerio';
import {tableFor} from './inspect-mailnum-uf.js';
import {parseAbceReceiveTotal} from './box-receive-summary.js';

export const RECEIVE_HOURS_SHEET='_時間帯別受信';
export const RECEIVE_HOURS_HEADERS=['対象日','取得日時','時間別受信集計'];
const replyHeader='時間別やり取り返信集計';
const boxLabels=['A受信','B受信','C受信','E受信'];
const replyLabels=['Aやり取り','Bやり取り','Cやり取り','Eやり取り'];
const compact=value=>String(value??'').replace(/\s+/g,'');
const count=value=>{
 const text=compact(value).replaceAll(',','');
 return /^\d+$/.test(text)&&Number.isSafeInteger(Number(text))?Number(text):null;
};

function reportRows($,title){
 return tableFor($,title).find('tr').toArray().map(row=>$(row).children('th,td').toArray().map(cell=>compact($(cell).text())));
}

function hoursOf(rows,columns){
 const hours=Array(24).fill(null);
 for(const row of rows){
  const match=row[0]?.match(/^(\d{1,2})時$/);
  if(!match)continue;
  const hour=Number(match[1]);
  if(hour>23||hours[hour])throw Error('受信の時間行が重複または範囲外です。');
  hours[hour]=columns.map(column=>count(row[column]));
 }
 if(hours.some(row=>!row))throw Error('受信の24時間分の行がそろっていません。');
 return hours;
}

export function parseReceiveHours(html,date,throughHour){
 if(!Number.isInteger(throughHour)||throughHour<0||throughHour>24)throw Error('受信時間の集計範囲が不正です。');
 const $=cheerio.load(html);
 const accountRows=reportRows($,'UF_MKT系データ(ログインアカウント別/時間毎)');
 if(accountRows[0]?.[1]!=='全体'||accountRows[1]?.[1]!=='やり取り受信')throw Error('全体のやり取り受信列が見つかりません。');
 const all=hoursOf(accountRows,[2]);
 const totalRows=accountRows.filter(row=>row[0]==='合計');
 if(totalRows.length!==1||all.some(([value])=>value===null)||all.reduce((sum,[value])=>sum+value,0)!==count(totalRows[0][2]))
  throw Error('全体受信の時間別件数と合計が一致しません。');
 let boxes=Array.from({length:24},()=>Array(4).fill(null));
 try{
  const folderRows=reportRows($,'UF_MKT系データ(フォルダ別/時間毎)');
  const header=folderRows.find(row=>boxLabels.every(label=>row.includes(label)));
  const cols=boxLabels.map(label=>header?.indexOf(label));
  if(!header||boxLabels.some(label=>header.indexOf(label)!==header.lastIndexOf(label)))throw Error('BOX受信の列が不正です。');
  const hourly=hoursOf(folderRows,cols);
  if(throughHour===24){
   const dailyTotal=parseAbceReceiveTotal(html,date.replaceAll('-','/'));
   if(hourly.some(row=>row.includes(null))||hourly.flat().reduce((sum,value)=>sum+value,0)!==dailyTotal)
    throw Error('A/B/C/Eの受信件数と日別合計が一致しません。');
  }
  boxes=hourly;
 }catch(error){
  console.warn(`WARNING: BOX別の時間帯別受信は未取得です。${error.message}`);
 }
 return all.map((row,hour)=>hour<throughHour?[...row,...boxes[hour]]:null);
}

export function parseReplyHours(html,throughHour){
 if(!Number.isInteger(throughHour)||throughHour<0||throughHour>24)throw Error('返信の集計時間が不正です。');
 const $=cheerio.load(html);
 const accounts=reportRows($,'UF_MKT系データ(ログインアカウント別/時間毎)');
 if(accounts[0]?.[1]!=='全体'||accounts[1]?.[0]!=='やり取り送信')throw Error('全体のやり取り送信列が見つかりません。');
 const all=hoursOf(accounts,[1]);
 const totals=accounts.filter(row=>row[0]==='合計');
 if(totals.length!==1||all.some(([value])=>value===null)||all.reduce((sum,[value])=>sum+value,0)!==count(totals[0][1]))
  throw Error('全体のやり取り送信の時間別件数と合計が一致しません。');
 let boxes=Array.from({length:24},()=>Array(4).fill(null));
 try{
  const folders=reportRows($,'UF_MKT系データ(フォルダ別/時間毎)');
  const header=folders.find(row=>replyLabels.every(label=>row.includes(label)));
  if(!header||replyLabels.some(label=>header.indexOf(label)!==header.lastIndexOf(label)))throw Error('BOXのやり取り送信列が不正です。');
  boxes=hoursOf(folders,replyLabels.map(label=>header.indexOf(label)));
 }catch(error){
  console.warn(`WARNING: BOX別の時間帯別返信は未取得です。${error.message}`);
 }
 return all.map((row,hour)=>hour<throughHour?[...row,...boxes[hour]]:null);
}

export async function prepareReceiveHours(sheets,spreadsheetId,metadata){
 const rangePrefix=`'${RECEIVE_HOURS_SHEET}'!`;
 const tab=metadata.find(sheet=>sheet.properties.title===RECEIVE_HOURS_SHEET)?.properties;
 if(!tab){
  await sheets.spreadsheets.batchUpdate({spreadsheetId,requestBody:{requests:[
   {addSheet:{properties:{title:RECEIVE_HOURS_SHEET,gridProperties:{rowCount:1000,columnCount:4,frozenRowCount:1}}}},
  ]}});
  await sheets.spreadsheets.values.update({spreadsheetId,range:rangePrefix+'A1:C1',valueInputOption:'RAW',requestBody:{values:[RECEIVE_HOURS_HEADERS]}});
 }else if(tab.gridProperties.columnCount===3){
  await sheets.spreadsheets.batchUpdate({spreadsheetId,requestBody:{requests:[
   {appendDimension:{sheetId:tab.sheetId,dimension:'COLUMNS',length:1}},
  ]}});
 }
 const values=(await sheets.spreadsheets.values.get({spreadsheetId,range:rangePrefix+'A1:D'})).data.values??[];
 if(RECEIVE_HOURS_HEADERS.some((header,i)=>values[0]?.[i]!==header))throw Error('時間帯別受信の保存先が不正です。');
 if(values[0][3]!==replyHeader){
  if(values.some(row=>row[3]!==''&&row[3]!=null))throw Error('時間帯別返信の保存先が不正です。');
  await sheets.spreadsheets.values.update({spreadsheetId,range:rangePrefix+'D1',valueInputOption:'RAW',requestBody:{values:[[replyHeader]]}});
 }
 return {rangePrefix,index:values.slice(1)};
}

export async function recordReceiveHours(sheets,spreadsheetId,destination,date,observedAt,hours,replies=null){
 if(!hours.some(row=>row?.[0]!==null&&row?.[0]!==undefined))return;
 const {rangePrefix,index}=destination;
 const rows=index.flatMap(([day],i)=>day===date?[i]:[]);
 if(rows.length>1)throw Error('時間帯別受信の日付が重複しています。');
 const position=rows[0];
 if(position!==undefined&&index[position][1]>observedAt)return;
 const merge=(current,column)=>{
  const stored=index[position]?.[column]??'';
  if(!current)return stored;
  let previous=null;
  try{previous=JSON.parse(stored);}catch{}
  return JSON.stringify(current.map((row,hour)=>row?.map((value,series)=>value??previous?.[hour]?.[series]??null)??previous?.[hour]??null));
 };
 const values=[[date,observedAt,merge(hours,2),merge(replies,3)]];
 if(position!==undefined){
  const row=position+2;
  await sheets.spreadsheets.values.update({spreadsheetId,range:rangePrefix+`A${row}:D${row}`,valueInputOption:'RAW',requestBody:{values}});
  index[position]=values[0];
 }else{
  await sheets.spreadsheets.values.append({spreadsheetId,range:rangePrefix+'A:D',insertDataOption:'INSERT_ROWS',valueInputOption:'RAW',requestBody:{values}});
  index.push(values[0]);
 }
}
