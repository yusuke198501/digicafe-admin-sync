import {google} from 'googleapis';
import {pathToFileURL} from 'node:url';
import {openReader} from './daily-reply-within-24h.mjs';
import {jstTimestamp} from './sync-sheet8.js';
import {packedDays,readDailyMailbox,readFirstMail,shiftDay,timelineHeaders,unpackDays} from './member-mail-timeline.mjs';

const headers=['会員ID','登録日時','集計終了日時','本人送信','運営受信','同報','個別やり取り','最終運営受信日時','受信確認範囲'];
const uid=value=>typeof value==='string'&&/^[1-9]\d{0,14}$/.test(value);
const dateTime=value=>typeof value==='string'&&/^\d{4}-\d\d-\d\d (?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(value);
function number(value){
 if(typeof value!=='string'||!/^\d+$/.test(value)||!Number.isSafeInteger(+value))throw Error('invalid_member_mail_count');
 return +value;
}
const timeKey=col=>"DATE_FORMAT("+col+",'%Y-%m-%d %H:%i:%s')";
const memberWindow=(column,registered,observed)=>column+">="+registered+" AND "+column+"<='"+observed+"'";
const staffSources="l.action='send_message' AND l.send_source IN ('list','message','get_users')";
const chunkSize=275;
let stage='open_destination';

export async function findOperatorSenders(read,from,observed){
 const senders=new Set();
 for(let start=from;start<=observed.slice(0,10);start=shiftDay(start,3)){
  stage='operator_senders_'+start.replaceAll('-','_');
  const exclusive=shiftDay(start,3)+' 00:00:00';
  let last='0';
  while(true){
   const rows=await read("SELECT 0 AS operator_uid UNION ALL SELECT CAST(l.param1 AS UNSIGNED) FROM digicafe.log_staff_action l FORCE INDEX (idx_lsa_action_created_at) WHERE "+staffSources+
    " AND "+memberWindow('l.created_at',"'"+start+" 00:00:00'",observed)+" AND l.created_at<'"+exclusive+
    "' AND l.param1 REGEXP '^[1-9][0-9]*$' AND CHAR_LENGTH(l.param1)<=15 AND CAST(l.param1 AS UNSIGNED)>"+last+" GROUP BY 1 ORDER BY 1 LIMIT 351",'operator_uid');
   if(rows[0]?.[0]!=='0')throw Error('operator_sender_cursor_missing');
   for(const [id] of rows.slice(1)){
    if(!uid(id)||+id<=+last)throw Error('invalid_operator_ids');
    senders.add(id);
    last=id;
   }
   if(rows.length<351)break;
  }
 }
 return [...senders];
}

async function readMemberMail(read,ids,operators,observed){
 const outgoing="m.SOUSHINN_UID=u.uid AND "+memberWindow('m.SOUSHINN_DATE','u.created_at',observed);
 const incoming=operators.length?"m.JUSHINN_UID=u.uid AND m.SOUSHINN_UID IN ("+operators.join(',')+") AND "+memberWindow('m.SOUSHINN_DATE','u.created_at',observed):null;
 const incomingFrom=" FROM digicafe.mail_data m FORCE INDEX (JUSHINN_UID_2) WHERE "+incoming;
 const sql="SELECT u.uid AS member_uid,"+timeKey('u.created_at')+
  ", (SELECT COUNT(*) FROM digicafe.mail_data m FORCE INDEX (SOUSHINN_UID_2) WHERE "+outgoing+") AS member_sent,"+
  (incoming?"(SELECT COUNT(*)"+incomingFrom+"), (SELECT "+timeKey('MAX(m.SOUSHINN_DATE)')+incomingFrom+")":"NULL,NULL")+
  " FROM digicafe.user_data u WHERE u.uid IN ("+ids.join(',')+")";
 return read(sql,'member_uid');
}

async function readCategories(ops,records,observed){
 const ids=records.map(({id})=>id);
 if(!ids.length)return {totals:new Map(),daily:new Map()};
 const membership=ids.map(id=>"'"+id+"'").join(',');
 const registeredWhen="CASE l.param2 "+records.map(({id,registered})=>"WHEN '"+id+"' THEN '"+registered+"'").join(' ')+" END";
 const totals=new Map(ids.map(id=>[id,[0,0,0]]));
 const daily=new Map(ids.map(id=>[id,new Map()]));
 const first=records.map(({registered})=>registered).sort()[0].slice(0,10);
 for(let start=first;start<=observed.slice(0,10);start=shiftDay(start,4)){
  const exclusive=shiftDay(start,4)+' 00:00:00';
  const select="SELECT l.param2 AS member_uid,DATE(l.created_at) AS mail_day,SUM(l.send_source='list') AS broadcast,SUM(l.send_source='message') AS manual,COUNT(*) AS total"+
   " FROM digicafe.log_staff_action l FORCE INDEX (idx_lsa_action_created_at)"+
   " WHERE "+staffSources+" AND "+memberWindow('l.created_at',"'"+start+" 00:00:00'",observed)+" AND l.created_at<'"+exclusive+
   "' AND l.param2 IN ("+membership+") AND l.created_at>=("+registeredWhen+") AND l.param1 REGEXP '^[1-9][0-9]*$' AND CHAR_LENGTH(l.param1)<=15"+
   " GROUP BY l.param2,DATE(l.created_at)";
  const rows=await ops(packedDays(select,['broadcast','manual','total'],4),'member_uid');
  for(const [id,days] of unpackDays(rows,new Set(ids),start,exclusive.slice(0,10),3)){
   for(const [day,[broadcast,manual,total]] of days){
    const counts=totals.get(id);
    if(!counts)throw Error('unexpected_category_member');
    counts[0]+=broadcast;
    counts[1]+=manual;
    counts[2]+=total;
    daily.get(id).set(day,[broadcast,manual,total]);
   }
  }
 }
 return {totals,daily};
}

async function verifyCategorySamples(mail,ops,rows,observed){
 const sample=rows.filter(row=>row[5]>0&&row[6]>0&&row[5]+row[6]<=48).slice(0,3);
 let matched=0;
 for(const [id,registered,,,,broadcast,manual] of sample){
  const actions=await ops("SELECT l.param1 AS from_uid,l.send_source,l.created_at FROM digicafe.log_staff_action l WHERE "+staffSources+
   " AND l.send_source IN ('list','message') AND l.param2='"+id+"' AND "+
   memberWindow('l.created_at',"'"+registered+"'",observed)+" AND l.param1 REGEXP '^[1-9][0-9]*$' AND CHAR_LENGTH(l.param1)<=15 LIMIT 49",'from_uid');
  if(actions.length!==broadcast+manual||actions.some(([sender,kind,at])=>!uid(sender)||!['list','message'].includes(kind)||!dateTime(at)))continue;
  const source=actions.map(([sender,kind,at])=>"SELECT "+sender+" AS sender,'"+kind+"' AS source_key,'"+at+"' AS sent_at").join(' UNION ALL ');
  const near="SELECT m.MAIL_NO FROM digicafe.mail_data m FORCE INDEX (SOUSHINN_UID_2) WHERE m.SOUSHINN_UID=s.sender AND m.JUSHINN_UID="+id+
   " AND m.SOUSHINN_DATE>='"+registered+"' AND m.SOUSHINN_DATE<='"+observed+"' AND m.SOUSHINN_DATE BETWEEN DATE_SUB(s.sent_at, INTERVAL 10 SECOND) AND DATE_ADD(s.sent_at, INTERVAL 10 SECOND)"+
   " ORDER BY ABS(TIMESTAMPDIFF(SECOND,m.SOUSHINN_DATE,s.sent_at)),m.MAIL_NO LIMIT 1";
  const [[matchedBroadcast,matchedManual,allMatched]]=await mail(
   "SELECT COUNT(DISTINCT IF(s.source_key='list',m.MAIL_NO,NULL)) AS matched_broadcast,COUNT(DISTINCT IF(s.source_key='message',m.MAIL_NO,NULL)),COUNT(DISTINCT m.MAIL_NO) FROM ("+
   source+") s LEFT JOIN digicafe.mail_data m ON m.MAIL_NO=("+near+")",'matched_broadcast');
  if(number(matchedBroadcast)===broadcast&&number(matchedManual)===manual&&number(allMatched)===broadcast+manual)matched++;
 }
 console.log(JSON.stringify({memberMailCategorySamples:sample.length,matched}));
}

async function monthRows(mail,ops,roster,operators,observed){
 const ids=[...roster.keys()].sort((a,b)=>+a-+b);
 const output=[];
 const timelineRows=[];
 for(let offset=0;offset<ids.length;offset+=chunkSize){
  const batch=ids.slice(offset,offset+chunkSize);
  const sqlRows=await readMemberMail(mail,batch,operators,observed);
  const included=new Set();
  const records=[];
  for(const [id,registered,sentVal,receivedVal,rawLast] of sqlRows){
   if(!batch.includes(id)||included.has(id)||!dateTime(registered)||registered.slice(0,10)!==roster.get(id))
    throw Error('member_registration_mismatch');
   included.add(id);
   if(registered>observed)continue;
   const sent=number(sentVal),received=operators.length?number(receivedVal):null;
   const last=received>0?rawLast:'';
   if(received>0&&(!dateTime(last)||last<registered||last>observed))throw Error('invalid_member_mail_time');
   records.push({id,registered,sent,received,last});
  }
  let categories=null;
  try{if(operators.length)categories=await readCategories(ops,records,observed);}
  catch(error){console.warn(JSON.stringify({memberMailCategories:'incomplete',reason:/^[a-z0-9_]+$/.test(error?.message)?error.message:error?.name??'unknown'}));}
  for(const {id,registered,sent,received,last} of records){
   const category=categories?.totals.get(id);
   // Mail deliveries and actions are different sources. Never claim more categorized deliveries than confirmed receipts.
   const [broadcast,manual]=received!==null&&category&&category[2]<=received?category:[null,null];
   output.push([id,registered,observed,sent,received??'',broadcast??'',manual??'',last,received===null?'':'confirmed']);
  }
  try{
   const mailbox=await readDailyMailbox(mail,records,operators,observed);
   const first=await readFirstMail(mail,ops,records,operators,observed);
   const endDay=observed.slice(0,10);
   for(const {id,registered,sent,received} of records){
    const rows=[];
    let allSent=0,allReceived=0;
    for(let day=registered.slice(0,10);day<=endDay;day=shiftDay(day,1)){
     const [inbound,outbound]=mailbox.get(id)?.get(day)??[0,0];
     const typeCounts=categories?.daily.get(id)?.get(day)??(categories?[0,0,0]:null);
     const verified=received!==null&&typeCounts&&typeCounts[2]<=inbound;
     allSent+=outbound;
     allReceived+=inbound;
     rows.push([day,received===null?null:inbound,outbound,verified?typeCounts[0]:null,verified?typeCounts[1]:null]);
    }
    if(sent!==allSent||(received!==null&&received!==allReceived))continue;
    timelineRows.push([id,registered,observed,JSON.stringify(rows),JSON.stringify(first.get(id)??{sent:null,prior:[]})]);
   }
  }catch(error){
   console.warn(JSON.stringify({memberMailTimeline:'partial',reason:/^[a-z0-9_]+$/.test(error?.message)?error.message:error?.name??'unknown'}));
  }
 }
 if(ids.length&&!output.length)throw Error('member_mail_result_empty');
 // A wholly empty action cohort cannot justify reporting both categories as zero
 // when the mailbox shows verified operator messages.
 if(output.some(row=>row[4]>0)&&!output.some(row=>row[5]>0||row[6]>0))
  for(const row of output){row[5]='';row[6]='';}
 return {output,timelineRows};
}

async function writeReport(sheets,book,title,sheetId,meta,reportHeaders,rows){
 const tab=meta.find(item=>item.title===title);
 const id=tab?.sheetId??sheetId;
 const values=[reportHeaders,...rows];
 const requests=[];
 if(!tab)requests.push({addSheet:{properties:{title,sheetId:id,gridProperties:{rowCount:values.length,columnCount:reportHeaders.length,frozenRowCount:1}}}});
 else if(tab.gridProperties.rowCount<values.length)
  requests.push({appendDimension:{sheetId:id,dimension:'ROWS',length:values.length-tab.gridProperties.rowCount}});
 requests.push({updateCells:{range:{sheetId:id,startRowIndex:0,endRowIndex:Math.max(values.length,tab?.gridProperties.rowCount??0),startColumnIndex:0,endColumnIndex:reportHeaders.length},
  fields:'userEnteredValue',rows:values.map(row=>({values:row.map(value=>({userEnteredValue:typeof value==='number'?{numberValue:value}:{stringValue:value}}))}))}});
 await sheets.spreadsheets.batchUpdate({spreadsheetId:book,requestBody:{requests}});
 const last=String.fromCharCode(64+reportHeaders.length);
 const check=(await sheets.spreadsheets.values.get({spreadsheetId:book,range:`'${title}'!A1:${last}${values.length}`,valueRenderOption:'UNFORMATTED_VALUE'})).data.values??[];
 const normalize=row=>row.concat(Array(Math.max(0,reportHeaders.length-row.length)).fill('')).map(cell=>cell??'');
 if(JSON.stringify(check.map(normalize))!==JSON.stringify(values.map(normalize)))throw Error('member_mail_readback_failed');
}

async function main(){
 const book=process.env.DC_MEMBER_DETAILS_SPREADSHEET_ID;
 if(!book)throw Error('member_mail_destination_missing');
 const now=jstTimestamp(new Date());
 const auth=new google.auth.GoogleAuth({credentials:JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON),scopes:['https://www.googleapis.com/auth/spreadsheets']});
 const sheets=google.sheets({version:'v4',auth});
 const {data}=await sheets.spreadsheets.get({spreadsheetId:book,fields:'sheets(properties(sheetId,title,gridProperties(rowCount)))'});
 const meta=data.sheets.map(sheet=>sheet.properties);
 const months=meta.filter(tab=>/^\d{4}-(0[1-9]|1[0-2])$/.test(tab.title)).map(tab=>tab.title).sort().slice(-2);
 let mail,ops,observed,operators;
 for(const month of months){
  stage='read_roster';
  const prior=meta.find(tab=>tab.title==='mail-'+month);
  const timelineTitle='mail-days-'+month;
  const previousTimeline=meta.find(tab=>tab.title===timelineTitle);
  if(prior&&previousTimeline&&process.env.MEMBER_MAIL_FORCE!=='true'){
   const current=(await sheets.spreadsheets.values.batchGet({spreadsheetId:book,
    ranges:[`'mail-${month}'!C2:C2`,`'${timelineTitle}'!C2:C2`],valueRenderOption:'UNFORMATTED_VALUE'})).data.valueRanges??[];
   if(current.length===2&&current.every(result=>typeof result.values?.[0]?.[0]==='string'&&result.values[0][0].slice(0,10)===now.slice(0,10)))continue;
  }
  const {data:values}=await sheets.spreadsheets.values.get({spreadsheetId:book,range:`'${month}'!A1:C`,valueRenderOption:'UNFORMATTED_VALUE'});
  const [header,...records]=values.values??[];
  if(header?.[0]!=='登録日'||header?.[2]!=='会員ID')throw Error('member_mail_roster_headers');
  const roster=new Map();
  for(const [day,,id] of records){
   if(id===undefined||id===null||id==='')continue;
   if(!uid(id)||roster.has(id)||typeof day!=='string'||day.slice(0,7)!==month)throw Error('member_mail_roster_invalid');
   roster.set(id,day);
  }
  if(!mail){
   stage='open_mail_sources';
   [mail,ops]=await Promise.all([
    openReader(2,process.env.DC_MAIL_DETAIL_MYSQL_USER,process.env.DC_MAIL_DETAIL_MYSQL_PASSWORD),
    openReader(1,process.env.DC_SEND_LOG_MYSQL_USER,process.env.DC_SEND_LOG_MYSQL_PASSWORD),
   ]);
   stage='mail_observation';
   observed=(await mail("SELECT "+timeKey('SOUSHINN_DATE')+" AS mail_observed FROM digicafe.mail_data FORCE INDEX (SOUSHINN_DATE) WHERE SOUSHINN_DATE<='"+now+"' ORDER BY SOUSHINN_DATE DESC LIMIT 1",'mail_observed'))[0]?.[0];
   if(!dateTime(observed)||observed>now)throw Error('member_mail_observation_invalid');
   stage='operator_senders';
   operators=await findOperatorSenders(ops,month+'-01',observed);
  }
  stage='member_mail_rows';
  const {output:rows,timelineRows}=await monthRows(mail,ops,roster,operators,observed);
  if(process.env.MEMBER_MAIL_FORCE==='true'){
   stage='category_samples';
   await verifyCategorySamples(mail,ops,rows,observed);
  }
  stage='write_rollup';
  await writeReport(sheets,book,'mail-'+month,Number('19'+month.replace('-','')),meta,headers,rows);
  if(timelineRows.length){
   const earlier=previousTimeline?(await sheets.spreadsheets.values.get({spreadsheetId:book,range:`'${timelineTitle}'!A2:E`,valueRenderOption:'UNFORMATTED_VALUE'})).data.values??[]:[];
   const fresh=new Set(timelineRows.map(([id])=>id));
   const kept=earlier.filter(([id])=>roster.has(id)&&!fresh.has(id));
   await writeReport(sheets,book,timelineTitle,Number('20'+month.replace('-','')),meta,timelineHeaders,[...timelineRows,...kept]);
  }
  console.log(JSON.stringify({memberMail:month,verifiedRecords:rows.length,withCategories:rows.filter(row=>row[5]!=='').length,
   dailyRecords:timelineRows.length,firstSends:timelineRows.filter(row=>JSON.parse(row[4]).sent).length,
   linkedPrior:timelineRows.filter(row=>JSON.parse(row[4]).prior.length).length,
   typedPrior:timelineRows.filter(row=>JSON.parse(row[4]).prior.some(event=>event[2]!=='unknown')).length}));
 }
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)try{await main();}catch(error){
 const reason=error instanceof Error&&/^[a-z0-9_]+$/.test(error.message)?error.message:error?.name??'collection_failed';
 console.error(JSON.stringify({module:'member-mail',stage,reason,httpStatus:error?.response?.status}));
 process.exitCode=1;
}
