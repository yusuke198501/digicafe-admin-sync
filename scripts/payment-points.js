import axios from 'axios';
import { wrapper } from 'axios-cookiejar-support';
import { CookieJar } from 'tough-cookie';
import * as cheerio from 'cheerio';

const BASE='https://admin.digicafe.jp/dadmin.php/';
const compact=s=>String(s??'').replace(/\s/g,'');
export function paymentUrl(date,page=1) {
  const d=new Date(`${date}T00:00:00Z`);
  if(!Number.isFinite(d.getTime())||d.toISOString().slice(0,10)!==date||!Number.isInteger(page)||page<1)throw new Error('Invalid payment date/page');
  const next=new Date(d.getTime()+86400000),u=new URL('payment',BASE);
  for(const [side,day] of [['from',d],['to',next]])for(const [key,val] of [['year',day.getUTCFullYear()],['month',day.getUTCMonth()+1],['day',day.getUTCDate()]])u.searchParams.set(`payment_filters[paydate][${side}][${key}]`,String(val));
  for(const key of ['uid','pay][text','method','repeater][text'])u.searchParams.set(`payment_filters[${key}]`,'');
  u.searchParams.set('page',String(page));u.searchParams.set('sort','paydate');u.searchParams.set('sort_type','desc');
  return u.href;
}
export function parsePaymentPage(html,date,page=1) {
  const $=cheerio.load(html),q=new URL(paymentUrl(date,page)).searchParams;
  if($('input[type="password"]').length||!$('a[href$="/logout"]').length)throw new Error('Payment authentication failed');
  for(const side of ['from','to'])for(const part of ['year','month','day']) {
    const key=`payment_filters[paydate][${side}][${part}]`;
    const selected=$(`select[name="${key}"] option[selected]`).attr('value');
    if(Number(selected)!==Number(q.get(key)))throw new Error('Payment date filter mismatch');
  }
  for(const key of ['uid','pay][text','method','repeater][text']) {
    const el=$(`[name="payment_filters[${key}]"]`);
    const value=el.is('select')?el.find('option[selected]').attr('value'):el.attr('value');
    if(value)throw new Error('Unexpected payment filter');
  }
  const table=$('th.sf_admin_list_th_point').closest('table');
  if(!table.length&&$('p').toArray().some(e=>compact($(e).text())==='データがありません'))return {total:0,page:1,pages:1,entries:[]};
  if(table.length!==1||compact(table.find('th.sf_admin_list_th_point').text())!=='ポイント')throw new Error('Payment table missing');
  const pager=table.find('tfoot').text().match(/([\d,]+)\s*件\s*\(ページ\s*(\d+)\s*\/\s*(\d+)\)/);
  if(!pager||Number(pager[2])!==page)throw new Error('Payment pagination mismatch');
  const total=Number(pager[1].replaceAll(',','')),pages=Number(pager[3]);
  if(pages<page||pages>60||total>1200)throw new Error('Payment pagination limit');
  const confirmedAmountColumn=compact(table.find('th.sf_admin_list_th_pay').text())==='金額';
  const entries=table.find('tbody tr.sf_admin_row').toArray().map(row=>{
    const r=$(row),link=r.find('td.sf_admin_list_td_paydate a'),id=link.attr('href')?.match(/^\/dadmin\.php\/payment\/(\d+)\/edit$/)?.[1];
    const dt=compact(link.text()).match(/^(\d{4})年(\d{1,2})月(\d{1,2})日(\d{1,2}):(\d{2})$/);
    const text=compact(r.find('td.sf_admin_list_td_point').text()).replaceAll(',','');
    if(!id||!dt||!/^\d+$/.test(text)||!Number.isSafeInteger(Number(text)))throw new Error('Invalid payment row');
    const stamp=`${dt[1]}-${dt[2].padStart(2,'0')}-${dt[3].padStart(2,'0')} ${dt[4].padStart(2,'0')}:${dt[5]}:00`;
    if(stamp.slice(0,10)!==date)throw new Error('Payment row outside date');
    const amountText=compact(r.find('td.sf_admin_list_td_pay').text()).normalize('NFKC').replace(/[,¥円]/g,'');
    const amount=confirmedAmountColumn&&/^\d+$/.test(amountText)&&Number.isSafeInteger(Number(amountText))?Number(amountText):null;
    return {id,stamp,points:Number(text),amount};
  });
  if(!entries.length||entries.length>20)throw new Error('Payment rows incomplete');
  return {total,page,pages,entries};
}
export async function summarizePaymentPages(getPage,date,timestamp) {
  let expected, pages, count=0,points=0,complete=true,payments=0,amount=0,largeCount=0,largeAmount=0;
  const seen=new Set();
  for(let page=1;page<=(pages??1);page++) {
    const parsed=parsePaymentPage(await getPage(page),date,page);
    if(page===1){expected=parsed.total;pages=parsed.pages;}
    if(parsed.total!==expected||parsed.pages!==pages)throw new Error('Payments changed during pagination');
    for(const e of parsed.entries){
      if(seen.has(e.id))throw new Error('Duplicate payment across pages');
      seen.add(e.id);
      count++;
      if(e.stamp.slice(0,16)>timestamp.slice(0,16))continue;
      points+=e.points;
      if(e.amount===null){complete=false;continue;}
      payments++;
      amount+=e.amount;
      if(e.amount>=10000){
        largeCount++;
        largeAmount+=e.amount;
      }
    }
  }
  if(count!==expected||!Number.isSafeInteger(points))throw new Error('Payment count mismatch');
  const mix=complete&&Number.isSafeInteger(amount)?[payments,amount,largeCount,largeAmount]:null;
  return {points,mix};
}
export async function sumPaymentPages(getPage,date,timestamp) {
  return (await summarizePaymentPages(getPage,date,timestamp)).points;
}
export async function fetchPaymentPoints(timestamp,username,password) {
  return (await fetchPaymentSummary(timestamp,username,password)).points;
}
export async function fetchPaymentSummary(timestamp,username,password) {
  return withPaymentPages(timestamp,username,password,summarizePaymentPages);
}
async function authenticatedPaymentClient(username,password,onSubmit=()=>{}){
  const client=wrapper(axios.create({jar:new CookieJar(),timeout:15000,headers:{'User-Agent':'Mozilla/5.0','Accept-Language':'ja-JP'}}));
  // Symfony returns HTTP 401 for its normal sign-in form. Accept only this
  // initial 401, then require the CSRF form and authenticated payment pages.
  const initial=await client.get(BASE,{validateStatus:s=>s===200||s===401}),$=cheerio.load(initial.data),csrf=$('input[name="signin[_csrf_token]"]').attr('value');
  if(!csrf)throw new Error('Payment login form missing');
  onSubmit();
  await client.post(new URL('login',BASE).href,new URLSearchParams({'signin[username]':username,'signin[password]':password,'signin[remember]':'on','signin[_csrf_token]':csrf}),{maxRedirects:0,validateStatus:s=>[200,301,302,303].includes(s)});
  return client;
}
async function withPaymentPages(timestamp,username,password,read) {
  if(!username||!password)throw new Error('Payment credentials missing');
  let stage='login-form';
  try {
  const start=Date.now(),client=await authenticatedPaymentClient(username,password,()=>{stage='login-submit';});
  stage='pagination';
  return await read(async page=>{stage=`page-${page}`;if(Date.now()-start>75000)throw new Error('Payment collection timeout');return (await client.get(paymentUrl(timestamp.slice(0,10),page))).data;},timestamp.slice(0,10),timestamp);
  } catch(e) {
    const own=/^(Payment (?:authentication failed|date filter mismatch|table missing|pagination mismatch|pagination limit|rows incomplete|count mismatch|login form missing|collection timeout)|Invalid payment row|Payment row outside date|Unexpected payment filter|Payments changed during pagination|Duplicate payment across pages)$/.test(e.message);
    throw new Error(`Payment ${stage}: ${own?e.message:(e.response?.status?`HTTP ${Number(e.response.status)}`:'network request failed')}`);
  }
}

