import * as cheerio from 'cheerio';
import { createPartnerReportPool, safeFetchFailure } from './partner-report-pool.js';
import { cohortListUrl,parseCohortMembers } from './user-retention.mjs';

const pool=createPartnerReportPool({account:process.env.LOG_ACCOUNT,password:process.env.LOG_PASSWORD,deadline:Date.now()+130000,log:()=>{}});
const endpoint='https://log.digicafe.jp/partner/list';
const from='2026-12-14',to='2026-12-15';
async function main(){
 const initial=await pool.get(endpoint);
 const $=cheerio.load(initial);
 const form=$('input[name="sum"]').closest('form');
 console.log(JSON.stringify({filters:form.find('input[name],select[name]').toArray().map(e=>[e.attribs.name,e.attribs.type??e.name,e.attribs.type==='radio'?e.attribs.value:null]).filter(([name])=>!name.endsWith('[]'))}));
 const href=cohortListUrl(initial,from,to,true);
 const html=await pool.get(href);
 const members=parseCohortMembers(html,from,to,true);
 const list=cheerio.load(html);
 const table=list('table').filter((_,e)=>list(e).find('tr').first().text().includes('保持Pt'));
 const headers=table.find('tr').first().children('th,td').map((_,c)=>list(c).text().trim()).get();
 const emptySend=members.filter(({send})=>!send).length;
 console.log(JSON.stringify({sendLabels:form.find('[name="is_sent"],[name="sent_count_max"],[name="from_member_id"]').toArray().map(e=>[e.attribs.name,$(e).parent().parent().text().replace(/\s+/g,' ').trim().slice(0,200)]),sendHeader:table.find('tr').first().children('th,td').filter((_,e)=>list(e).text().trim()==='最終送信').find('a').attr('href')??null}));
 console.log(JSON.stringify({headers,total:members.length,emptySend,
  verifiedRadio:form.find('[name="is_confirmed_identity"]').map((_,e)=>[e.attribs.value,'checked' in e.attribs]).get(),
  blankFilterParams:[...new URL(href).searchParams].filter(([k,v])=>k.endsWith('[]')).reduce((acc,[k])=>({...acc,[k]:(acc[k]||0)+1}),{})}));
 const code=members.find(member=>member.code)?.code;
 if(code){
  const url=new URL(href);
  url.searchParams.set('keywords',code);
  const found=await pool.get(url.href).then(page=>parseCohortMembers(page,from,to,true));
  console.log(JSON.stringify({keywordExpected:members.filter(member=>member.code===code).length,keywordReturned:found.length,keywordExact:found.every(member=>member.code===code)}));
 }
 for(const [key,value] of [['sent_count_max','1'],['message_sent_end','1900-01-01']]){
  const url=new URL(href);
  url.searchParams.set(key,value);
  const selected=await pool.get(url.href).then(page=>parseCohortMembers(page,from,to,true));
  const never=new Set(members.filter(({send})=>!send).map(({id})=>id));
  console.log(JSON.stringify({key,value,selected:selected.length,exactNeverSent:selected.length===never.size&&selected.every(({id})=>never.has(id))}));
 }
}
await main().catch(error=>{ console.error(safeFetchFailure(error)); process.exitCode=1; });
