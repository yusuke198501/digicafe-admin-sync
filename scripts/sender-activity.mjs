import {pathToFileURL} from 'node:url';

const book='1vMU-I1u4JkgjpZyFH45AYL8QH5KNsEpNlgVvJncuHM8';
const tab='sender-reply-waiting';
const sheetId=206122223;
const contactTab='sender-last-contact';
const contactSheetId=206122224;
const header=['照合時刻（JST）','対応候補','未返信確認済み','判定保留'];
const listHeader=['会員ID','最も早い未返信送信日時（JST）','未返信を確認した相手の数','判定','BOX','MKT相手ID'];
const contactHeader=['集計時刻（JST）','今日未送信','BOX別人数'];
const contactColumns=['会員ID','最終送信日時（JST）','相手ID','BOX区分','最終ログイン日時（JST）','最終個別返信日時（JST）'];
const contactColumnEnds={4:'D',5:'E',6:'F'};
const selectedColumns='properties(sheetId,title,gridProperties(rowCount,columnCount))';
const shardCount=127;
const pageSize=350;
const matchSeconds=10;

const id=value=>typeof value==='string'&&/^[1-9]\d{0,9}$/.test(value);
const stamp=value=>typeof value==='string'&&/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(value);
const seconds=value=>Date.parse(value.replace(' ','T')+'Z')/1000;
const clock=value=>new Date(value*1000).toISOString().slice(0,19).replace('T',' ');
const inDays=(day,offset)=>clock(seconds(day+' 00:00:00')+offset*86400);
const pairKey=(member,peer)=>member+'/'+peer;
const requireValue=(condition,error)=>{if(!condition)throw Error(error);};

function count(value){
 requireValue(/^\d+$/.test(value)&&Number.isSafeInteger(Number(value)),'invalid_count');
 return Number(value);
}

function byPair(rows){
 const result=new Map();
 for(const row of rows){
  const key=pairKey(row[0],row[1]);
  const group=result.get(key)??[];
  group.push(row);
  result.set(key,group);
 }
 return result;
}

// The existing phpMyAdmin reader returns at most 400 rows per request.
// An explicit cap lets us split and retry instead of interpreting truncation as missing activity.
async function readBatches(read,items,batchSize,sql,marker){
 const result=[];
 async function readBatch(batch){
  const rows=await read(sql(batch)+' LIMIT '+pageSize,marker);
  if(rows.length<pageSize){result.push(...rows);return;}
  requireValue(batch.length>1,'sender_activity_single_item_limit');
  const middle=Math.floor(batch.length/2);
  await readBatch(batch.slice(0,middle));
  await readBatch(batch.slice(middle));
 }
 for(let i=0;i<items.length;i+=batchSize)await readBatch(items.slice(i,i+batchSize));
 return result;
}

