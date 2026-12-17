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
 const firstRow=table.find('tr').eq(1).children('td');
 const hrefShape=href=>String(href??'').replace(/\d+/g,'{id}');
 console.log(JSON.stringify({detailAnchorShapes:[...new Set(firstRow.find('a[href]').map((_,e)=>hrefShape(list(e).attr('href'))).get())],paymentLabels:[...new Set(table.find('tr').slice(1).map((_,e)=>list(e).children('td').eq(headers.indexOf('課金履歴')).text().trim()).get())],
  loginShape:firstRow.eq(headers.indexOf('ログイン日時')).text().trim().replace(/\d/g,'#'),
  lastSendShapes:[...new Set(table.find('tr').slice(1).map((_,e)=>list(e).children('td').eq(headers.indexOf('最終送信')).text().trim().replace(/\d/g,'#')).get())]}));
 const emptySend=members.filter(({send})=>!send).length;
 console.log(JSON.stringify({sendLabels:form.find('[name="is_nomail"],[name="hours"]').toArray().map(e=>[e.attribs.name,e.attribs.value??'',$(e).parent().text().replace(/\s+/g,' ').trim().slice(0,150)])}));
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
 const codeForFilter=members.find(({code,send})=>code&&!send)?.code;
 if(!codeForFilter)throw Error('No matching test cohort');
 const query=new URLSearchParams({mode:'1',sex:'0',is_paying:'0',is_confirmed_identity:'1',keywords:codeForFilter,
  regist_start:from,regist_end:to,login_start:'',login_end:'',all_area:'1',all_marriage:'1',all_sm:'1',
  hours:'744',is_nomail:'1',is_log_post:'0',is_bulletin_broad_post:'0',is_profile_image:'0',is_block_user:'0',sum:'この条件で集計'});
 for(const [key,limit] of [['area[]',49],['marriage[]',7],['sm[]',7]]){
  for(let i=0;i<limit;i++)query.append(key,String(i));
 }
 const selected=await pool.get(endpoint+'?'+query).then(page=>parseCohortMembers(page,from,to,true));
 const never=new Set(members.filter(({code,send})=>code===codeForFilter&&!send).map(({id})=>id));
 const exactNeverSent=selected.length===never.size&&selected.every(({id})=>never.has(id));
 console.log(JSON.stringify({combinedLink:true,expected:never.size,selected:selected.length,exactNeverSent}));
 if(!exactNeverSent)throw Error('Combined filter mismatch');
  const member=selected[0];
  if(!member)throw Error('Test member is unavailable');
  query.set('uid',member.id);
  query.set('is_confirmed_identity','0');
  query.set('is_nomail','0');
  query.set('hours','48');
  query.set('keywords','');
  query.set('regist_start',member.registered);
  query.set('regist_end',member.registered);
  const individual=parseCohortMembers(await pool.get(endpoint+'?'+query),member.registered,member.registered);
  console.log(JSON.stringify({individualLink:true,matched:individual.length===1&&individual[0].id===member.id}));
  if(individual.length!==1||individual[0].id!==member.id)throw Error('Individual filter mismatch');
}
await main().catch(error=>{ console.error(safeFetchFailure(error)); process.exitCode=1; });
