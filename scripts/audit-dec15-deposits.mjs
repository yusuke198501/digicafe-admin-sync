import axios from 'axios';
import * as cheerio from 'cheerio';
import {parsePaymentPage,withPaymentPages} from './payment-points.js';
import {cohortSalesUrl,parseCohortSalesReport} from './sync-sheet8.js';
import {leaveUrl} from './voluntary-leaves.js';

const day='2026-12-15',timestamp=day+' 23:59:59';
const numberText=text=>text.replace(/[\s,¥￥円]/g,'').trim();
const sum=entries=>entries.reduce((total,entry)=>total+entry.amount,0);

async function ledger(getPage){
 const entries=new Map();
 let expected,pages;
 for(let page=1;page<=(pages??1);page++){
  const html=await getPage(page);
  const parsed=parsePaymentPage(html,day,page);
  if(page===1){expected=parsed.total;pages=parsed.pages;}
  if(parsed.total!==expected||parsed.pages!==pages)throw Error('Ledger pagination changed');
  const $=cheerio.load(html),table=$('th.sf_admin_list_th_point').closest('table');
  const headers=table.find('thead tr').first().children('th').map((_,el)=>$(el).text().trim()).get();
  const methodColumn=headers.findIndex(label=>/入金方法|決済方法|支払方法|方法|種別/.test(label));
  const uidColumn=headers.findIndex(label=>/^(?:ユーザ(?:ー)?|会員)ID$/i.test(label.replace(/\s/g,'')));
  if(page===1)console.log(JSON.stringify({ledgerSchema:{headers,classes:table.find('tbody tr.sf_admin_row').first().children('td').map((_,el)=>$(el).attr('class')).get()}}));
  const rows=table.find('tbody tr.sf_admin_row').toArray();
  parsed.entries.forEach((entry,i)=>{
   if(entries.has(entry.id)||entry.amount===null)throw Error('Missing or duplicate amount');
   const cells=$(rows[i]).children('td');
   const userCell=uidColumn<0?cells.filter('[class*="uid"],[class*="user"],[class*="member"]'):cells.eq(uidColumn);
   const uidText=userCell.text().trim();
   const userLink=[...userCell.find('a'),...cells.find('a')].map(el=>$(el).attr('href')??'')
    .map(href=>href.match(/\/(?:user|member)\/(\d+)(?:\/|$|\?)/i)?.[1]).find(Boolean);
   const uid=userLink??uidText.match(/^\s*(\d{4,})\b/)?.[1]??null;
   const method=(methodColumn<0?cells.filter('[class*="method"]'):cells.eq(methodColumn)).text().trim().slice(0,40);
   const member=cells.filter('.sf_admin_list_td_member').text().trim();
   const accountStatus=member.match(/退会済み?|削除済み?|利用停止|存在しない/)?.[0]??null;
   entries.set(entry.id,{...entry,uid,method:method||'不明',accountStatus,memberLabelMissing:!member});
  });
 }
 if(entries.size!==expected)throw Error('Ledger row count differs from report');
 return [...entries.values()];
}

async function report(label,registration){
 const url=new URL(cohortSalesUrl(day));
 if(registration){
  url.searchParams.set('reg_start',registration[0]);
  url.searchParams.set('reg_end',registration[1]);
 }else url.searchParams.delete('reg_flg');
 const html=(await axios.get(url.href,{timeout:24000,maxRedirects:0,headers:{'User-Agent':'Mozilla/5.0'}})).data;
 const [payers,amount]=parseCohortSalesReport(html,url.searchParams,{allowBlank:true,unfilteredRegistration:!registration});
 const $=cheerio.load(html);
 const table=$('table').filter((_,el)=>$(el).find('tr').first().children('th,td').first().text().trim()==='ユーザID');
 const amounts=new Map();
 table.find('tr').slice(1).each((_,el)=>{
  const cells=$(el).children('th,td'),id=cells.eq(0).text().trim(),paid=numberText(cells.eq(1).text());
  if(/^\d+$/.test(id)&&/^\d+$/.test(paid))amounts.set(id,Number(paid));
 });
 const itemTotal=[...amounts.values()].reduce((s,value)=>s+value,0);
 console.log(JSON.stringify({report:{label,payers,amount,itemCount:amounts.size,itemTotal}}));
 return {label,payers,amount,amounts,complete:payers===amounts.size&&amount===itemTotal};
}

