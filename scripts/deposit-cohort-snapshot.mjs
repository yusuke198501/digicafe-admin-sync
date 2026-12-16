import {google} from 'googleapis';
import {pathToFileURL} from 'node:url';
import axios from 'axios';
import {cohortSalesUrl,parseCohortSalesReport} from './sync-sheet8.js';
import {createPartnerReportPool,safeFetchFailure} from './partner-report-pool.js';
import {pointReportUrl} from './daily-point-spending.mjs';
import {parseGrossSales,parseSponsorSales} from './gross-sales-report.js';

const title='_登録時期別入金';
const headers=['取得日時','新規入金額','既存入金額','スポンサー決済額','当月登録入金額','前月登録入金額'];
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
   const [,amount]=parseCohortSalesReport(await fetch(url.href),url.searchParams,{allowBlank:true,unfilteredRegistration:!registration});
   if(!Number.isSafeInteger(amount)||amount<0)throw Error('入金額を確認できません。');
   return amount;
  }catch(error){
   console.warn(`入金集計 ${date} ${['当月','前月','既存','全体'][index]}: ${failureReason(error)}`);
   throw error;
  }
 };
 const [currentMonth,previousMonth]=await Promise.all(scopes.slice(0,2).map(readScope));
 const [existing,total]=await Promise.all(scopes.slice(2).map((scope,i)=>readScope(scope,i+2)));
 const recent=currentMonth+previousMonth;
 if(recent+existing!==total)
  throw Error('当月・前月・既存の合計が入金集計と一致しません。');
 return {recent,existing,total,currentMonth,previousMonth};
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
 const rows=(await sheets.values.get({spreadsheetId,range:prefix+'A1:F',valueRenderOption:'UNFORMATTED_VALUE'})).data.values??[];
 if(rows.length&&headers.some((header,i)=>header!==rows[0]?.[i]&&
  (i<3||rows.some(row=>row[i]!==undefined&&row[i]!==''))))throw Error('登録時期別入金の保存先が一致しません。');
 if(headers.some((header,i)=>header!==rows[0]?.[i]))await sheets.values.update({spreadsheetId,range:prefix+'A1:F1',valueInputOption:'RAW',requestBody:{values:[headers]}});
 const positions=new Map(rows.slice(1).map(([stamp],i)=>[stamp,i+2]));
 for(const {stamp,recent,existing,sponsor,currentMonth,previousMonth} of records){
  const values=[[stamp,recent,existing,sponsor,currentMonth,previousMonth]];
  const requestBody={values};
  const index=positions.get(stamp);
  const response=index
   ?await sheets.values.update({spreadsheetId,range:prefix+'A'+index+':F'+index,valueInputOption:'RAW',includeValuesInResponse:true,responseValueRenderOption:'UNFORMATTED_VALUE',requestBody})
   :await sheets.values.append({spreadsheetId,range:prefix+'A1:F',valueInputOption:'RAW',insertDataOption:'INSERT_ROWS',includeValuesInResponse:true,responseValueRenderOption:'UNFORMATTED_VALUE',requestBody});
  const saved=(response.data.updates??response.data).updatedData?.values;
  if(JSON.stringify(saved)!==JSON.stringify(values))throw Error('登録時期別入金の書き込み後の照合に失敗しました。');
 }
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
 const pool=createPartnerReportPool({account:process.env.LOG_ACCOUNT,password:process.env.LOG_PASSWORD,size:2,deadline:Date.now()+(historical?235000:95000)});
 const rows=[],missing=[];
 for(const date of dates){
  try{
   const [amounts,report]=await Promise.all([
    depositAmounts(fetchReport,date).catch(async error=>{
     if(date!==today)throw error;
     return depositAmounts(fetchReport,date);
    }),
    pool.get(pointReportUrl('https://log.digicafe.jp/partner/',date)),
   ]);
   const sponsor=parseSponsorSales(report,date),gross=parseGrossSales(report,{iso:date});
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
