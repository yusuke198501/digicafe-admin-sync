import {pathToFileURL} from 'node:url';
import {setTimeout as pause} from 'node:timers/promises';
import {webhookUrl} from './hourly-google-chat.mjs';
import {requestMirror,workflowIdentity} from './site-sheet8-mirror.mjs';

export async function postBoxDispatch(notice,{post,settle}){
 if(!notice)return 'unchanged';
 if(!Number.isSafeInteger(notice.slot)||typeof notice.token!=='string'||typeof notice.text!=='string'||!notice.text.trim()||notice.text.length>8000){
  throw Error('box_dispatch_notice_invalid');
 }
 const receipt=await post(notice.text).catch(()=>null);
 // An ambiguous response may already have produced a visible Chat message.
 const outcome=receipt?.ok?'sent':receipt?.status===429?'retry':!receipt||receipt.status===408||receipt.status>=500?'uncertain':'failed';
 await settle({slot:notice.slot,token:notice.token,outcome});
 return outcome;
}

async function main(){
 const url=webhookUrl(process.env.DC_GOOGLE_CHAT_WEBHOOK_URL);
 const token=await workflowIdentity();
 const {evaluation,notice}=await requestMirror(token,{boxDispatch:'claim',stamp:process.env.SHEET8_SNAPSHOT_AT||null});
 async function settle(receipt){
  for(const wait of [0,2000,5000]){
   if(wait)await pause(wait);
   try{await requestMirror(token,{boxDispatch:'finish',receipt});return;}catch{}
  }
  throw Error('box_dispatch_receipt_unavailable');
 }
 const result=await postBoxDispatch(notice,{
  post:text=>fetch(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(15_000),
   headers:{'Content-Type':'application/json'},body:JSON.stringify({text})}),
  settle,
 });
 console.log(JSON.stringify({boxDispatch:{evaluation,result}}));
 if(result!=='sent'&&result!=='unchanged')console.warn('::warning title=DC BOX振分::Google Chatの配信状態 '+result);
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 main().catch(error=>{
  const safe=error instanceof Error&&/^[a-z0-9_]+$/.test(error.message)?error.message:'box_dispatch_unavailable';
  console.error('DC BOX振分 '+safe);
  process.exitCode=1;
 });
}
