import {google} from 'googleapis';
import {pathToFileURL} from 'node:url';
import axios from 'axios';
import {cohortSalesUrl,parseCohortSalesReport} from './sync-sheet8.js';

const title='_登録時期別入金';
const headers=['取得日時','新規入金額','既存入金額'];
const shift=(day,n)=>new Date(Date.parse(day+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
const valid=day=>/^\d{4}-\d\d-\d\d$/.test(day)&&Number.isFinite(Date.parse(day))&&shift(day,0)===day;
const jstNow=()=>new Date(Date.now()+9*3600000).toISOString().slice(0,19).replace('T',' ');

export function registrationSplit(day){
 const month=new Date(day+'T00:00:00Z');
 month.setUTCDate(1);
 month.setUTCMonth(month.getUTCMonth()-1);
 const first=month.toISOString().slice(0,10);
 return {first,before:shift(first,-1)};
}

async function depositAmounts(fetch,day){
 const {first,before}=registrationSplit(day);
 const scopes=[[first,day],['1900-01-01',before],null];
 async function bySex(sex){
  return Promise.all(scopes.map(async registration=>{
   const url=new URL(cohortSalesUrl(day));
   url.searchParams.set('sex',sex);
   if(registration){
    url.searchParams.set('reg_start',registration[0]);
    url.searchParams.set('reg_end',registration[1]);
   }else{
    url.searchParams.delete('reg_flg');
   }
   const [,amount]=parseCohortSalesReport(await fetch(url.href),url.searchParams,{allowBlank:true});
   if(!Number.isSafeInteger(amount)||amount<0)throw Error('入金額を確認できません。');
   return amount;
  }));
 }
 const male=await bySex('0'),female=await bySex('1');
 if([male,female].some(([recent,existing,total])=>recent+existing!==total))
  throw Error('新規・既存の合計が入金集計と一致しません。');
 return {recent:male[0]+female[0],existing:male[1]+female[1],total:male[2]+female[2]};
}

async function saveRows(records){
 const spreadsheetId=process.env.SPREADSHEET_ID;
 const auth=new google.auth.GoogleAuth({credentials:JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON),scopes:['https://www.googleapis.com/auth/spreadsheets']});
 const sheets=google.sheets({version:'v4',auth}).spreadsheets;
 const metadata=(await sheets.get({spreadsheetId,fields:'sheets.properties(title)'})).data;
 const prefix="'"+title+"'!";
 if(!metadata.sheets?.some(tab=>tab.properties.title===title)){
  await sheets.batchUpdate({spreadsheetId,requestBody:{requests:[
   {addSheet:{properties:{title,gridProperties:{columnCount:3,rowCount:1000,frozenRowCount:1}}}},
  ]}});
 }
 const rows=(await sheets.values.get({spreadsheetId,range:prefix+'A1:C',valueRenderOption:'UNFORMATTED_VALUE'})).data.values??[];
 if(rows.length&&headers.some((header,i)=>header!==rows[0]?.[i]))throw Error('登録時期別入金の保存先が一致しません。');
 if(!rows.length)await sheets.values.update({spreadsheetId,range:prefix+'A1:C1',valueInputOption:'RAW',requestBody:{values:[headers]}});
 const positions=new Map(rows.slice(1).map(([stamp],i)=>[stamp,i+2]));
 for(const {stamp,recent,existing} of records){
  const values=[[stamp,recent,existing]];
  const requestBody={values};
  const index=positions.get(stamp);
  const response=index
   ?await sheets.values.update({spreadsheetId,range:prefix+'A'+index+':C'+index,valueInputOption:'RAW',includeValuesInResponse:true,responseValueRenderOption:'UNFORMATTED_VALUE',requestBody})
   :await sheets.values.append({spreadsheetId,range:prefix+'A1:C',valueInputOption:'RAW',insertDataOption:'INSERT_ROWS',includeValuesInResponse:true,responseValueRenderOption:'UNFORMATTED_VALUE',requestBody});
  const saved=(response.data.updates??response.data).updatedData?.values;
  if(JSON.stringify(saved)!==JSON.stringify(values))throw Error('登録時期別入金の書き込み後の照合に失敗しました。');
 }
}

async function main(){
 const mode=process.env.DEPOSIT_COHORT_SNAPSHOT;
 const snapshot=process.env.DEPOSIT_SNAPSHOT_TIMESTAMP;
 const today=jstNow().slice(0,10);
 const day=!mode||mode==='latest'?today:mode;
 const snapshotDay=snapshot?.slice(0,10);
 const target=mode?day:snapshotDay;
 if(!valid(target)||target>today)throw Error('入金を集計する日付が不正です。');
 const dates=mode==='latest'?[shift(today,-1),today]:[target];
 const fetchReport=async url=>(await axios.get(url,{timeout:28000,maxRedirects:0,headers:{'User-Agent':'Mozilla/5.0'}})).data;
 const rows=[];
 for(const date of dates){
  const amounts=await depositAmounts(fetchReport,date).catch(async error=>{
   if(date!==today)throw error;
   return depositAmounts(fetchReport,date);
  });
  const current=jstNow();
  if(current.slice(0,10)!==today)throw Error('取得中に日付が変わりました。');
  rows.push({stamp:date===today?current:date+' 23:59:59',...amounts});
 }
 await saveRows(rows);
 for(const row of rows)console.log(JSON.stringify({depositCohorts:row}));
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{await main();}catch(error){
  console.error('登録時期別入金を保存できませんでした。 '+(/^[ぁ-んァ-ン一-龯・。]+$/.test(error.message)?error.message:'取得または照合に失敗しました。'));
  process.exitCode=1;
 }
}
