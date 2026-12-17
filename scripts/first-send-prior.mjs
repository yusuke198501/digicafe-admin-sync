import {google} from 'googleapis';
import {pathToFileURL} from 'node:url';
import {createPartnerReportPool} from './partner-report-pool.js';
import {cohortListUrl,parseCohortMembers} from './user-retention.mjs';
import {openReader} from './daily-reply-within-24h.mjs';
import {findOperatorSenders} from './member-mail-activity.mjs';
import {auditPriorCategories,readFirstMail,shiftDay} from './member-mail-timeline.mjs';
import {jstTimestamp} from './sync-sheet8.js';

const book='1gsDZpoK1WZ4iZN4F8AqCdRw2EJotpixposi8KgIy4gU';
const title='_初回送信前受信_30日';
const headers=['登録開始日','登録終了日','集計終了日時','コード別集計'];
const kinds=['broadcast','manual','other','unknown'];
const span=(day,n)=>shiftDay(day,n);
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
let stage='read_destination';

async function readDestination(sheets){
 const {data}=await sheets.get({spreadsheetId:book,fields:'sheets(properties(sheetId,title))'});
 return data.sheets?.some(item=>item.properties.title===title)??false;
}

async function publishReport(sheets,range,values){
 for(let attempt=0;attempt<5;attempt++){
  try{
   stage='create_destination';
   if(!await readDestination(sheets))await sheets.batchUpdate({spreadsheetId:book,requestBody:{requests:[{addSheet:{properties:{title,gridProperties:{rowCount:4,columnCount:4,frozenRowCount:1}}}}]}});
   stage='write_report';
   await sheets.values.update({spreadsheetId:book,range,valueInputOption:'RAW',requestBody:{values}});
   stage='verify_report';
   const check=(await sheets.values.get({spreadsheetId:book,range,valueRenderOption:'UNFORMATTED_VALUE'})).data.values;
   if(JSON.stringify(values)!==JSON.stringify(check))throw Error('first_send_prior_readback_mismatch');
   return;
  }catch(error){
   if(attempt===4||![409,429,500,502,503,504].includes(error?.response?.status))throw error;
   await delay(2000*2**attempt);
  }
 }
}

function newestMessage(previous){
 return previous.reduce((latest,message)=>{
  if(!latest||message[0]>latest[0]||(message[0]===latest[0]&&BigInt(message[1])>BigInt(latest[1])))return message;
  return latest;
 },null);
}

export function summarizeFirstSendPrior(members,timelines){
 const counts=new Map(),seen=new Set();
 for(const {id,code} of members){
  if(seen.has(id)||code===undefined)throw Error('invalid_first_send_cohort');
  seen.add(id);
  const key=code??'';
  const row=counts.get(key)??[key,...Array(12).fill(0)];
  counts.set(key,row);
  row[1]++;
  const timeline=timelines.get(id);
  if(!timeline)continue;
  row[2]++;
  if(!timeline.sent)continue;
  row[3]++;
  const prior=newestMessage(timeline.prior);
  if(!prior){row[4]++;continue;}
  const kind=kinds.indexOf(prior[2]);
  row[(prior[3]?5:9)+(kind<0?3:kind)]++;
 }
 return [...counts.values()].sort((a,b)=>a[0].localeCompare(b[0]));
}

async function firstSendRoster(from,to){
 const pool=createPartnerReportPool({account:process.env.LOG_ACCOUNT,password:process.env.LOG_PASSWORD,deadline:Date.now()+150_000,log:()=>{}});
 const form=await pool.get('https://log.digicafe.jp/partner/list');
 const members=[];
 for(let start=from;start<=to;start=span(start,10)){
  const end=span(start,9)<to?span(start,9):to;
  const html=await pool.get(cohortListUrl(form,start,end,true));
  members.push(...parseCohortMembers(html,start,end,true));
 }
 return members;
}

async function main(){
 const now=jstTimestamp(new Date()),today=now.slice(0,10);
 const from=span(today,-30),to=span(today,-1);
 const auth=new google.auth.GoogleAuth({credentials:JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON),scopes:['https://www.googleapis.com/auth/spreadsheets']});
 const sheets=google.sheets({version:'v4',auth}).spreadsheets;
 const range="'"+title+"'!A1:D2";
 const audit=process.env.FIRST_SEND_PRIOR_AUDIT==='true';
 let savedObservation;
 if(await readDestination(sheets)){
  const previous=(await sheets.values.get({spreadsheetId:book,range,valueRenderOption:'UNFORMATTED_VALUE'})).data.values??[];
  if(previous.length&&headers.some((name,i)=>previous[0]?.[i]!==name))throw Error('invalid_first_send_destination');
  if(previous[1]?.[0]===from&&previous[1]?.[1]===to){
   savedObservation=previous[1]?.[2];
   if(!audit&&process.env.FIRST_SEND_PRIOR_FORCE!=='true'&&savedObservation?.slice(0,10)===today)return;
  }
 }
 stage='read_roster_and_open_readers';
 const [members,mail,ops]=await Promise.all([
  firstSendRoster(from,to),
  openReader(2,process.env.DC_MAIL_DETAIL_MYSQL_USER,process.env.DC_MAIL_DETAIL_MYSQL_PASSWORD),
  openReader(1,process.env.DC_SEND_LOG_MYSQL_USER,process.env.DC_SEND_LOG_MYSQL_PASSWORD),
 ]);
 stage='read_cutoff';
 const observed=audit&&savedObservation?savedObservation:(await mail("SELECT DATE_FORMAT(SOUSHINN_DATE,'%Y-%m-%d %H:%i:%s') AS mail_observed FROM digicafe.mail_data FORCE INDEX (SOUSHINN_DATE) WHERE SOUSHINN_DATE<='"+now+"' ORDER BY SOUSHINN_DATE DESC LIMIT 1",'mail_observed'))[0]?.[0];
 if(!/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(observed)||observed<to+' 00:00:00'||observed>now)
  throw Error('invalid_first_send_mail_cutoff');
 stage='read_operator_senders';
 const operators=await findOperatorSenders(ops,from,observed);
 if(!operators.length)throw Error('first_send_operator_lookup_empty');
 const records=members.map(({id,registered})=>({id,registered}));
 stage='read_member_messages';
 const timelines=await readFirstMail(mail,ops,records,operators,observed,{includeUnsent:true,onlyLatest:true,
  inspectCategories:audit?candidates=>auditPriorCategories(mail,ops,candidates,from,observed):undefined});
 if(members.length&&!timelines.size)throw Error('first_send_member_lookup_empty');
 const report=summarizeFirstSendPrior(members,timelines);
 const values=[headers,[from,to,observed,JSON.stringify(report)]];
 if(!audit)await publishReport(sheets,range,values);
 const totals=report.reduce((sum,row)=>sum.map((value,i)=>value+row[i+1]),Array(12).fill(0));
 console.log(JSON.stringify({firstSendPrior:{from,to,observed,cohort:totals[0],checked:totals[1],first:totals[2],noPrior:totals[3],
  same:totals.slice(4,8),different:totals.slice(8,12)}}));
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)try{await main();}catch(error){
 const message=/^[a-z0-9_]+$/.test(error?.message)?error.message:error?.name??'unknown';
 console.error(JSON.stringify({firstSendPrior:'failed',stage,reason:message,httpStatus:error?.response?.status}));
 process.exitCode=1;
}
