import * as cheerio from 'cheerio';
import {createPartnerReportPool,safeFetchFailure} from './partner-report-pool.js';
import {jstTimestamp,memberQuery,parseMembers} from './sync-sheet8.js';

const root='https://log.digicafe.jp/partner/';
const day=(iso,offset)=>new Date(Date.parse(iso+'T00:00:00Z')+offset*86400000).toISOString().slice(0,10);
const today=jstTimestamp(new Date()).slice(0,10);
const pool=createPartnerReportPool({account:process.env.LOG_ACCOUNT,password:process.env.LOG_PASSWORD,deadline:Date.now()+120000,log:()=>{}});
const [navigation,form]=await Promise.all([pool.get(root),pool.get(root+'list')]);
const $=cheerio.load(navigation);
const reports=$('a[href]').map((_,a)=>{
 const label=$(a).text().replace(/\s+/g,' ').trim();
 const url=new URL($(a).attr('href'),root);
 return url.origin===new URL(root).origin&&url.pathname.startsWith('/partner/')&&label.length<45&&/ログイン|送信|メール|会員|ユーザ|行動|統計|集計/.test(label)?{label,path:url.pathname}:null;
}).get();
console.log(JSON.stringify({reports}));

const registration=day(today,-10),activity=day(registration,7);
for(const type of ['regist','login','message_sent']){
 try{
  const target=type==='regist'?registration:activity;
  const query=memberQuery(form,target,type);
  query.set('is_paying','0');
  query.set('regist_start',registration);
  query.set('regist_end',registration);
  const page=await pool.get(root+'list?'+query);
  const doc=cheerio.load(page);
  const count=parseMembers(page);
  const table=doc('table').filter((_,e)=>doc(e).find('tr').first().text().includes('保持Pt'));
  const headers=table.find('tr').first().children('th,td').map((_,c)=>doc(c).text().trim()).get();
  const index=headers.indexOf('ログイン日時');
  const dates=index<0?[]:table.find('tr').slice(1).map((_,r)=>doc(doc(r).children('td')[index]).text().trim().slice(0,10).replaceAll('/','-')).get();
  const after=dates.filter(stamp=>/^\d{4}-\d\d-\d\d$/.test(stamp)&&stamp>activity).length;
  console.log(JSON.stringify({type,registration,activity,count,headers,returnedRows:dates.length,lastLoginAfterActivity:after}));
 }catch(error){console.log(JSON.stringify({type,error:safeFetchFailure(error)}));}
}
