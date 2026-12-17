export const timelineHeaders=['会員ID','登録日時','集計終了日時','日別件数','初回送信と直前受信'];
export const shiftDay=(day,by)=>new Date(Date.parse(day+'T00:00:00Z')+by*86400000).toISOString().slice(0,10);
const uid=value=>typeof value==='string'&&/^[1-9]\d{0,14}$/.test(value);
const mailId=value=>typeof value==='string'&&/^[1-9]\d{0,19}$/.test(value);
const stamp=value=>typeof value==='string'&&/^\d{4}-\d\d-\d\d (?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(value);
const hhmm=col=>"DATE_FORMAT("+col+",'%Y-%m-%d %H:%i:%s')";
const safeKind=kind=>['broadcast','manual','other','unknown'].includes(kind);
const marker='member_uid';

// phpMyAdmin abbreviates wide text cells. Fixed-width fields split across short
// columns keep each member's bounded group readable without exporting raw mail rows.
export function packedDays(select,fields,windowDays){
 const columns=Array.from({length:Math.ceil((10+6*fields.length)*windowDays/40)},(_,index)=>'SUBSTRING(g.packed,'+(index*40+1)+',40)');
 const packed="CONCAT(DATE_FORMAT(d.mail_day,'%Y-%m-%d'),"+fields.map(field=>"LPAD(HEX(d."+field+"),6,'0')").join(',')+")";
 return "SELECT '0' AS member_uid,"+columns.map(()=>"''").join(',')+" UNION ALL SELECT g.member_uid,"+columns.join(',')+
  " FROM (SELECT d.member_uid,GROUP_CONCAT("+packed+" ORDER BY d.mail_day SEPARATOR '') AS packed FROM ("+select+") d GROUP BY d.member_uid) g";
}

export function unpackDays(rows,ids,from,to,fields){
 if(!rows.some(([member])=>member==='0'))throw Error('member_mail_days_window_missing');
 const width=10+6*fields,byMember=new Map();
 for(const [member,...chunks] of rows){
  if(member==='0')continue;
  if(!ids.has(member)||byMember.has(member))throw Error('member_mail_day_key_invalid');
  const raw=chunks.filter(chunk=>chunk!==''&&chunk!=='NULL').join('');
  if(!raw.length||raw.length%width)throw Error('member_mail_day_cells_incomplete');
  const days=new Map();
  for(let i=0;i<raw.length;i+=width){
   const date=raw.slice(i,i+10),counts=raw.slice(i+10,i+width);
   if(!/^\d{4}-\d\d-\d\d$/.test(date)||date<from||date>=to||days.has(date)||!(/^[A-F0-9]+$/i.test(counts)))
    throw Error('member_mail_day_value_invalid');
   days.set(date,Array.from({length:fields},(_,field)=>parseInt(counts.slice(field*6,field*6+6),16)));
  }
  byMember.set(member,days);
 }
 return byMember;
}

export async function readDailyMailbox(read,records,operators,observed){
 const ids=new Set(records.map(({id})=>id));
 const totals=new Map(records.map(({id})=>[id,new Map()]));
 if(!ids.size)return totals;
 const first=records.map(({registered})=>registered.slice(0,10)).sort()[0];
 for(let from=first;from<=observed.slice(0,10);from=shiftDay(from,7)){
  const to=shiftDay(from,7);
  const membership=[...ids].join(',');
  const part=(inbound)=>{
   const index=inbound?'JUSHINN_UID_2':'SOUSHINN_UID_2';
   const memberColumn=inbound?'JUSHINN_UID':'SOUSHINN_UID';
   return "SELECT u.uid AS member_uid,DATE(m.SOUSHINN_DATE) AS mail_day,"+(inbound?'COUNT(*) AS received,0 AS sent':'0 AS received,COUNT(*) AS sent')+
    " FROM digicafe.user_data u STRAIGHT_JOIN digicafe.mail_data m FORCE INDEX ("+index+") ON m."+memberColumn+"=u.uid"+
    " WHERE u.uid IN ("+membership+") AND m.SOUSHINN_DATE>=u.created_at"+
    " AND m.SOUSHINN_DATE>='"+from+" 00:00:00' AND m.SOUSHINN_DATE<'"+to+" 00:00:00' AND m.SOUSHINN_DATE<='"+observed+"'"+
    (inbound?" AND m.SOUSHINN_UID IN ("+operators.join(',')+")":"")+" GROUP BY u.uid,DATE(m.SOUSHINN_DATE)";
  };
  const select="SELECT z.member_uid,z.mail_day,SUM(z.received) AS received,SUM(z.sent) AS sent FROM ("+
   part(false)+(operators.length?" UNION ALL "+part(true):"")+
   ") z GROUP BY z.member_uid,z.mail_day";
  const block=unpackDays(await read(packedDays(select,['received','sent'],7),marker),ids,from,to,2);
  for(const [member,days] of block)for(const [day,counts] of days)totals.get(member).set(day,counts);
 }
 return totals;
}

function firstMailSQL(ids,operators,observed,onlyLatest){
 if(!ids.every(uid)||!operators.every(uid)||!stamp(observed))throw Error('member_mail_sequence_scope_invalid');
 const outgoing="SELECT x.MAIL_NO FROM digicafe.mail_data x FORCE INDEX (SOUSHINN_UID_2) WHERE x.SOUSHINN_UID=u.uid AND x.SOUSHINN_DATE>=u.created_at AND x.SOUSHINN_DATE<='"+observed+"' ORDER BY x.SOUSHINN_DATE,x.MAIL_NO LIMIT 1";
 const incoming=same=>"SELECT x.MAIL_NO FROM digicafe.mail_data x FORCE INDEX (JUSHINN_UID_2) WHERE x.JUSHINN_UID=u.uid AND x.SOUSHINN_UID IN ("+operators.join(',')+")"+
  (same?" AND x.SOUSHINN_UID=f.JUSHINN_UID":"")+" AND x.SOUSHINN_DATE>=u.created_at AND x.SOUSHINN_DATE<=f.SOUSHINN_DATE"+
  " AND (x.SOUSHINN_DATE<f.SOUSHINN_DATE OR x.MAIL_NO<f.MAIL_NO) ORDER BY x.SOUSHINN_DATE DESC,x.MAIL_NO DESC LIMIT 1";
 return "SELECT u.uid AS member_uid,"+hhmm('f.SOUSHINN_DATE')+",f.MAIL_NO,f.JUSHINN_UID,"+
  (operators.length?hhmm('p.SOUSHINN_DATE')+",p.MAIL_NO,p.SOUSHINN_UID":"NULL,NULL,NULL")+","+
  (operators.length&&!onlyLatest?hhmm('s.SOUSHINN_DATE')+",s.MAIL_NO,s.SOUSHINN_UID":"NULL,NULL,NULL")+","+hhmm('u.created_at')+
  " FROM digicafe.user_data u LEFT JOIN digicafe.mail_data f ON f.MAIL_NO=("+outgoing+")"+
  (operators.length?" LEFT JOIN digicafe.mail_data p ON p.MAIL_NO=("+incoming(false)+")":"")+
  (operators.length&&!onlyLatest?" LEFT JOIN digicafe.mail_data s ON s.MAIL_NO=("+incoming(true)+")":"")+
  " WHERE u.uid IN ("+ids.join(',')+")";
}

async function classifyPrevious(ops,candidates){
 for(let offset=0;offset<candidates.length;offset+=120){
  const batch=candidates.slice(offset,offset+120);
  const inputs=batch.map(({from,to,at},index)=>"SELECT "+index+" AS seq,'"+from+"' AS sender,'"+to+"' AS recipient,CAST('"+at+"' AS DATETIME) AS received").join(' UNION ALL ');
  const window="l.action='send_message' AND l.param1=x.sender AND l.param2=x.recipient AND l.created_at BETWEEN DATE_SUB(x.received,INTERVAL 10 SECOND) AND DATE_ADD(x.received,INTERVAL 10 SECOND)";
  const sql="SELECT x.seq AS message_index, COALESCE((SELECT BIT_OR(CASE l.send_source WHEN 'list' THEN 1 WHEN 'message' THEN 2 WHEN 'get_users' THEN 4 ELSE 8 END)"+
   " FROM digicafe.log_staff_action l FORCE INDEX (idx_lsa_action_param1_created_at_account) WHERE "+window+"),0) AS source_mask FROM ("+inputs+") x";
  for(const [index,mask] of await ops(sql,'message_index')){
   const item=batch[Number(index)];
   if(!item||!/^\d+$/.test(index))throw Error('member_mail_prior_index_invalid');
   item.kind=({'1':'broadcast','2':'manual','4':'other'})[mask]??'unknown';
  }
 }
}

export async function auditPriorCategories(mail,ops,candidates,observed){
 const readColumns=(read,table)=>read("SELECT COLUMN_NAME AS column_name FROM information_schema.COLUMNS WHERE TABLE_SCHEMA='digicafe' AND TABLE_NAME='"+table+"' ORDER BY ORDINAL_POSITION",'column_name');
 const [mailColumns,operationColumns]=await Promise.allSettled([readColumns(mail,'mail_data'),readColumns(ops,'log_staff_action')]);
 const names=result=>result.status==='fulfilled'?result.value.map(([name])=>name).filter(name=>/^\w+$/.test(name)):[];
 console.log(JSON.stringify({priorAuditSchema:{mail:names(mailColumns),operation:names(operationColumns)}}));
 const flags={};
 const pattern=(flag,reply)=>/^\d{1,4}$/.test(flag)&&/^[01]$/.test(reply)?flag+'/'+reply:'other';
 const mailFlags="COALESCE(CAST(m.STYPE_FLG AS CHAR),'0'), IF(COALESCE(m.reply_key,'') IN ('','0'),0,1)";
 for(let offset=0;offset<candidates.length;offset+=250){
  const batch=candidates.slice(offset,offset+250);
  const byNumber=new Map(batch.map(item=>[item.number,item.kind]));
  const rows=await mail("SELECT m.MAIL_NO AS prior_number,"+mailFlags+" FROM digicafe.mail_data m WHERE m.MAIL_NO IN ("+[...byNumber.keys()].join(',')+")",'prior_number');
  if(rows.length!==batch.length)throw Error('prior_flag_rows_missing');
  for(const [number,flag,reply] of rows){
   if(!byNumber.has(number))throw Error('prior_flag_number_invalid');
   const key=byNumber.get(number)+':'+pattern(flag,reply);
   flags[key]=(flags[key]??0)+1;
  }
 }
 console.log(JSON.stringify({priorAuditFlags:flags}));
 const controls={};
 for(const kind of ['message','list','get_users']){
  const day=shiftDay(observed.slice(0,10),-1);
  const logs=await ops("SELECT l.param1 AS from_uid,l.param2,DATE_FORMAT(l.created_at,'%Y-%m-%d %H:%i:%s') FROM digicafe.log_staff_action l FORCE INDEX (idx_lsa_action_created_at) WHERE l.action='send_message' AND l.send_source='"+kind+"' AND l.created_at>='"+day+" 12:00:00' AND l.created_at<'"+day+" 14:00:00' LIMIT 100",'from_uid');
  if(!logs.length){controls[kind+':no_log']=0;continue;}
  if(logs.some(([a,b,t])=>!uid(a)||!uid(b)||!stamp(t)))throw Error('prior_control_invalid');
  const inputs=logs.map(([a,b,t],i)=>"SELECT "+i+" AS seq,"+a+" AS sender,"+b+" AS recipient,CAST('"+t+"' AS DATETIME) AS action_at").join(' UNION ALL ');
  const matching="SELECT d.MAIL_NO FROM digicafe.mail_data d FORCE INDEX (SOUSHINN_UID_2) WHERE d.SOUSHINN_UID=x.sender AND d.JUSHINN_UID=x.recipient AND d.SOUSHINN_DATE BETWEEN DATE_SUB(x.action_at,INTERVAL 10 SECOND) AND DATE_ADD(x.action_at,INTERVAL 10 SECOND) ORDER BY ABS(TIMESTAMPDIFF(SECOND,x.action_at,d.SOUSHINN_DATE)),d.MAIL_NO LIMIT 1";
  const rows=await mail("SELECT x.seq AS control_index,"+mailFlags+",m.MAIL_NO IS NOT NULL FROM ("+inputs+") x LEFT JOIN digicafe.mail_data m ON m.MAIL_NO=("+matching+")",'control_index');
  if(rows.length!==logs.length)throw Error('prior_control_incomplete');
  for(const [,flag,reply,matched] of rows){
   const key=kind+':'+(matched==='1'?pattern(flag,reply):'unmatched');
   controls[key]=(controls[key]??0)+1;
  }
 }
 console.log(JSON.stringify({priorAuditControls:controls}));
 const unknown=candidates.filter(item=>item.kind==='unknown');
 const masks={};
 for(let offset=0;offset<unknown.length;offset+=120){
  const batch=unknown.slice(offset,offset+120);
  const inputs=batch.map(({from,to,at},index)=>"SELECT "+index+" AS seq,'"+from+"' AS sender,'"+to+"' AS recipient,CAST('"+at+"' AS DATETIME) AS received").join(' UNION ALL ');
  const pair="l.action='send_message' AND l.param1=x.sender AND l.param2=x.recipient AND l.created_at BETWEEN DATE_SUB(x.received,INTERVAL 300 SECOND) AND DATE_ADD(x.received,INTERVAL 300 SECOND)";
  const kind="CASE l.send_source WHEN 'list' THEN 1 WHEN 'message' THEN 2 WHEN 'get_users' THEN 4 ELSE 8 END";
  const distance='ABS(TIMESTAMPDIFF(SECOND,x.received,l.created_at))';
  const sql="SELECT x.seq AS message_index,CAST(BIT_OR(IF("+distance+"<=10,"+kind+",0)) AS UNSIGNED) AS short_mask,CAST(BIT_OR(IF(l.id IS NULL,0,"+kind+")) AS UNSIGNED) AS wide_mask,COUNT(l.id),MIN(IF(l.send_source='message',"+distance+",NULL)) FROM ("+inputs+") x LEFT JOIN digicafe.log_staff_action l FORCE INDEX (idx_lsa_action_param1_created_at_account) ON "+pair+" GROUP BY x.seq";
  const rows=await ops(sql,'message_index');
  if(rows.length!==batch.length)throw Error('prior_audit_incomplete');
  for(const [,short,wide,count,manual] of rows){
   if(![short,wide,count].every(value=>/^\d+$/.test(value)))throw Error('invalid_prior_audit_row');
   const key=short+':'+wide+':'+(count==='0'?'none':count==='1'?'single':'multiple')+':'+(/^\d+$/.test(manual)?(+manual<=10?'10':+manual<=60?'60':'300'):'none');
   masks[key]=(masks[key]??0)+1;
  }
 }
 console.log(JSON.stringify({priorAuditMasks:{scope:candidates.length,unknown:unknown.length,masks}}));
}

export async function readFirstMail(mail,ops,records,operators,observed,{includeUnsent=false,onlyLatest=false,inspectCategories}={}){
 const selected=includeUnsent?records:records.filter(({sent})=>sent>0);
 const found=new Map(),candidates=[];
 for(let offset=0;offset<selected.length;offset+=120){
  const batch=selected.slice(offset,offset+120);
  const ids=batch.map(({id})=>id);
  const sql=firstMailSQL(ids,operators,observed,onlyLatest);
  for(const [id,sentAt,sentId,recipient,priorAt,priorId,priorFrom,sameAt,sameId,sameFrom,actualRegistration] of await mail(sql,marker)){
   if(!ids.includes(id)||found.has(id))throw Error('member_mail_first_invalid');
   const {registered}=batch.find(record=>record.id===id);
   if(includeUnsent&&(!stamp(actualRegistration)||actualRegistration.slice(0,10)!==registered))continue;
   const registeredAt=includeUnsent?actualRegistration:registered;
   if(includeUnsent&&(sentId==null||sentId===''||sentId==='NULL')){
    found.set(id,{sent:null,previous:[]});
    continue;
   }
   if(!stamp(sentAt)||!mailId(sentId)||!uid(recipient))throw Error('member_mail_first_invalid');
   if(sentAt<registeredAt||sentAt>observed)throw Error('member_mail_first_outside_period');
   const previous=[];
   for(const [at,number,from] of [[sameAt,sameId,sameFrom],[priorAt,priorId,priorFrom]]){
    if(!mailId(number)||previous.some(item=>item.number===number))continue;
    if(!stamp(at)||at<registeredAt||at>sentAt||(at===sentAt&&BigInt(number)>=BigInt(sentId))||!uid(from))
     throw Error('member_mail_prior_invalid');
    const item={at,number,from,to:id,same:from===recipient,kind:'unknown'};
    previous.push(item);
    candidates.push(item);
   }
   found.set(id,{sent:[sentAt,sentId],previous});
  }
 }
 if(!includeUnsent&&found.size!==selected.length)throw Error('member_mail_first_missing');
 try{await classifyPrevious(ops,candidates);}
 catch{console.warn('Member mail: some preceding message categories are unknown.');}
 if(inspectCategories)await inspectCategories(candidates);
 const timelines=new Map();
 for(const [id,{sent,previous}] of found){
  timelines.set(id,{sent,prior:previous.map(({at,number,kind,same})=>[at,number,safeKind(kind)?kind:'unknown',same])});
 }
 return timelines;
}
