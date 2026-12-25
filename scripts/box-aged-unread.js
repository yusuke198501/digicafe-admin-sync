import {SNAPSHOT_BOXES} from './box-snapshot.js';

export const AGED_UNREAD_URL='https://log.digicafe.jp/admin/backend/marketing?action=get_count_unread';
export const recentUnreadHeaders=SNAPSHOT_BOXES.map(box=>`BOX ${box} 6時間以内の未読`);
export const recentUnreadStart=103; // CZ
const recentUnreadColumns=['CZ','DA','DB','DC','DD','DE','DF','DG','DH'];
export const recentUnreadEndColumn=recentUnreadColumns.at(-1);

function parseCount(value){
 const number=typeof value==='string'&&/^\d+$/.test(value)?Number(value):value;
 return Number.isSafeInteger(number)&&number>=0?number:null;
}

export function parseUnreadWindows(data){
 const response=typeof data==='string'?JSON.parse(data):data;
 const body=typeof response?.body==='string'?JSON.parse(response.body):response?.body;
 if(!body||typeof body!=='object'||Array.isArray(body))throw Error('BOX未読の応答形式を確認できません。');
 const counts=field=>SNAPSHOT_BOXES.map(box=>{
  const entry=Object.hasOwn(body,box)?body[box]:null;
  const count=parseCount(entry?.[field]);
  const total=parseCount(entry?.total);
  return count!==null&&total!==null&&count<=total?count:'';
 });
 const aged=counts('over_24h'),recent=counts('within_6h');
 if([...aged,...recent].every(value=>value===''))throw Error('BOX未読数を確認できません。');
 return {aged,recent};
}

export async function ensureRecentUnreadColumns(sheets,spreadsheetId,width,labels){
 const sheet="'シート8'!";
 const end=recentUnreadStart+recentUnreadHeaders.length;
 const values=sheets.spreadsheets.values;
 if(width>=end){
  const header=labels??(await values.get({spreadsheetId,range:sheet+`CZ1:${recentUnreadEndColumn}1`})).data.values?.[0]??[];
  if(recentUnreadHeaders.every((label,i)=>header[i]===label))return;
 }
 if(width>recentUnreadStart){
  const endColumn=recentUnreadColumns[Math.min(width,end)-recentUnreadStart-1];
  const rows=(await values.get({spreadsheetId,range:sheet+`CZ1:${endColumn}`,valueRenderOption:'FORMULA'})).data.values??[];
  if(rows.some(row=>row.some(value=>value!==''&&value!=null)))throw Error('6時間以内の未読の保存先に既存データがあります。');
 }
 const sheetId=1467610996;
 await sheets.spreadsheets.batchUpdate({spreadsheetId,requestBody:{requests:[
  ...(width<end?[{appendDimension:{sheetId,dimension:'COLUMNS',length:end-width}}]:[]),
  {updateCells:{start:{sheetId,rowIndex:0,columnIndex:recentUnreadStart},rows:[{values:recentUnreadHeaders.map(stringValue=>({userEnteredValue:{stringValue}}))}],fields:'userEnteredValue'}},
 ]}});
}
