import {google} from 'googleapis';
import {createPartnerReportPool,safeFetchFailure} from './partner-report-pool.js';
import {cohortListUrl,parseCohortMembers} from './user-retention.mjs';
import {jstTimestamp} from './sync-sheet8.js';
import {cohortRows,memberLoginDetails} from './new-member-flow.mjs';
import {loadMemberSendHistory,parseMemberDetails,writeMemberDetails} from './new-member-details.mjs';

const title='_新規会員_当日ログイン';
const headers=['登録日','観測日時','広告コード別ログイン'];
const addDay=(day,n)=>new Date(Date.parse(day+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
const validationFailures=new Map([
 ['会員一覧の集計条件が一致しません。','member_list_filters'],
 ['会員一覧の表を特定できません。','member_list_table'],
 ['会員一覧の列が一致しません。','member_list_columns'],
 ['会員一覧の行を確認できません。','member_list_row'],
 ['登録日が対象範囲外です。','member_list_registration_range'],
 ['会員一覧の件数が一致しません。','member_list_count'],
 ['会員明細の表示項目を確認できません。','member_details_columns'],
 ['会員明細に対応する広告コードを確認できません。','member_details_code'],
 ['会員明細と対象人数が一致しません。','member_details_count'],
 ['会員ID・登録日・広告コードを照合できません。','member_cohort_identity'],
 ['会員明細の保存先を確認できません。','member_details_destination'],
 ['取得済みの会員明細の方が新しい状態です。','member_details_newer_snapshot'],
 ['会員明細を保存後に照合できませんでした。','member_details_readback'],
]);

function loginByCode(details){
 const days=new Map();
 for(const member of details){
  const codes=days.get(member.day)??new Map();
  days.set(member.day,codes);
  const groups=codes.get(member.code)??Array.from({length:4},()=>[0,0,0]);
  codes.set(member.code,groups);
  const add=([total,loggedIn,notLoggedIn])=>[
   total+1,loggedIn+Number(member.loggedIn===true),notLoggedIn+Number(member.loggedIn===false),
  ];
  if(member.verified&&member.sent===true)groups[0]=add(groups[0]);
  if(member.verified&&member.sent===false)groups[1]=add(groups[1]);
  if(member.paid===true)groups[2]=add(groups[2]);
  if(member.retained===true)groups[3]=add(groups[3]);
 }
 return days;
}

async function run(){
 const started=new Date(),day=jstTimestamp(started).slice(0,10),from=addDay(day,-30);
 const previousMonth=addDay(day.slice(0,7)+'-01',-1).slice(0,7)+'-01';
 const detailFrom=from<previousMonth?from:previousMonth;
 const sheets=google.sheets({version:'v4',auth:new google.auth.GoogleAuth({credentials:JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON),scopes:['https://www.googleapis.com/auth/spreadsheets']})});
 const spreadsheetId=process.env.SPREADSHEET_ID,detailBook=process.env.DC_MEMBER_DETAILS_SPREADSHEET_ID;
 if(!spreadsheetId||!detailBook)throw Error('login_destination_missing');
 const pool=createPartnerReportPool({account:process.env.LOG_ACCOUNT,password:process.env.LOG_PASSWORD,deadline:started.getTime()+165000,log:()=>{}});
 const form=await pool.get('https://log.digicafe.jp/partner/list');
 const ranges=[];
 for(let start=detailFrom;start<=day;){
  let end=start;
  while(end<day&&addDay(end,1).slice(0,7)===start.slice(0,7))end=addDay(end,1);
  ranges.push({start,end});
  start=addDay(end,1);
 }
 const parts=await Promise.all(ranges.map(async ({start,end})=>{
  const [html,verifiedHtml,senders]=await Promise.all([
   pool.get(cohortListUrl(form,start,end)),pool.get(cohortListUrl(form,start,end,true)),loadMemberSendHistory(start,end,day),
  ]);
  const members=parseCohortMembers(html,start,end,false,day,{includeLoginStatus:true});
  const verified=new Set(parseCohortMembers(verifiedHtml,start,end,true,day).map(member=>member.id));
  const ids=new Set(members.map(member=>member.id));
  if([...verified].some(id=>!ids.has(id)))throw Error('login_verification_mismatch');
  return {start,end,members,verified,details:memberLoginDetails(parseMemberDetails(html,members,senders),members,verified,day)};
 }));
 const observed=jstTimestamp(new Date());
 if(observed.slice(0,10)!==day)throw Error('day_changed');
 const members=parts.flatMap(part=>part.members);
 if(new Set(members.map(member=>member.id)).size!==members.length)throw Error('login_duplicate_members');
 const recent=members.filter(member=>member.registered>=from);
 const verified=new Set(parts.flatMap(part=>[...part.verified]));
 const recentVerified=new Set(recent.filter(member=>verified.has(member.id)).map(member=>member.id));
 const cohorts=cohortRows({from,to:day,observed,members:recent,verified:recentVerified,payments:null,broadcast:null});
 const groups=loginByCode(parts.flatMap(part=>part.details));
 const values=[headers,...cohorts.map(([date,at,,raw])=>[date,at,JSON.stringify(JSON.parse(raw).map(row=>[
  row[0],row[1]-row[2],row[12],row[13],row[2],row[14],row[15],...groups.get(date).get(row[0]),
 ]))])];
 const {data:meta}=await sheets.spreadsheets.get({spreadsheetId,fields:'sheets.properties(title)'});
 const range=`'${title}'!A1:C32`;
 if(meta.sheets?.some(tab=>tab.properties.title===title)){
  const {data:prior}=await sheets.spreadsheets.values.get({spreadsheetId,range:`'${title}'!A1:C2`});
  if(prior.values?.length&&!headers.every((header,i)=>prior.values[0]?.[i]===header))throw Error('invalid_login_destination');
  if(prior.values?.[1]?.[1]>=observed)return;
 }else{
  await sheets.spreadsheets.batchUpdate({spreadsheetId,requestBody:{requests:[{addSheet:{properties:{title,gridProperties:{rowCount:32,columnCount:3,frozenRowCount:1}}}}]}});
 }
 for(const {start,end,details} of parts)
  await writeMemberDetails(sheets,detailBook,details,start,end,observed,'login-live');
 const {data:check}=await sheets.spreadsheets.values.update({spreadsheetId,range,valueInputOption:'RAW',includeValuesInResponse:true,requestBody:{values}});
 if(JSON.stringify(check.updatedData?.values)!==JSON.stringify(values))throw Error('login_snapshot_readback_mismatch');
 console.log(JSON.stringify({memberLogin:{observed,days:cohorts.length,members:recent.length,retentionFrom:previousMonth,retentionTo:day,retentionMembers:members.filter(member=>member.registered>=previousMonth).length}}));
}

run().catch(error=>{
 const reason=validationFailures.get(error.message)??(/^[a-z_]+$/.test(error.message)?error.message:safeFetchFailure(error));
 console.error('Member login collection failed:',reason);
 process.exitCode=1;
});
