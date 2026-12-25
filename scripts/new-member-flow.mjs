import {pathToFileURL} from 'node:url';
import {google} from 'googleapis';
import {createPartnerReportPool,safeFetchFailure} from './partner-report-pool.js';
import {cohortSalesUrl,jstTimestamp} from './sync-sheet8.js';
import {cohortListUrl,parseCohortMembers,parsePaymentHistory} from './user-retention.mjs';
import {loadMemberSendHistory,parseMemberDetails,parseVerifiedDetails,writeMemberDetails} from './new-member-details.mjs';

const title='_新規会員フロー';
const headers=['登録日','会員取得日時','同報履歴取得日時','広告コード別実績'];
const broadcastHeaders=['受信月','送信ID','受信ID','受信日時','返信日時','開封フラグ','課金フラグ','本人確認フラグ'];
const addDays=(day,n)=>new Date(Date.parse(day+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
const isStamp=value=>typeof value==='string'&&/^20\d\d-\d\d-\d\d \d\d:\d\d:\d\d(?:\.\d{1,6})?$/.test(value);
const isId=value=>/^[1-9]\d{0,14}$/.test(String(value??''));

function logStamp(value){
 if(isStamp(value))return value.slice(0,19);
 if(typeof value==='number'&&value>=45000&&value<70000){
  return new Date(Math.round((value-25569)*86400)*1000).toISOString().slice(0,19).replace('T',' ');
 }
 return null;
}

export function broadcastHistory(status,grid){
 const summary=String(status??'').match(/^(20\d\d-\d\d) 自動取り込み\s+SQL取得 (\d+)件／取込 (\d+)件・返信 (\d+)件（(20\d\d-\d\d-\d\d \d\d:\d\d:\d\d) JST）$/);
 if(!summary||summary[1]!==summary[5].slice(0,7)||!broadcastHeaders.every((value,i)=>grid[0]?.[i]===value)){
  throw Error('同報履歴の取得日時または列を確認できません。');
 }
 const [,month,sourceTotal,importTotal,replyTotal,observed]=summary;
 const byRecipient=new Map();
 const pairs=new Set();
 let replies=0;
 for(const row of grid.slice(1)){
  if(row[0]!==month)continue;
  const [,sender,recipient,rawSent,rawReply]=row;
  const sent=logStamp(rawSent),reply=logStamp(rawReply);
  const replyMissing=rawReply==null||rawReply===''||rawReply==='NULL';
  const key=`${sender}:${recipient}`;
  if(!isId(sender)||!isId(recipient)||pairs.has(key)||!sent||sent.slice(0,7)!==month||sent>observed||
   (!replyMissing&&!reply)||reply&&(reply<sent||reply>observed))throw Error('同報履歴の明細を確認できません。');
  pairs.add(key);
  if(reply)replies++;
  const id=String(recipient);
  if(!byRecipient.has(id))byRecipient.set(id,[]);
  byRecipient.get(id).push({sent,reply});
 }
 if(pairs.size!==Number(sourceTotal)||pairs.size!==Number(importTotal)||replies!==Number(replyTotal)){
  throw Error('同報履歴の取込件数を照合できません。');
 }
 return {month,observed,byRecipient};
}

export function broadcastReplyState(broadcast,id,registered){
 if(!broadcast||registered.slice(0,7)!==broadcast.month||registered>broadcast.observed.slice(0,10))return null;
 const messages=(broadcast.byRecipient.get(id)??[]).filter(({sent})=>sent.slice(0,10)>=registered);
 return messages.length?messages.some(({reply})=>reply!==null):null;
}

function sameDayLogin(member,day){
 if(!member.loginKnown||(member.login&&member.login>day))return null;
 return member.login===day;
}

function retainedMember(member,day){
 const seventhDay=addDays(member.registered,7);
 return seventhDay<day&&Boolean(member.send&&member.send>=seventhDay&&member.send<=day);
}

export function memberLoginDetails(details,members,verified,day){
 const byId=new Map(members.map(member=>[member.id,member]));
 return details.map(detail=>{
  const member=byId.get(detail.id);
  return {...detail,login:detail.login||member.login||'',loggedIn:sameDayLogin(member,day),verified:verified.has(detail.id),retained:retainedMember(member,day)};
 });
}

export function cohortRows({from,to,observed,members,verified,payments,broadcast,verifiedSendStates=null,paymentFrequency=null}){
 const byDate=new Map();
 for(let day=from;day<=to;day=addDays(day,1))byDate.set(day,new Map());
 const ids=new Set();
 if(members.some(({id,registered,code})=>{
  if(ids.has(id)||!byDate.has(registered)||code===undefined)return true;
  ids.add(id);
  return false;
 }))throw Error('会員ID・登録日・広告コードを照合できません。');
 if(verified&&[...verified].some(id=>!ids.has(id)))throw Error('年齢確認済み会員と会員一覧を照合できません。');
 const hasBroadcast=day=>broadcast&&day.slice(0,7)===broadcast.month&&day<=broadcast.observed.slice(0,10);
 const observationDay=observed.slice(0,10);
 for(const member of members){
  const {id,registered}=member;
  const code=member.code??'';
  const day=byDate.get(registered);
  const covered=hasBroadcast(registered);
  const hasVerifiedCoverage=covered&&verified!==null;
  const row=day.get(code)??[code,0,verified===null?null:0,covered?0:null,covered?0:null,payments===null?null:0,0,0,
   hasVerifiedCoverage?0:null,hasVerifiedCoverage?0:null,verifiedSendStates?0:null,verifiedSendStates?0:null,
   verified===null?null:0,verified===null?null:0,verified===null?null:0,verified===null?null:0];
  row[1]++;
  const ageVerified=verified?.has(id);
  if(ageVerified){
   row[2]++;
   if(verifiedSendStates){
    const sent=verifiedSendStates.get(id);
    if(sent===true)row[10]++;
    if(sent===false)row[11]++;
   }
  }
  if(verified!==null){
   const loggedIn=sameDayLogin(member,observationDay);
   const loginIndex=ageVerified?14:12;
   if(loggedIn===true)row[loginIndex]++;
   if(loggedIn===false)row[loginIndex+1]++;
  }
  if(covered){
   const replied=broadcastReplyState(broadcast,id,registered);
   if(replied!==null)row[3]++;
   if(replied===true)row[4]++;
   if(ageVerified&&replied!==null){
    row[8]++;
    if(!replied)row[9]++;
   }
  }
  if(paymentFrequency&&row.length===16)row.push(0,0,0,0);
  if(payments?.has(id)){
   row[5]++;
   if(paymentFrequency){
    const count=paymentFrequency.get(id);
    row[count>=1&&count<=3?15+count:19]++;
   }
  }
  const seventhDay=addDays(registered,7);
  if(seventhDay<observationDay){
   row[6]++;
   if(retainedMember(member,observationDay))row[7]++;
  }
  day.set(code,row);
 }
 return [...byDate].map(([day,codes])=>[day,observed,hasBroadcast(day)?broadcast.observed:'',JSON.stringify([...codes.values()].sort(([a],[b])=>a.localeCompare(b)))]);
}

async function writeSnapshot(sheets,spreadsheetId,rows){
 const {data}=await sheets.spreadsheets.get({spreadsheetId,fields:'sheets(properties(sheetId,title,gridProperties))'});
 const tab=data.sheets?.map(sheet=>sheet.properties).find(sheet=>sheet.title===title);
 const sheetId=tab?.sheetId??1800120616;
 const prior=tab?(await sheets.spreadsheets.values.get({spreadsheetId,range:`'${title}'!A1:D`,valueRenderOption:'UNFORMATTED_VALUE'})).data.values??[]:[];
 if(tab&&!headers.every((header,i)=>prior[0]?.[i]===header))throw Error('保存先の集計列を確認できません。');
 const all=new Map(prior.slice(1).map(row=>[row[0],row]));
 for(const row of rows){
  const old=all.get(row[0]);
  if(old?.[1]>=row[1])continue;
  if(old?.[2]&&(!row[2]||old[2]>row[2]))throw Error('同報の取得範囲が前回より古いため、集計を保存できません。');
  all.set(row[0],row);
 }
 const grid=[headers,...[...all.values()].sort(([a],[b])=>a.localeCompare(b))];
 const requests=[];
 if(!tab)requests.push({addSheet:{properties:{title,sheetId,gridProperties:{rowCount:Math.max(100,grid.length),columnCount:4,frozenRowCount:1}}}});
 else if(grid.length>tab.gridProperties.rowCount)requests.push({appendDimension:{sheetId,dimension:'ROWS',length:grid.length-tab.gridProperties.rowCount}});
 requests.push({updateCells:{start:{sheetId,rowIndex:0,columnIndex:0},fields:'userEnteredValue',rows:grid.map(row=>({
  values:row.map(value=>({userEnteredValue:{stringValue:value}})),
 }))}});
 await sheets.spreadsheets.batchUpdate({spreadsheetId,requestBody:{requests}});
 const {data:check}=await sheets.spreadsheets.values.get({spreadsheetId,range:`'${title}'!A1:D${grid.length}`,valueRenderOption:'UNFORMATTED_VALUE'});
 if(JSON.stringify(check.values)!==JSON.stringify(grid))throw Error('保存した集計を照合できません。');
}

async function main(){
 const started=new Date(),day=jstTimestamp(started).slice(0,10),to=day;
 const from=day.slice(0,7)+'-01';
 const auth=new google.auth.GoogleAuth({credentials:JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON),scopes:['https://www.googleapis.com/auth/spreadsheets']});
 const sheets=google.sheets({version:'v4',auth});
 const historyBook=process.env.AUTO_REPLY_VALIDATION_SPREADSHEET_ID;
 if(!historyBook)throw Error('同報履歴の参照先が未設定です。');
 const pool=createPartnerReportPool({account:process.env.LOG_ACCOUNT,password:process.env.LOG_PASSWORD,deadline:started.getTime()+155000,log:()=>{}});
 const form=await pool.get('https://log.digicafe.jp/partner/list');
 const saleUrl=new URL(cohortSalesUrl(day));
 for(const [key,value] of Object.entries({start:from,reg_start:from,reg_end:to}))saleUrl.searchParams.set(key,value);
 const detailsBook=process.env.DC_MEMBER_DETAILS_SPREADSHEET_ID;
 const [membersHtml,verifiedHtml,payments,broadcast,senders]=await Promise.all([
  pool.get(cohortListUrl(form,from,to)),
  pool.get(cohortListUrl(form,from,to,true)),
  fetch(saleUrl,{redirect:'error',signal:AbortSignal.timeout(65000)}).then(async response=>{
   if(!response.ok)throw Error('男性課金明細の取得に失敗しました。');
   return parsePaymentHistory(await response.text(),from,to,day);
  }),
  sheets.spreadsheets.values.batchGet({spreadsheetId:historyBook,
   ranges:["'操作'!B6","'受信データ'!A1:H"],valueRenderOption:'UNFORMATTED_VALUE'}).then(({data})=>
    broadcastHistory(data.valueRanges?.[0]?.values?.[0]?.[0],data.valueRanges?.[1]?.values??[])),
  detailsBook?loadMemberSendHistory(from,to,day):null,
 ]);
 if(broadcast.month!==from.slice(0,7))throw Error('対象月の同報履歴がまだ取り込まれていません。');
 const observed=jstTimestamp(new Date());
 if(observed.slice(0,10)!==day)throw Error('取得中に日付が変わりました。');
 const members=parseCohortMembers(membersHtml,from,to,false,to,{includeLoginStatus:true});
 const verifiedDetails=parseVerifiedDetails(verifiedHtml,from,to,senders);
 const verified=new Set(verifiedDetails.map(({id})=>id));
 const verifiedSendStates=new Map(verifiedDetails.map(({id,sent})=>[id,sent]));
 const {fetchDepositFrequency}=await import('./payment-points.js');
 const targets=new Map(members.filter(member=>payments.has(member.id)).map(member=>[member.id,{registered:member.registered,total:payments.get(member.id)}]));
 const paymentFrequency=await fetchDepositFrequency(targets,observed,process.env.ADMIN_DIGICAFE_USERNAME,process.env.ADMIN_DIGICAFE_PASSWORD);
 const rows=cohortRows({from,to,observed,members,verified,payments,broadcast,verifiedSendStates,paymentFrequency});
 const frequencyTotals=[1,2,3].map(count=>[...paymentFrequency.values()].filter(value=>value===count).length);
 console.log(JSON.stringify({newMemberDepositFrequency:{from,to,payers:targets.size,counts:frequencyTotals,unknown:targets.size-paymentFrequency.size}}));
 if(detailsBook){
  const memberDetails=parseMemberDetails(membersHtml,members,senders);
  const recipients=memberDetails.flatMap(member=>{
   const replied=broadcastReplyState(broadcast,member.id,member.day);
   return replied===null?[]:[{...member,replied,verified:verified.has(member.id)}];
  });
  const loginDetails=memberLoginDetails(memberDetails,members,verified,day);
  await writeMemberDetails(sheets,detailsBook,recipients,from,broadcast.observed.slice(0,10),observed,'broadcast');
  await writeMemberDetails(sheets,detailsBook,verifiedDetails,from,to,observed);
  await writeMemberDetails(sheets,detailsBook,loginDetails,from,to,observed,'login');
  const payingMembers=memberDetails.filter(member=>paymentFrequency.has(member.id)).map(member=>({
   ...member,paid:true,paymentFrequency:paymentFrequency.get(member.id),
  }));
  await writeMemberDetails(sheets,detailsBook,payingMembers,from,to,observed,'payment');
 }
 await writeSnapshot(sheets,process.env.SPREADSHEET_ID,rows);
 const received=rows.flatMap(row=>JSON.parse(row[3])).reduce((sum,row)=>sum+(row[3]??0),0);
 console.log(`New member flow verified: ${rows.length} cohort days, ${members.length} members, ${received} recipients.`);
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(error=>{
 const category=safeFetchFailure(error);
 console.error('New member flow collection failed:',category==='parse/validation failure'&&/^[一-龯ぁ-んァ-ヶ、・。A-Z a-z]+$/.test(error.message)?error.message:category);
 process.exitCode=1;
});
