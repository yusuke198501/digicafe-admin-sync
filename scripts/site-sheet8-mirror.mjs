import {pathToFileURL} from 'node:url';
import {setTimeout as pause} from 'node:timers/promises';

const route='https://dc-operations-insight.dev-uf-4351.chatgpt.site/api/sheet8/automation';
const sheet8="'シート8'!";
const sourceId='1gsDZpoK1WZ4iZN4F8AqCdRw2EJotpixposi8KgIy4gU';

export async function workflowIdentity(){
 const provider=process.env.ACTIONS_ID_TOKEN_REQUEST_URL,token=process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
 if(!provider||!token)throw Error('missing_workflow_identity');
 const request=new URL(provider);
 request.searchParams.set('audience',route);
 const response=await fetch(request,{headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(10_000)});
 if(!response.ok)throw Error('workflow_identity_unavailable');
 const {value}=await response.json();
 if(typeof value!=='string')throw Error('workflow_identity_unavailable');
 return value;
}

export async function requestMirror(token,body){
 const response=await fetch(route,{method:'POST',redirect:'error',headers:{
  Authorization:'Bearer '+token,'Content-Type':'application/json',
 },body:JSON.stringify(body),signal:AbortSignal.timeout(30_000)});
 if(!response.ok)throw Error('sheet8_database_http_'+response.status);
 const result=await response.json();
 if(result.status!=='success'||!result.data)throw Error('sheet8_database_response_invalid');
 return result.data;
}

export async function sheet8MirrorClient(google){
 const token=await workflowIdentity();
 const directStamps=new Set();
 const read=async ranges=>{
  const data=await requestMirror(token,{ranges:ranges.map(range=>range.slice(sheet8.length))});
  for(const stamp of data.directStamps??[])directStamps.add(stamp);
  return data;
 };
 return {
  directStamps,
  async get(options){
   if(options.spreadsheetId!==sourceId||!options.range.startsWith(sheet8))return google.get(options);
   const data=await read([options.range]);
   return {data:data.valueRanges[0]};
  },
  async batchGet(options){
   if(options.spreadsheetId!==sourceId||!options.ranges.every(range=>range.startsWith(sheet8)))return google.batchGet(options);
   return {data:await read(options.ranges)};
  },
 };
}

async function run(){
 const token=await workflowIdentity();
 const expected=process.env.SHEET8_SNAPSHOT_AT||null;
 for(const delay of [0,5000,12000]){
  if(delay)await pause(delay);
  try{
   const mirror=await requestMirror(token,{expected});
   if(mirror.complete!==true||mirror.running===true||!Number.isSafeInteger(mirror.rows))throw Error('sheet8_mirror_not_ready');
   console.log(JSON.stringify({sheet8DbSync:{rows:mirror.rows,checkedAt:mirror.checkedAt,expected,comparison:mirror.comparison??null}}));
   return;
  }catch(error){
   if(error.message==='sheet8_database_http_403')throw error;
  }
 }
 throw Error('sheet8_database_sync_failed');
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 run().catch(error=>{console.error(error.message);process.exitCode=1;});
}