async function readCohort(read,range){
 const {from,three,yesterday,today,observed}=range;
 const chunks=Array.from({length:26},(_,index)=>'SUBSTRING(c.candidate_ids,'+(index*40+1)+',40) AS part'+index);
 const rows=await read(
  "SELECT c.shard,c.seven_days,c.three_days,c.two_days,c.one_day,"+chunks.join(',')+" FROM ("+
  "SELECT MOD(s.uid,"+shardCount+") AS shard,COUNT(*) AS seven_days,SUM(s.last_sent>='"+three+"') AS three_days,"+
  "SUM(s.last_sent>='"+yesterday+"') AS two_days,SUM(s.last_sent>='"+today+"') AS one_day,"+
  "COALESCE(GROUP_CONCAT(IF(s.last_sent<'"+today+"',CONCAT(IF(s.last_sent<'"+yesterday+"','Y','N'),LPAD(HEX(s.uid),8,'0')),NULL) "+
  "ORDER BY s.uid SEPARATOR ''),'') AS candidate_ids "+
  "FROM (SELECT m.SOUSHINN_UID AS uid,MAX(m.SOUSHINN_DATE) AS last_sent FROM digicafe.mail_data m FORCE INDEX (SOUSHINN_DATE) "+
  "STRAIGHT_JOIN digicafe.user_data u ON u.uid=m.SOUSHINN_UID AND u.sex=0 "+
  "WHERE m.SOUSHINN_DATE>='"+from+"' AND m.SOUSHINN_DATE<='"+observed+"' GROUP BY m.SOUSHINN_UID) s "+
  "GROUP BY 1) c ORDER BY c.shard LIMIT "+shardCount,'shard');
 const counts=[0,0,0,0],ids=new Set(),idleIds=new Set(),seen=new Set();
 for(const [shard,...columns] of rows){
  const bucket=count(shard);
  requireValue(bucket<shardCount&&!seen.has(bucket)&&columns.length===4+chunks.length,'invalid_sender_shard');
  seen.add(bucket);
  const values=columns.slice(0,4).map(count);
  requireValue(values.every((n,i)=>i===0||values[i-1]>=n),'invalid_sender_counts');
  for(const [i,value] of values.entries())counts[i]+=value;
  const packed=columns.slice(4).join('');
  requireValue(/^(?:[YN][A-F0-9]{8})*$/.test(packed)&&packed.length===9*(values[0]-values[3]),'sender_cohort_incomplete');
  for(const token of packed.match(/.{9}/g)??[]){
   const uid=String(parseInt(token.slice(1),16));
   requireValue(id(uid)&&Number(uid)%shardCount===bucket&&!idleIds.has(uid),'invalid_candidate_id');
   idleIds.add(uid);
   if(token[0]==='Y')ids.add(uid);
  }
 }
 requireValue(ids.size===counts[0]-counts[2],'sender_cohort_count_mismatch');
 requireValue(idleIds.size===counts[0]-counts[3],'idle_sender_count_mismatch');
 return {counts,ids,idleIds};
}

function readLastContacts(mail,ids,range){
 return readBatches(mail,[...ids],120,batch=>{
  const users=batch.map(uid=>"SELECT "+uid+" AS member_uid").join(' UNION ALL ');
  return "SELECT c.member_uid,COALESCE(NULLIF(m.JUSHINN_UID,0),'') AS peer_uid,DATE_FORMAT(m.SOUSHINN_DATE,'%Y-%m-%d %H:%i:%s') AS last_sent,"+
   "CASE WHEN u.frm='uf_mkt' THEN 'mkt' WHEN u.uid IS NULL THEN 'unclassified' ELSE 'other' END AS peer_kind,"+
   "CASE WHEN YEAR(sender.lastlogin)>0 AND MONTH(sender.lastlogin)>0 AND DAYOFMONTH(sender.lastlogin)>0 "+
   "THEN DATE_FORMAT(sender.lastlogin,'%Y-%m-%d %H:%i:%s') ELSE '—' END AS last_login "+
   "FROM ("+users+") c LEFT JOIN digicafe.mail_data m ON m.MAIL_NO=("+
   "SELECT x.MAIL_NO FROM digicafe.mail_data x FORCE INDEX (SOUSHINN_UID_2) WHERE x.SOUSHINN_UID=c.member_uid "+
   "AND x.SOUSHINN_DATE>='"+range.from+"' AND x.SOUSHINN_DATE<'"+range.today+"' "+
   "ORDER BY x.SOUSHINN_DATE DESC,x.MAIL_NO DESC LIMIT 1) "+
   "LEFT JOIN digicafe.user_data u ON u.uid=m.JUSHINN_UID "+
   "LEFT JOIN digicafe.user_data sender ON sender.uid=c.member_uid ORDER BY c.member_uid";
 },'peer_uid');
}

function readMktPairs(mail,ids,range){
 return readBatches(mail,[...ids],120,batch=>
  "SELECT m.SOUSHINN_UID AS member_uid,m.JUSHINN_UID AS character_uid,"+
  "DATE_FORMAT(MAX(m.SOUSHINN_DATE),'%Y-%m-%d %H:%i:%s') AS last_sent "+
  "FROM digicafe.mail_data m FORCE INDEX (SOUSHINN_UID_2) STRAIGHT_JOIN digicafe.user_data u "+
  "ON u.uid=m.JUSHINN_UID AND u.frm='uf_mkt' WHERE m.SOUSHINN_UID IN ("+batch.join(',')+") "+
  "AND m.SOUSHINN_DATE>='"+range.from+"' AND m.SOUSHINN_DATE<'"+range.yesterday+"' "+
  "GROUP BY m.SOUSHINN_UID,m.JUSHINN_UID ORDER BY 1,2",'member_uid');
}

