import * as cheerio from 'cheerio';
import {createPartnerReportPool,safeFetchFailure} from './partner-report-pool.js';
import {jstTimestamp} from './sync-sheet8.js';
import {cohortListUrl,parseCohortMembers} from './user-retention.mjs';

try{
 const pool=createPartnerReportPool({account:process.env.LOG_ACCOUNT,password:process.env.LOG_PASSWORD,deadline:Date.now()+60_000,log:()=>{}});
 const form=await pool.get('https://log.digicafe.jp/partner/list');
 const day=jstTimestamp(new Date()).slice(0,10);
 const from=day.slice(0,7)+'-01';
 const query=cohortListUrl(form,from,day);
 const html=await pool.get(query);
 const $=cheerio.load(html);
 const controls=$('input[name="is_confirmed_identity"]').toArray().flatMap(el=>{
  const value=$(el).attr('value');
  const title=$(el).closest('label').text()||$(el).parent().text();
  return /^\d+$/.test(value??'')?[{value,label:title.trim().match(/[^。]{0,16}(?:年齢確認|年齢認証|本人確認|確認済|未確認|未認証|認証済|すべて|全て|指定なし|対象外)[^。]{0,12}/)?.[0]?.trim().slice(0,40)??'',checked:$(el).is('[checked]')}]:[];
 });
 const tables=$('table').toArray().map(table=>$(table).find('tr').first().children('th,td').toArray().map(cell=>$(cell).text().trim()));
 const headers=tables.find(row=>row.includes('ユーザID')&&row.includes('最終送信'))??[];
 const baseline=parseCohortMembers(html,from,day);
 const counts=[];
 for(const {value} of controls){
  if(value==='0')continue;
  const url=new URL(query);
  url.searchParams.set('is_confirmed_identity',value);
  const filtered=await pool.get(url.href);
  const $$=cheerio.load(filtered);
  counts.push({value,checked:$$('input[name="is_confirmed_identity"][value="'+value+'"][checked]').length===1,members:parseCohortMembers(filtered,from,day).length});
 }
 console.log('Age source schema '+JSON.stringify({from,to:day,controls,headers,members:baseline.length,counts}));
}catch(error){
 console.error('Age source check failed: '+safeFetchFailure(error));
 process.exitCode=1;
}
