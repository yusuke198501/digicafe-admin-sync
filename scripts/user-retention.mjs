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

export function cohortListUrl(form,from,to){
 const query=memberQuery(form,to,'regist');
 query.set('regist_start',from);query.set('regist_end',to);
 query.set('is_paying','0');
 return new URL('list?'+query,base).href;
}

export function parseCohortMembers(html,from,to){
 const $=cheerio.load(html);
 const form=$('input[name="sum"]').closest('form');
 const blank=name=>{
  const input=form.find(`input[name="${name}"]`);
  return input.length===1&&(input.attr('value')??'')==='';
 };
 if(form.length!==1||form.find('[name="regist_start"]').val()!==from||form.find('[name="regist_end"]').val()!==to||
   !form.find('[name="sex"][value="0"]:checked').length||!form.find('[name="is_paying"][value="0"]:checked').length||
   !['login_start','login_end','message_sent_start','message_sent_end'].every(blank))
  throw Error('会員一覧の集計条件が一致しません。');
 const count=parseMembers(html);
 if(count===0)return [];
 const table=$('table').filter((_,e)=>$(e).find('tr').first().text().includes('保持Pt'));
 if(table.length!==1)throw Error('会員一覧の表を特定できません。');
 const labels=table.find('tr').first().children('th,td').map((_,c)=>$(c).text().trim()).get();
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
  members.push({id,registered,login:datePart(login),send:datePart(send)});
 }
 if(members.length!==count)throw Error('会員一覧の件数が一致しません。');
 return members;
}

export function senderHistoryUrl(from,to,day,{mailStart=from,mailEnd=addDays(day,1)}={}){
 const url=new URL(maleReceiveUrl(day));
 for(const [key,value] of Object.entries({type:'1',mail_start:mailStart,mail_end:mailEnd,created_at_start:from,created_at_end:to,is_create:'1'}))
  url.searchParams.set(key,value);
 return url;
}

export class ActivityReportError extends Error {}

export function parseSenderHistory(html,from,to,day,window){
 const $=cheerio.load(html);
 const form=$('input[name="mail_start"]').closest('form');
 const expected=senderHistoryUrl(from,to,day,window).searchParams;
 const dates=['mail_start','mail_end','created_at_start','created_at_end'];
 const filters=[['sex','0'],['is_create','1'],['type','1']];
 if(form.length!==1||dates.some(name=>form.find(`input[name="${name}"]`).val()!==expected.get(name))||
   filters.some(([name,value])=>form.find(`input[name="${name}"][value="${value}"]:checked`).length!==1))
  throw new ActivityReportError('男性送信明細の集計条件が一致しません。');
 const summary=$('table').filter((_,table)=>{
  const cells=$(table).find('tr').first().children('th,td');
  return cells.eq(0).text().replace(/\s/g,'')==='メール総数'&&cells.eq(1).text().replace(/\s/g,'')==='人数';
 });
 const summaryRows=summary.find('tr');
 const countText=summaryRows.eq(1).children('td,th').eq(1).text().replace(/[,\s人]/g,'');
 const totalSenders=/^\d+$/.test(countText)?Number(countText):null;
 if(summary.length!==1||summaryRows.length!==2||!Number.isSafeInteger(totalSenders))
  throw new ActivityReportError(`男性送信人数の集計を確認できません。表 ${summary.length} / 行 ${summaryRows.length} / 数値 ${totalSenders!==null}`);
 const tables=$('table').filter((_,t)=>$(t).find('tr').first().children('th,td').first().text().trim()==='ユーザID');
 if(tables.length===0&&totalSenders===0)return new Map();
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
 if(senders.size!==totalSenders)
  throw new ActivityReportError(`男性送信明細と集計人数が一致しません。明細 ${senders.size}人 / 集計 ${totalSenders}人`);
 return senders;
}

export function paymentHistoryUrl(from,to,day){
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

export function activityDistribution(members,day,senders=null,payments=null){
 const inactive=members.filter(row=>daysBetween(day,row.registered)>=8);
 const tally=field=>{
  const totals=Array(8).fill(0);
  for(const member of inactive)totals[activityBucket(member,field,day)]++;
  return {recent:totals[6],unknown:totals[7],bins:totals.slice(0,6)};
 };
 const distribution={members:inactive.length,from:addDays(day,-30),to:addDays(day,-8),login:tally('login'),send:tally('send')};
 const mail=senders&&inactive.every(member=>activityBucket(member,'send',day)===7||senders.has(member.id))?senders:null;
 if(mail){
  const unknownDate=inactive.filter(member=>activityBucket(member,'send',day)===7&&mail.has(member.id)).length;
  distribution.sendHistory={unknownDate,never:distribution.send.unknown-unknownDate};
 }
 if(mail||payments){
  const keys=[0,1,2,3,4,5,6,...(mail?['never','unknownDate']:[7])];
  const groups=Object.fromEntries(keys.map(key=>[key,{mailCount:mail?0:null,payers:payments?0:null,amount:payments?0:null}]));
  for(const member of inactive){
   const bucket=activityBucket(member,'send',day);
   const key=bucket===7&&mail?(mail.has(member.id)?'unknownDate':'never'):bucket;
   const row=groups[key];
   if(mail)row.mailCount+=mail.get(member.id)??0;
   if(payments?.has(member.id)){
    row.payers++;
    row.amount+=payments.get(member.id);
   }
  }
  distribution.sendActivity=groups;
 }
 return distribution;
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
 const from=addDays(day,-30),to=cohortDays[0];
 const end=addDays(day,-8);
 // These existing history endpoints do not receive partner credentials.
 const loadHistory=async(url,parse,label)=>{
  try{
   const response=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(35_000)});
   if(!response.ok)throw new ActivityReportError(`HTTP ${response.status}`);
   return parse(await response.text(),from,end,day);
  }catch(error){
   console.warn(`WARNING: ${label}は未取得です。 `+(error instanceof ActivityReportError?error.message:safeFetchFailure(error)));
   return null;
  }
 };
 const [members,senders,payments,...totals]=await Promise.all([
  pool.get(cohortListUrl(form,from,to)).then(html=>parseCohortMembers(html,from,to)),
  loadHistory(senderHistoryUrl(from,end,day),parseSenderHistory,'送信履歴'),
  loadHistory(paymentHistoryUrl(from,end,day),parsePaymentHistory,'課金履歴'),
  ...cohortDays.map(date=>pool.get(registrationUrl(date)).then(html=>parseRegistrations(html,date))),
 ]);
 const observedAt=jstTimestamp(new Date());
 if(observedAt.slice(0,10)!==day)throw Error('取得中に日付が変わりました。');
 const metrics=[cohortMeasure(members,day,1,totals[0]),cohortMeasure(members,day,7,totals[1])];
 const distribution=activityDistribution(members,day,senders,payments);
 if(senders&&!distribution.sendHistory)console.warn('WARNING: 会員一覧の最終送信と送信明細の範囲が一致せず、内訳を保留しました。');
 const row=[day,observedAt,...metrics.flat(),JSON.stringify(distribution)];
 const auth=new google.auth.GoogleAuth({credentials:JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON),scopes:['https://www.googleapis.com/auth/spreadsheets']});
 await save(google.sheets({version:'v4',auth}),process.env.SPREADSHEET_ID,row);
 console.log(JSON.stringify({observedAt,metrics,distribution,readback:'verified'}));
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(error=>{
 console.error('User retention collection failed: '+safeFetchFailure(error));
 process.exitCode=1;
});
