import {createPartnerReportPool,safeFetchFailure} from './partner-report-pool.js';
import {memberQuery,jstTimestamp} from './sync-sheet8.js';
import {parseCohortMembers,parsePaymentHistory,paymentHistoryUrl} from './user-retention.mjs';
import {fetchLatestDepositDates} from './payment-points.js';
import {parseMemberDetails} from './new-member-details.mjs';

const endpoint='https://log.digicafe.jp/partner/list';
const manifest='retention-activity';
const header=['会員ID','登録日','広告コード','最終ログイン','直近30日の送信','課金経験','年齢確認済み'];
const paymentHeaders=['最終課金日','直近30日の課金額'];
const addDays=(day,n)=>new Date(Date.parse(day+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);

export function activityListUrl(form,from,to,verifiedOnly=false){
 const query=memberQuery(form,to,'login');
 query.set('login_start',from);
 query.set('login_end',to);
 query.set('is_paying','0');
 if(verifiedOnly)query.set('is_confirmed_identity','1');
 return endpoint+'?'+query;
}

async function collectWindow(pool,form,from,to,observationDay,activityStart){
 const load=verified=>pool.get(activityListUrl(form,from,to,verified));
 const [all,verified]=await Promise.all([load(false),load(true)]);
 try{
  const options={dateBy:'login'};
  const members=parseCohortMembers(all,from,to,false,observationDay,options);
  const confirmed=parseCohortMembers(verified,from,to,true,observationDay,options);
  const byId=new Map(members.map(member=>[member.id,member]));
  const confirmedIds=new Set(confirmed.map(member=>member.id));
  if(confirmed.some(member=>member.registered!==byId.get(member.id)?.registered))
   throw Error('年齢確認済み会員と全会員の一覧が一致しません。');
  return parseMemberDetails(all,members,null).map(member=>{
   const record=byId.get(member.id);
   const sent=record.send?record.send>=activityStart&&record.send<=observationDay:record.sendKnown?false:'';
   return [member.id,member.day,member.code??'',member.login||record.login,sent,member.paid,confirmedIds.has(member.id)];
  });
 }catch(error){
  if(error.message!=='会員一覧の上限に達しています。'||from===to)throw error;
  const middle=addDays(from,Math.floor((Date.parse(to)-Date.parse(from))/172800000));
  const left=await collectWindow(pool,form,from,middle,observationDay,activityStart);
  const right=await collectWindow(pool,form,addDays(middle,1),to,observationDay,activityStart);
  return [...left,...right];
 }
}

const trim=row=>row.slice(0,row.findLastIndex(value=>value!==''&&value!=null)+1);

async function saveSnapshot(sheets,book,observed,rows){
 const {data}=await sheets.spreadsheets.get({spreadsheetId:book,fields:'sheets(properties(title,sheetId,gridProperties))'});
 const tabs=new Map(data.sheets?.map(tab=>[tab.properties.title,tab.properties]));
 const get=range=>sheets.spreadsheets.values.get({spreadsheetId:book,range,valueRenderOption:'UNFORMATTED_VALUE'}).then(result=>result.data.values??[]);
 const put=async(range,values)=>{
  const {data:response}=await sheets.spreadsheets.values.update({spreadsheetId:book,range,valueInputOption:'RAW',includeValuesInResponse:true,
   responseValueRenderOption:'UNFORMATTED_VALUE',requestBody:{values}});
  if(JSON.stringify((response.updatedData?.values??[]).map(trim))!==JSON.stringify(values.map(trim)))throw Error('既存会員の保存内容が一致しません。');
 };
 const prior=tabs.has(manifest)?(await get(manifest+'!A1:C2'))[1]:null;
 if(prior?.[0]>=observed)throw Error('最新の既存会員集計がすでに保存されています。');
 const target=prior?.[1]==='retention-activity-a'?'retention-activity-b':'retention-activity-a';
 const values=[[...header,observed,...paymentHeaders],...rows.map(row=>row.length===header.length?[...row,'','','']:row)];
 const requests=[];
 for(const [title,rowCount,columnCount] of [[manifest,2,3],[target,values.length,values[0].length]]){
  const tab=tabs.get(title);
  if(!tab)requests.push({addSheet:{properties:{title,gridProperties:{rowCount,columnCount,frozenRowCount:1}}}});
  else{
   if(tab.gridProperties.rowCount<rowCount)requests.push({appendDimension:{sheetId:tab.sheetId,dimension:'ROWS',length:rowCount-tab.gridProperties.rowCount}});
   if(tab.gridProperties.columnCount<columnCount)requests.push({appendDimension:{sheetId:tab.sheetId,dimension:'COLUMNS',length:columnCount-tab.gridProperties.columnCount}});
  }
 }
 if(requests.length)await sheets.spreadsheets.batchUpdate({spreadsheetId:book,requestBody:{requests}});
 for(let i=0;i<values.length;i+=3000){
  const chunk=values.slice(i,i+3000);
  await put(target+'!A'+(i+1)+':J'+(i+chunk.length),chunk);
 }
 await put(manifest+'!A1:C2',[['観測日時','明細タブ','会員数'],[observed,target,rows.length]]);
}

export async function collectExistingMemberRetention(sheets,book){
 const day=jstTimestamp(new Date()).slice(0,10);
 const start=addDays(day,-29);
 const pool=createPartnerReportPool({account:process.env.LOG_ACCOUNT,password:process.env.LOG_PASSWORD,deadline:Date.now()+220000,log:()=>{}});
 const form=await pool.get(endpoint);
 const ranges=[];
 for(let from=start;from<=day;from=addDays(from,5))ranges.push([from,[addDays(from,4),day].sort()[0]]);
 let records;
 try{
  records=(await Promise.all(ranges.map(([from,to])=>collectWindow(pool,form,from,to,day,start)))).flat();
 }catch(error){
  const message=error instanceof Error&&/^(会員一覧|年齢確認済み会員|登録日|ログイン日)/.test(error.message)?error.message:safeFetchFailure(error);
  throw Error('既存会員照会: '+message);
 }
 // The same person may move into a newer last-login range while reports run.
 const members=new Map();
 for(const record of records){
  const previous=members.get(record[0]);
  if(!previous||record[3]>previous[3])members.set(record[0],record);
 }
 const rows=[...members.values()].sort((a,b)=>a[3].localeCompare(b[3])||Number(a[0])-Number(b[0]));
 const atRiskPaid=rows.filter(row=>row[5]===true&&row[3].slice(0,10)>=addDays(day,-13)&&row[3].slice(0,10)<=addDays(day,-7));
 const options={unfilteredRegistration:true};
 const [amounts,lastDates]=await Promise.all([
  fetch(paymentHistoryUrl(start,day,day,options),{redirect:'error',signal:AbortSignal.timeout(45000)})
   .then(async response=>{
    if(!response.ok)throw Error('課金集計を取得できません。');
    return parsePaymentHistory(await response.text(),start,day,day,options);
   }).catch(error=>{
    console.warn('既存会員の30日課金額を取得できません: '+(error.name==='Error'?error.message.split('\n')[0]:safeFetchFailure(error)));
    return null;
   }),
  fetchLatestDepositDates(atRiskPaid.map(row=>row[0]),day,process.env.ADMIN_DIGICAFE_USERNAME,process.env.ADMIN_DIGICAFE_PASSWORD),
 ]);
 let amountCount=0,lastDateCount=0;
 for(const row of atRiskPaid){
  const id=row[0],stamp=lastDates.get(id);
  const amount=amounts?(amounts.get(id)??0):null;
  row[7]='';
  row[8]=stamp&&stamp>=row[1]?stamp:'';
  row[9]=amount!==null&&!(amount===0&&row[8]>=start)?amount:'';
  if(row[8])lastDateCount++;
  if(typeof row[9]==='number')amountCount++;
 }
 const observed=jstTimestamp(new Date());
 if(observed.slice(0,10)!==day)throw Error('既存会員照会中に日付が変わりました。');
 await saveSnapshot(sheets,book,observed,rows);
 console.log(JSON.stringify({existingRetention:{from:start,to:day,observed,members:rows.length,atRiskPaid:atRiskPaid.length,lastDateCount,amountCount}}));
}