export async function fetchDepositLedger(timestamp,username,password){
 return withPaymentPages(timestamp,username,password,async(getPage,date)=>{
  let expected,pages;
  const entries=new Map();
  for(let page=1;page<=(pages??1);page++){
   const html=await getPage(page),parsed=parsePaymentPage(html,date,page);
   if(page===1){expected=parsed.total;pages=parsed.pages;}
   if(parsed.total!==expected||parsed.pages!==pages)throw Error('Payments changed during pagination');
   const $=cheerio.load(html);
   const rows=$('th.sf_admin_list_th_point').closest('table').find('tbody tr.sf_admin_row').toArray();
   parsed.entries.forEach((entry,i)=>{
    if(entries.has(entry.id))throw Error('Duplicate payment across pages');
    if(!Number.isSafeInteger(entry.amount))throw Error('Invalid payment row');
    const row=$(rows[i]),uid=row.find('.sf_admin_list_td_uid').text().trim();
    if(!/^\d+$/.test(uid))throw Error('Invalid payment row');
    entries.set(entry.id,{uid,stamp:entry.stamp,amount:entry.amount,
     departed:/退会済み?|削除済み?/.test(row.find('.sf_admin_list_td_member').text())});
   });
  }
  if(entries.size!==expected)throw Error('Payment count mismatch');
  return [...entries.values()];
 });
}

