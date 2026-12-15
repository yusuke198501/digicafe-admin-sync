// Read-only verification on the dedicated runner; never writes historical snapshots.
import axios from 'axios';
import {wrapper} from 'axios-cookiejar-support';
import {CookieJar} from 'tough-cookie';
import * as cheerio from 'cheerio';
import {todayRegistrationMailUrl,parseCohortMail,jstTimestamp,cohortSalesUrl,parseCohortSalesReport} from './sync-sheet8.js';
import {pointReportUrl} from './daily-point-spending.mjs';
import {parseGrossSales} from './gross-sales-report.js';
const probe=process.env.PROBE_DATE;
const date=probe.replace(/^deposit:/,'');
const client=wrapper(axios.create({jar:new CookieJar(),timeout:120000,headers:{'User-Agent':'Mozilla/5.0'}}));
if(probe.startsWith('deposit:')){
 const day=new Date(date+'T00:00:00Z');
 const cut=new Date(Date.UTC(day.getUTCFullYear(),day.getUTCMonth()-1,1)).toISOString().slice(0,10);
 const before=new Date(Date.parse(cut)-86400000).toISOString().slice(0,10);
 const scopes=[['new',cut,date,'1'],['existing','',before,'1'],['all','','','']];
 const results=await Promise.allSettled(scopes.map(async([scope,start,end,flag])=>{
  const url=new URL(cohortSalesUrl(date));
  url.searchParams.set('reg_start',start);url.searchParams.set('reg_end',end);
  if(!flag)url.searchParams.delete('reg_flg');
  const res=await axios.get(url.href,{timeout:32000,maxRedirects:0,headers:{'User-Agent':'Mozilla/5.0'}});
  const $=cheerio.load(res.data),form=$('input[name="start"]').closest('form');
  const selected=['start','end','reg_start','reg_end'].map(name=>[name,form.find('input[name="'+name+'"]').val()]);
  const options=form.find('[name="sex"]').toArray().map(el=>({value:$(el).attr('value'),label:$(el).closest('label').text().trim(),selected:$(el).is('[checked]')}));
  const table=$('table').filter((_,el)=>$(el).find('tr').first().text().replace(/\s/g,'').startsWith('区切り')).first();
  const head=table.find('tr').first().children('th,td').map((_,el)=>$(el).text().trim()).get();
  const counts=table.find('tr').slice(1,3).map((_,el)=>$(el).children('td,th').last().text().trim()).get();
  let validated;
  if(flag)try{validated=parseCohortSalesReport(res.data,url.searchParams);}catch(error){validated=error.message;}
  return {scope,selected,options,flag:form.find('[name="reg_flg"]:checked').val(),head,counts,validated};
 }));
 const base='https://log.digicafe.jp/partner/';
 const point=await (async()=>{
  await client.get(base);
  await client.post(base,new URLSearchParams({mode:'login',account:process.env.LOG_ACCOUNT,pass:process.env.LOG_PASSWORD}));
  const res=await client.get(pointReportUrl(base,date));
  const $=cheerio.load(res.data),form=$('input[name="action_start"]').closest('form');
  const fields=[...new Set(form.find('input[name],select[name]').toArray().map(el=>$(el).attr('name')))];
  const reportHeaders=$('table').toArray().flatMap(el=>{
   const rows=$(el).find('tr');
   const first=rows.first().text().replace(/\s/g,'');
   if(!first.includes('グロス'))return [];
   return rows.slice(0,2).map((_,row)=>$(row).children('td,th').map((_,el)=>$(el).text().trim()).get()).get();
  });
  const totals=[];
  for(const [scope,start,end] of scopes.slice(0,2)){
   const url=new URL(pointReportUrl(base,date));
   url.searchParams.set('created_at_start',start||'1900-01-01');
   url.searchParams.set('created_at_end',end);
   url.searchParams.set('is_create','1');
   const selected=await client.get(url.href,{timeout:38000});
   const b=cheerio.load(selected.data),f=b('input[name="action_start"]').closest('form');
   let gross=null;
   try{gross=parseGrossSales(selected.data,{iso:date});}catch{}
   totals.push({scope,gross,registration:[f.find('[name="created_at_start"]').val(),f.find('[name="created_at_end"]').val()],isCreate:f.find('[name="is_create"]:checked').val()});
  }
  return {fields,reportHeaders:[...new Set(reportHeaders)],unfiltered:parseGrossSales(res.data,{iso:date}),totals};
 })().catch(()=>null);
 console.log(JSON.stringify({depositCohortProbe:{date,cut,scopes:results.map((result,i)=>result.status==='fulfilled'?result.value:{scope:scopes[i][0],error:result.reason?.code}),point}}));
}else try {
 const url=todayRegistrationMailUrl(date);
 if(!process.env.LOG_ACCOUNT||!process.env.LOG_PASSWORD)throw Error();
 const base='https://log.digicafe.jp/partner/';
 await client.get(base);
 const login=await client.post(base,new URLSearchParams({mode:'login',account:process.env.LOG_ACCOUNT,pass:process.env.LOG_PASSWORD}));
 if(!String(login.data).includes('ログアウト'))throw Error();
 const response=await client.get(url);
 if(!String(response.data).includes('ログアウト'))throw Error();
 const [dau,received]=parseCohortMail(response.data);
 console.log(JSON.stringify({date,acquiredAt:jstTimestamp(),url,dau,received,readOnly:true}));
}catch{console.error('当日登録者データの読み取り確認に失敗しました。シートは変更していません。');process.exitCode=1;}
