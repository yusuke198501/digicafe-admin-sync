import {google} from 'googleapis';
import {pathToFileURL} from 'node:url';
import axios from 'axios';
import * as cheerio from 'cheerio';
import {cohortSalesUrl,parseCohortSalesReport} from './sync-sheet8.js';
import {createPartnerReportPool,safeFetchFailure} from './partner-report-pool.js';
import {pointReportUrl} from './daily-point-spending.mjs';
import {parseGrossSales,parseSponsorSales} from './gross-sales-report.js';
import {fetchDepositLedger} from './payment-points.js';
import {leaveUrl,parseMaleDepartureRows} from './voluntary-leaves.js';

const title='_登録時期別入金';
const headers=['取得日時','新規入金額','既存入金額','スポンサー決済額','当月登録入金額','前月登録入金額','当月登録入金者数','前月登録入金者数','既存入金者数'];
const shift=(day,n)=>new Date(Date.parse(day+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
const valid=day=>/^\d{4}-\d\d-\d\d$/.test(day)&&Number.isFinite(Date.parse(day))&&shift(day,0)===day;
const jstNow=()=>new Date(Date.now()+9*3600000).toISOString().slice(0,19).replace('T',' ');
const failureReason=error=>/^[ぁ-んァ-ン一-龯・、。]+$/.test(error?.message??'')?error.message:safeFetchFailure(error);

export function registrationSplit(day){
 const month=new Date(day+'T00:00:00Z');
 month.setUTCDate(1);
 const currentStart=month.toISOString().slice(0,10);
 month.setUTCMonth(month.getUTCMonth()-1);
 const first=month.toISOString().slice(0,10);
 return {first,before:shift(first,-1),currentStart,previousEnd:shift(currentStart,-1)};
}

async function depositAmounts(fetch,day){
 const {first,before,currentStart,previousEnd}=registrationSplit(day);
 const scopes=[[currentStart,day],[first,previousEnd],['1900-01-01',before],null];
 const readScope=async(registration,index)=>{
  try{
   const url=new URL(cohortSalesUrl(day));
   if(registration){
    url.searchParams.set('reg_start',registration[0]);
    url.searchParams.set('reg_end',registration[1]);
   }else{
    url.searchParams.delete('reg_flg');
   }
   const html=await fetch(url.href);
   const [payers,amount]=parseCohortSalesReport(html,url.searchParams,{allowBlank:true,unfilteredRegistration:!registration});
   if(!Number.isSafeInteger(amount)||amount<0)throw Error('入金額を確認できません。');
   return {amount,payers,html};
  }catch(error){
   console.warn(`入金集計 ${day} ${['当月','前月','既存','全体'][index]}: ${failureReason(error)}`);
   throw error;
  }
 };
 const [currentReport,previousReport]=await Promise.all(scopes.slice(0,2).map(readScope));
 const {amount:currentMonth,payers:currentPayers}=currentReport;
 const {amount:previousMonth,payers:previousPayers}=previousReport;
 const [existingReport,report]=await Promise.all(scopes.slice(2).map((scope,i)=>readScope(scope,i+2)));
 const {amount:existing,payers:existingPayers}=existingReport;
 const total=report.amount;
 const recent=currentMonth+previousMonth;
 if(recent+existing!==total||currentPayers+previousPayers+existingPayers!==report.payers)
  throw Error('当月・前月・既存の人数または金額が入金集計と一致しません。');
 return {amounts:{recent,existing,total,currentMonth,previousMonth,payerCounts:{currentMonth:currentPayers,previousMonth:previousPayers,existing:existingPayers}},report,reports:[currentReport,previousReport,existingReport]};
}

function listedPayers({html,payers,amount}){
 const $=cheerio.load(html);
 const grid=$('table').filter((_,table)=>$(table).find('tr').first().children('th,td').first().text().trim()==='ユーザID');
 if(grid.length>1||(!grid.length&&payers>0))throw Error('課金レポートの明細が確認できません。');
 const ids=new Set();
 let sum=0;
 for(const row of grid.find('tr').slice(1).toArray()){
  const cells=$(row).children('th,td'),id=cells.eq(0).text().trim();
  const paid=cells.eq(1).text().replace(/[\s,¥￥円]/g,'');
  if(!/^\d+$/.test(id)||ids.has(id)||!/^\d+$/.test(paid))throw Error('課金レポートの明細が不正です。');
  ids.add(id);
  sum+=Number(paid);
 }
 if(ids.size!==payers||sum!==amount)throw Error('課金レポートの件数か金額が一致しません。');
 return ids;
}

export function includeDepartedDeposits(amounts,day,payments,departures){
 const {currentStart,first}=registrationSplit(day);
 const byId=new Map(departures.map(record=>[record.id,record]));
 const additions={currentMonth:0,previousMonth:0,existing:0};
 const departedPayers={currentMonth:new Set(),previousMonth:new Set(),existing:new Set()};
 for(const payment of payments){
  const record=byId.get(payment.uid);
  if(!record||!valid(record.registrationDate)||record.registrationDate>day||record.leftAt.slice(0,16)<payment.stamp.slice(0,16))
   throw Error('退会者の入金日と登録日を確認できません。');
  const group=record.registrationDate>=currentStart?'currentMonth':record.registrationDate>=first?'previousMonth':'existing';
  additions[group]+=payment.amount;
  if(payment.amount>0)departedPayers[group].add(payment.uid);
 }
 const currentMonth=amounts.currentMonth+additions.currentMonth;
 const previousMonth=amounts.previousMonth+additions.previousMonth;
 const existing=amounts.existing+additions.existing;
 const recent=currentMonth+previousMonth;
 const payerCounts=amounts.payerCounts&&Object.fromEntries(Object.entries(departedPayers).map(([key,ids])=>[key,amounts.payerCounts[key]+ids.size]));
 return {...amounts,existing,recent,total:existing+recent,currentMonth,previousMonth,...(payerCounts&&{payerCounts})};
}

export async function reconcileDeposits({amounts,report},ledger,day,today,fetchDepartures){
 const ledgerTotal=ledger.reduce((sum,payment)=>sum+payment.amount,0);
 const departed=ledger.filter(payment=>payment.departed);
 if(!departed.length)return amounts;
 const active=listedPayers(report);
 const missing=departed.filter(payment=>!active.has(payment.uid));
 if(!missing.length)return amounts;
 const pending=new Set(missing.map(payment=>payment.uid)),departures=[];
 for(let date=day;date<=today&&pending.size;date=shift(date,1)){
  for(const row of await fetchDepartures(date)){
   if(pending.delete(row.id))departures.push(row);
  }
 }
 const corrected=includeDepartedDeposits(amounts,day,missing,departures);
 if(corrected.total>ledgerTotal)throw Error('退会者を含む金額が入金明細を超えています。');
 console.log(JSON.stringify({departedDeposits:{date:day,transactions:missing.length,payers:departures.length,
  restored:corrected.total-amounts.total,matchedLedger:corrected.total===ledgerTotal}}));
 return corrected;
}

async function saveRows(records){
 const spreadsheetId=process.env.SPREADSHEET_ID;
 const auth=new google.auth.GoogleAuth({credentials:JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON),scopes:['https://www.googleapis.com/auth/spreadsheets']});
 const sheets=google.sheets({version:'v4',auth}).spreadsheets;
 const metadata=(await sheets.get({spreadsheetId,fields:'sheets.properties(title,sheetId,gridProperties(columnCount))'})).data;
 const prefix="'"+title+"'!";
 const tab=metadata.sheets?.find(tab=>tab.properties.title===title)?.properties;
 if(!tab){
  await sheets.batchUpdate({spreadsheetId,requestBody:{requests:[
   {addSheet:{properties:{title,gridProperties:{columnCount:headers.length,rowCount:1000,frozenRowCount:1}}}},
  ]}});
 }else if(tab.gridProperties.columnCount<headers.length){
  await sheets.batchUpdate({spreadsheetId,requestBody:{requests:[
   {appendDimension:{sheetId:tab.sheetId,dimension:'COLUMNS',length:headers.length-tab.gridProperties.columnCount}},
  ]}});
 }
 const rows=(await sheets.values.get({spreadsheetId,range:prefix+'A1:I',valueRenderOption:'UNFORMATTED_VALUE'})).data.values??[];
 if(rows.length&&headers.some((header,i)=>header!==rows[0]?.[i]&&
  (i<3||rows.some(row=>row[i]!==undefined&&row[i]!==''))))throw Error('登録時期別入金の保存先が一致しません。');
 if(headers.some((header,i)=>header!==rows[0]?.[i]))await sheets.values.update({spreadsheetId,range:prefix+'A1:I1',valueInputOption:'RAW',requestBody:{values:[headers]}});
 const positions=new Map(rows.slice(1).map(([stamp],i)=>[stamp,i+2]));
 for(const {stamp,recent,existing,sponsor,currentMonth,previousMonth,payerCounts} of records){
  const values=[[stamp,recent,existing,sponsor,currentMonth,previousMonth,payerCounts.currentMonth,payerCounts.previousMonth,payerCounts.existing]];
  const requestBody={values};
  const index=positions.get(stamp);
  const response=index
   ?await sheets.values.update({spreadsheetId,range:prefix+'A'+index+':I'+index,valueInputOption:'RAW',includeValuesInResponse:true,responseValueRenderOption:'UNFORMATTED_VALUE',requestBody})
   :await sheets.values.append({spreadsheetId,range:prefix+'A1:I',valueInputOption:'RAW',insertDataOption:'INSERT_ROWS',includeValuesInResponse:true,responseValueRenderOption:'UNFORMATTED_VALUE',requestBody});
  const saved=(response.data.updates??response.data).updatedData?.values;
  if(JSON.stringify(saved)!==JSON.stringify(values))throw Error('登録時期別入金の書き込み後の照合に失敗しました。');
 }
}

async function recoverPayerCounts(day,today,deposit,ledger,fetchDepartures){
 const partition=new Map();
 deposit.reports.forEach((report,group)=>{
  for(const id of listedPayers(report)){
   if(partition.has(id))throw Error('登録時期別に入金者が重複しています。');
   partition.set(id,group);
  }
 });
 const missing=new Set(ledger.filter(entry=>entry.departed&&!partition.has(entry.uid)).map(entry=>entry.uid));
 const {first,currentStart}=registrationSplit(day);
 for(let date=day;date<=today&&missing.size;date=shift(date,1)){
  for(const row of await fetchDepartures(date)){
   if(!missing.delete(row.id))continue;
   if(!valid(row.registrationDate)||row.registrationDate>day)throw Error('退会者の登録日を確認できません。');
   partition.set(row.id,row.registrationDate>=currentStart?0:row.registrationDate>=first?1:2);
  }
 }
 if(missing.size)throw Error('退会者の登録日を確認できません。');
 const scoped=ledger.filter(entry=>partition.has(entry.uid)&&entry.amount>0).map(entry=>({...entry,group:partition.get(entry.uid)}));
 const cumulative=(minute,inclusive)=>{
  const amounts=[0,0,0],payers=[new Set(),new Set(),new Set()];
  for(const entry of scoped){
   const stamp=entry.stamp.slice(0,16);
   if(stamp>minute||(!inclusive&&stamp===minute))continue;
   amounts[entry.group]+=entry.amount;
   payers[entry.group].add(entry.uid);
  }
  return {amounts,counts:payers.map(ids=>ids.size)};
 };
 const auth=new google.auth.GoogleAuth({credentials:JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON),scopes:['https://www.googleapis.com/auth/spreadsheets']});
 const sheets=google.sheets({version:'v4',auth}).spreadsheets;
 const spreadsheetId=process.env.SPREADSHEET_ID,prefix="'"+title+"'!";
 const {data}=await sheets.values.get({spreadsheetId,range:prefix+'A1:I',valueRenderOption:'UNFORMATTED_VALUE'});
 const values=data.values??[];
 if(!headers.every((header,i)=>values[0]?.[i]===header))throw Error('登録時期別入金の列を照合できません。');
 const final=values.find(row=>row[0]===day+' 23:59:59');
 const end=cumulative(day+' 23:59',true);
 if(!final||!end.amounts.every((amount,i)=>amount===final[[4,5,2][i]]&&end.counts[i]===final[i+6]))
  throw Error('終了時点の区分別入金人数と金額が明細と一致しません。');
 const updates=[],comparison=[];
 values.forEach((row,i)=>{
  if(!row[0]?.startsWith(day+' ')||row[6]!==undefined)return;
  const minute=row[0].slice(0,16);
  const matched=[cumulative(minute,true),cumulative(minute,false)].find(sample=>sample.amounts.every((amount,index)=>amount===row[[4,5,2][index]]));
  if(!matched)return;
  updates.push({range:prefix+'G'+(i+1)+':I'+(i+1),values:[matched.counts]});
  comparison.push({minute:minute.slice(11),payers:matched.counts});
 });
 if(updates.length){
  const {data:written}=await sheets.values.batchUpdate({spreadsheetId,requestBody:{valueInputOption:'RAW',includeValuesInResponse:true,responseValueRenderOption:'UNFORMATTED_VALUE',data:updates}});
  if(updates.some((update,i)=>JSON.stringify(update.values)!==JSON.stringify(written.responses?.[i]?.updatedData?.values)))
   throw Error('入金人数の保存後の照合に失敗しました。');
 }
 console.log(JSON.stringify({recoveredPayerCounts:{day,updated:updates.length,comparison}}));
}

