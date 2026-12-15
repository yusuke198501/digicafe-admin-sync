import {google} from 'googleapis';
import {pathToFileURL} from 'node:url';
import {createPartnerReportPool,safeFetchFailure} from './partner-report-pool.js';
import {cohortListUrl,parseCohortMembers} from './user-retention.mjs';
import {jstTimestamp,registrationUrl} from './sync-sheet8.js';
import {parseKaidanRegistrationDays} from './kaidan-report.js';
import axios from 'axios';
import * as cheerio from 'cheerio';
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
 const seen=new Map();
 for(const member of members){
  const day=output.get(member.registered);
  if(!day)throw Error('登録日が集計期間外です。');
  const key=member.registered+':'+member.id;
  const prior=seen.get(key);
  if(prior){
   if(prior.registrationHour===null&&member.registrationHour!==null){
    day.unknown--;
    day.hours[member.registrationHour]++;
    seen.set(key,member);
   }else if(member.registrationHour!==null&&prior.registrationHour!==member.registrationHour){
    throw Error('同一会員の登録時刻が明細間で一致しません。');
   }
   continue;
  }
  seen.set(key,member);
  day.members++;
  const hour=member.registrationHour;
  if(Number.isInteger(hour)&&hour>=0&&hour<24)day.hours[hour]++;
  else day.unknown++;
 }
 return [...output.values()];
}

