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

async function calibrateMailTypes(mail,ops,observed){
 const kinds=['list','message','get_users'];
 const day=observed.slice(0,10);
 const samples=[];
 for(const offset of [-2,-1]){
  const from=shiftDay(day,offset),to=shiftDay(from,1);
  for(const kind of kinds)
   samples.push("(SELECT l.send_source AS sample_kind,l.param1 AS sender,l.param2 AS recipient,l.created_at AS sent_at FROM digicafe.log_staff_action l"+
    " WHERE "+staffSources+" AND l.send_source='"+kind+"' AND l.created_at>='"+from+"' AND l.created_at<'"+to+"' ORDER BY l.created_at LIMIT 16)");
 }
 const actions=await ops('SELECT u.sample_kind AS sample_kind,u.sender,u.recipient,u.sent_at FROM ('+samples.join(' UNION ALL ')+') u','sample_kind');
 const safe=actions.filter(([kind,sender,recipient,at])=>kinds.includes(kind)&&uid(sender)&&uid(recipient)&&dateTime(at));
 if(!safe.length)return [[],[]];
 const source=safe.map(([kind,sender,recipient,at])=>"SELECT '"+kind+"' AS source_key,"+sender+" AS sender,"+recipient+" AS recipient,'"+at+"' AS sent_at").join(' UNION ALL ');
 const match="SELECT m.MAIL_NO FROM digicafe.mail_data m FORCE INDEX (SOUSHINN_UID_2) WHERE m.SOUSHINN_UID=s.sender AND m.JUSHINN_UID=s.recipient AND m.SOUSHINN_DATE BETWEEN DATE_SUB(s.sent_at, INTERVAL 10 SECOND) AND DATE_ADD(s.sent_at, INTERVAL 10 SECOND) ORDER BY ABS(TIMESTAMPDIFF(SECOND,m.SOUSHINN_DATE,s.sent_at)),m.MAIL_NO LIMIT 1";
 const rows=await mail("SELECT s.source_key AS source_key,m.STYPE_FLG AS message_type,COUNT(*) AS matches FROM ("+source+") s"+
  " LEFT JOIN digicafe.mail_data m ON m.MAIL_NO=("+match+") GROUP BY s.source_key,m.STYPE_FLG",'source_key');
 const flags=new Map(kinds.map(kind=>[kind,new Set()]));
 const coverage=new Map(kinds.map(kind=>[kind,0]));
 for(const [kind,flag,quantity] of rows){
  if(!flags.has(kind)||!/^\d{1,3}$/.test(flag))continue;
  flags.get(kind).add(flag);
  coverage.set(kind,coverage.get(kind)+number(quantity));
 }
 if(kinds.some(kind=>coverage.get(kind)<4))return [[],[]];
 return kinds.slice(0,2).map(kind=>[...flags.get(kind)].filter(flag=>kinds.every(other=>other===kind||!flags.get(other).has(flag))));
}

async function readMemberMail(read,ids,operators,[broadcastTypes,manualTypes],observed){
 const outgoing="m.SOUSHINN_UID=u.uid AND "+memberWindow('m.SOUSHINN_DATE','u.created_at',observed);
 const incoming=operators.length?"m.JUSHINN_UID=u.uid AND m.SOUSHINN_UID IN ("+operators.join(',')+") AND "+memberWindow('m.SOUSHINN_DATE','u.created_at',observed):null;
 const incomingFrom=" FROM digicafe.mail_data m FORCE INDEX (JUSHINN_UID_2) WHERE "+incoming;
 const category=types=>incoming&&types.length?"(SELECT COUNT(*)"+incomingFrom+" AND m.STYPE_FLG IN ("+types.join(',')+"))":"NULL";
 const sql="SELECT u.uid AS member_uid,"+timeKey('u.created_at')+
  ", (SELECT COUNT(*) FROM digicafe.mail_data m FORCE INDEX (SOUSHINN_UID_2) WHERE "+outgoing+") AS member_sent,"+
  (incoming?"(SELECT COUNT(*)"+incomingFrom+"), (SELECT "+timeKey('MAX(m.SOUSHINN_DATE)')+incomingFrom+")":"NULL,NULL")+
  ","+category(broadcastTypes)+","+category(manualTypes)+" FROM digicafe.user_data u WHERE u.uid IN ("+ids.join(',')+")";
 return read(sql,'member_uid');
}

async function monthRows(mail,roster,operators,types,observed){
 const ids=[...roster.keys()].sort((a,b)=>+a-+b);
 const output=[];
 for(let offset=0;offset<ids.length;offset+=chunkSize){
  const batch=ids.slice(offset,offset+chunkSize);
  const sqlRows=await readMemberMail(mail,batch,operators,types,observed);
  const included=new Set();
  for(const [id,registered,sentVal,receivedVal,rawLast,rawBroadcast,rawManual] of sqlRows){
   if(!batch.includes(id)||included.has(id)||!dateTime(registered)||registered.slice(0,10)!==roster.get(id))
    throw Error('member_registration_mismatch');
   included.add(id);
   if(registered>observed)continue;
   const sent=number(sentVal),received=operators.length?number(receivedVal):null;
   const last=received>0?rawLast:'';
   if(received>0&&(!dateTime(last)||last<registered||last>observed))throw Error('invalid_member_mail_time');
   const broadcast=received!==null&&types[0].length?number(rawBroadcast):null;
   const manual=received!==null&&types[1].length?number(rawManual):null;
   if(received!==null&&(broadcast??0)+(manual??0)>received)throw Error('member_mail_category_count');
   output.push([id,registered,observed,sent,received??'',broadcast??'',manual??'',last,received===null?'':'confirmed']);
  }
 }
 if(ids.length&&!output.length)throw Error('member_mail_result_empty');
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
 console.log(JSON.stringify({memberMail:month,verifiedRecords:rows.length,withOperatorMail:rows.filter(row=>row[4]!=='').length,withCategories:rows.filter(row=>row[5]!=='').length}));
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
 let mail,ops,observed,operators,types;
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
   try{types=await calibrateMailTypes(mail,ops,observed);}
   catch{types=[[],[]];console.warn('Member mail: delivery types could not be verified.');}
  }
  stage='member_mail_rows';
  const rows=await monthRows(mail,roster,operators,types,observed);
  stage='write_rollup';
  await writeMonth(sheets,book,month,meta,rows);
 }
}

try{await main();}catch(error){
 const reason=error instanceof Error&&/^[a-z0-9_]+$/.test(error.message)?error.message:error?.name??'collection_failed';
 console.error(JSON.stringify({module:'member-mail',stage,reason,httpStatus:error?.response?.status}));
 process.exitCode=1;
}