async function main(){
 const mode=process.env.DEPOSIT_COHORT_SNAPSHOT;
 const snapshot=process.env.DEPOSIT_SNAPSHOT_TIMESTAMP;
 const today=jstNow().slice(0,10);
 const historical=mode?.includes(':');
 const [from,to]=historical?mode.split(':'):[];
 if(historical&&(!valid(from)||!valid(to)||from>to||to>=today||to>=shift(from,14)||mode!==from+':'+to))
  throw Error('入金を集計する期間が不正です。');
 const day=!mode||mode==='latest'?today:mode;
 const snapshotDay=snapshot?.slice(0,10);
 const target=mode?day:snapshotDay;
 if(!historical&&(!valid(target)||target>today))throw Error('入金を集計する日付が不正です。');
 const dates=historical?[]:mode==='latest'?[shift(today,-1),today]:[target];
 if(historical)for(let date=from;date<=to;date=shift(date,1))dates.push(date);
 const fetchReport=async url=>(await axios.get(url,{timeout:28000,maxRedirects:0,headers:{'User-Agent':'Mozilla/5.0'}})).data;
 const departureDays=new Map();
 const fetchDepartures=date=>{
  if(!departureDays.has(date))departureDays.set(date,fetchReport(leaveUrl(date)).then(html=>parseMaleDepartureRows(html,date)));
  return departureDays.get(date);
 };
 if(mode==='2026-12-18'){
  const [deposit,ledger]=await Promise.all([depositAmounts(fetchReport,mode),fetchDepositLedger(mode+' 23:59:59',process.env.ADMIN_DIGICAFE_USERNAME,process.env.ADMIN_DIGICAFE_PASSWORD)]);
  await recoverPayerCounts(mode,today,deposit,ledger,fetchDepartures);
  return;
 }
 const pool=createPartnerReportPool({account:process.env.LOG_ACCOUNT,password:process.env.LOG_PASSWORD,size:2,deadline:Date.now()+(historical?235000:95000)});
 const rows=[],missing=[];
 for(const date of dates){
  try{
   const [deposits,report,ledger]=await Promise.all([
    depositAmounts(fetchReport,date).catch(async error=>{
     if(date!==today)throw error;
     return depositAmounts(fetchReport,date);
    }),
    pool.get(pointReportUrl('https://log.digicafe.jp/partner/',date)),
    fetchDepositLedger(date+' 23:59:59',process.env.ADMIN_DIGICAFE_USERNAME,process.env.ADMIN_DIGICAFE_PASSWORD),
   ]);
   const sponsor=parseSponsorSales(report,date),gross=parseGrossSales(report,{iso:date});
   const amounts=await reconcileDeposits(deposits,ledger,date,today,fetchDepartures);
   const current=jstNow();
   if(current.slice(0,10)!==today)throw Error('取得中に日付が変わりました。');
   rows.push({stamp:date===today?current:date+' 23:59:59',...amounts,sponsor,gross});
  }catch(error){
   if(!historical)throw error;
   console.warn(`登録時期別入金 ${date}: ${failureReason(error)}`);
   missing.push(date);
  }
 }
 await saveRows(rows);
 for(const row of rows)console.log(JSON.stringify({depositCohorts:row}));
 if(missing.length){console.warn(JSON.stringify({unavailableDates:missing}));process.exitCode=1;}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{await main();}catch(error){
  console.error('登録時期別入金を保存できませんでした。 '+failureReason(error));
  process.exitCode=1;
 }
}
