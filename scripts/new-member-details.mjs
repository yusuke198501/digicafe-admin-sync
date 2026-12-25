import * as cheerio from 'cheerio';
import {google} from 'googleapis';
import {pathToFileURL} from 'node:url';
import {memberListHeading} from './member-list-heading.mjs';
import {createPartnerReportPool,safeFetchFailure} from './partner-report-pool.js';
import {cohortListUrl,parseCohortMembers,parseSenderHistory,senderHistoryUrl} from './user-retention.mjs';
import {jstTimestamp} from './sync-sheet8.js';

const headers=['登録日','観測日時','会員ID','広告コード','最終ログイン','送信経験','課金履歴','年確済み人数'];
const endpoint='https://log.digicafe.jp/partner/list';
const addDay=day=>new Date(Date.parse(day+'T00:00:00Z')+86400000).toISOString().slice(0,10);
const missing=value=>/^(?:[―—－–-]|なし|未ログイン|未送信)?$/.test(value);

function loginTimestamp(raw){
 const value=raw.normalize('NFKC').trim();
 if(missing(value))return '';
 const match=value.match(/^(\d{4})[-/](\d{2})[-/](\d{2})\s*(?:\([日月火水木金土](?:曜(?:日)?)?\)\s*)?([01]?\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/);
 if(!match)return '';
 const [,year,month,day,hour,minute,second='00']=match;
 return `${year}-${month}-${day} ${hour.padStart(2,'0')}:${minute}:${second}`;
}

export async function loadMemberSendHistory(from,to,day){
 try{
  const response=await fetch(senderHistoryUrl(from,to,day),{redirect:'error',signal:AbortSignal.timeout(65_000)});
  if(!response.ok)throw Error('送信明細の取得に失敗しました。');
  return parseSenderHistory(await response.text(),from,to,day);
 }catch{
  console.warn('Verified member detail: complete send history unavailable.');
  return null;
 }
}

export function parseVerifiedDetails(html,from,to,senders){
 return parseMemberDetails(html,parseCohortMembers(html,from,to,true),senders);
}

export function parseMemberDetails(html,members,senders){
 const indexed=new Map(members.map(member=>[member.id,member]));
 if(!indexed.size)return [];
 const $=cheerio.load(html);
 const table=$('table').filter((_,item)=>$(item).find('tr').first().text().includes('保持Pt'));
 const labels=table.find('tr').first().children('th,td').map((_,item)=>memberListHeading($(item).text())).get();
 const indexes=['ユーザID','ログイン日時','最終送信','課金履歴'].map(label=>labels.indexOf(label));
 if(indexes.some(index=>index<0))throw Error('会員明細の表示項目を確認できません。');
 const details=[];
 for(const row of table.find('tr').slice(1).toArray()){
  const cells=$(row).children('td');
  if(cells.length!==labels.length)continue;
  const [id,login,send,payment]=indexes.map(index=>cells.eq(index).text().normalize('NFKC').trim());
  const member=indexed.get(id);
  if(!member||member.code===undefined)throw Error('会員明細に対応する広告コードを確認できません。');
  const paid=payment==='あり'?true:payment==='なし'?false:'';
  const sent=member.send||senders?.has(id)?true:senders&&missing(send)?false:'';
  details.push({id,day:member.registered,code:member.code??'',login:loginTimestamp(login),sent,paid});
 }
 if(details.length!==indexed.size)throw Error('会員明細と対象人数が一致しません。');
 return details;
}

export function memberDetailsGrid(details,from,to,observed,kind='verified'){
 const groups=new Map();
 for(let day=from;day<=to;day=addDay(day))groups.set(day,[]);
 for(const member of details){
  const group=groups.get(member.day);
  if(!group)throw Error('会員明細の登録日が対象外です。');
  const row=[member.day,observed,member.id,member.code,member.login,member.sent,member.paid];
  if(kind==='broadcast')row.push('',member.replied,member.verified);
  if(kind==='payment')row.push('',member.paymentFrequency);
  if(kind==='login'||kind==='login-live'||kind==='retention')row.push('',member.loggedIn??'',member.verified);
  if(kind==='login-live')row.push(member.retained);
  group.push(row);
 }
 const columns=kind==='broadcast'?[...headers.slice(0,7),'同報受信人数','同報返信','年齢確認済み']:
  kind==='verified'?headers:kind==='payment'?[...headers.slice(0,7),'会員数','課金回数区分']:[...headers.slice(0,7),'会員数','当日ログイン','年齢確認済み'];
 if(kind==='login-live')columns.push('定着済み');
 return [columns,...[...groups].flatMap(([day,members])=>{
  const marker=[day,observed,'','','','','',members.length];
  if(kind==='broadcast')marker.push('',true);
  return [marker,...members];
 })];
}

export async function writeMemberDetails(sheets,book,details,from,to,observed,kind='verified'){
 if(!book)return;
 const month=from.slice(0,7);
 if(month!==to.slice(0,7))throw Error('月をまたぐ会員明細は分けて保存してください。');
 const title=kind==='verified'?month:kind+'-'+month;
 const grid=memberDetailsGrid(details,from,to,observed,kind);
 const [columns]=grid;
 const lastColumn=String.fromCharCode(64+columns.length);
 const {data:meta}=await sheets.spreadsheets.get({spreadsheetId:book,fields:'sheets(properties(sheetId,title,gridProperties))'});
 const tab=meta.sheets?.find(sheet=>sheet.properties.title===title)?.properties;
 const sheetId=tab?.sheetId??Number(({verified:'18',broadcast:'21',login:'22','login-live':'23',retention:'24',payment:'25'})[kind]+month.replace('-',''));
 const currentLastColumn=tab?String.fromCharCode(64+Math.min(tab.gridProperties.columnCount,columns.length)):lastColumn;
 const prior=tab?(await sheets.spreadsheets.values.get({spreadsheetId:book,range:`'${title}'!A1:${currentLastColumn}${tab.gridProperties.rowCount}`,valueRenderOption:'UNFORMATTED_VALUE'})).data.values??[]:[];
 if(prior.length&&!columns.every((header,index)=>prior[0]?.[index]===header||
  ((kind==='broadcast'&&index===9||kind==='login-live'&&index===10)&&prior[0]?.[index]===undefined)))
  throw Error('会員明細の保存先を確認できません。');
 if(prior.some(row=>row[0]>=from&&row[0]<=to&&row[1]>observed))throw Error('取得済みの会員明細の方が新しい状態です。');
 const rows=[columns,...[...prior.slice(1).filter(row=>row[0]<from||row[0]>to),...grid.slice(1)].sort((a,b)=>a[0].localeCompare(b[0]))];
 const lastRow=Math.max(rows.length,prior.length);
 const requests=[];
 if(!tab)requests.push({addSheet:{properties:{title,sheetId,gridProperties:{rowCount:lastRow,columnCount:columns.length,frozenRowCount:1}}}});
 else if(tab.gridProperties.rowCount<lastRow)requests.push({appendDimension:{sheetId,dimension:'ROWS',length:lastRow-tab.gridProperties.rowCount}});
 if(tab&&tab.gridProperties.columnCount<columns.length)
  requests.push({appendDimension:{sheetId,dimension:'COLUMNS',length:columns.length-tab.gridProperties.columnCount}});
 requests.push({updateCells:{range:{sheetId,startRowIndex:0,endRowIndex:lastRow,startColumnIndex:0,endColumnIndex:columns.length},fields:'userEnteredValue',
  rows:rows.map(row=>({values:row.map(value=>({userEnteredValue:typeof value==='number'?{numberValue:value}:typeof value==='boolean'?{boolValue:value}:{stringValue:value}}))}))}});
 await sheets.spreadsheets.batchUpdate({spreadsheetId:book,requestBody:{requests}});
 const result=await sheets.spreadsheets.values.get({spreadsheetId:book,range:`'${title}'!A1:${lastColumn}${lastRow}`,valueRenderOption:'UNFORMATTED_VALUE'});
 const trim=row=>{const end=row.findLastIndex(value=>value!==''&&value!=null);return row.slice(0,end+1);};
 if(JSON.stringify((result.data.values??[]).map(trim))!==JSON.stringify(rows.map(trim)))throw Error('会員明細を保存後に照合できませんでした。');
 console.log(`${kind} member details: ${from} to ${to}; ${details.length} records.`);
}

async function main(){
 const book=process.env.DC_MEMBER_DETAILS_SPREADSHEET_ID;
 if(!book)throw Error('会員明細の保存先が未設定です。');
 const today=jstTimestamp(new Date()).slice(0,10);
 const from=today.slice(0,7)+'-01';
 const pool=createPartnerReportPool({account:process.env.LOG_ACCOUNT,password:process.env.LOG_PASSWORD,deadline:Date.now()+135000,log:()=>{}});
 const form=await pool.get(endpoint);
 const [html,senders]=await Promise.all([pool.get(cohortListUrl(form,from,today,true)),loadMemberSendHistory(from,today,today)]);
 const details=parseVerifiedDetails(html,from,today,senders);
 const observed=jstTimestamp(new Date());
 if(observed.slice(0,10)!==today)throw Error('取得中に日付が変わりました。');
 const auth=new google.auth.GoogleAuth({credentials:JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON),scopes:['https://www.googleapis.com/auth/spreadsheets']});
 await writeMemberDetails(google.sheets({version:'v4',auth}),book,details,from,today,observed);
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(error=>{
 console.error('Verified member detail collection failed:',safeFetchFailure(error));
 process.exitCode=1;
});