function compare(entries,report){
 const unmatched=entries.filter(row=>!report.amounts.has(row.uid));
 const payerDifferences=[];
 for(const [uid,reported] of report.amounts){
  const rows=entries.filter(row=>row.uid===uid),detailed=sum(rows);
  if(detailed!==reported)payerDifferences.push({reported,detailed,entries:rows.map(({stamp,method,amount})=>({time:stamp.slice(11,16),method,amount}))});
 }
 const groups=new Map();
 for(const row of unmatched){
  const item=groups.get(row.method)??{count:0,amount:0};
  item.count++;item.amount+=row.amount;groups.set(row.method,item);
 }
 console.log(JSON.stringify({comparison:{label:report.label,unmatchedCount:unmatched.length,unmatchedAmount:sum(unmatched),
  unmatchedPayers:new Set(unmatched.map(entry=>entry.uid)).size,byMethod:Object.fromEntries(groups),
  unmatched:unmatched.slice(0,25).map(({stamp,method,amount,accountStatus,memberLabelMissing})=>({time:stamp.slice(11,16),method,amount,accountStatus,memberLabelMissing})),
  affectedPayers:payerDifferences.length,payerDifferences:payerDifferences.slice(0,25)}}));
 return new Set(unmatched.map(row=>row.uid));
}

async function checkDepartures(date,ids){
 const html=(await axios.get(leaveUrl(date),{timeout:25000,maxRedirects:0,headers:{'User-Agent':'Mozilla/5.0'}})).data;
 const $=cheerio.load(html);
 const table=$('table').filter((_,el)=>$(el).find('tr').first().children('th,td').toArray().some(cell=>$(cell).text().trim()==='自or強'));
 const header=table.find('tr').first().children('th,td').map((_,el)=>$(el).text().trim()).get();
 const idIndex=header.indexOf('ユーザID'),regIndex=header.findIndex(label=>/^登録(?:日|日時)$/.test(label));
 const matches=table.find('tr').slice(1).toArray().flatMap(row=>{
  const cells=$(row).children('td'),uid=cells.eq(idIndex).text().trim().match(/^\d+/)?.[0];
  if(!ids.has(uid))return [];
  return [{registered:regIndex<0?null:cells.eq(regIndex).text().trim(),leftAt:cells.eq(header.indexOf('退会日')).text().trim(),status:cells.eq(header.indexOf('自or強')).text().trim(),sex:cells.eq(header.indexOf('性別')).text().trim()}];
 });
 console.log(JSON.stringify({departureLookup:{date,header,matches}}));
}

try{
 const entries=await withPaymentPages(timestamp,process.env.ADMIN_DIGICAFE_USERNAME,process.env.ADMIN_DIGICAFE_PASSWORD,ledger);
 console.log(JSON.stringify({ledger:{count:entries.length,amount:sum(entries),unidentifiedCount:entries.filter(row=>!row.uid).length}}));
 for(const [label,range] of [['male',null],['legacyRecent',['2026-11-01',day]],['current',['2026-12-01',day]],['second',['2026-11-01','2026-11-30']],['existing',['1900-01-01','2026-10-31']]]){
  try{
   const result=await report(label,range);
   if(label==='male'&&result.complete&&entries.every(row=>row.uid)){
    const ids=compare(entries,result);
    for(const date of [day,'2026-12-16'])await checkDepartures(date,ids);
   }
  }catch(error){
   console.log(JSON.stringify({reportError:{label,reason:/^[ぁ-んァ-ン一-龯・、。]+$/.test(error.message)?error.message:error.response?.status??error.code??'validation'}}));
  }
 }
}catch(error){
 console.error(/^Payment /.test(error.message)?error.message:'入金明細を確認できませんでした。');
 process.exitCode=1;
}
