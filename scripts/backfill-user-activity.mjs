import {google} from 'googleapis';
import {createPartnerReportPool,safeFetchFailure} from './partner-report-pool.js';
import {jstTimestamp} from './sync-sheet8.js';
import {
 ActivityReportError,cohortListUrl,parseCohortMembers,parsePaymentHistory,parseSenderHistory,paymentHistoryUrl,senderHistoryUrl,
} from './user-retention.mjs';

const title='_ユーザー分析_過去実績';
const headers=['対象日','登録開始日','登録終了日','対象会員数','メール送信数','課金人数','課金額','再集計日時'];
const dayMs=86400000;
const midnight=date=>Date.parse(date+'T00:00:00Z');
const addDays=(date,n)=>new Date(midnight(date)+n*dayMs).toISOString().slice(0,10);
const validDate=date=>/^\d{4}-\d{2}-\d{2}$/.test(date)&&Number.isFinite(midnight(date))&&addDays(date,0)===date;

async function loadReport(url,parse,label){
 try{
  const response=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(20_000)});
  if(!response.ok)throw new ActivityReportError('HTTP '+response.status);
  return parse(await response.text());
 }catch(error){
  console.warn(label+'は未取得です。'+(error instanceof ActivityReportError?error.message:safeFetchFailure(error)));
  return null;
 }
}

function loadMail(from,to,start,end){
 const window={mailStart:start,mailEnd:end};
 return loadReport(senderHistoryUrl(from,to,end,window),html=>parseSenderHistory(html,from,to,end,window),'送信明細 '+start+'〜'+end);
}

function isAdditive(first,second,combined){
 if(!first?.size||!second?.size||!combined?.size)return false;
 const expected=new Map(first);
 for(const [id,count] of second)expected.set(id,(expected.get(id)??0)+count);
 return expected.size===combined.size&&[...expected].every(([id,count])=>combined.get(id)===count);
}

async function mailEndOffset(from,to,last){
 const previous=addDays(last,-1),next=addDays(last,1);
 const first=await loadMail(from,to,previous,previous);
 const second=await loadMail(from,to,last,last);
 const combined=await loadMail(from,to,previous,last);
 if(isAdditive(first,second,combined))return 0;
 if(combined?.size&&(!first||first.size===0)&&(!second||second.size===0)){
  const lastDay=await loadMail(from,to,last,next);
  const twoDays=await loadMail(from,to,previous,next);
  if(isAdditive(combined,lastDay,twoDays))return 1;
 }
 return null;
}

function totals(members,mail,payments){
 let sends=0,payers=0,amount=0;
 for(const {id} of members){
  sends+=mail?.get(id)??0;
  if(payments?.has(id)){payers++;amount+=payments.get(id);}
 }
 return [mail?sends:'',payments?payers:'',payments?amount:''];
}

async function save(sheets,spreadsheetId,rows){
 const {data}=await sheets.spreadsheets.get({spreadsheetId,fields:'sheets(properties(sheetId,title,gridProperties))'});
 const current=data.sheets?.map(sheet=>sheet.properties).find(sheet=>sheet.title===title);
 const range=`'${title}'!A1:H`;
 const read=async()=>(await sheets.spreadsheets.values.get({spreadsheetId,range,valueRenderOption:'UNFORMATTED_VALUE'})).data.values??[];
 const existing=current?await read():[];
 if(current&&headers.some((label,i)=>existing[0]?.[i]!==label))throw Error('過去実績の列構成が一致しません。');
 const sheetId=current?.sheetId??1800120609;
 const requests=[];
 if(!current)requests.push({addSheet:{properties:{title,sheetId,gridProperties:{rowCount:1000,columnCount:headers.length,frozenRowCount:1}}}});
 const write=(rowIndex,values)=>({updateCells:{start:{sheetId,rowIndex,columnIndex:0},rows:[{values:values.map(value=>({
  userEnteredValue:typeof value==='number'?{numberValue:value}:{stringValue:value},
 }))}],fields:'userEnteredValue'}});
 if(!current)requests.push(write(0,headers));
 let next=Math.max(1,existing.length);
 const expected=rows.map(row=>{
  const index=existing.findIndex((old,i)=>i>0&&old[0]===row[0]);
  if(index<0)return [next++,row];
  const values=row.map((value,i)=>value===''&&typeof existing[index][i]==='number'?existing[index][i]:value);
  return [index,values];
 });
 if(current&&next>current.gridProperties.rowCount)requests.push({appendDimension:{sheetId,dimension:'ROWS',length:next-current.gridProperties.rowCount}});
 requests.push(...expected.map(([i,row])=>write(i,row)));
 await sheets.spreadsheets.batchUpdate({spreadsheetId,requestBody:{requests}});
 const check=await read();
 for(const [i,row] of expected){
  if(row.some((value,col)=>value!==(check[i]?.[col]??'')))throw Error('過去実績の記録後の照合に失敗しました。');
  console.log('Verified historical totals '+JSON.stringify(row));
 }
}

async function main(){
 const [first,last,...extra]=(process.env.USER_ANALYSIS_BACKFILL??'').split(':');
 const today=jstTimestamp(new Date()).slice(0,10);
 if(extra.length||!validDate(first)||!validDate(last)||last<first||last>=today||midnight(last)-midnight(first)>6*dayMs)
  throw Error('対象期間は過去7日分以内の YYYY-MM-DD:YYYY-MM-DD で指定してください。');
 const from=addDays(first,-30),to=addDays(last,-8);
 const pool=createPartnerReportPool({account:process.env.LOG_ACCOUNT,password:process.env.LOG_PASSWORD,deadline:Date.now()+60_000,log:()=>{}});
 const form=await pool.get('https://log.digicafe.jp/partner/list');
 const members=parseCohortMembers(await pool.get(cohortListUrl(form,from,to)),from,to);
 const offset=await mailEndOffset(from,to,last);
 console.log('Verified mail end offset '+(offset??'unconfirmed'));
 const rows=[];
 for(let day=first;day<=last;day=addDays(day,1)){
  const registeredFrom=addDays(day,-30),registeredTo=addDays(day,-8);
  const listed=members.filter(member=>member.registered>=registeredFrom&&member.registered<=registeredTo);
  const [mail,payments]=await Promise.all([
   offset===null?null:loadMail(registeredFrom,registeredTo,registeredFrom,addDays(day,offset)),
   loadReport(paymentHistoryUrl(registeredFrom,registeredTo,day),html=>parsePaymentHistory(html,registeredFrom,registeredTo,day),'課金明細 '+day),
  ]);
  rows.push([day,registeredFrom,registeredTo,listed.length,...totals(listed,mail,payments),jstTimestamp(new Date())]);
 }
 const auth=new google.auth.GoogleAuth({credentials:JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON),scopes:['https://www.googleapis.com/auth/spreadsheets']});
 await save(google.sheets({version:'v4',auth}),process.env.SPREADSHEET_ID,rows);
}

main().catch(error=>{
 console.error('User activity backfill failed: '+(error instanceof ActivityReportError?error.message:safeFetchFailure(error)));
 process.exitCode=1;
});
