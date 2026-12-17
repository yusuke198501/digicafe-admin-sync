import {openReader} from './daily-reply-within-24h.mjs';

const schema="TABLE_SCHEMA='digicafe'";
const channels=async read=>{
 const columns=await read("SELECT COLUMN_NAME AS field_name FROM information_schema.COLUMNS WHERE "+schema+" AND TABLE_NAME='mail_data' ORDER BY ORDINAL_POSITION",'field_name');
 const indexes=await read("SELECT INDEX_NAME AS index_name, COLUMN_NAME AS col, SEQ_IN_INDEX AS position FROM information_schema.STATISTICS WHERE "+schema+" AND TABLE_NAME='mail_data' ORDER BY INDEX_NAME,SEQ_IN_INDEX",'index_name');
 const users=await read("SELECT COLUMN_NAME AS identity_field FROM information_schema.COLUMNS WHERE "+schema+" AND TABLE_NAME='user_data' AND COLUMN_NAME REGEXP 'group|staff|char|dummy|admin|operator|^uid$|regist|created' ORDER BY ORDINAL_POSITION",'identity_field');
 const tables=await read("SELECT TABLE_NAME AS candidate FROM information_schema.TABLES WHERE "+schema+" AND TABLE_NAME REGEXP 'broadcast|mass.?mail|log_staff_action|otomail|auto_reply|staff|operator' ORDER BY TABLE_NAME LIMIT 90",'candidate');
 return {columns,indexes,users,tables};
};
const sources=async read=>{
 const categories=await read("SELECT COALESCE(l.send_source,'') AS source_key,COUNT(*) AS events FROM digicafe.log_staff_action l WHERE l.action='send_message' AND l.created_at>='2026-12-16 00:00:00' AND l.created_at<'2026-12-17 00:00:00' GROUP BY l.send_source",'source_key');
 const tables=await read("SELECT TABLE_NAME AS candidate FROM information_schema.TABLES WHERE "+schema+" AND TABLE_NAME REGEXP 'broadcast|mass.?mail|log_staff_action|otomail|auto_reply|staff|operator' ORDER BY TABLE_NAME LIMIT 90",'candidate');
 return {categories,tables};
};
const jobs=await Promise.allSettled([
 openReader(2,process.env.DC_MAIL_DETAIL_MYSQL_USER,process.env.DC_MAIL_DETAIL_MYSQL_PASSWORD).then(channels),
 openReader(1,process.env.DC_SEND_LOG_MYSQL_USER,process.env.DC_SEND_LOG_MYSQL_PASSWORD).then(sources),
]);
for(const [i,result] of jobs.entries()){
 if(result.status==='fulfilled')console.log(JSON.stringify({server:i===0?'mail':'operations',...result.value}));
 else{console.error(JSON.stringify({server:i===0?'mail':'operations',reason:/^[a-z0-9_]+$/.test(result.reason?.message)?result.reason.message:'probe_failed'}));process.exitCode=1;}
}
