import {google} from 'googleapis';
import {pathToFileURL} from 'node:url';
import {createPartnerReportPool,safeFetchFailure} from './partner-report-pool.js';
import {cohortListUrl,parseCohortMembers} from './user-retention.mjs';
import {jstTimestamp,registrationUrl} from './sync-sheet8.js';
import {parseKaidanRegistrationDays} from './kaidan-report.js';
import * as cheerio from 'cheerio';
import axios from 'axios';
import {leaveUrl} from './voluntary-leaves.js';

const base='https://log.digicafe.jp/partner/';
const title='_男性登録時間帯';
const sheet=`'${title}'!`;
const headers=['登録日','取得日時','男性新規登録数','会員一覧の人数','時刻不明','登録時刻別人数'];
const startDay='2026-11-01';
const dayMs=86400000;
const dateMs=day=>Date.parse(day+'T00:00:00Z');
const stampDay=ms=>new Date(ms).toISOString().slice(0,10);
const shift=(day,n)=>stampDay(dateMs(day)+n*dayMs);

export function requestedRegistrationDays(input,today){
 const [from,to]=input?input.split(':'):[shift(today,-3),shift(today,-1)];
 const days=(dateMs(to)-dateMs(from))/dayMs+1;
 if(![from,to].every(day=>/^\d{4}-\d\d-\d\d$/.test(day)&&Number.isFinite(dateMs(day))&&stampDay(dateMs(day))===day)||
    (input&&input!==from+':'+to)||!Number.isInteger(days)||days<1||days>62||to>=today)
  throw Error('登録時間帯の集計期間は前日までの1〜62日です。');
 return Array.from({length:days},(_,i)=>shift(from,i)).filter(day=>day>=startDay);
}

export function registrationHours(days,members,totals){
 const output=new Map(days.map(day=>[day,{day,total:totals.get(day)??null,members:0,unknown:0,hours:Array(24).fill(0)}]));
 for(const member of members){
  const day=output.get(member.registered);
  if(!day)throw Error('登録日が集計期間外です。');
  day.members++;
  const hour=member.registrationHour;
  if(Number.isInteger(hour)&&hour>=0&&hour<24)day.hours[hour]++;
  else day.unknown++;
 }
 return [...output.values()];
}

async function prepareSheet(client,id){
 const tabs=(await client.spreadsheets.get({spreadsheetId:id,fields:'sheets.properties(title)'})).data.sheets??[];
 if(!tabs.some(item=>item.properties.title===title)){
  await client.spreadsheets.batchUpdate({spreadsheetId:id,requestBody:{requests:[
   {addSheet:{properties:{title,gridProperties:{rowCount:1000,columnCount:6,frozenRowCount:1}}}},
  ]}});
 }
 const values=client.spreadsheets.values;
 const rows=(await values.get({spreadsheetId:id,range:sheet+'A1:F',valueRenderOption:'UNFORMATTED_VALUE'})).data.values??[];
 if(rows.length&&headers.some((value,i)=>rows[0]?.[i]!==value))throw Error('男性登録時間帯の保存先が不正です。');
 if(!rows.length)await values.update({spreadsheetId:id,range:sheet+'A1:F1',valueInputOption:'RAW',requestBody:{values:[headers]}});
 const index=new Map();
 for(const [i,row] of rows.slice(1).entries()){
  if(!row[0])continue;
  if(index.has(row[0]))throw Error('男性登録時間帯の登録日が重複しています。');
  index.set(row[0],{number:i+2,row});
 }
 return {values,index};
}

async function save(values,id,index,records,stamp){
 const updates=[],additions=[];
 for(const {day,total,members,unknown,hours} of records){
  const old=index.get(day);
  if(old&&members-unknown<old.row[3]-old.row[4])continue;
  const row=[day,stamp,total??old?.row[2]??'',members,unknown,JSON.stringify(hours)];
  if(old)updates.push({range:sheet+'A'+old.number+':F'+old.number,values:[row]});
  else additions.push(row);
 }
 if(updates.length)await values.batchUpdate({spreadsheetId:id,requestBody:{valueInputOption:'RAW',data:updates}});
 if(additions.length)await values.append({spreadsheetId:id,range:sheet+'A:F',valueInputOption:'RAW',insertDataOption:'INSERT_ROWS',requestBody:{values:additions}});
}

