import {pathToFileURL} from 'node:url';
import {requestMirror,workflowIdentity} from './site-sheet8-mirror.mjs';

const pageSize=25;
const dayMs=86_400_000;
const validId=value=>typeof value==='string'&&/^[1-9]\d{0,9}$/.test(value);
const requireValue=(condition,error)=>{if(!condition)throw Error(error);};
const formatTime=time=>new Date(time).toISOString().slice(0,19).replace('T',' ');

function readCount(value){
 const count=Number(value);
 requireValue(/^\d+$/.test(value)&&Number.isSafeInteger(count),'invalid_box_e_count');
 return count;
}

function parseTime(stamp){
 const utc=typeof stamp==='string'?Date.parse(stamp.replace(' ','T')+'Z'):NaN;
 requireValue(Number.isFinite(utc)&&formatTime(utc)===stamp,'invalid_box_e_timestamp');
 return utc;
}

async function firstBroadcasts(ops,observedAt,observed,total){
 const rows=[];
 let last='0';
 while(rows.length<total){
  const page=await ops(
   "SELECT c.uid AS character_id,COALESCE((SELECT DATE_FORMAT(l.created_at,'%Y-%m-%d %H:%i:%s') "+
   "FROM digicafe.log_staff_action l FORCE INDEX (idx_lsa_action_param1_created_at_account) "+
   "WHERE l.action='send_message' AND l.param1=CAST(c.uid AS CHAR) AND l.send_source='list' "+
   "AND l.created_at<='"+observedAt+"' ORDER BY l.created_at LIMIT 1),'') AS first_broadcast_at "+
   "FROM digicafe.user_data c FORCE INDEX (`group`) WHERE c.group_name='E' AND c.uid>"+last+
   " ORDER BY c.uid LIMIT "+pageSize,'character_id');
  requireValue(page.length===Math.min(pageSize,total-rows.length),'box_e_membership_changed');
  for(const [id,firstAt] of page){
   requireValue(validId(id)&&Number(id)>Number(last),'invalid_box_e_character');
   requireValue(firstAt===''||parseTime(firstAt)<=observed,'invalid_box_e_first_broadcast');
   rows.push([id,firstAt]);
   last=id;
  }
 }
 return rows;
}

async function countRecipients(mail,batch,from,observedAt){
 const ids=new Set(batch.map(([id])=>id));
 const rows=await mail(
  "SELECT m.JUSHINN_UID AS character_id, "+
  "COUNT(DISTINCT IF(u.uid IS NOT NULL AND COALESCE(u.frm,'')<>'uf_mkt',m.SOUSHINN_UID,NULL)) AS user_count, "+
  "COUNT(DISTINCT IF(u.uid IS NULL,m.SOUSHINN_UID,NULL)) AS unknown_count "+
  "FROM digicafe.mail_data m FORCE INDEX (JUSHINN_UID_2) LEFT JOIN digicafe.user_data u ON u.uid=m.SOUSHINN_UID "+
  "WHERE m.SOUSHINN_DATE>='"+from+"' AND m.SOUSHINN_DATE<='"+observedAt+"' AND m.JUSHINN_UID IN ("+[...ids].join(',')+") "+
  "AND m.SOUSHINN_UID>0 AND m.SOUSHINN_UID<>m.JUSHINN_UID GROUP BY m.JUSHINN_UID ORDER BY m.JUSHINN_UID",'character_id');
 const counts=new Map();
 for(const [id,users,unknown] of rows){
  requireValue(ids.has(id)&&!counts.has(id),'invalid_box_e_receive_result');
  counts.set(id,[readCount(users),readCount(unknown)]);
 }
 return counts;
}

export async function collectBoxEExport(ops,mail){
 const [[observedAt,rawTotal]]=await ops(
  "SELECT DATE_FORMAT(NOW(),'%Y-%m-%d %H:%i:%s') AS observed_at,COUNT(*) AS box_e "+
  "FROM digicafe.user_data WHERE group_name='E'",'observed_at');
 const boxCount=readCount(rawTotal);
 requireValue(boxCount<=1000,'box_e_membership_limit');
 const now=parseTime(observedAt);
 const from=formatTime(now-dayMs);
 const characters=await firstBroadcasts(ops,observedAt,now,boxCount);
 const eligible=characters.filter(([,at])=>at&&parseTime(at)<=now-7*dayMs);
 let uncertainCount=0;
 const rows=[];
 for(let offset=0;offset<eligible.length;offset+=pageSize){
  const batch=eligible.slice(offset,offset+pageSize);
  const counts=await countRecipients(mail,batch,from,observedAt);
  for(const [id,at] of batch){
   const [users,unknown]=counts.get(id)??[0,0];
   if(users>5)continue;
   if(unknown>0){uncertainCount++;continue;}
   if(users>=1)rows.push([id,at,users]);
  }
 }
 return {observedAt,boxCount,eligibleCount:eligible.length,missingBroadcastCount:characters.filter(row=>!row[1]).length,uncertainCount,rows};
}

async function run(){
 const token=await workflowIdentity();
 let request;
 try{({request}=await requestMirror(token,{boxEExport:'claim'}));}
 catch(error){
  // The collector can be installed before the Site version that accepts requests.
  if(error.message==='sheet8_database_http_400')return;
  throw error;
 }
 if(!request)return;
 try{
  const {openReader}=await import('./daily-reply-within-24h.mjs');
  const [ops,mail]=await Promise.all([
   openReader(1,process.env.DC_SEND_LOG_MYSQL_USER,process.env.DC_SEND_LOG_MYSQL_PASSWORD),
   openReader(2,process.env.DC_MAIL_DETAIL_MYSQL_USER,process.env.DC_MAIL_DETAIL_MYSQL_PASSWORD),
  ]);
  const report=await collectBoxEExport(ops,mail);
  await requestMirror(token,{...request,boxEExport:'finish',report});
  console.log(JSON.stringify({boxEExport:{observedAt:report.observedAt,matches:report.rows.length,eligible:report.eligibleCount}}));
 }catch(error){
  await requestMirror(token,{...request,boxEExport:'fail'}).catch(()=>{});
  throw error;
 }
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 run().catch(error=>{
  const reason=/^[a-z0-9_]+$/.test(error.message)?error.message:'read_failed';
  console.error('box_e_export_failed: '+reason);
  process.exitCode=1;
 });
}
