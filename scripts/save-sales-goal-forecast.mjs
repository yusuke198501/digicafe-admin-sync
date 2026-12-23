import {setTimeout as pause} from 'node:timers/promises';

const audience='https://dc-operations-insight.dev-uf-4351.chatgpt.site/api/sales-goal-forecasts/capture';
const check=process.env.SALES_GOAL_CHECK==='true';
const asOf=process.env.SALES_GOAL_AS_OF;
const issuersRequest=process.env.ACTIONS_ID_TOKEN_REQUEST_URL;
const requestToken=process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;

async function main(){
 if(!issuersRequest||!requestToken||!check&&!asOf)throw Error('missing_workflow_input');
 const identityUrl=new URL(issuersRequest);
 identityUrl.searchParams.set('audience',audience);
 const identity=await fetch(identityUrl,{headers:{Authorization:'Bearer '+requestToken},signal:AbortSignal.timeout(12000)});
 if(!identity.ok)throw Error('workflow_identity_unavailable');
 const {value}=await identity.json();
 if(typeof value!=='string')throw Error('workflow_identity_unavailable');
 const body=JSON.stringify(check?{check:true}:{asOf});
 for(const delay of [0,8000,16000]){
  if(delay)await pause(delay);
  const response=await fetch(audience,{
   method:'POST',headers:{Authorization:'Bearer '+value,'Content-Type':'application/json'},
   body,signal:AbortSignal.timeout(35000),
  }).catch(()=>null);
  if(!response||response.status===429||response.status>=500)continue;
  if(!response.ok)throw Error('capture_rejected_'+response.status);
  const result=await response.json();
  if(check&&result.status==='checked'){
   console.log('Sales forecast connection verified. Current forecast ready: '+(result.data?.forecastReady===true));
   return;
  }
  if(!check&&['saved','already_saved'].includes(result.status)){
   console.log('Sales goal forecast: '+result.status);
   return;
  }
  throw Error('capture_response_invalid');
 }
 throw Error('capture_unavailable');
}

main().catch(error=>{
 const reason=error instanceof Error&&/^[a-z0-9_]+$/.test(error.message)?error.message:'request_failed';
 console.error('Sales goal forecast: '+reason);
 process.exitCode=1;
});