async function main(){
 const start=new Date(),stamp=jstTimestamp(start),id=process.env.SPREADSHEET_ID;
 const manual=process.env.REGISTRATION_HOURS_RANGE;
 if(manual==='probe'){
  const day=shift(stamp.slice(0,10),-1);
  const pool=createPartnerReportPool({account:process.env.LOG_ACCOUNT,password:process.env.LOG_PASSWORD,deadline:start.getTime()+110000});
  const form=await pool.get(new URL('list',base).href);
  const report=await pool.get(registrationUrl(day));
  const details=await pool.get(cohortListUrl(form,day,day));
  const a=cheerio.load(report),b=cheerio.load(details);
  const termOptions=a('[name="term"]').toArray().flatMap(el=>{
   const tag=a(el);
   return tag.is('select')?tag.find('option').map((_,option)=>({code:a(option).attr('value'),label:a(option).text().trim()})).get()
    :[{code:tag.attr('value'),label:tag.parent('label').text().trim()}];
  });
  const table=b('table').filter((_,e)=>b(e).find('tr').first().text().includes('保持Pt')).first();
  const rows=table.find('tr'),heads=rows.first().children('th,td').map((_,el)=>b(el).text().trim()).get();
  const cell=rows.eq(1).children('td').eq(heads.indexOf('登録日時'));
  const tokenized=(cell.html()??'').replace(/\d/g,'#').replace(/[^\s:#<>\/=a-zA-Z"'()年月日時分秒-]/g,'?')
   .replace(/[A-Z0-9a-z_-]+/g,word=>['br','span','time','title'].includes(word)?word:'x').slice(0,120);
  const search=b('input[name="sum"]').closest('form');
  const query=new URL(cohortListUrl(form,day,day)).searchParams;
  const defaults=[...query].filter(([name,value])=>['mode','dev','community_id','all_area','all_marriage','all_sm','hours','is_nomail','is_block_user','is_flag','is_profile_image'].includes(name)&&/^\d+$/.test(value));
  const modeOptions=search.find('select[name="mode"] option').toArray().map(el=>({value:b(el).attr('value'),label:b(el).text().trim()}));
  const detailsRoutes=[...new Set(a('table a[href]').toArray().flatMap(el=>{
   const url=new URL(a(el).attr('href'),base);
   return url.origin===new URL(base).origin&&/^[/a-z_]+$/.test(url.pathname)?[url.pathname]:[];
  }))];
  const leaveReport=await axios.get(leaveUrl(day),{timeout:22000,maxRedirects:0,headers:{'User-Agent':'Mozilla/5.0'}}).then(res=>{
   const c=cheerio.load(res.data);
   const table=c('table').filter((_,el)=>c(el).find('tr').first().text().includes('退会理由')).first();
   const rows=table.find('tr');
   const headers=rows.first().children('td,th').map((_,el)=>c(el).text().trim()).get();
   const dateIndex=headers.indexOf('登録日');
   const dates=rows.slice(1).toArray().map(row=>c(row).children('td').eq(dateIndex).text().trim());
   const dateShapes=[...new Set(dates.map(s=>s.replace(/\d/g,'#').replace(/[^\s:#年月日時分秒/-]/g,'?').slice(0,40)))];
   return {status:res.status,columns:headers,rows:dates.length,dateShapes};
  }).catch(error=>({status:error.response?.status,code:error.code}));
  console.log(JSON.stringify({registrationProbe:{termOptions,clockMarkupShape:tokenized,defaults,modeOptions,detailsRoutes,leaveReport}}));
  return;
 }
 const dates=requestedRegistrationDays(manual,stamp.slice(0,10));
 const auth=new google.auth.GoogleAuth({credentials:JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON),scopes:['https://www.googleapis.com/auth/spreadsheets']});
 const client=google.sheets({version:'v4',auth});
 const {values,index}=await prepareSheet(client,id);
 const pending=dates.filter(day=>manual||!index.has(day)||!Number.isSafeInteger(index.get(day).row[2]));
 if(!pending.length){console.log('No registration days to collect.');return;}
 const pool=createPartnerReportPool({account:process.env.LOG_ACCOUNT,password:process.env.LOG_PASSWORD,deadline:start.getTime()+245000});
 const form=await pool.get(new URL('list',base).href);
 const months=Object.values(Object.groupBy(pending,day=>day.slice(0,7)));
 const totals=new Map();
 await Promise.all(months.map(async days=>{
  try{
   const html=await pool.get(registrationUrl(days.at(-1),days[0]));
   for(const [day,total] of parseKaidanRegistrationDays(html,days))totals.set(day,total);
  }catch(error){console.warn('日別登録数を照合できませんでした。 '+safeFetchFailure(error));}
 }));
 const ranges=Array.from({length:Math.ceil(pending.length/10)},(_,i)=>pending.slice(i*10,i*10+10));
 const unknownShapes=new Set();
 const results=await Promise.allSettled(ranges.map(async days=>{
  const from=days[0],to=days.at(-1);
  const html=await pool.get(cohortListUrl(form,from,to));
  const selected=new Set(days);
  const members=parseCohortMembers(html,from,to,false,stamp.slice(0,10),{
   includeRegistrationHour:true,
   onUnknownRegistrationHour:shape=>{if(unknownShapes.size<4)unknownShapes.add(shape);},
  })
   .filter(member=>selected.has(member.registered));
  return registrationHours(days,members,totals);
 }));
 const records=results.flatMap(result=>result.status==='fulfilled'?result.value:[]);
 await save(values,id,index,records,stamp);
 const collected=new Set(records.map(row=>row.day));
 const missing=pending.filter(day=>!collected.has(day));
 const timed=records.reduce((sum,row)=>sum+row.members-row.unknown,0);
 console.log(JSON.stringify({registrationHours:{days:records.length,missing,timed,unknownShapes:[...unknownShapes],verifiedTotals:records.filter(row=>row.total!==null).length}}));
 if(missing.length)throw Error('一部の登録日の時刻を取得できませんでした。');
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(error=>{
 console.error('Registration hours collection failed: '+safeFetchFailure(error));
 process.exitCode=1;
});
