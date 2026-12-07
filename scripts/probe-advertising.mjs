import fs from 'node:fs';
import axios from 'axios';
import {wrapper} from 'axios-cookiejar-support';
import {CookieJar} from 'tough-cookie';
import {MEDIA} from './advertising-domain.mjs';
import {parseAdCodeDailyValues} from './dc-daily-parsers.js';

const inspect=process.env.INSPECT_PAIR?.match(/^(\d+)_(\d+)$/);
const scopes=[...(inspect?[{siteId:inspect[1]}]:[]),{partnerId:'42'},...[...new Set(MEDIA.filter(m=>m.agency!=='キャナル').map(m=>m.siteId))].map(siteId=>({siteId}))];
const start=process.env.START_DATE||'2026-11-01',end=process.env.END_DATE||'2026-11-30';
const day=86400000,iso=d=>new Date(d).toISOString().slice(0,10);
if(!/^\d{4}-\d{2}-\d{2}$/.test(start)||!/^\d{4}-\d{2}-\d{2}$/.test(end)||start>end||Date.parse(end)-Date.parse(start)>31*day)throw Error('Invalid bounded date range');
const result={start,end,fetchedAt:new Date().toISOString(),cats:null,dc:null,errors:[]};
const wait=()=>new Promise(r=>setTimeout(r,1200));
const number=v=>{const n=Number(v);if(v==null||v===''||!Number.isFinite(n)||n<0)throw Error('Invalid amount');return n;};
async function cats(){
 const token=process.env.CATS_API_TOKEN;if(!token)throw Error('CATS_API_TOKEN missing');
 const groups=new Map();let fetched=0;
 for(const scope of scopes)for(let t=Date.parse(start);t<=Date.parse(end);t+=7*day){
  const from=iso(t),to=iso(Math.min(t+6*day,Date.parse(end)));let total=0;
  for(let page=1;page===1||(page-1)*120<total;page++){
   const apiDate=s=>s.replace(/^(\d{4})-(\d{2})-(\d{2})$/,'$1年$2月$3日');
   await wait();const response=await fetch('https://afad-api-shiba.catsys.jp/log/action/list',{method:'POST',redirect:'error',signal:AbortSignal.timeout(60000),headers:{apiKey:token,'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({actionDateTime:`${apiDate(from)} - ${apiDate(to)}`,clientId:'8',...scope,row:'120',page:String(page)})});
   if(!response.ok)throw Error(`CATS HTTP ${response.status}`);
   const data=await response.json();if(data.errors&&Object.keys(data.errors).length)throw Error(`CATS validation error code ${data.code}: ${JSON.stringify(data.errors).split(token).join('[REDACTED]').slice(0,800)}`);
   if(!Array.isArray(data.params?.logs)||!Number.isSafeInteger(Number(data.params.totalNum)))throw Error('CATS invalid shape');
   total=Number(data.params.totalNum);if(total<0||total>100000)throw Error('CATS unsafe count');
   if(data.params.logs.length!==Math.min(120,total-(page-1)*120))throw Error('CATS incomplete page');
   for(const l of data.params.logs){
    if(String(l.clientId)!=='8'||(scope.partnerId&&String(l.partnerId)!==scope.partnerId)||(scope.siteId&&String(l.siteId)!==scope.siteId)||!l.actionId)throw Error('CATS advertiser, partner, or action ID mismatch');
    // Live responses repeat actionId within a single page. It is not a
    // globally unique conversion key. Count API rows, validate page totals,
    // and persist date partitions rather than upserting on actionId alone.
    fetched++;
    const media=(inspect&&String(l.siteId)===inspect[1]&&String(l.contentId)===inspect[2]?{managementId:'MR_'+inspect[1]+'_p'+inspect[2],name:'追加確認対象'}:null)||MEDIA.find(m=>m.siteId===String(l.siteId)&&m.contentId===String(l.contentId)&&(scope.partnerId?m.agency==='キャナル':m.agency!=='キャナル'));if(!media)continue;
    const date=String(l.actionDateTime).slice(0,10).replaceAll('/','-');if(date<from||date>to)throw Error('CATS date mismatch');
    const key=JSON.stringify([date,String(l.contentId),String(l.partnerId),String(l.siteId),l.status]);
    let g=groups.get(key);if(!g){g={date,contentId:String(l.contentId),contentName:media.managementId,partnerId:String(l.partnerId),siteId:String(l.siteId),siteName:media.name,status:l.status,cv:0,clientActionCost:0,partnerActionCost:0,clientCommissionCost:0,partnerCommissionCost:0};groups.set(key,g);}
    g.cv++;for(const k of ['clientActionCost','partnerActionCost','clientCommissionCost','partnerCommissionCost'])g[k]+=number(l[k]);
   }
  }
  console.log(JSON.stringify({source:'CATS',...scope,from,to,total}));
 }
 return {fetched,groups:[...groups.values()]};
}
async function dc(){
 if(!process.env.LOG_ACCOUNT||!process.env.LOG_PASSWORD)throw Error('DC credentials missing');
 const client=wrapper(axios.create({jar:new CookieJar(),timeout:120000,headers:{'User-Agent':'Mozilla/5.0'}}));
 await client.get('https://log.digicafe.jp/partner/');
 const login=await client.post('https://log.digicafe.jp/partner/',new URLSearchParams({mode:'login',account:process.env.LOG_ACCOUNT,pass:process.env.LOG_PASSWORD}));
 if(!String(login.data).includes('ログアウト'))throw Error('DC login failed');
 const html=(await client.get('https://log.digicafe.jp/partner/ad/code',{params:{category:'1',sex:'0',registed_at_start:start,registed_at_end:end,search:'',keywords:'',term:'d',sum:'集計'}})).data;
 if(!String(html).includes('ログアウト'))throw Error('DC report authentication failed');
 const rows=[];
 for(let t=Date.parse(start);t<=Date.parse(end);t+=day){
  const byCode=new Map();
  for(const [key,value] of parseAdCodeDailyValues(html,new Date(t))){
   const [code,metric]=key.split('|');
   if(!/^[a-z0-9_.-]{1,64}$/.test(code))continue;
   if(!byCode.has(code))byCode.set(code,{});
   byCode.get(code)[metric]=value;
  }
  for(const [code,metrics] of byCode)rows.push({date:iso(t),code,metrics});
 }
 return {registrationStart:start,registrationEnd:end,rows};
}
for(const [name,fn] of [['cats',cats],['dc',dc]]){try{result[name]=await fn();}catch(e){const message=e.response?'DC request failed':e.message;result.errors.push({source:name,message});console.log(JSON.stringify({source:name,error:message}));}}
fs.writeFileSync('advertising-probe.json',JSON.stringify(result));
console.log(JSON.stringify({complete:!result.errors.length,catsGroups:result.cats?.groups.length,dcRows:result.dc?.rows.length}));
if(result.errors.length)process.exitCode=1;
