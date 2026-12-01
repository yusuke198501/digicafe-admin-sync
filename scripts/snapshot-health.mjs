import {google} from 'googleapis';
import {pathToFileURL} from 'node:url';
export function snapshotHealth(now, fullRows, ga4Rows) {
  function latest(rows){return rows.map(r=>String(r[0]??'')).filter(s=>/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s)).map(s=>({stamp:s,ms:Date.parse(s.replace(' ','T')+'+09:00')})).filter(x=>Number.isFinite(x.ms)&&x.ms<=now).sort((a,b)=>b.ms-a.ms)[0];}
  const full=latest(fullRows),ga4=latest(ga4Rows);
  const fullAge=full?(now-full.ms)/60000:null,ga4Age=ga4?(now-ga4.ms)/60000:null;
  return {healthy:fullAge!==null&&fullAge<=40&&ga4Age!==null&&ga4Age<=15,fullTimestamp:full?.stamp??null,fullAgeMinutes:fullAge,ga4Timestamp:ga4?.stamp??null,ga4AgeMinutes:ga4Age};
}
async function main(){
 const sheets=google.sheets({version:'v4',auth:new google.auth.GoogleAuth({credentials:JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON),scopes:['https://www.googleapis.com/auth/spreadsheets.readonly']})});
 const result=await sheets.spreadsheets.values.batchGet({spreadsheetId:'1gsDZpoK1WZ4iZN4F8AqCdRw2EJotpixposi8KgIy4gU',ranges:["'シート8'!A2:A","'_GA4_5分'!A2:A"]});
 const health=snapshotHealth(Date.now(),result.data.valueRanges[0].values??[],result.data.valueRanges[1].values??[]);
 console.log(JSON.stringify(health));
 if(!health.healthy){console.error('::error::Sheet8 collection is overdue. Check UF-0049 connectivity; historical instantaneous measurements cannot be recreated.');process.exitCode=1;}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(()=>{console.error('::error::Snapshot health check could not read the collection status.');process.exitCode=1;});
