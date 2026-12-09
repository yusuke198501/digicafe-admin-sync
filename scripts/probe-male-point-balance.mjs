import * as cheerio from 'cheerio';
import {createPartnerReportPool,safeFetchFailure} from './partner-report-pool.js';
import {jstTimestamp,memberQuery} from './sync-sheet8.js';

try{
 const base='https://log.digicafe.jp/partner/';
 const day=jstTimestamp(new Date()).slice(0,10);
 const pool=createPartnerReportPool({account:process.env.LOG_ACCOUNT,password:process.env.LOG_PASSWORD,deadline:Date.now()+75_000,log:()=>{}});
 const form=await pool.get(base+'list');
 const probe=async today=>{
  const q=memberQuery(form,day,'login');
  q.set('is_paying','0');
  q.set('pt_start','1');
  if(!today){q.set('login_start','');q.set('login_end','');}
  const start=Date.now();
  try{
   const html=await pool.get(base+'list?'+q);
   const $=cheerio.load(html);
   const result=$.root().text().match(/抽出件数\s*([\d,]+)\s*件/);
   const table=$('table').filter((_,element)=>$(element).find('tr').first().text().includes('保持Pt'));
   const rows=table.find('tr').toArray();
   const headers=$(rows[0]).children('th,td').toArray().map(e=>$(e).text().trim());
   const index=headers.findIndex(s=>s.startsWith('保持Pt'));
   let sum=0,numeric=0,invalid=0;
   for(const row of rows.slice(1)){
    const value=$(row).children('td').eq(index).text().trim().replaceAll(',','');
    if(/^\d+$/.test(value)){sum+=Number(value);numeric++}else{invalid++}
   }
   const labels=html.match(/(?:総保有|合計保持|保持Pt合計|合計Pt|保持ポイント合計|総ポイント)/g)??[];
   console.log('Point balance source '+JSON.stringify({today,count:result?.[1],header:headers[index],echoedMin:$('input[name="pt_start"]').val(),numeric,invalid,sum,labels:[...new Set(labels)],ms:Date.now()-start}));
  }catch(error){console.warn('Point balance source unavailable '+JSON.stringify({today,reason:safeFetchFailure(error)}));}
 };
 await Promise.all([probe(false),probe(true)]);
}catch(error){
 console.error('Point balance probe failed '+safeFetchFailure(error));
 process.exitCode=1;
}