function parseMemberDepositEntries(html,uid,latest){
 const $=cheerio.load(html);
 const filter=$('input[name="payment_filters[uid]"]');
 if(filter.length!==1||filter.val()!==uid||!$('a[href$="/logout"]').length)
  throw Error('Payment member filter mismatch');
 const table=$('th.sf_admin_list_th_point').closest('table');
 if(!table.length&&$('p').toArray().some(element=>compact($(element).text())==='データがありません'))return [];
 const page=table.find('tfoot').text().match(/\(ページ\s*(\d+)\s*\//);
 const links=table.find('tfoot a[href]').toArray().map(link=>$(link).attr('href')??'');
 if(table.length!==1||(page?page[1]!=='1':links.some(link=>/(?:[?&]page=|\/page\/)[2-9]|(?:[?&]page=|\/page\/)\d{2,}/.test(link))))
  throw Error('Payment member page mismatch');
 const entries=table.find('tbody tr.sf_admin_row').toArray().map(row=>{
  const r=$(row);
  const match=compact(r.find('.sf_admin_list_td_paydate').text()).match(/^(\d{4})年(\d{1,2})月(\d{1,2})日(\d{1,2}):(\d{2})$/);
  if(!match||r.find('.sf_admin_list_td_uid').text().trim()!==uid)throw Error('Payment member row mismatch');
  const [,year,month,day,hour,minute]=match;
  const date=year+'-'+month.padStart(2,'0')+'-'+day.padStart(2,'0');
  if(!Number.isFinite(Date.parse(date))||new Date(date).toISOString().slice(0,10)!==date||date>latest)throw Error('Invalid member payment date');
  const amountText=compact(r.find('.sf_admin_list_td_pay').text()).normalize('NFKC').replace(/[,¥円]/g,'');
  const amount=/^\d+$/.test(amountText)&&Number.isSafeInteger(Number(amountText))?Number(amountText):null;
  return {date,stamp:date+' '+hour.padStart(2,'0')+':'+minute,amount};
 });
 if(!entries.length||entries.length>20||entries.some((entry,index)=>index>0&&entry.stamp>entries[index-1].stamp))throw Error('Payment member results out of order');
 return entries;
}

export function parseLatestDepositDate(html,uid,latest){
 return parseMemberDepositEntries(html,uid,latest)[0]?.date??null;
}

export async function fetchLatestDepositDates(ids,day,username,password){
 return fetchMemberPayments(ids,day,username,password,parseLatestDepositDate);
}

export async function fetchMemberPaymentHistory(ids,day,username,password){
 return fetchMemberPayments(ids,day,username,password,(html,id,latest)=>{
  const entries=parseMemberDepositEntries(html,id,latest);
  // A confirmed positive payment establishes a history even when older pages exist.
  if(entries.some(entry=>entry.amount>0))return true;
  return entries.length===0?false:null;
 });
}

export async function fetchDepositFrequency(targets,observed,username,password){
 return fetchMemberPayments([...targets.keys()],observed.slice(0,10),username,password,(html,id,day)=>{
  const {registered,total}=targets.get(id);
  const entries=parseMemberDepositEntries(html,id,day).filter(entry=>entry.date>=registered&&entry.stamp<=observed.slice(0,16));
  const paid=entries.filter(entry=>entry.amount>0);
  if(paid.length>=3)return 3;
  return paid.length&&paid.reduce((sum,entry)=>sum+entry.amount,0)===total&&!entries.some(entry=>entry.amount===null)?paid.length:null;
 });
}

async function fetchMemberPayments(ids,day,username,password,parse){
 if(!ids.length||!username||!password)return new Map();
 const target=new URL('payment',BASE);
 target.searchParams.set('sort','paydate');
 target.searchParams.set('sort_type','desc');
 target.searchParams.set('page','1');
 for(const key of ['pay][text','method','repeater][text'])target.searchParams.set('payment_filters['+key+']','');
 for(const side of ['from','to'])for(const part of ['year','month','day'])target.searchParams.set('payment_filters[paydate]['+side+']['+part+']','');
 const pending=[...ids],result=new Map(),failures=new Map(),deadline=Date.now()+170000;
 await Promise.allSettled(Array.from({length:Math.min(4,ids.length)},async()=>{
  const client=await authenticatedPaymentClient(username,password);
  while(pending.length&&Date.now()<deadline){
   const id=pending.shift(),url=new URL(target);
   url.searchParams.set('payment_filters[uid]',id);
   try{
    const response=await client.get(url.href,{timeout:Math.min(12000,Math.max(deadline-Date.now(),1))});
    const value=parse(response.data,id,day);
    if(value!==null)result.set(id,value);
   }catch(error){
    const reason=/^(Payment member (?:filter|page|row) mismatch|Invalid member payment date|Payment member results out of order)$/.test(error.message)?error.message:'Payment request failed';
    failures.set(reason,(failures.get(reason)??0)+1);
    if(error.message==='Payment member filter mismatch'||error.response?.status===401)break;
   }
  }
 }));
 console.log(JSON.stringify({memberDepositCheck:{requested:ids.length,matched:result.size,unqueried:pending.length,failures:Object.fromEntries(failures)}}));
 return result;
}
