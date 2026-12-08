import * as cheerio from 'cheerio';
import {createPartnerReportPool,safeFetchFailure} from './partner-report-pool.js';
import {cohortListUrl} from './user-retention.mjs';
import {cohortMailUrl,jstTimestamp,parseMembers,parseCohortMail,maleReceiveUrl} from './sync-sheet8.js';

const base='https://log.digicafe.jp/partner/';
const today=jstTimestamp(new Date()).slice(0,10);
const day=(s,n)=>new Date(Date.parse(s+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
const from=day(today,-30),to=day(today,-8);
const pool=createPartnerReportPool({account:process.env.LOG_ACCOUNT,password:process.env.LOG_PASSWORD,deadline:Date.now()+110000,log:()=>{}});
const form=await pool.get(base+'list');
const list=new URL(cohortListUrl(form,from,to));
function schema(label,html){
 const $=cheerio.load(html);
 const tables=$('table').toArray().flatMap(t=>{
  const rows=$(t).find('tr').filter((_,r)=>$(r).closest('table').get(0)===t).toArray();
  const heads=rows.slice(0,4).map(r=>$(r).children('th,td').map((_,c)=>{
   const value=$(c).text().trim().replace(/\s+/g,' ');
   return /^(全体.*データ|ユーザ[ー]?ID|会員ID|ハンドルネーム|メール(総数|人数|数)|送信数|人数|合計|日時|日付|送信|受信|年齢|性別|登録日時|最終送信)$/.test(value)?value:/^\d+$/.test(value)?'numeric':'';
  }).get()).filter(r=>r.some(Boolean)).map(r=>r.slice(0,15));
  return heads.length?[[rows.length,heads]]:[];
 }).slice(0,14);
 const fields=$('input[name],select[name]').map((_,x)=>$(x).attr('name')).get();
 const controls=['disp_type','absolute','type','is_create','is_sent'].flatMap(name=>$('[name="'+name+'"]').toArray().flatMap(e=>{
  const item=$(e);
  if(item.is('select'))return item.find('option').map((_,o)=>[[$(o).attr('value'),$(o).text().trim()]]).get().map(pair=>[name,...pair]);
  return [[name,item.attr('type'),item.attr('value'),item.parent().text().trim().replace(/\s+/g,' ').slice(0,48)]];
 }));
 console.log(JSON.stringify({label,tables,fields:[...new Set(fields)].slice(0,65),controls}));
}
function listSummary(label,html){
 const $=cheerio.load(html);
 const table=$('table').filter((_,t)=>$(t).find('tr').first().text().includes('保持Pt'));
 const labels=table.find('tr').first().children('th,td').map((_,c)=>$(c).text().trim()).get();
 const send=labels.indexOf('最終送信');
 const markers={dated:0,empty:0,dash:0,zero:0,other:0};
 if(send>=0)for(const row of table.find('tr').slice(1).toArray()){
  const value=$($(row).children('td')[send]).text().trim();
  const kind=!value?'empty':/^-+$|^[—－]$/.test(value)?'dash':/^0|^0000[-/]00/.test(value)?'zero':/^\d{4}[-/]\d\d[-/]\d\d/.test(value)?'dated':'other';
  markers[kind]++;
 }
 const input=$('input[name="sent_count_max"]');
 const context=input.closest('td').text().trim().replace(/\s+/g,' ').slice(0,110);
 const names=$('form input[name]').map((_,field)=>$(field).attr('name')).get().filter(name=>/sent|mail|history/.test(name));
 console.log(JSON.stringify({label,total:parseMembers(html),markers,filter:names,context,value:input.attr('value')}));
}
const probes=[
 ['members',async()=>listSummary('members',await pool.get(list.href))],
 ...['mailnum'].map(name=>[name,async()=>{
  const url=new URL(base+name);
  url.search=new URL(cohortMailUrl(today)).search;
  for(const [key,value] of Object.entries({mail_start:from,mail_end:today,created_at_start:from,created_at_end:to}))url.searchParams.set(key,value);
  const html=await pool.get(url.href);schema(name,html);
  const $=cheerio.load(html);
  const table=$('table').filter((_,t)=>$(t).find('tr').first().children('th,td').first().text().trim()==='ユーザID');
  const rows=table.find('tr').slice(1).toArray();
  const pattern=x=>x.trim().replace(/\d+/g,'#').replace(/[^# ()\[\]:/,-]+/g,'x').slice(0,50);
  const form=$('input[name="mail_start"]').closest('form');
  const options=['sex','is_create','disp_type'].flatMap(k=>form.find('[name="'+k+'"][checked]').map((_,e)=>[[k,$(e).attr('value')]]).get());
  const aggregate=parseCohortMail(html);
  console.log(JSON.stringify({name,aggregate,details:rows.length,options,
   headers:table.find('tr').first().children('th,td').map((_,c)=>$(c).text().trim()).get(),
   candidates:rows.slice(0,2).map(r=>$(r).children('td,th').map((_,c)=>{
    const a=$(c).find('a').first();
    return {text:pattern($(c).text()),link:pattern(a.text()),attrs:(a.attr('href')||'').replace(/\d+/g,'#').split('?')[0].slice(0,65),colspan:$(c).attr('colspan')};
   }).get())}));
 }]),
];
await Promise.all(probes.map(async ([label,inspect])=>{
 try{await inspect();}catch(error){console.log(JSON.stringify({label,failure:safeFetchFailure(error)}));}
}));