function readInbound(mail,pairs,observed){
 return readBatches(mail,pairs,90,batch=>{
  const select=batch.map(([member,peer,sent])=>
   "SELECT "+member+" AS member_uid,"+peer+" AS character_uid,'"+sent+"' AS sent_at").join(' UNION ALL ');
  return "SELECT p.member_uid,p.character_uid,m.MAIL_NO AS mail_no,DATE_FORMAT(m.SOUSHINN_DATE,'%Y-%m-%d %H:%i:%s') AS received_at "+
   "FROM ("+select+") p STRAIGHT_JOIN digicafe.mail_data m FORCE INDEX (SOUSHINN_UID_2) "+
   "ON m.SOUSHINN_UID=p.character_uid AND m.JUSHINN_UID=p.member_uid AND m.SOUSHINN_DATE>=p.sent_at "+
   "AND m.SOUSHINN_DATE<='"+observed+"' ORDER BY 1,2,4,3";
 },'mail_no');
}

function readActions(ops,inbound){
 const groups=[...byPair(inbound).values()];
 return readBatches(ops,groups,90,batch=>{
  const pairs=batch.map(([[member,peer]])=>"('"+member+"','"+peer+"')").join(',');
  const times=batch.flatMap(group=>group.map(row=>row[3])).sort();
  const start=clock(seconds(times[0])-matchSeconds),end=clock(seconds(times.at(-1))+matchSeconds);
  return "SELECT l.param2 AS member_uid,l.param1 AS character_uid,l.id AS action_id,"+
   "DATE_FORMAT(l.created_at,'%Y-%m-%d %H:%i:%s') AS action_at,l.send_source "+
   "FROM digicafe.log_staff_action l FORCE INDEX (idx_lsa_action_created_at) WHERE l.action='send_message' "+
   "AND l.created_at>='"+start+"' AND l.created_at<='"+end+"' AND (l.param2,l.param1) IN ("+pairs+") ORDER BY 1,2,4,3";
 },'action_id');
}

function inspectReplies(messages,actions){
 if(!messages?.length)return {status:'no_mail',lastConfirmedAt:null};
 const assigned=new Set();
 let unresolved=false;
 let lastConfirmedAt=null;
 for(const [,,,at] of messages){
  const nearby=(actions??[]).filter(row=>Math.abs(seconds(at)-seconds(row[3]))<=matchSeconds);
  // A manual action is conclusive only when no other send kind could match this mail.
  if(nearby.length&&nearby.every(row=>row[4]==='message')){
   if(lastConfirmedAt===null||at>lastConfirmedAt)lastConfirmedAt=at;
   continue;
  }
  const unmatched=nearby.filter(row=>!assigned.has(row[2])).sort((a,b)=>Math.abs(seconds(at)-seconds(a[3]))-Math.abs(seconds(at)-seconds(b[3])));
  if(!unmatched.length||nearby.some(row=>row[4]!=='list')){unresolved=true;continue;}
  assigned.add(unmatched[0][2]);
 }
 return {status:lastConfirmedAt?'replied':unresolved?'pending':'broadcast_only',lastConfirmedAt};
}

