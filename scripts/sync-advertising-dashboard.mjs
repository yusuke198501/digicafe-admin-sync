import fs from 'node:fs';
import {spawnSync} from 'node:child_process';
import {normalizeProbe,validateImport} from './advertising-domain.mjs';
import {extraAcquisitionRecords,publishAcquisitionCodes} from './publish-acquisition-codes.mjs';
const origin='https://dc-ad-performance.dev-uf-4351.chatgpt.site';
const token=process.env.AD_DASHBOARD_SERVICE_TOKEN;
if(!token)throw Error('AD_DASHBOARD_SERVICE_TOKEN is not configured');
const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Tokyo'}).format(new Date());
const target=new Date(Date.parse(today)),iso=d=>d.toISOString().slice(0,10);
const specified=process.env.AD_MONTH;
if(specified&&!/^\d{4}-(0[1-9]|1[0-2])$/.test(specified))throw Error('AD_MONTH must be YYYY-MM');
const months=specified?[specified]:[iso(new Date(Date.UTC(target.getUTCFullYear(),target.getUTCMonth()-1,1))).slice(0,7),iso(target).slice(0,7)];
const headers={'Content-Type':'application/json','Authorization':`Bearer ${token}`};
async function request(path,body){
 for(let attempt=0;attempt<3;attempt++){
  try{const r=await fetch(origin+path,{method:body?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(90000),headers,body:body?JSON.stringify(body):undefined});
   if(!r.ok){if(r.status>=500&&attempt<2)throw Error('transient');throw Error(`Dashboard HTTP ${r.status}`);}return await r.json();
  }catch(e){if(attempt===2)throw Error('Dashboard request failed; saved data is retained');await new Promise(r=>setTimeout(r,3000*(attempt+1)));}
 }
}
const verifiedMonths=[];
for(const month of months){
 const start=month+'-01',last=new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5,7)),0));
 const end=iso(last)<iso(target)?iso(last):iso(target);if(start>end)throw Error('Target month has no completed day');
 const child=spawnSync(process.execPath,['scripts/probe-advertising.mjs'],{env:{...process.env,START_DATE:start,END_DATE:end},stdio:'inherit',timeout:12*60000});
 if(child.status!==0)throw Error('Source collection failed; dashboard was not overwritten');
 const probe=JSON.parse(fs.readFileSync('advertising-probe.json','utf8'));
 const payload=normalizeProbe(probe),expected=validateImport(payload);
 const saved=await request('/api/import',payload);if(!saved.ok||saved.rows!==expected.length)throw Error('Dashboard import was not verified');
 const read=await request('/api/data'),actual=read.records.filter(r=>r.date>=start&&r.date<=end),byKey=new Map(actual.map(r=>[r.date+'|'+r.code,r]));
 const fields=['cv','apiCost','cost','costBasis','revenue','maleRegistrations','maleVerified','femaleRegistrations','femaleVerified','payers','fetchedAt'];
 if(actual.length!==expected.length||expected.some(r=>fields.some(k=>byKey.get(r.date+'|'+r.code)?.[k]!==(k==='cost'&&r.costBasis==='unavailable'?null:r[k]))))throw Error('Dashboard readback mismatch');
 console.log(JSON.stringify({source:'advertising-dashboard',start,end,rows:saved.rows,readback:'verified'}));
 const supplemental=extraAcquisitionRecords(probe);
 console.log(JSON.stringify({source:'acquisition-only-codes',month,codes:new Set(supplemental.map(row=>row.code)).size,
  none:supplemental.some(row=>row.code==='none'),yahoo:supplemental.some(row=>row.code==='yahoo')}));
 verifiedMonths.push({month,records:[...actual,...supplemental]});
}
for(const {month,records} of verifiedMonths)await publishAcquisitionCodes(month,records,process.env.GOOGLE_SERVICE_ACCOUNT_JSON);
