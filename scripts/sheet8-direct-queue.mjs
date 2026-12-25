import {randomUUID} from 'node:crypto';
import {mkdirSync,readdirSync,readFileSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {setTimeout as pause} from 'node:timers/promises';

const endpoint='https://dc-operations-insight.dev-uf-4351.chatgpt.site/api/sheet8/automation';
const roles={snapshot:['snapshot','close','paidActivity'],payment:['payment']};

function queueDirectory(workspace=process.env.RUNNER_WORKSPACE){
 if(!workspace)throw Error('direct_queue_workspace_missing');
 return join(workspace,'dc-sheet8-direct-queue');
}

export function enqueueSheet8Direct(kind,stamp,cells,{workspace,now=Date.now,id=randomUUID}={}){
 if(![...roles.snapshot,...roles.payment].includes(kind)||!cells.length)throw Error('direct_queue_event_invalid');
 const directory=queueDirectory(workspace),event={id:id(),kind,stamp,capturedAt:now(),cells};
 mkdirSync(directory,{recursive:true});
 const file=join(directory,`${kind}-${event.capturedAt}-${event.id}.json`);
 const staging=file+'.tmp';
 writeFileSync(staging,JSON.stringify(event),{encoding:'utf8',flush:true,flag:'wx'});
 renameSync(staging,file);
 return event;
}

export function queueCollectedSheet8(kind,stamp,cells){
 if(process.env.DC_SHEET8_DIRECT!=='true'||!cells.length)return false;
 try{
  const event=enqueueSheet8Direct(kind,stamp,cells);
  console.log(JSON.stringify({sheet8DirectQueued:{id:event.id,stamp,kind,cells:cells.length}}));
  return true;
 }catch(error){
  // The existing Sheet export stays available during the dual-write check.
  console.warn('::warning title=DBへの直接保存::送信待ちに保存できませんでした。 '+(error.code??'journal_failed'));
  return false;
 }
}

async function authenticate(){
 const provider=process.env.ACTIONS_ID_TOKEN_REQUEST_URL,secret=process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
 if(!provider||!secret)throw Error('workflow_identity_missing');
 const request=new URL(provider);
 request.searchParams.set('audience',endpoint);
 const response=await fetch(request,{headers:{Authorization:'Bearer '+secret},redirect:'error',signal:AbortSignal.timeout(8_000)});
 if(!response.ok)throw Error('workflow_identity_unavailable');
 const {value}=await response.json();
 if(typeof value!=='string')throw Error('workflow_identity_unavailable');
 return value;
}

async function deliver(token,event){
 const response=await fetch(endpoint,{method:'POST',redirect:'error',signal:AbortSignal.timeout(8_000),
  headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({event})});
 if(!response.ok)return {retry:response.status===408||response.status===429||response.status>=500,ack:false};
 const result=await response.json();
 return {ack:result.status==='success'&&result.data?.eventId===event.id,retry:true};
}

export async function drainSheet8Direct(role,{workspace,getToken=authenticate,send=deliver,wait=pause,log=console.log}={}){
 const kinds=roles[role];
 if(!kinds)throw Error('direct_queue_role_invalid');
 const directory=queueDirectory(workspace);
 let paths;
 try{paths=readdirSync(directory);}catch(error){if(error.code==='ENOENT')return {saved:0,pending:0};throw error;}
 const files=paths.filter(file=>file.endsWith('.json')&&kinds.some(kind=>file.startsWith(kind+'-'))).sort();
 if(!files.length)return {saved:0,pending:0};
 let saved=0;
 const token=await getToken();
 for(const file of files.slice(0,30)){
  const path=join(directory,file);
  let event;
  try{event=JSON.parse(readFileSync(path,'utf8'));}catch(error){if(error.code==='ENOENT')continue;throw error;}
  let receipt;
  for(const delay of [0,1500,4500]){
   if(delay)await wait(delay);
   receipt=await send(token,event).catch(()=>({ack:false,retry:true}));
   if(receipt.ack||!receipt.retry)break;
  }
  if(!receipt?.ack){
   log(JSON.stringify({sheet8DirectRetryPending:{id:event.id,stamp:event.stamp,kind:event.kind,attempts:receipt?.retry?3:1}}));
   if(receipt?.retry)break;
   continue;
  }
  try{unlinkSync(path);}catch(error){if(error.code!=='ENOENT')throw error;}
  saved++;
  log(JSON.stringify({sheet8DirectSaved:{id:event.id,stamp:event.stamp,kind:event.kind,cells:event.cells.length}}));
 }
 return {saved,pending:readdirSync(directory).filter(file=>file.endsWith('.json')&&kinds.some(kind=>file.startsWith(kind+'-'))).length};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 drainSheet8Direct(process.argv[2]).then(result=>{
  console.log(JSON.stringify({sheet8DirectQueue:result}));
  if(result.pending)process.exitCode=1;
 }).catch(error=>{console.warn('::warning title=DBへの直接保存::'+(error.code??error.message));process.exitCode=1;});
}
