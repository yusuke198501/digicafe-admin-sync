import {hostname} from 'node:os';
import * as cheerio from 'cheerio';
import {google} from 'googleapis';
import {collectMailRegistrationHours} from './registration-mail-hour-rollup.mjs';
const base=new URL('https://log.digicafe.jp/phpMyAdmin/');
if(hostname().toUpperCase()!=='UF-0049')throw Error('Unexpected runner');
const entity=value=>(value??'').replace(/&(?:amp|quot|apos|lt|gt|#39);/gi,m=>({'&amp;':'&','&quot;':'"','&apos;':"'",'&lt;':'<','&gt;':'>','&#39;':"'"})[m.toLowerCase()]??m);
function attrs(source){return Object.fromEntries([...source.matchAll(/([a-z_][a-z0-9_:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)].map(m=>[m[1].toLowerCase(),entity(m[2]??m[3])]));}
function usePath(value,current=base){
 const url=new URL(value,current);
 if(url.origin!==base.origin||!url.pathname.startsWith(base.pathname))throw Error('redirect_outside_phpmyadmin');
 return url;
}
function connection(){
 const jar=new Map();
 return async function visit(path,form){
  let url=usePath(path);
  for(let h=0;h<5;h++){
   const headers={Cookie:[...jar].map(([k,v])=>k+'='+v).join('; ')};
   const body=form?new URLSearchParams(form):undefined;
   const response=await fetch(url,{method:form?'POST':'GET',headers,body,redirect:'manual',signal:AbortSignal.timeout(25000)});
   for(const item of response.headers.getSetCookie()){
    const part=item.split(';',1)[0];const equals=part.indexOf('=');
    if(equals>0)jar.set(part.slice(0,equals),part.slice(equals+1));
   }
   if([301,302,303].includes(response.status)&&response.headers.get('location')){
    await response.body?.cancel();
    url=usePath(response.headers.get('location'),url);form=undefined;continue;
   }
   return {url,status:response.status,html:await response.text()};
  }
  throw Error('too_many_redirects');
 };
}
function loginForm(html){
 const form=[...html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)].find(m=>/name\s*=\s*["']pma_username["']/i.test(m[2]));
 if(!form)return null;
 const fields={};
 for(const tag of form[2].matchAll(/<input\b[^>]*>/gi)){
  const a=attrs(tag[0]);if(a.name&&a.type==='hidden')fields[a.name]=a.value??'';
 }
 return {path:attrs(form[1]).action||'index.php',fields};
}
function responseCode(html){
 if(/Access denied for user|アクセスが拒否され|1045\b/i.test(html))return 'mysql_access_denied';
 if(/Cannot log in to the MySQL server|MySQL サーバにログインできません|MySQL サーバーにログインできません/i.test(html))return 'mysql_login_refused';
 if(/Cookies must be enabled|Cookie.*有効|cookie.*not enabled/i.test(html))return 'cookie_session_error';
 if(/1440 秒|logged out due to inactivity/i.test(html))return 'session_expired';
 if(/token mismatch|invalid token|不正なトークン/i.test(html))return 'csrf_error';
 return 'login_form_returned';
}
function tokenFrom(page){
 return page.url.searchParams.get('token')??page.html.match(/(?:[?&]|&amp;)token=([a-f0-9]{16,64})/i)?.[1]
  ??page.html.match(/name=["']token["'][^>]*value=["']([a-f0-9]{16,64})["']/i)?.[1];
}
const title='_24時間返信率';
const book='1gsDZpoK1WZ4iZN4F8AqCdRw2EJotpixposi8KgIy4gU';
const scopes=['全体','BOX A','BOX B','BOX C','BOX E'];
const headers=['送信日','集計日時（JST）',...scopes.flatMap(s=>[s+' 送信先実人数',s+' 返信実人数'])];
const sheetRange="'"+title+"'!";
function need(value,problem){if(!value)throw Error(problem);return value;}
function rowsIn(html,marker){
 const $=cheerio.load(html);
 const table=$('table').filter((_,t)=>$(t).find('thead th').toArray().some(th=>$(th).text().trim()===marker)).first();
 need(table.length,'select_result_missing_'+marker);
 return table.find('tbody tr').toArray().map(tr=>$(tr).find('td.data').toArray().map(td=>$(td).text().trim())).filter(row=>row.length);
}
async function openReader(server,user,password) {
 need(user&&password,'missing_reader_'+server);
 const visit=connection(),landing=await visit('index.php?server='+server);
 const form=need(loginForm(landing.html),'missing_login_form_'+server);
 const page=await visit(usePath(form.path,landing.url),{...form.fields,server,pma_username:user,pma_password:password});
 if(loginForm(page.html))throw Error('server_'+server+'_'+responseCode(page.html));
 const token=need(tokenFrom(page),'missing_read_session_'+server);
 need(/^[a-f0-9]{16,64}$/i.test(token),'invalid_read_session_'+server);
 return async(sql,marker)=>{
  need(sql.startsWith('SELECT ')&&!sql.includes(';'),'query_not_read_only');
  const result=await visit('import.php',{server,token,db:'digicafe',table:'',sql_query:sql,pos:'0',show_query:'0',is_js_confirmed:'0',ajax_request:'true',session_max_rows:'400'});
  need(result.status===200,'select_http_'+server);
  const body=result.html.trimStart().startsWith('{')?(JSON.parse(result.html).message??''):result.html;
  return rowsIn(body,marker);
 };
}
function shift(day,by){const date=new Date(day+'T00:00:00Z');date.setUTCDate(date.getUTCDate()+by);return date.toISOString().slice(0,10);}
function parseDay(day){
 need(/^\d{4}-\d\d-\d\d$/.test(day)&&shift(day,0)===day,'invalid_report_date');
 return day;
}
function decodeInt(text){need(/^\d+$/.test(text),'invalid_number');const value=+text;need(Number.isSafeInteger(value),'invalid_number');return value;}
async function operations(read,day){
 const filter="l.action='send_message' AND l.send_source='message' AND l.created_at>='"+day+"' AND l.created_at<'"+shift(day,1)+"'";
 const [[rawTotal]]=await read('SELECT COUNT(*) AS event_total FROM digicafe.log_staff_action l WHERE '+filter,'event_total');
 const total=decodeInt(rawTotal),events=[];
 let last=0;
 while(events.length<total){
  const sql="SELECT l.id AS event_id, l.param1 AS sender_uid,l.param2 AS recipient_uid, TIME_TO_SEC(TIME(l.created_at)) AS seconds_of_day, COALESCE(g.group_name,'') AS box_name FROM digicafe.log_staff_action l LEFT JOIN digicafe.user_data g ON g.uid=CAST(l.param1 AS UNSIGNED) WHERE "+filter+" AND l.id>"+last+" ORDER BY l.id LIMIT 350";
  const rows=await read(sql,'event_id');
  need(rows.length,'operations_page_missing');
  for(const [id,a,b,seconds,box] of rows){
   const key=decodeInt(id),from=decodeInt(a),to=decodeInt(b),time=decodeInt(seconds);
   need(key>last&&from>0&&to>0&&from<=0xffffff&&to<=0xffffff&&time<86400,'invalid_operation');
   last=key;
   const code=[from.toString(16).padStart(6,'0'),to.toString(16).padStart(6,'0'),time.toString(16).padStart(5,'0')].join('').toUpperCase();
   const group=box.trim().toUpperCase();
   events.push(code+(/^[ABCE]$/.test(group)?group:'X'));
  }
 }
 need(events.length===total,'operations_count_changed');
 return events;
}
const digit='('+Array.from({length:10},(_,i)=>'SELECT '+i+(i===0?' AS n':'')).join(' UNION ALL ')+')';
function matchingQuery(events,day){
 const p='((u.n+10*t.n+100*h.n+1000*k.n)*18)';
 const packed=events.join('');
 const decoded="SELECT CAST(CONV(SUBSTRING(c.p,"+p+"+1,6),16,10) AS UNSIGNED) AS a,CAST(CONV(SUBSTRING(c.p,"+p+"+7,6),16,10) AS UNSIGNED) AS b,DATE_ADD('"+day+" 00:00:00',INTERVAL CAST(CONV(SUBSTRING(c.p,"+p+"+13,5),16,10) AS UNSIGNED) SECOND) AS ts,CASE SUBSTRING(c.p,"+p+"+18,1) WHEN 'A' THEN 1 WHEN 'B' THEN 2 WHEN 'C' THEN 4 WHEN 'E' THEN 8 ELSE 16 END AS mask FROM (SELECT '"+packed+"' AS p) c CROSS JOIN "+digit+" u CROSS JOIN "+digit+" t CROSS JOIN "+digit+" h CROSS JOIN "+digit+" k WHERE (u.n+10*t.n+100*h.n+1000*k.n)<"+events.length;
 const received="SELECT 1 FROM digicafe.mail_data i FORCE INDEX (SOUSHINN_UID_2) WHERE i.SOUSHINN_UID=x.b AND i.JUSHINN_UID=x.a AND i.SOUSHINN_DATE>=o.SOUSHINN_DATE AND i.SOUSHINN_DATE<=DATE_ADD(o.SOUSHINN_DATE,INTERVAL 24 HOUR) AND (i.SOUSHINN_DATE>o.SOUSHINN_DATE OR i.MAIL_NO>o.MAIL_NO) LIMIT 1";
 const sent="SELECT m.MAIL_NO FROM digicafe.mail_data m FORCE INDEX (SOUSHINN_UID_2) WHERE m.SOUSHINN_UID=x.a AND m.JUSHINN_UID=x.b AND m.SOUSHINN_DATE>='"+day+"' AND m.SOUSHINN_DATE<'"+shift(day,1)+"' AND m.SOUSHINN_DATE BETWEEN DATE_SUB(x.ts,INTERVAL 10 SECOND) AND DATE_ADD(x.ts,INTERVAL 10 SECOND) ORDER BY ABS(TIMESTAMPDIFF(SECOND,x.ts,m.SOUSHINN_DATE)),m.MAIL_NO LIMIT 1";
 const perPerson="SELECT x.b AS uid,COUNT(*) AS events,SUM(o.MAIL_NO IS NOT NULL) AS matched,BIT_OR(IF(o.MAIL_NO IS NULL,0,x.mask)) AS sent_mask,BIT_OR(IF(o.MAIL_NO IS NOT NULL AND EXISTS ("+received+"),x.mask,0)) AS replied_mask FROM ("+decoded+") x LEFT JOIN digicafe.mail_data o ON o.MAIL_NO=("+sent+") GROUP BY x.b";
 const shards="SELECT MOD(z.uid,23) AS shard,COUNT(*) AS users,SUM(z.events) AS events,SUM(z.matched) AS matched,GROUP_CONCAT(CONCAT(LPAD(HEX(z.uid),6,'0'),LPAD(HEX(z.sent_mask),2,'0'),LPAD(HEX(z.replied_mask),2,'0')) SEPARATOR '') AS packed FROM ("+perPerson+") z GROUP BY shard";
 const cols=Array.from({length:25},(_,i)=>'SUBSTRING(f.packed,'+(i*42+1)+',42) AS c'+i);
 return 'SELECT f.shard AS result_shard,f.users,f.events,f.matched,'+cols.join(',')+' FROM ('+shards+') f ORDER BY f.shard';
}
async function matchDay(ops,mail,day){
 const [[advanced]]=await mail("SELECT COUNT(*) AS coverage FROM (SELECT MAIL_NO FROM digicafe.mail_data FORCE INDEX (SOUSHINN_DATE) WHERE SOUSHINN_DATE>='"+shift(day,2)+"' LIMIT 1) x",'coverage');
 need(advanced==='1','reply_window_not_confirmed');
 const events=await operations(ops,day),users=new Map();
 let matched=0,input=0;
 for(let start=0;start<events.length;start+=3000){
  const batch=events.slice(start,start+3000);
  const rows=await mail(matchingQuery(batch,day),'result_shard');
  let batchCount=0,batchMatches=0;
  for(const [,rawUsers,rawEvents,rawMatched,...cells] of rows){
   const packed=cells.join(''),n=decodeInt(rawUsers);
   need(packed.length===n*10&&/^[A-F0-9]+$/.test(packed),'reply_result_incomplete');
   batchCount+=decodeInt(rawEvents);batchMatches+=decodeInt(rawMatched);
   for(let i=0;i<packed.length;i+=10){
    const id=packed.slice(i,i+6),sent=parseInt(packed.slice(i+6,i+8),16),replied=parseInt(packed.slice(i+8,i+10),16);
    need(sent>0&&sent<=31&&!(replied&~sent),'reply_result_invalid');
    const old=users.get(id)??[0,0];users.set(id,[old[0]|sent,old[1]|replied]);
   }
  }
  // Confirm counts independently of the number of distinct people.
  need(batchCount===batch.length&&batchMatches===batch.length,'mail_match_count_diff_'+batchCount+'_'+batchMatches+'_'+batch.length);
  input+=batchCount;matched+=batchMatches;
 }
 need(input===events.length&&matched===events.length,'mail_match_count_diff');
 const counts=[31,1,2,4,8].flatMap(mask=>{
  let sent=0,replied=0;for(const [a,b] of users.values()){if(a&mask)sent++;if(b&mask)replied++;}return [sent,replied];
 });
 return {day,counts,matched};
}
async function reportSheet(){
 const credentials=JSON.parse(need(process.env.GOOGLE_SERVICE_ACCOUNT_JSON,'google_credentials_missing'));
 const auth=new google.auth.GoogleAuth({credentials,scopes:['https://www.googleapis.com/auth/spreadsheets']});
 const client=google.sheets({version:'v4',auth});
 const metadata=(await client.spreadsheets.get({spreadsheetId:book,fields:'sheets.properties(title)'})).data.sheets??[];
 if(!metadata.some(s=>s.properties?.title===title)){
  await client.spreadsheets.batchUpdate({spreadsheetId:book,requestBody:{requests:[{addSheet:{properties:{title}}}]}});
 }
 const values=client.spreadsheets.values;
 const read=async range=>(await values.get({spreadsheetId:book,range:sheetRange+range,valueRenderOption:'UNFORMATTED_VALUE'})).data.values??[];
 const put=async(range,row)=>values.update({spreadsheetId:book,range:sheetRange+range,valueInputOption:'RAW',requestBody:{values:[row]}});
 const rows=await read('A1:L');
 if(!rows.length){await put('A1:L1',headers);rows.push(headers);}
 need(JSON.stringify(rows[0])===JSON.stringify(headers),'report_header_mismatch');
 const index=new Map();
 for(let i=1;i<rows.length;i++){
  const row=rows[i];need(row.length===12&&!index.has(parseDay(row[0])),'duplicate_or_incomplete_report_row');
  index.set(row[0],i+1);
 }
 return {index,async save(result,at){
  const row=[result.day,at,...result.counts],existing=index.get(result.day);
  const target=existing?'A'+existing+':L'+existing:null;
  if(target)await put(target,row);
  else{
   const append=await values.append({spreadsheetId:book,range:sheetRange+'A1:L',valueInputOption:'RAW',insertDataOption:'INSERT_ROWS',requestBody:{values:[row]}});
   const n=append.data.updates?.updatedRange?.match(/!A(\d+):L\1$/)?.[1];
   need(n,'report_append_not_confirmed');index.set(result.day,+n);
  }
  const n=index.get(result.day);
  const saved=(await read('A'+n+':L'+n))[0];
  need(JSON.stringify(saved)===JSON.stringify(row),'report_readback_mismatch');
 }};
}
function jstNow(){return new Date(Date.now()+9*3600000).toISOString().slice(0,16).replace('T',' ');}
async function run(){
 const at=jstNow(),latest=shift(at.slice(0,10),-2),specific=process.env.REPLY24_DAY;
 if(specific?.startsWith('mail-hours:')){
  const mail=await openReader(2,process.env.DC_MAIL_DETAIL_MYSQL_USER,process.env.DC_MAIL_DETAIL_MYSQL_PASSWORD);
  await collectMailRegistrationHours(mail,specific.slice('mail-hours:'.length),at);
  return;
 }
 if(specific==='mail-hour-probe'){
  const mail=await openReader(2,process.env.DC_MAIL_DETAIL_MYSQL_USER,process.env.DC_MAIL_DETAIL_MYSQL_PASSWORD);
  const columns=await mail("SELECT CONCAT(TABLE_NAME,'.',COLUMN_NAME) AS column_name_checked FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA='digicafe' AND TABLE_NAME IN ('mail_data','user_data') AND (LOWER(COLUMN_NAME) REGEXP 'sex|gender|flg|^uid$|^soushinn_date$') ORDER BY TABLE_NAME,ORDINAL_POSITION",'column_name_checked');
  console.log(JSON.stringify({mailHourProbe:columns.flat().filter(value=>/^(mail_data|user_data)\.[a-zA-Z0-9_]+$/.test(value))}));
  const types=await mail("SELECT COLUMN_TYPE AS sex_column_type FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA='digicafe' AND TABLE_NAME='user_data' AND COLUMN_NAME='sex'",'sex_column_type');
  const sample=await mail("SELECT u.sex AS sex_group, m.SOUSHINN_OP_FLG AS sender_type, m.JUSHINN_OP_FLG AS recipient_type, COUNT(*) AS messages, COUNT(DISTINCT m.SOUSHINN_UID) AS senders FROM digicafe.mail_data m FORCE INDEX (SOUSHINN_DATE) LEFT JOIN digicafe.user_data u ON u.uid=m.SOUSHINN_UID WHERE m.SOUSHINN_DATE>='2026-12-14' AND m.SOUSHINN_DATE<'2026-12-15' GROUP BY 1,2,3 ORDER BY 1,2,3",'sex_group');
  const coverage=await mail("SELECT COUNT(*) AS date_coverage FROM (SELECT MAIL_NO FROM digicafe.mail_data FORCE INDEX (SOUSHINN_DATE) WHERE SOUSHINN_DATE>='2026-11-01' AND SOUSHINN_DATE<'2026-11-02' LIMIT 1) x",'date_coverage');
  console.log(JSON.stringify({mailHourSample:{types,sample,coverage}}));
  return;
 }
 if(specific)need(parseDay(specific)>= '2026-12-01'&&specific<=latest,'report_day_is_not_complete');
 const ops=await openReader(1,process.env.DC_SEND_LOG_MYSQL_USER,process.env.DC_SEND_LOG_MYSQL_PASSWORD);
 const mail=await openReader(2,process.env.DC_MAIL_DETAIL_MYSQL_USER,process.env.DC_MAIL_DETAIL_MYSQL_PASSWORD);
 const sheet=await reportSheet();
 const days=specific?[specific]:[shift(latest,-2),shift(latest,-1),latest].filter(day=>day>= '2026-12-12'&&!sheet.index.has(day));
 for(const day of days){
  const result=await matchDay(ops,mail,day);
  await sheet.save(result,at);
  console.log(JSON.stringify({day,status:'readback_verified',matched:result.matched,counts:result.counts}));
 }
 if(!days.length)console.log('No missing fully observed dates.');
}
try{await run();}catch(e){
 // Error objects from the HTTP and Sheets clients can contain authorization headers.
 const code=e instanceof Error&&/^[a-z0-9_]+$/.test(e.message)?e.message:'request_failed';
 console.error('Daily reply metrics: '+code);
 process.exitCode=1;
}
