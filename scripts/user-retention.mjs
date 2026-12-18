import * as cheerio from 'cheerio';
import {google} from 'googleapis';
import {pathToFileURL} from 'node:url';
import {createPartnerReportPool,safeFetchFailure} from './partner-report-pool.js';
import {cohortSalesUrl,jstTimestamp,maleReceiveUrl,memberQuery,parseCohortSalesReport,parseMembers,parseRegistrations,registrationUrl} from './sync-sheet8.js';

const base='https://log.digicafe.jp/partner/';
const title='_ユーザー分析_日次';
const headers=['観測日','観測日時','翌日登録日','翌日対象登録者数','翌日ログイン数','7日後登録日','7日後対象登録者数','7日後ログイン数','活動停止分布'];
const dayMs=86400000;
const midnight=date=>Date.parse(date+'T00:00:00Z');
const addDays=(date,n)=>new Date(midnight(date)+n*dayMs).toISOString().slice(0,10);
const daysBetween=(later,earlier)=>(midnight(later)-midnight(earlier))/dayMs;
const datePart=value=>{
 const stamp=value.trim().slice(0,10).replaceAll('/','-');
 const time=midnight(stamp);
 return /^\d{4}-\d\d-\d\d$/.test(stamp)&&Number.isFinite(time)&&new Date(time).toISOString().slice(0,10)===stamp?stamp:null;
};

export function cohortListUrl(form,from,to,verifiedOnly=false){
 const query=memberQuery(form,to,'regist');
 query.set('regist_start',from);query.set('regist_end',to);
 query.set('is_paying','0');
 if(verifiedOnly)query.set('is_confirmed_identity','1');
 return new URL('list?'+query,base).href;
}

function memberAgeBand(ageText,birthdayText,observedDay){
 const years=ageText?.normalize('NFKC').trim().match(/^(\d{1,3})\s*(?:歳|才)?$/);
 let age=years?Number(years[1]):null;
 if(age===null&&birthdayText){
  const birthday=datePart(birthdayText.trim().replace(/^(\d{4})年(\d{1,2})月(\d{1,2})日(?:\s|$).*/,(_,y,m,d)=>y+'-'+m.padStart(2,'0')+'-'+d.padStart(2,'0')));
  if(birthday&&birthday<=observedDay)
   age=Number(observedDay.slice(0,4))-Number(birthday.slice(0,4))-(observedDay.slice(5)<birthday.slice(5)?1:0);
 }
 if(age===null||age<0||age>120)return 6;
 return Math.max(0,Math.min(5,Math.floor(age/10)-1));
}