export async function collectSenderActivity(mail,ops,observed){
 requireValue(typeof observed==='string'&&stamp(observed)&&Number.isFinite(seconds(observed))&&clock(seconds(observed))===observed,'invalid_observed_time');
 const day=observed.slice(0,10),today=inDays(day,0),yesterday=inDays(day,-1);
 const range={from:inDays(day,-6),three:inDays(day,-2),yesterday,today,observed};
 const {counts,ids,idleIds}=await readCohort(mail,range);
 const contacts=await readLastContacts(mail,idleIds,range);
 const seenContacts=new Set();
 for(const [member,peer,sent,kind,lastLogin] of contacts){
  requireValue(idleIds.has(member)&&!seenContacts.has(member)&&(id(peer)||peer===''&&kind==='unclassified')&&
   stamp(sent)&&sent>=range.from&&sent<today&&['mkt','other','unclassified'].includes(kind),'invalid_last_contact');
  requireValue(lastLogin==='—'||stamp(lastLogin)&&Number.isFinite(seconds(lastLogin))&&clock(seconds(lastLogin))===lastLogin,'invalid_last_login');
  seenContacts.add(member);
 }
 requireValue(seenContacts.size===idleIds.size,'last_contact_count_mismatch');
 const pairs=await readMktPairs(mail,ids,range);
 const pairDates=new Map();
 for(const [member,peer,sent] of pairs){
  const key=pairKey(member,peer);
  requireValue(ids.has(member)&&id(peer)&&stamp(sent)&&sent>=range.from&&sent<yesterday&&!pairDates.has(key),'invalid_mkt_pair');
  pairDates.set(key,sent);
 }
 // Both lists use the same reverse-direction mail and operations log for a given pair.
 for(const [member,peer,sent,kind] of contacts){
  if(kind!=='mkt')continue;
  const key=pairKey(member,peer),previous=pairDates.get(key);
  requireValue(!previous||previous===sent,'last_contact_pair_mismatch');
  pairDates.set(key,sent);
 }
 const inboundPairs=[...pairDates.entries()].map(([key,sent])=>[...key.split('/'),sent]);
 const inbound=await readInbound(mail,inboundPairs,observed);
 for(const [member,peer,no,at] of inbound){
  const sent=pairDates.get(pairKey(member,peer));
  requireValue(sent&&id(no)&&stamp(at)&&at>=sent&&at<=observed,'invalid_inbound_mail');
 }
 const actions=await readActions(ops,inbound);
 const messagesByPair=byPair(inbound),actionsByPair=byPair(actions);
 for(const [member,peer,no,at] of actions)
  requireValue(messagesByPair.has(pairKey(member,peer))&&id(no)&&stamp(at),'invalid_send_action');
 const replies=new Map([...messagesByPair].map(([key,messages])=>[key,inspectReplies(messages,actionsByPair.get(key))]));
 const waitingByMember=new Map(), pending=new Set();
 for(const [member,peer,sent] of pairs){
  const status=replies.get(pairKey(member,peer))?.status??'no_mail';
  if(status==='pending'){pending.add(member);continue;}
  if(status==='replied')continue;
  const waiting=waitingByMember.get(member)??[];
  waiting.push({peer,sent,status});
  waitingByMember.set(member,waiting);
 }
 const peers=new Set(contacts.filter(row=>row[3]==='mkt').map(row=>row[1]));
 const waiting=[...waitingByMember].map(([member,list])=>{
  const first=list.sort((a,b)=>a.sent.localeCompare(b.sent)||Number(a.peer)-Number(b.peer))[0];
  peers.add(first.peer);
  pending.delete(member);
  return {member,first,peerCount:list.length};
 });
 const boxRows=await readBatches(ops,[...peers],150,batch=>
  "SELECT uid AS character_uid,COALESCE(NULLIF(TRIM(group_name),''),'BOX不明') AS box_name "+
  "FROM digicafe.user_data WHERE uid IN ("+batch.join(',')+") ORDER BY uid",'character_uid');
 const boxes=new Map();
 for(const [peer,box] of boxRows){
  requireValue(peers.has(peer)&&!boxes.has(peer),'invalid_box_result');
  if(/^[A-S]$/.test(box))boxes.set(peer,box);
 }
 waiting.sort((a,b)=>a.first.sent.localeCompare(b.first.sent)||Number(a.member)-Number(b.member));
 const lastContacts=contacts.map(([member,peer,sent,kind,lastLogin])=>{
  const reply=replies.get(pairKey(member,peer));
  const latestReply=kind==='other'?'対象外':kind==='unclassified'?'判定保留':
   reply?.lastConfirmedAt??(reply?.status==='pending'?'判定保留':'個別返信なし');
  return [member,sent,peer,kind==='mkt'?boxes.get(peer)??'unknown':kind,lastLogin,latestReply];
 });
 lastContacts.sort((a,b)=>a[3].localeCompare(b[3],'en')||b[1].localeCompare(a[1])||Number(a[0])-Number(b[0]));
 const unsentBreakdown={};
 for(const [key,from,index] of [['sevenDays',range.from,0],['threeDays',range.three,1],['twoDays',range.yesterday,2]]){
  const breakdown={waitingForUser:0,waitingForUs:0,pending:0,outside:0};
  for(const [,sent,,,,reply] of lastContacts){
   if(sent<from)continue;
   if(reply==='対象外')breakdown.outside++;
   else if(reply==='個別返信なし')breakdown.waitingForUs++;
   else if(stamp(reply)&&reply>sent&&reply<=observed)breakdown.waitingForUser++;
   else breakdown.pending++;
  }
  requireValue(Object.values(breakdown).reduce((sum,n)=>sum+n,0)===counts[index]-counts[3],'unsent_breakdown_count_mismatch');
  unsentBreakdown[key]=breakdown;
 }
 return {observed,counts,candidates:ids.size,pending:pending.size,lastContacts,unsentBreakdown,rows:waiting.map(({member,first,peerCount})=>
  [member,first.sent,peerCount,first.status==='no_mail'?'返信なし':'同報のみ',boxes.get(first.peer)??'BOX不明',first.peer])};
}

