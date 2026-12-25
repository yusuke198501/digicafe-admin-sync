export async function withSheetsQuotaRetry(operation,{
 deadline=Infinity,now=Date.now,wait=ms=>new Promise(resolve=>setTimeout(resolve,ms)),log=console.warn,label='Google Sheets',
}={}){
 try{return await operation();}
 catch(error){
  if(Number(error?.response?.status??error?.code)!==429)throw error;
  const headers=error?.response?.headers;
  const retryAfter=Number(headers?.get?.('retry-after')??headers?.['retry-after'])||0;
  const delay=Math.max(65_000,retryAfter*1000);
  if(now()+delay+5000>=deadline)throw error;
  log(`${label}: API の利用上限に達したため ${delay/1000} 秒後に再試行します。`);
  await wait(delay);
  return operation();
 }
}