export function parseCohortMembers(html,from,to,verifiedOnly=false,observedDay=to,{includeRegistrationHour=false,onUnknownRegistrationHour,includeLoginStatus=false}={}){
 const $=cheerio.load(html);
 const form=$('input[name="sum"]').closest('form');
 const blank=name=>{
  const input=form.find(`input[name="${name}"]`);
  return input.length===1&&(input.attr('value')??'')==='';
 };
 if(form.length!==1||form.find('[name="regist_start"]').val()!==from||form.find('[name="regist_end"]').val()!==to||
   !form.find('[name="sex"][value="0"]:checked').length||!form.find('[name="is_paying"][value="0"]:checked').length||
   form.find(`[name="is_confirmed_identity"][value="${verifiedOnly?'1':'0'}"]:checked`).length!==1||
   !['login_start','login_end','message_sent_start','message_sent_end'].every(blank))
  throw Error('会員一覧の集計条件が一致しません。');
 const count=parseMembers(html);
 if(count===0)return [];
 const table=$('table').filter((_,e)=>$(e).find('tr').first().text().includes('保持Pt'));
 if(table.length!==1)throw Error('会員一覧の表を特定できません。');
 const labels=table.find('tr').first().children('th,td').map((_,c)=>$(c).text().trim()).get();
 const codeIndex=labels.indexOf('広告コード');
 const ageIndex=labels.findIndex(label=>['年齢','実年齢'].includes(label));
 const birthdayIndex=labels.indexOf('生年月日');
 const indexes=['ユーザID','登録日時','ログイン日時','最終送信'].map(label=>labels.indexOf(label));
 if(indexes.includes(-1))throw Error('会員一覧の列が一致しません。');
 const members=[],seen=new Set();
 for(const row of table.find('tr').slice(1).toArray()){
  const cells=$(row).children('td');
  if(cells.length!==labels.length)continue;
  const [id,reg,login,send]=indexes.map(i=>$(cells[i]).text().trim());
  if(!/^\d+$/.test(id)||seen.has(id))throw Error('会員一覧の行を確認できません。');
  seen.add(id);
  const registered=datePart(reg);
  if(!registered||registered<from||registered>to)throw Error('登録日が対象範囲外です。');
  const code=codeIndex<0?undefined:$(cells[codeIndex]).text().trim();
  const ageBand=ageIndex>=0||birthdayIndex>=0?memberAgeBand(
   ageIndex>=0?$(cells[ageIndex]).text():undefined,birthdayIndex>=0?$(cells[birthdayIndex]).text():undefined,observedDay,
  ):undefined;
  // The report can split the date and clock with a <br>; text() then joins them.
  const suffix=reg.slice(10).normalize('NFKC').trim();
  const clock=/^(?:\([日月火水木金土](?:曜(?:日)?)?\)\s*)?T?\s*([01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?(?![\d:])/;
  const hour=includeRegistrationHour?suffix.match(clock)?.[1]:undefined;
  if(includeRegistrationHour&&hour===undefined&&onUnknownRegistrationHour){
   const shape=suffix.replace(/\d/g,'#').replace(/[^\s:#()T年月日時分秒]/g,'?').slice(0,36);
   onUnknownRegistrationHour(shape||'date-only');
  }
  const loginDay=datePart(login);
  members.push({id,registered,login:loginDay,send:datePart(send),...(code===undefined?{}:{code:/^[a-z0-9][a-z0-9_.-]{0,63}$/i.test(code)?code.toLowerCase():null}),...(ageBand===undefined?{}:{ageBand}),
   ...(includeLoginStatus?{loginKnown:loginDay!==null||/^(?:[―—－–-]|なし|未ログイン)?$/.test(login.normalize('NFKC'))}:{}),
   ...(includeRegistrationHour?{registrationHour:hour===undefined?null:Number(hour)}:{})});
 }
 if(members.length!==count)throw Error('会員一覧の件数が一致しません。');
 return members;
}

export function senderHistoryUrl(from,to,day){
 const url=new URL(maleReceiveUrl(day));
 for(const [key,value] of Object.entries({type:'1',mail_start:from,created_at_start:from,created_at_end:to,is_create:'1'}))
  url.searchParams.set(key,value);
 return url;
}

class ActivityReportError extends Error {}

export function parseSenderHistory(html,from,to,day){
 const $=cheerio.load(html);
 const form=$('input[name="mail_start"]').closest('form');
 const expected=senderHistoryUrl(from,to,day).searchParams;
 const dates=['mail_start','mail_end','created_at_start','created_at_end'];
 const filters=[['sex','0'],['is_create','1'],['type','1']];
 if(form.length!==1||dates.some(name=>form.find(`input[name="${name}"]`).val()!==expected.get(name))||
   filters.some(([name,value])=>form.find(`input[name="${name}"][value="${value}"]:checked`).length!==1))
  throw new ActivityReportError('男性送信明細の集計条件が一致しません。');
 const tables=$('table').filter((_,t)=>$(t).find('tr').first().children('th,td').first().text().trim()==='ユーザID');
 if(tables.length!==1)throw new ActivityReportError('男性送信明細を特定できません。');
 const rows=tables.find('tr').toArray();
 const headers=$(rows[0]).children('th,td').map((_,c)=>$(c).text().trim()).get();
 const sentIndex=headers.indexOf('メール数');
 if(sentIndex===-1)throw new ActivityReportError('男性送信明細の列構成が変わりました。');
 const senders=new Map(),seen=new Set();
 for(const row of rows.slice(1)){
  const cells=$(row).children('td,th');
  if(cells.length!==headers.length)throw new ActivityReportError('男性送信明細の行が不正です。');
  const id=$(cells[0]).text().trim().match(/^[^\d]*(\d+)$/)?.[1];
  const sentText=$(cells[sentIndex]).text().trim().replaceAll(',','');
  if(!id||seen.has(id)||!/^\d+$/.test(sentText))
   throw new ActivityReportError('男性送信明細のID・送信数を確認できません。');
  seen.add(id);
  const sent=Number(sentText);
  if(!Number.isSafeInteger(sent))throw new ActivityReportError('男性送信明細の送信数が不正です。');
  if(sent>0)senders.set(id,sent);
 }
 const summary=$('table').filter((_,table)=>{
  const cells=$(table).find('tr').first().children('th,td');
  return cells.eq(0).text().replace(/\s/g,'')==='メール総数'&&cells.eq(1).text().replace(/\s/g,'')==='人数';
 });
 const summaryRows=summary.find('tr');
 const countText=summaryRows.eq(1).children('td,th').eq(1).text().replace(/[,\s人]/g,'');
 const totalSenders=/^\d+$/.test(countText)?Number(countText):null;
 if(summary.length!==1||summaryRows.length!==2||!Number.isSafeInteger(totalSenders))
  throw new ActivityReportError(`男性送信人数の集計を確認できません。表 ${summary.length} / 行 ${summaryRows.length} / 数値 ${totalSenders!==null}`);
 if(senders.size!==totalSenders)
  throw new ActivityReportError(`男性送信明細と集計人数が一致しません。明細 ${senders.size}人 / 集計 ${totalSenders}人`);
 return senders;
}

function paymentHistoryUrl(from,to,day){
 const url=new URL(cohortSalesUrl(day));
 for(const [key,value] of Object.entries({start:from,reg_start:from,reg_end:to}))url.searchParams.set(key,value);
 return url;
}

export function parsePaymentHistory(html,from,to,day){
 const expected=paymentHistoryUrl(from,to,day).searchParams;
 let totals;
 try{totals=parseCohortSalesReport(html,expected,{allowBlank:true});}
 catch{throw new ActivityReportError('男性課金明細の集計条件または合計を確認できません。');}
 const [numberOfPayers,totalAmount]=totals;
 const $=cheerio.load(html);
 const tables=$('table').filter((_,t)=>$(t).find('tr').first().children('th,td').first().text().trim()==='ユーザID');
 if(tables.length>1||(tables.length===0&&numberOfPayers>0))throw new ActivityReportError('男性課金明細を特定できません。');
 const payments=new Map();
 let amount=0;
 for(const row of tables.find('tr').slice(1).toArray()){
  const cells=$(row).children('th,td');
  const id=cells.eq(0).text().trim();
  const text=cells.eq(1).text().replace(/[,\s￥¥円]/g,'');
  if(!/^\d+$/.test(id)||payments.has(id)||!/^\d+$/.test(text))
   throw new ActivityReportError('男性課金明細のIDまたは金額が不正です。');
  const paid=Number(text);
  if(!Number.isSafeInteger(paid)||paid<=0)throw new ActivityReportError('男性課金明細の金額が不正です。');
  payments.set(id,paid);
  amount+=paid;
 }
 if(payments.size!==numberOfPayers||amount!==totalAmount)
  throw new ActivityReportError('男性課金明細の人数・金額が集計と一致しません。');
 return payments;
}

function activityBucket(member,field,day){
 const last=member[field];
 if(!last||last<member.registered||last>day)return 7; // Missing date.
 if(daysBetween(day,last)<7)return 6; // Recent activity.
 const age=daysBetween(last,member.registered);
 return [0,1,3,7,14,Infinity].findIndex(end=>age<=end);
}

function earlyLoginByCode(members,day){
 const cutoff=addDays(day,-8);
 const baseline=members.filter(member=>member.registered<=cutoff);
 if(!baseline.every(member=>Object.hasOwn(member,'code')))return null;
 const groups=new Map();
 for(const member of baseline){
  const row=groups.get(member.code)??[member.code,0,0,0,0];
  row[1]++;
  const bucket=activityBucket(member,'login',day);
  if(bucket===0)row[2]++;
  if(bucket===1)row[3]++;
  if(bucket===7)row[4]++;
  groups.set(member.code,row);
 }
 return [...groups.values()].sort((a,b)=>b[2]+b[3]-a[2]-a[3]||b[1]-a[1]||String(a[0]).localeCompare(String(b[0])));
}

function earlyLoginDetails(members,day,payments,verified){
 const cutoff=addDays(day,-8);
 const groups=new Map();
 for(const member of members){
  if(member.registered>cutoff||![0,1].includes(activityBucket(member,'login',day)))continue;
  if(!groups.has(member.code))groups.set(member.code,new Map());
  const bands=groups.get(member.code);
  const band=member.ageBand??6;
  const row=bands.get(band)??[band,0,verified?0:null,payments?0:null];
  row[1]++;
  if(verified?.has(member.id))row[2]++;
  if(payments?.has(member.id))row[3]++;
  bands.set(band,row);
 }
 return [...groups].map(([code,bands])=>[code,[...bands.values()].sort((a,b)=>a[0]-b[0])]);
}

function acquisitionFunnel(members,verified,senders){
 if(!members.every(member=>Object.hasOwn(member,'code')))return null;
 const groups=new Map();
 for(const member of members){
  const row=groups.get(member.code)??[member.code,0,verified?0:null,senders?0:null,verified&&senders?0:null];
  const confirmed=verified?.has(member.id);
  const sent=senders?.has(member.id);
  row[1]++;
  if(confirmed)row[2]++;
  if(sent)row[3]++;
  if(confirmed&&sent)row[4]++;
  groups.set(member.code,row);
 }
 return [...groups.values()].sort((a,b)=>b[1]-a[1]||String(a[0]).localeCompare(String(b[0])));
}

export function activityDistribution(members,day,senders,payments,{from,to},verified=null,{includeAcquisitionFunnel=false}={}){
 const eligible=members.filter(row=>row.registered>=from&&row.registered<=to);
 const tally=field=>{
  const totals=Array(8).fill(0);
  for(const member of eligible)totals[activityBucket(member,field,day)]++;
  return {recent:totals[6],unknown:totals[7],bins:totals.slice(0,6)};
 };
 const distribution={members:eligible.length,from,to,login:tally('login'),send:tally('send')};
 const earlyLogin=earlyLoginByCode(eligible,day);
 if(earlyLogin){
  distribution.earlyLogin=earlyLogin;
  distribution.earlyLoginDetails=earlyLoginDetails(eligible,day,payments,verified);
 }
 const mail=senders&&eligible.every(member=>activityBucket(member,'send',day)===7||senders.has(member.id))?senders:null;
 if(includeAcquisitionFunnel){
  const funnel=acquisitionFunnel(eligible,verified,mail);
  if(funnel)distribution.acquisitionFunnel=funnel;
 }
 if(mail){
  const unknownDate=eligible.filter(member=>activityBucket(member,'send',day)===7&&mail.has(member.id)).length;
  distribution.sendHistory={unknownDate,never:distribution.send.unknown-unknownDate};
 }
 if(mail||payments||verified){
  const keys=[0,1,2,3,4,5,6,...(mail?['never','unknownDate']:[7])];
  const groups=Object.fromEntries(keys.map(key=>[key,{mailCount:mail?0:null,payers:payments?0:null,amount:payments?0:null,...(verified?{ageVerified:0}:{})}]));
  const neverSentLogin=mail?Object.fromEntries(['recent','earlier','unknown'].map(key=>[key,{members:0,ageVerified:verified?0:null}])):null;
  for(const member of eligible){
   const bucket=activityBucket(member,'send',day);
   const key=bucket===7&&mail?(mail.has(member.id)?'unknownDate':'never'):bucket;
   const row=groups[key];
   if(mail)row.mailCount+=mail.get(member.id)??0;
   const ageVerified=verified?.has(member.id);
   if(ageVerified)row.ageVerified++;
   if(key==='never'&&neverSentLogin){
    const loginBucket=activityBucket(member,'login',day);
    const loginGroup=neverSentLogin[loginBucket===6?'recent':loginBucket===7?'unknown':'earlier'];
    loginGroup.members++;
    if(ageVerified)loginGroup.ageVerified++;
   }
   if(payments?.has(member.id)){
    row.payers++;
    row.amount+=payments.get(member.id);
   }
  }
  distribution.sendActivity=groups;
  if(neverSentLogin)distribution.neverSentLogin=neverSentLogin;
 }
 return distribution;
}

export function activityPeriods(day){
 const [year,month]=day.split('-').map(Number);
 return {
  recent30:{from:addDays(day,-29),to:day},
  calendar:{from:new Date(Date.UTC(year,month-3,1)).toISOString().slice(0,10),to:day},
 };
}

export function joinDetails(parts,key){
 if(parts.some(part=>part[key]===null))return null;
 const result=new Map();
 // The reports can contain IDs outside the current member list for that range.
 // Match only the confirmed registration cohort before combining periods.
 for(const part of parts)for(const {id} of part.members){
  if(part[key].has(id))result.set(id,part[key].get(id));
 }
 return result;
}

export function cohortMeasure(members,day,age,registrations){
 const cohort=addDays(day,-age);
 const listed=members.filter(row=>row.registered===cohort);
 const logged=listed.filter(row=>row.login===day).length;
 if(!Number.isSafeInteger(registrations)||registrations<listed.length)throw Error('登録者数と会員一覧が一致しません。');
 return [cohort,registrations,logged];
}

async function save(sheets,spreadsheetId,row){
 const {data}=await sheets.spreadsheets.get({spreadsheetId,fields:'sheets(properties(sheetId,title,gridProperties))'});
 const current=data.sheets?.map(s=>s.properties).find(p=>p.title===title);
 const existing=current?(await sheets.spreadsheets.values.get({spreadsheetId,range:`'${title}'!A1:I`,valueRenderOption:'UNFORMATTED_VALUE'})).data.values??[]:[];
 if(current&&headers.some((label,i)=>existing[0]?.[i]!==label))throw Error('ユーザー分析の列構成が一致しません。');
 const date=row[0],index=existing.findIndex((r,i)=>i>0&&r[0]===date);
 if(index>0&&String(existing[index][1])>=row[1])return;
 const sheetId=current?.sheetId??1800120608;
 const target=index>0?index:Math.max(1,existing.length);
 const requests=[];
 if(!current)requests.push({addSheet:{properties:{title,sheetId,gridProperties:{rowCount:1000,columnCount:headers.length,frozenRowCount:1}}}});
 if(current&&target>=current.gridProperties.rowCount)requests.push({appendDimension:{sheetId,dimension:'ROWS',length:Math.max(100,target-current.gridProperties.rowCount+1)}});
 const write=(rowIndex,values)=>({updateCells:{start:{sheetId,rowIndex,columnIndex:0},rows:[{values:values.map(value=>({
  userEnteredValue:typeof value==='number'?{numberValue:value}:{stringValue:value},
 }))}],fields:'userEnteredValue'}});
 if(!current)requests.push(write(0,headers));
 requests.push(write(target,row));
 await sheets.spreadsheets.batchUpdate({spreadsheetId,requestBody:{requests}});
 const check=(await sheets.spreadsheets.values.get({spreadsheetId,range:`'${title}'!A${target+1}:I${target+1}`,valueRenderOption:'UNFORMATTED_VALUE'})).data.values?.[0];
 if(JSON.stringify(check)!==JSON.stringify(row))throw Error('ユーザー分析の記録後の照合に失敗しました。');
}

async function main(){
 const start=new Date(),stamp=jstTimestamp(start),day=stamp.slice(0,10);
 const pool=createPartnerReportPool({account:process.env.LOG_ACCOUNT,password:process.env.LOG_PASSWORD,deadline:start.getTime()+85000,log:()=>{}});
 const cohortDays=[addDays(day,-1),addDays(day,-7)];
 const form=await pool.get(new URL('list',base).href);
 const periods=activityPeriods(day);
 const ranges=[periods.recent30];
 for(let to=addDays(periods.recent30.from,-1);to>=periods.calendar.from;){
  const from=[periods.calendar.from,addDays(to,-29)].sort().at(-1);
  ranges.push({from,to});
  to=addDays(from,-1);
 }
 // These existing history endpoints do not receive partner credentials.
 const loadHistory=async(url,parse,label,{from,to})=>{
  try{
   const response=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(35_000)});
   if(!response.ok)throw new ActivityReportError(`HTTP ${response.status}`);
   return parse(await response.text(),from,to,day);
  }catch(error){
   console.warn(`WARNING: ${label}は未取得です。 `+(error instanceof ActivityReportError?error.message:safeFetchFailure(error)));
   return null;
  }
 };
 const loadAgeVerified=async(from,to)=>{
  try{
   const html=await pool.get(cohortListUrl(form,from,to,true));
   return parseCohortMembers(html,from,to,true);
  }catch(error){
   console.warn('WARNING: 年齢確認済み会員の明細を確認できません。 '+safeFetchFailure(error));
   return null;
  }
 };
 const [totals,parts]=await Promise.all([
  Promise.all(cohortDays.map(date=>pool.get(registrationUrl(date)).then(html=>parseRegistrations(html,date)))),
  Promise.all(ranges.map(async range=>{
   const {from,to}=range;
   const [html,senders,payments,verified]=await Promise.all([
    pool.get(cohortListUrl(form,from,to)),
    loadHistory(senderHistoryUrl(from,to,day),parseSenderHistory,'送信履歴 '+from+'〜'+to,range),
    loadHistory(paymentHistoryUrl(from,to,day),parsePaymentHistory,'課金履歴 '+from+'〜'+to,range),
    loadAgeVerified(from,to),
   ]);
   return {members:parseCohortMembers(html,from,to,false,day),senders,payments,verified,html};
  })),
 ]);
 const observedAt=jstTimestamp(new Date());
 if(observedAt.slice(0,10)!==day)throw Error('取得中に日付が変わりました。');
 const recent=[parts[0]];
 const metrics=[cohortMeasure(recent[0].members,day,1,totals[0]),cohortMeasure(recent[0].members,day,7,totals[1])];
 const summarize=(selected,range,options)=>{
  const members=selected.flatMap(part=>part.members);
  if(new Set(members.map(member=>member.id)).size!==members.length)
   throw new ActivityReportError('登録期間を分けた会員一覧に重複があります。');
  const senders=joinDetails(selected,'senders'),payments=joinDetails(selected,'payments');
  const verified=selected.every(part=>part.verified!==null)
   ?new Set(selected.flatMap(part=>part.verified.map(member=>member.id))):null;
  const result=activityDistribution(members,day,senders,payments,range,verified,options);
  if(senders&&!result.sendHistory)console.warn('WARNING: 会員一覧の最終送信と送信明細の範囲が一致せず、内訳を保留しました。');
  return result;
 };
 const distribution={recent30:summarize(recent,periods.recent30,{includeAcquisitionFunnel:true}),calendar:summarize(parts,periods.calendar)};
 const row=[day,observedAt,...metrics.flat(),JSON.stringify(distribution)];
 const auth=new google.auth.GoogleAuth({credentials:JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON),scopes:['https://www.googleapis.com/auth/spreadsheets']});
 const sheets=google.sheets({version:'v4',auth});
 if(process.env.RETENTION_DETAILS_ONLY!=='true')await save(sheets,process.env.SPREADSHEET_ID,row);
 const detailBook=process.env.DC_MEMBER_DETAILS_SPREADSHEET_ID;
 if(detailBook){
  const {parseMemberDetails,writeMemberDetails}=await import('./new-member-details.mjs');
  const lastExistingDay=addDays(day,-31);
  const details=parts.flatMap(({members,senders,verified,html})=>{
   const verifiedIds=verified&&new Set(verified.map(member=>member.id));
   const ids=new Set(members.map(member=>member.id));
   if(verifiedIds&&[...verifiedIds].some(id=>!ids.has(id)))throw new ActivityReportError('年齢確認済みの会員と全会員を照合できません。');
   const logins=new Map(members.map(member=>[member.id,member.login]));
   return parseMemberDetails(html,members,senders).filter(member=>member.day<=lastExistingDay).map(member=>({
    ...member,login:member.login||logins.get(member.id)||'',verified:verifiedIds?.has(member.id)??'',
   }));
  });
  for(let from=periods.calendar.from;from<=lastExistingDay;){
   const nextMonth=addDays(from.slice(0,7)+'-01',31).slice(0,7)+'-01';
   const to=[addDays(nextMonth,-1),lastExistingDay].sort()[0];
   await writeMemberDetails(sheets,detailBook,details.filter(member=>member.day>=from&&member.day<=to),from,to,observedAt,'retention');
   from=addDays(to,1);
  }
 }
 console.log(JSON.stringify({observedAt,metrics,distribution,readback:'verified'}));
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(error=>{
 console.error('User retention collection failed: '+(error instanceof ActivityReportError?error.message:safeFetchFailure(error)));
 process.exitCode=1;
});