async function saveSnapshot(sheets,report){
 const prefix="'"+tab+"'!";
 const summaryRange=prefix+'A1:E4';
 const [meta,prior]=await Promise.all([
  sheets.spreadsheets.get({spreadsheetId:book,fields:'sheets('+selectedColumns+')'}),
  sheets.spreadsheets.values.get({spreadsheetId:book,range:summaryRange,valueRenderOption:'UNFORMATTED_VALUE'}),
 ]);
 const sheet=meta.data.sheets?.find(s=>s.properties?.sheetId===sheetId)?.properties;
 const current=prior.data.values;
 const width=sheet?.gridProperties?.columnCount;
 requireValue(sheet?.title===tab&&(width===5||width===listHeader.length)&&current&&
  header.every((label,i)=>current[0]?.[i]===label)&&listHeader.slice(0,5).every((label,i)=>current[3]?.[i]===label),'unexpected_destination_sheet');
 if(width===listHeader.length){
  const peerHeader=await sheets.spreadsheets.values.get({spreadsheetId:book,range:prefix+'F4:F4',valueRenderOption:'UNFORMATTED_VALUE'});
  requireValue(peerHeader.data.values?.[0]?.[0]===listHeader[5],'unexpected_peer_column');
 }
 const old=current[1];
 requireValue(stamp(old?.[0])&&Number.isSafeInteger(old[2])&&old[2]>=0&&old[2]+4<=sheet.gridProperties.rowCount,'unexpected_previous_snapshot');
 if(old[0]>=report.observed)return false;
 const rows=[header,[report.observed,report.candidates,report.rows.length,report.pending],
  ['sender-activity-v2',...report.counts,JSON.stringify(report.unsentBreakdown)],listHeader,...report.rows];
 const endRow=Math.max(rows.length,old[2]+4);
 const requests=[];
 if(width<listHeader.length)requests.push({appendDimension:{sheetId,dimension:'COLUMNS',length:listHeader.length-width}});
 if(endRow>sheet.gridProperties.rowCount)requests.push({appendDimension:{sheetId,dimension:'ROWS',length:endRow-sheet.gridProperties.rowCount}});
 requests.push({updateCells:{range:{sheetId,startRowIndex:0,endRowIndex:endRow,startColumnIndex:0,endColumnIndex:listHeader.length},fields:'userEnteredValue',
  rows:rows.map(sheetRow)}});
 const contactSheet=meta.data.sheets?.find(entry=>entry.properties?.sheetId===contactSheetId||entry.properties?.title===contactTab)?.properties;
 const tabPrefix="'"+contactTab+"'!";
 const buckets=new Map();
 for(const row of report.lastContacts)buckets.set(row[3],(buckets.get(row[3])??0)+1);
 const contactRows=[contactHeader,[report.observed,report.lastContacts.length,JSON.stringify([...buckets])],
  contactColumns,...report.lastContacts];
 let contactEnd=contactRows.length;
 if(contactSheet){
  const contactWidth=contactSheet.gridProperties?.columnCount;
  requireValue(contactSheet.title===contactTab&&contactSheet.sheetId===contactSheetId&&
   Object.hasOwn(contactColumnEnds,contactWidth),'unexpected_contact_sheet');
  const previousContact=(await sheets.spreadsheets.values.get({spreadsheetId:book,range:tabPrefix+'A1:'+contactColumnEnds[contactWidth]+'3',valueRenderOption:'UNFORMATTED_VALUE'})).data.values;
  requireValue(contactHeader.every((label,i)=>previousContact?.[0]?.[i]===label)&&
   contactColumns.slice(0,contactWidth).every((label,i)=>previousContact?.[2]?.[i]===label)&&
   Number.isSafeInteger(previousContact?.[1]?.[1])&&previousContact[1][1]>=0&&
   previousContact[1][1]+3<=contactSheet.gridProperties.rowCount,'unexpected_previous_contact_snapshot');
  contactEnd=Math.max(contactEnd,previousContact[1][1]+3);
  if(contactWidth<contactColumns.length)requests.push({appendDimension:{sheetId:contactSheetId,dimension:'COLUMNS',length:contactColumns.length-contactWidth}});
  if(contactEnd>contactSheet.gridProperties.rowCount)requests.push({appendDimension:{sheetId:contactSheetId,dimension:'ROWS',length:contactEnd-contactSheet.gridProperties.rowCount}});
 }else{
  requests.push({addSheet:{properties:{sheetId:contactSheetId,title:contactTab,gridProperties:{rowCount:contactEnd,columnCount:contactColumns.length,frozenRowCount:3}}}});
 }
 requests.push({updateCells:{range:{sheetId:contactSheetId,startRowIndex:0,endRowIndex:contactEnd,startColumnIndex:0,endColumnIndex:contactColumns.length},
  fields:'userEnteredValue',rows:contactRows.map(sheetRow)}});
 // Publish the counts and both private lists in the same atomic update.
 await sheets.spreadsheets.batchUpdate({spreadsheetId:book,requestBody:{requests}});
 const check=await sheets.spreadsheets.values.batchGet({spreadsheetId:book,ranges:[prefix+'A1:F'+endRow,tabPrefix+'A1:F'+contactEnd],valueRenderOption:'UNFORMATTED_VALUE'});
 requireValue(JSON.stringify(check.data.valueRanges?.map(range=>range.values))===JSON.stringify([rows,contactRows]),'sender_activity_readback_mismatch');
 return true;
}

