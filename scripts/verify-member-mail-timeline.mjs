import {google} from 'googleapis';
import {openReader} from './daily-reply-within-24h.mjs';

const uid=value=>typeof value==='string'&&/^[1-9]\d{0,14}$/.test(value);
const mailId=value=>typeof value==='string'&&/^[1-9]\d{0,19}$/.test(value);
const stamp=value=>typeof value==='string'&&/^2026-12-\d\d \d\d:\d\d:\d\d$/.test(value);
const kinds={list:'broadcast',message:'manual',get_users:'other'};
const same=(left,right)=>JSON.stringify(left)===JSON.stringify(right);
function need(ok,code){if(!ok)throw Error(code);}

async function selectOne(){
 const auth=new google.auth.GoogleAuth({credentials:JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON),scopes:['https://www.googleapis.com/auth/spreadsheets.readonly']});
 const sheets=google.sheets({version:'v4',auth});
 const {data}=await sheets.spreadsheets.values.batchGet({spreadsheetId:process.env.DC_MEMBER_DETAILS_SPREADSHEET_ID,
  ranges:["'mail-days-2026-12'!A2:E","'mail-2026-12'!A2:I"],valueRenderOption:'UNFORMATTED_VALUE'});
 const [detail,total]=data.valueRanges;
 const rollup=new Map(total.values.map(row=>[row[0],row]));
 const eligible=detail.values.map(([id,start,end,days,sequence])=>({id,start,end,days:Json(days),sequence:Json(sequence),tot:rollup.get(id)}))
  .filter(r=>r.start.slice(0,10)<='2026-12-16'&&r.start.slice(0,10)>='2026-12-12'&&r.sequence.sent&&r.sequence.prior.length&&
   r.sequence.prior[0][3]&&['broadcast','manual'].includes(r.sequence.prior[0][2])&&r.tot&&r.tot[5]>0&&r.tot[6]>0&&r.tot[5]+r.tot[6]<=48&&r.tot[2]===r.end)
  .sort((a,b)=>b.start.slice(0,10).localeCompare(a.start.slice(0,10))||Number(b.id)-Number(a.id));
 need(eligible.length>0,'eligible_sample_missing');
 return eligible[0];
}

function Json(value){return JSON.parse(value);}

