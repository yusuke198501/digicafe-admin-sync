import {google} from 'googleapis';
import {openReader} from './daily-reply-within-24h.mjs';
import {jstTimestamp} from './sync-sheet8.js';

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
const shiftDay=(day,by)=>new Date(Date.parse(day+'T00:00:00Z')+by*86400000).toISOString().slice(0,10);
let stage='open_destination';

async function findOperatorSenders(read,from,observed){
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
 if(!ids.length)return new Map();
 const membership=ids.map(id=>"'"+id+"'").join(',');
 const registeredWhen="CASE l.param2 "+records.map(({id,registered})=>"WHEN '"+id+"' THEN '"+registered+"'").join(' ')+" END";
 const totals=new Map(ids.map(id=>[id,[0,0,0]]));
 const first=records.map(({registered})=>registered).sort()[0].slice(0,10);
 for(let start=first;start<=observed.slice(0,10);start=shiftDay(start,4)){
  const exclusive=shiftDay(start,4)+' 00:00:00';
  const sql="SELECT '0' AS member_uid,0,0,0 UNION ALL "+
   "SELECT l.param2,SUM(l.send_source='list'),SUM(l.send_source='message'),COUNT(*)"+
   " FROM digicafe.log_staff_action l FORCE INDEX (idx_lsa_action_created_at)"+
   " WHERE "+staffSources+" AND "+memberWindow('l.created_at',"'"+start+" 00:00:00'",observed)+" AND l.created_at<'"+exclusive+
   "' AND l.param2 IN ("+membership+") AND l.created_at>=("+registeredWhen+") AND l.param1 REGEXP '^[1-9][0-9]*$' AND CHAR_LENGTH(l.param1)<=15"+
   " GROUP BY l.param2";
  const rows=await ops(sql,'member_uid');
  if(!rows.some(([id])=>id==='0'))throw Error('category_window_not_confirmed');
  for(const [id,broadcast,manual,total] of rows){
   if(id==='0')continue;
   const counts=totals.get(id);
   if(!counts)throw Error('unexpected_category_member');
   counts[0]+=number(broadcast);
   counts[1]+=number(manual);
   counts[2]+=number(total);
  }
 }
 return totals;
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
   const category=categories?.get(id);
   // Mail deliveries and actions are different sources. Never claim more categorized deliveries than confirmed receipts.
   const [broadcast,manual]=received!==null&&category&&category[2]<=received?category:[null,null];
   output.push([id,registered,observed,sent,received??'',broadcast??'',manual??'',last,received===null?'':'confirmed']);
  }
 }
 if(ids.length&&!output.length)throw Error('member_mail_result_empty');
 // A wholly empty action cohort cannot justify reporting both categories as zero
 // when the mailbox shows verified operator messages.
 if(output.some(row=>row[4]>0)&&!output.some(row=>row[5]>0||row[6]>0))
  for(const row of output){row[5]='';row[6]='';}
 return output;
}

async function writeMonth(sheets,book,month,meta,rows){
 const title='mail-'+month;
 const tab=meta.find(item=>item.title===title);
 const sheetId=tab?.sheetId??Number('19'+month.replace('-',''));
 const values=[headers,...rows];
 const requests=[];
 if(!tab)requests.push({addSheet:{properties:{title,sheetId,gridProperties:{rowCount:values.length,columnCount:headers.length,frozenRowCount:1}}}});
 else if(tab.gridProperties.rowCount<values.length)
  requests.push({appendDimension:{sheetId,dimension:'ROWS',length:values.length-tab.gridProperties.rowCount}});
 requests.push({updateCells:{range:{sheetId,startRowIndex:0,endRowIndex:Math.max(values.length,tab?.gridProperties.rowCount??0),startColumnIndex:0,endColumnIndex:headers.length},
  fields:'userEnteredValue',rows:values.map(row=>({values:row.map(value=>({userEnteredValue:typeof value==='number'?{numberValue:value}:{stringValue:value}}))}))}});
 await sheets.spreadsheets.batchUpdate({spreadsheetId:book,requestBody:{requests}});
 const check=(await sheets.spreadsheets.values.get({spreadsheetId:book,range:`'${title}'!A1:I${values.length}`,valueRenderOption:'UNFORMATTED_VALUE'})).data.values??[];
 const normalize=row=>row.concat(Array(Math.max(0,headers.length-row.length)).fill('')).map(cell=>cell??'');
 if(JSON.stringify(check.map(normalize))!==JSON.stringify(values.map(normalize)))throw Error('member_mail_readback_failed');
 console.log(JSON.stringify({memberMail:month,verifiedRecords:rows.length,withOperatorMail:rows.filter(row=>row[4]!=='').length,
  withCategories:rows.filter(row=>row[5]!=='').length,positiveBroadcast:rows.filter(row=>row[5]>0).length,positiveManual:rows.filter(row=>row[6]>0).length}));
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
  if(prior&&process.env.MEMBER_MAIL_FORCE!=='true'){
   const previous=(await sheets.spreadsheets.values.get({spreadsheetId:book,range:`'mail-${month}'!C2:C2`,valueRenderOption:'UNFORMATTED_VALUE'})).data.values?.[0]?.[0];
   if(typeof previous==='string'&&previous.slice(0,10)===now.slice(0,10))continue;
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
  const rows=await monthRows(mail,ops,roster,operators,observed);
  if(process.env.MEMBER_MAIL_FORCE==='true'){
   stage='category_samples';
   await verifyCategorySamples(mail,ops,rows,observed);
  }
  stage='write_rollup';
  await writeMonth(sheets,book,month,meta,rows);
 }
}

try{await main();}catch(error){
 const reason=error instanceof Error&&/^[a-z0-9_]+$/.test(error.message)?error.message:error?.name??'collection_failed';
 console.error(JSON.stringify({module:'member-mail',stage,reason,httpStatus:error?.response?.status}));
 process.exitCode=1;
}
