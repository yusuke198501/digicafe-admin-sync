import {pathToFileURL} from 'node:url';
import {requestMirror,workflowIdentity} from './site-sheet8-mirror.mjs';

const boxes=['A','B','E'];
// The read-only export interface delivers at most 400 records per page.
const pageSize=250;
const dayMs=86_400_000;
const validId=value=>typeof value==='string'&&/^[1-9]\d{0,9}$/.test(value);

function parseTime(stamp){
 const time=typeof stamp==='string'?Date.parse(stamp.replace(' ','T')+'Z'):NaN;
 if(!Number.isFinite(time)||new Date(time).toISOString().slice(0,19).replace('T',' ')!==stamp){
  throw Error('invalid_box_inactive_timestamp');
 }
 return time;
}

async function readCharacters(ops,total){
 const members=new Map();
 for(const box of boxes){
  let last='0';
  let size=pageSize;
  while(size===pageSize){
   const page=await ops(
    `SELECT uid AS character_id FROM digicafe.user_data FORCE INDEX (\`group\`)
     WHERE group_name='${box}' AND uid>${last} ORDER BY uid LIMIT ${pageSize}`,'character_id');
   size=page.length;
   for(const [id] of page){
    if(!validId(id)||Number(id)<=Number(last)||members.has(id))throw Error('invalid_box_inactive_character');
    members.set(id,box);
    last=id;
   }
   if(members.size>total||size>pageSize)throw Error('box_inactive_membership_changed');
  }
 }
 if(members.size!==total)throw Error('box_inactive_membership_changed');
 return members;
}

async function latestReceipts(mail,ids,observedAt,observed){
 const characters=ids.map(id=>'SELECT '+id+' AS character_id').join(' UNION ALL ');
 const records=await mail(
  `SELECT c.character_id AS character_id, COALESCE((
     SELECT CONCAT(DATE_FORMAT(m.SOUSHINN_DATE,'%Y-%m-%d %H:%i:%s'),'|',IF(u.uid IS NULL,'unknown','user'))
     FROM digicafe.mail_data m FORCE INDEX (JUSHINN_UID_2)
     LEFT JOIN digicafe.user_data u ON u.uid=m.SOUSHINN_UID
     WHERE m.JUSHINN_UID=c.character_id AND m.SOUSHINN_DATE<='${observedAt}'
       AND m.SOUSHINN_UID>0 AND m.SOUSHINN_UID<>m.JUSHINN_UID
       AND (u.uid IS NULL OR COALESCE(u.frm,'')<>'uf_mkt')
     ORDER BY m.SOUSHINN_DATE DESC LIMIT 1
   ),'') AS latest_receipt FROM (${characters}) c ORDER BY c.character_id`,'character_id');
 const idsSet=new Set(ids);
 const receipts=new Map();
 for(const [id,receipt] of records){
  if(!idsSet.has(id)||receipts.has(id)||typeof receipt!=='string')throw Error('invalid_box_inactive_receipt');
  if(!receipt){receipts.set(id,null);continue;}
  const [stamp,sender,...rest]=receipt.split('|');
  const time=parseTime(stamp);
  if(rest.length||time>observed||!['user','unknown'].includes(sender))throw Error('invalid_box_inactive_receipt');
  receipts.set(id,{stamp,time,sender});
 }
 if(receipts.size!==ids.length)throw Error('box_inactive_receipts_incomplete');
 return receipts;
}

export async function collectBoxInactiveExport(ops,mail){
 const [[observedAt,rawTotal]]=(await ops(
  "SELECT DATE_FORMAT(NOW(),'%Y-%m-%d %H:%i:%s') AS observed_at, CAST(COUNT(*) AS CHAR) AS box_total "+
  "FROM digicafe.user_data WHERE group_name IN ('A','B','E')",'observed_at'));
 const observed=parseTime(observedAt),boxCount=Number(rawTotal);
 if(!/^\d+$/.test(rawTotal)||!Number.isSafeInteger(boxCount))throw Error('invalid_box_inactive_count');
 const members=await readCharacters(ops,boxCount),ids=[...members.keys()];
 const rows=[];
 let missingReceiveCount=0,uncertainCount=0;
 for(let offset=0;offset<ids.length;offset+=pageSize){
  const receipts=await latestReceipts(mail,ids.slice(offset,offset+pageSize),observedAt,observed);
  for(const [id,receipt] of receipts){
   if(!receipt){missingReceiveCount++;continue;}
   if(receipt.sender==='unknown'){uncertainCount++;continue;}
   if(receipt.time<=observed-14*dayMs)rows.push([id,members.get(id),receipt.stamp]);
  }
 }
 return {observedAt,boxCount,missingReceiveCount,uncertainCount,rows};
}

async function run(){
 const token=await workflowIdentity();
 let request;
 try{({request}=await requestMirror(token,{boxInactiveExport:'claim'}));}
 catch(error){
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
  const report=await collectBoxInactiveExport(ops,mail);
  await requestMirror(token,{...request,boxInactiveExport:'finish',report});
  console.log(JSON.stringify({boxInactiveExport:{observedAt:report.observedAt,matches:report.rows.length}}));
 }catch(error){
  await requestMirror(token,{...request,boxInactiveExport:'fail'}).catch(()=>{});
  throw error;
 }
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 run().catch(error=>{
  const reason=/^[a-z0-9_]+$/.test(error.message)?error.message:'read_failed';
  console.error('box_inactive_export_failed: '+reason);
  process.exitCode=1;
 });
}