const sheetRow=row=>({values:row.map(value=>({userEnteredValue:typeof value==='number'?{numberValue:value}:{stringValue:value}}))});

async function main(){
 const [{google},{openReader}]=await Promise.all([import('googleapis'),import('./daily-reply-within-24h.mjs')]);
 const observed=clock(Math.floor(Date.now()/1000)+9*3600);
 const [mail,ops]=await Promise.all([
  openReader(2,process.env.DC_MAIL_DETAIL_MYSQL_USER,process.env.DC_MAIL_DETAIL_MYSQL_PASSWORD),
  openReader(1,process.env.DC_SEND_LOG_MYSQL_USER,process.env.DC_SEND_LOG_MYSQL_PASSWORD),
 ]);
 const report=await collectSenderActivity(mail,ops,observed);
 let saved=false;
 if(process.env.VALIDATE_ONLY!=='true'){
  const auth=new google.auth.GoogleAuth({credentials:JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON??''),scopes:['https://www.googleapis.com/auth/spreadsheets']});
  saved=await saveSnapshot(google.sheets({version:'v4',auth}),report);
 }
 console.log(JSON.stringify({observed,counts:report.counts,candidates:report.candidates,confirmed:report.rows.length,
  pending:report.pending,unknownBox:report.rows.filter(row=>row[4]==='BOX不明').length,lastContacts:report.lastContacts.length,
  lastLoginAvailable:report.lastContacts.filter(row=>row[4]!=='—').length,
  lastReplyConfirmed:report.lastContacts.filter(row=>stamp(row[5])).length,unsentBreakdown:report.unsentBreakdown,saved}));
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url)
 main().catch(error=>{
  const message=error instanceof Error&&/^[a-z0-9_]+$/i.test(error.message)?error.message:'request_failed';
  console.error('sender_activity_failed: '+message);
  process.exitCode=1;
 });
