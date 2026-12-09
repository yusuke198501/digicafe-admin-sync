import {google} from 'googleapis';
import {createPartnerReportPool,safeFetchFailure} from './partner-report-pool.js';
import {parseMalePointActivity} from './gross-sales-report.js';
import {enablePointActivityColumns} from './point-activity-columns.mjs';

try {
  const days=['2026-12-07','2026-12-08'];
  const pool=createPartnerReportPool({account:process.env.LOG_ACCOUNT,password:process.env.LOG_PASSWORD,deadline:Date.now()+80_000,log:()=>{}});
  const spreadsheetId=process.env.SPREADSHEET_ID;
  const sheets=google.sheets({version:'v4',auth:new google.auth.GoogleAuth({credentials:JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON),scopes:['https://www.googleapis.com/auth/spreadsheets']})});
  const read=async range=>(await sheets.spreadsheets.values.get({spreadsheetId,range:"'シート8'!"+range,valueRenderOption:'UNFORMATTED_VALUE'})).data.values??[];
  const {data}=await sheets.spreadsheets.get({spreadsheetId,fields:'sheets.properties'});
  const width=data.sheets.find(sheet=>sheet.properties.sheetId===1467610996&&sheet.properties.title==='シート8')?.properties.gridProperties.columnCount;
  const stamps=await read('A1:A');
  const expected=await Promise.all(days.map(async date=>{
    const stamp=date+' 23:59:59';
    const rows=stamps.flatMap(([value],i)=>value===stamp?[i+1]:[]);
    if(rows.length!==1)throw new Error('確定行を特定できません。');
    const url=new URL('https://log.digicafe.jp/partner/status/pt');
    url.search=new URLSearchParams({action_start:date,action_end:date,created_at_start:date,created_at_end:date,sum:'集計'});
    const [row]=rows;
    return {stamp,row,values:parseMalePointActivity(await pool.get(url.href),date)};
  }));
  if(!await enablePointActivityColumns(sheets,spreadsheetId,width))throw new Error('ポイント列を確認できません。');
  for(const {stamp,row,values} of expected){
    const [[actual]]=await read('A'+row+':A'+row);
    if(actual!==stamp)throw new Error('確定行が移動しました。');
    const range='CH'+row+':CI'+row;
    const [existing=[]]=await read(range);
    if(!existing.some(Number.isFinite)){
      await sheets.spreadsheets.values.update({spreadsheetId,range:"'シート8'!"+range,valueInputOption:'RAW',requestBody:{values:[values]}});
    }
    const [stored]=await read(range);
    if(values.some((value,i)=>stored?.[i]!==value))throw new Error('ポイント確定値の照合に失敗しました。');
    console.log('Point activity final '+JSON.stringify({stamp,row,values}));
  }
} catch(error) {
  console.error('Point activity final failed: '+safeFetchFailure(error));
  process.exitCode=1;
}