async function main(){
 const [{id,start,end,days,sequence},mail,ops]=await Promise.all([
  selectOne(),
  openReader(2,process.env.DC_MAIL_DETAIL_MYSQL_USER,process.env.DC_MAIL_DETAIL_MYSQL_PASSWORD),
  openReader(1,process.env.DC_SEND_LOG_MYSQL_USER,process.env.DC_SEND_LOG_MYSQL_PASSWORD),
 ]);
 need(uid(id)&&stamp(start)&&stamp(end)&&start<=end,'sample_period_invalid');
 const mailWindow="m.SOUSHINN_DATE>='"+start+"' AND m.SOUSHINN_DATE<='"+end+"'";
 const opsWindow="l.created_at>='"+start+"' AND l.created_at<='"+end+"'";
 const [[actualRegistration]]=await mail("SELECT created_at AS registration_record FROM digicafe.user_data WHERE uid="+id,'registration_record');
 need(actualRegistration===start,'registration_record_mismatch');
 const sentRows=await mail("SELECT DATE(m.SOUSHINN_DATE) AS mail_day,COUNT(*) FROM digicafe.mail_data m FORCE INDEX (SOUSHINN_UID_2) WHERE m.SOUSHINN_UID="+id+" AND "+mailWindow+" GROUP BY 1",'mail_day');
 const [[firstAt,firstId,firstRecipient]]=await mail("SELECT m.SOUSHINN_DATE AS first_at,m.MAIL_NO,m.JUSHINN_UID FROM digicafe.mail_data m FORCE INDEX (SOUSHINN_UID_2) WHERE m.SOUSHINN_UID="+id+" AND "+mailWindow+" ORDER BY m.SOUSHINN_DATE,m.MAIL_NO LIMIT 1",'first_at');
 need(stamp(firstAt)&&mailId(firstId)&&uid(firstRecipient),'first_send_source_invalid');
 const sendDaily=new Map(sentRows.map(([d,n])=>[d,+n]));

 const receivedRows=await mail("SELECT DATE(m.SOUSHINN_DATE) AS mail_day,m.SOUSHINN_UID,COUNT(*) FROM digicafe.mail_data m FORCE INDEX (JUSHINN_UID_2) WHERE m.JUSHINN_UID="+id+" AND "+mailWindow+" GROUP BY 1,2",'mail_day');
 need(receivedRows.length<350&&receivedRows.every(([day,sender,n])=>/^2026-12-\d\d$/.test(day)&&uid(sender)&&/^\d+$/.test(n)),'receive_rows_invalid');
 const senders=[...new Set(receivedRows.map(([,sender])=>sender))];
 const operatorRows=await ops("SELECT l.param1 AS sender_marker FROM digicafe.log_staff_action l FORCE INDEX (idx_lsa_action_created_at) WHERE l.action='send_message' AND l.send_source IN ('list','message','get_users') AND l.param1 IN ("+
  senders.map(x=>"'"+x+"'").join(',')+") AND l.created_at>='2026-12-01 00:00:00' AND l.created_at<='"+end+"' GROUP BY l.param1",'sender_marker');
 const operators=new Set(operatorRows.flat());
 need(operators.size>0&&[...operators].every(x=>senders.includes(x)),'operator_marker_invalid');
 const receiveDaily=new Map();
 for(const [day,sender,count] of receivedRows)if(operators.has(sender))receiveDaily.set(day,(receiveDaily.get(day)??0)+ +count);

 const events=await ops("SELECT l.param1 AS confirmed_operator,l.send_source,l.created_at FROM digicafe.log_staff_action l WHERE l.action='send_message' AND l.send_source IN ('list','message')"+
  " AND l.param2='"+id+"' AND "+opsWindow+" ORDER BY l.created_at,l.id LIMIT 60",'confirmed_operator');
 need(events.length>0&&events.length<60&&events.every(([sender,kind,ts])=>operators.has(sender)&&['list','message'].includes(kind)&&stamp(ts)),'category_source_invalid');
 const eventsSql=events.map(([sender,kind,ts],i)=>"SELECT "+i+" AS n,"+sender+" AS sender,'"+kind+"' AS kind,'"+ts+"' AS ts").join(' UNION ALL ');
 const nearest="SELECT m.MAIL_NO FROM digicafe.mail_data m FORCE INDEX (SOUSHINN_UID_2) WHERE m.SOUSHINN_UID=t.sender AND m.JUSHINN_UID="+id+" AND "+mailWindow+
  " AND m.SOUSHINN_DATE BETWEEN DATE_SUB(t.ts,INTERVAL 10 SECOND) AND DATE_ADD(t.ts,INTERVAL 10 SECOND) ORDER BY ABS(TIMESTAMPDIFF(SECOND,m.SOUSHINN_DATE,t.ts)),m.MAIL_NO LIMIT 1";
 const matched=await mail("SELECT t.n AS event_number,t.kind,m.MAIL_NO,DATE(m.SOUSHINN_DATE) FROM ("+eventsSql+") t LEFT JOIN digicafe.mail_data m ON m.MAIL_NO=("+nearest+")",'event_number');
 const distinct=new Set();
 const categories=new Map();
 for(const [n,kind,message,day] of matched){
  need(/^\d+$/.test(n)&&events[+n]?.[1]===kind&&mailId(message)&&!distinct.has(message)&&/^2026-12-\d\d$/.test(day),'category_delivery_mismatch');
  distinct.add(message);
  const bucket=categories.get(day)??[0,0];
  bucket[kind==='list'?0:1]++;
  categories.set(day,bucket);
 }
 need(distinct.size===events.length,'category_event_missing');

 const previous=[];
 for(const restrict of [true,false]){
  const result=await mail("SELECT m.SOUSHINN_DATE AS received_at,m.MAIL_NO,m.SOUSHINN_UID FROM digicafe.mail_data m FORCE INDEX (JUSHINN_UID_2) WHERE m.JUSHINN_UID="+id+
   " AND m.SOUSHINN_UID IN ("+[...operators].join(',')+")"+(restrict?' AND m.SOUSHINN_UID='+firstRecipient:'')+
   " AND "+mailWindow+" AND (m.SOUSHINN_DATE<'"+firstAt+"' OR (m.SOUSHINN_DATE='"+firstAt+"' AND m.MAIL_NO<"+firstId+")) ORDER BY m.SOUSHINN_DATE DESC,m.MAIL_NO DESC LIMIT 1",'received_at').catch(error=>{
    if(error.message==='select_result_missing_received_at')return [];
    throw error;
   });
  if(!result.length)continue;
  const [[at,number,from]]=result;
  need(stamp(at)&&mailId(number)&&operators.has(from),'prior_source_invalid');
  if(previous.some(r=>r[1]===number))continue;
  const flags=await ops("SELECT COALESCE(BIT_OR(CASE l.send_source WHEN 'list' THEN 1 WHEN 'message' THEN 2 WHEN 'get_users' THEN 4 ELSE 8 END),0) AS source_mask FROM digicafe.log_staff_action l WHERE l.action='send_message'"+
   " AND l.param1='"+from+"' AND l.param2='"+id+"' AND l.created_at BETWEEN DATE_SUB('"+at+"',INTERVAL 10 SECOND) AND DATE_ADD('"+at+"',INTERVAL 10 SECOND)",'source_mask');
  const rawKind=({'1':'list','2':'message','4':'get_users'})[flags[0]?.[0]];
  previous.push([at,number,kinds[rawKind]??'unknown',from===firstRecipient]);
 }
 const expectedDaily=days.map(([day])=>[day,receiveDaily.get(day)??0,sendDaily.get(day)??0,...(categories.get(day)??[0,0])]);
 const checks={
  dailyReceivedAndSent:same(days,expectedDaily),
  firstSent:same(sequence.sent,[firstAt,firstId]),
  previousReceived:same(sequence.prior,previous),
  sameRecipient:previous.length>0&&previous[0][3]===true&&sequence.prior[0]?.[3]===true,
  verifiedDays:days.length,
 };
 console.log(JSON.stringify({timelineSourceCheck:checks}));
 need(checks.dailyReceivedAndSent&&checks.firstSent&&checks.previousReceived&&checks.sameRecipient,'timeline_comparison_mismatch');
}

try{await main();}catch(e){
 console.error(JSON.stringify({timelineSourceCheck:'failed',reason:/^[a-z0-9_]+$/.test(e?.message)?e.message:e?.name??'unknown'}));
 process.exitCode=1;
}