export function parseDepartureRegistrations(html,from,to,selected){
 const $=cheerio.load(html);
 const form=$('input[name="start"]').closest('form');
 if(form.length!==1||form.find('[name="start"]').val()!==from||form.find('[name="end"]').val()!==to||
    form.find('[name="sex"][value="0"]:checked').length!==1||form.find('[name="is_create"]:checked').length)
  throw Error('退会明細の集計条件が一致しません。');
 const tables=$('table').toArray();
 const compact=text=>text.replace(/\s/g,'');
 const summary=tables.find(table=>compact($(table).find('tr').first().text())==='総数男性女性年認済課金者(男性のみ)');
 const counts=summary&&$(summary).find('tr').eq(1).children('td,th').map((_,cell)=>compact($(cell).text()).replace(/人$/,'').replaceAll(',','')).get();
 if(counts?.length!==5||!counts.every(value=>/^\d+$/.test(value))||counts[0]!==counts[1]||Number(counts[2])!==0)
  throw Error('男性退会数を確認できません。');
 const total=Number(counts[0]);
 if(total===0)return [];
 const table=tables.find(table=>$(table).find('tr').first().text().includes('退会理由'));
 const lines=$(table).find('tr');
 const headers=lines.first().children('td,th').map((_,cell)=>compact($(cell).text())).get();
 const [idIndex,regIndex,leaveIndex,sexIndex]=['ユーザID','登録日','退会日','性別'].map(label=>headers.indexOf(label));
 if([idIndex,regIndex,leaveIndex,sexIndex].includes(-1)||lines.length-1!==total)
  throw Error('退会明細の列または件数が一致しません。');
 const seen=new Set();
 const clock=/^(\d{4}-\d\d-\d\d)\s+([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/;
 return lines.slice(1).toArray().flatMap(line=>{
  const cells=$(line).children('td');
  const id=$(cells[idIndex]).text().trim().match(/^\d+/)?.[0];
  const left=$(cells[leaveIndex]).text().trim().match(clock);
  const registered=$(cells[regIndex]).text().trim().match(clock);
  if(!id||!left||left[1]<from||left[1]>to||$(cells[sexIndex]).text().trim()!=='男')
   throw Error('退会明細の会員、性別、退会日時を確認できません。');
  if(!registered||!selected.has(registered[1]))return [];
  const key=registered[1]+':'+id;
  if(seen.has(key))throw Error('退会明細に同日の会員が重複しています。');
  seen.add(key);
  return [{id,registered:registered[1],registrationHour:Number(registered[2])}];
 });
}

async function departures(from,to,selected,timeout=20000){
 const url=new URL(leaveUrl(from));
 url.searchParams.set('end',to);
 url.searchParams.set('created_at_end',to);
 const response=await axios.get(url.href,{timeout,maxRedirects:0,headers:{'User-Agent':'Mozilla/5.0'}});
 return parseDepartureRegistrations(response.data,from,to,selected);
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
 const dates=requestedRegistrationDays(manual,stamp.slice(0,10));
 const auth=new google.auth.GoogleAuth({credentials:JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON),scopes:['https://www.googleapis.com/auth/spreadsheets']});
 const client=google.sheets({version:'v4',auth});
 const {values,index}=await prepareSheet(client,id);
 const pending=dates.filter(day=>manual||!index.has(day)||!Number.isSafeInteger(index.get(day).row[2]));
 if(!pending.length){console.log('No registration days to collect.');return;}
 const pool=createPartnerReportPool({account:process.env.LOG_ACCOUNT,password:process.env.LOG_PASSWORD,deadline:start.getTime()+(manual?320000:245000)});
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
 const departed=[];
 if(manual){
  const selected=new Set(pending),today=stamp.slice(0,10);
  const departureDays=[];
  for(let day=today;day>=pending[0];day=shift(day,-1))departureDays.push(day);
  const failedDays=[];
  let next=0;
  await Promise.all(Array.from({length:4},async()=>{
   while(next<departureDays.length&&Date.now()-start.getTime()<185000){
    const day=departureDays[next++];
    try{departed.push(...await departures(day,day,selected));}
    catch(error){failedDays.push(day);console.warn('退会明細の登録日時を取得できませんでした。 '+day+' '+safeFetchFailure(error));}
   }
  }));
  const remaining=[];
  let retry=0;
  await Promise.all(Array.from({length:2},async()=>{
   while(retry<failedDays.length&&Date.now()-start.getTime()<250000){
    const day=failedDays[retry++];
    try{departed.push(...await departures(day,day,selected,45000));}
    catch(error){remaining.push(day);console.warn('退会明細を再取得できませんでした。 '+day+' '+safeFetchFailure(error));}
   }
  }));
  remaining.push(...failedDays.slice(retry));
  console.log(JSON.stringify({departureRegistrations:{loaded:next-remaining.length,failedDays:remaining,unreadDays:departureDays.slice(next),inPeriod:departed.length}}));
 }
 let recovered=0,overage=0;
 const results=await Promise.allSettled(ranges.map(async days=>{
  const from=days[0],to=days.at(-1);
  const html=await pool.get(cohortListUrl(form,from,to));
  const selected=new Set(days);
  const members=parseCohortMembers(html,from,to,false,stamp.slice(0,10),{
   includeRegistrationHour:true,
   onUnknownRegistrationHour:shape=>{if(unknownShapes.size<4)unknownShapes.add(shape);},
  })
   .filter(member=>selected.has(member.registered));
  const origin=registrationHours(days,members,totals);
  if(!departed.length)return origin;
  return origin.map((base,i)=>{
   const day=days[i];
   let row;
   try{[row]=registrationHours([day],[...members,...departed].filter(member=>member.registered===day),totals);}
   catch{console.warn('会員一覧と退会明細で登録時刻が一致しない日があります。 '+day);return base;}
   if(row.total===null||row.members>row.total){overage+=Number(row.total!==null);return origin[i];}
   recovered+=row.members-row.unknown-(origin[i].members-origin[i].unknown);
   return row;
  });
 }));
 const records=results.flatMap(result=>result.status==='fulfilled'?result.value:[]);
 await save(values,id,index,records,stamp);
 const collected=new Set(records.map(row=>row.day));
 const missing=pending.filter(day=>!collected.has(day));
 const timed=records.reduce((sum,row)=>sum+row.members-row.unknown,0);
 console.log(JSON.stringify({registrationHours:{days:records.length,missing,timed,unknownShapes:[...unknownShapes],verifiedTotals:records.filter(row=>row.total!==null).length,recovered,overage,matchedDays:records.filter(row=>row.total===row.members-row.unknown).length}}));
 if(missing.length)throw Error('一部の登録日の時刻を取得できませんでした。');
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(error=>{
 console.error('Registration hours collection failed: '+safeFetchFailure(error));
 process.exitCode=1;
});
