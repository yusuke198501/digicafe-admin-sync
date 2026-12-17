import {openReader} from './daily-reply-within-24h.mjs';

const schema="TABLE_SCHEMA='digicafe'";
const channels=async read=>{
 const columns=await read("SELECT COLUMN_NAME AS field_name FROM information_schema.COLUMNS WHERE "+schema+" AND TABLE_NAME='mail_data' ORDER BY ORDINAL_POSITION",'field_name');
 const indexes=await read("SELECT INDEX_NAME AS index_name, COLUMN_NAME AS col, SEQ_IN_INDEX AS position FROM information_schema.STATISTICS WHERE "+schema+" AND TABLE_NAME='mail_data' ORDER BY INDEX_NAME,SEQ_IN_INDEX",'index_name');
 const users=await read("SELECT COLUMN_NAME AS identity_field FROM information_schema.COLUMNS WHERE "+schema+" AND TABLE_NAME='user_data' AND COLUMN_NAME REGEXP 'group|staff|char|dummy|admin|operator|^uid$|regist|created' ORDER BY ORDINAL_POSITION",'identity_field');
 const tables=await read("SELECT TABLE_NAME AS candidate FROM information_schema.TABLES WHERE "+schema+" AND TABLE_NAME REGEXP 'broadcast|mass.?mail|log_staff_action|otomail|auto_reply|staff|operator' ORDER BY TABLE_NAME LIMIT 90",'candidate').catch(()=>[]);
 return {columns,indexes,users,tables};
};
const sources=async read=>{
 const categories=await read("SELECT COALESCE(l.send_source,'') AS source_key,COUNT(*) AS events FROM digicafe.log_staff_action l WHERE l.action='send_message' AND l.created_at>='2026-12-16 00:00:00' AND l.created_at<'2026-12-17 00:00:00' GROUP BY l.send_source",'source_key');
 const tables=await read("SELECT TABLE_NAME AS candidate FROM information_schema.TABLES WHERE "+schema+" AND TABLE_NAME REGEXP 'broadcast|mass.?mail|log_staff_action|otomail|auto_reply|staff|operator' ORDER BY TABLE_NAME LIMIT 90",'candidate');
 const indexes=await read("SELECT INDEX_NAME AS index_name, COLUMN_NAME AS col, SEQ_IN_INDEX AS position FROM information_schema.STATISTICS WHERE "+schema+" AND TABLE_NAME='log_staff_action' ORDER BY INDEX_NAME,SEQ_IN_INDEX",'index_name');
 const counts=await read("SELECT COALESCE(l.send_source,'') AS source_key, SUM(l.param1 REGEXP '^[1-9][0-9]*$' AND l.param2 REGEXP '^[1-9][0-9]*$') AS paired,COUNT(*) AS total FROM digicafe.log_staff_action l WHERE l.action='send_message' AND l.created_at>='2026-12-16 09:00:00' AND l.created_at<'2026-12-16 10:00:00' GROUP BY l.send_source",'source_key');
 return {categories,tables,indexes,counts};
};
const jobs=await Promise.allSettled([
 openReader(2,process.env.DC_MAIL_DETAIL_MYSQL_USER,process.env.DC_MAIL_DETAIL_MYSQL_PASSWORD).then(channels),
 openReader(1,process.env.DC_SEND_LOG_MYSQL_USER,process.env.DC_SEND_LOG_MYSQL_PASSWORD).then(sources),
]);
for(const [i,result] of jobs.entries()){
 if(result.status==='fulfilled')console.log(JSON.stringify({server:i===0?'mail':'operations',...result.value}));
 else{console.error(JSON.stringify({server:i===0?'mail':'operations',reason:/^[a-z0-9_]+$/.test(result.reason?.message)?result.reason.message:'probe_failed'}));process.exitCode=1;}
}
try{
 const [mail,ops]=await Promise.all([
  openReader(2,process.env.DC_MAIL_DETAIL_MYSQL_USER,process.env.DC_MAIL_DETAIL_MYSQL_PASSWORD),
  openReader(1,process.env.DC_SEND_LOG_MYSQL_USER,process.env.DC_SEND_LOG_MYSQL_PASSWORD),
 ]);
 for(const kind of ['list','message','get_users']){
  const sent=await ops("SELECT l.param1 AS from_uid,l.param2,l.created_at FROM digicafe.log_staff_action l WHERE l.action='send_message' AND l.send_source='"+kind+"' AND l.created_at>='2026-12-16 12:00:00' AND l.created_at<'2026-12-17 00:00:00' ORDER BY l.created_at LIMIT 12",'from_uid');
  const safe=sent.filter(([from,to,at])=>/^[1-9]\d{0,14}$/.test(from)&&/^[1-9]\d{0,14}$/.test(to)&&/^2026-12-16 \d\d:\d\d:\d\d$/.test(at));
  const parts=safe.map(([from,to,at])=>"SELECT "+from+" AS sender,"+to+" AS recipient,'"+at+"' AS sent_at").join(' UNION ALL ');
  if(!parts){console.log(JSON.stringify({kind,sampled:sent.length,matched:0,exact:0}));continue;}
  const [[matched,exact]]=await mail("SELECT SUM(EXISTS(SELECT 1 FROM digicafe.mail_data m FORCE INDEX (SOUSHINN_UID_2) WHERE m.SOUSHINN_UID=s.sender AND m.JUSHINN_UID=s.recipient AND m.SOUSHINN_DATE BETWEEN DATE_SUB(s.sent_at, INTERVAL 10 SECOND) AND DATE_ADD(s.sent_at, INTERVAL 10 SECOND))) AS matched_mail,SUM(EXISTS(SELECT 1 FROM digicafe.mail_data m FORCE INDEX (SOUSHINN_UID_2) WHERE m.SOUSHINN_UID=s.sender AND m.JUSHINN_UID=s.recipient AND m.SOUSHINN_DATE=s.sent_at)) AS exact FROM ("+parts+") s",'matched_mail');
  console.log(JSON.stringify({kind,sampled:sent.length,matched,exact}));
 }
}catch(error){console.error(JSON.stringify({matches:false,reason:/^[a-z0-9_]+$/.test(error?.message)?error.message:'probe_failed'}));process.exitCode=1;}
