import {parseAccountHourlySends,recordAccountHourlySends} from './account-hourly-sends.js';
import {refreshBoxActivityCharts} from './box-activity-charts.mjs';
import {refreshHistoricalForecast} from './refresh-historical-forecast.mjs';
import {createPartnerReportPool,safeFetchFailure} from './partner-report-pool.js';
import {memberListHeading} from './member-list-heading.mjs';
import {networkRetry} from './network-retry.js';
import {BOX_UNREAD_URL} from './box-unread.js';
import {boxSnapshotValues} from './box-snapshot.js';
import {ensureRecentUnreadColumns,recentUnreadEndColumn,recentUnreadStart} from './box-aged-unread.js';
import {refreshBoxUnreadCharts} from './box-unread-charts.mjs';
import { appendFileSync } from 'node:fs';
import { refreshGa4Chart } from './ga4-chart.mjs';
import { fullCollectionDue, recordGa4Snapshot } from './ga4-snapshots.mjs';
import { collectionPlan } from './snapshot-recovery.mjs';
import { finalSnapshotTimestamp, isFinalSnapshotRetry, isFinalSnapshotRun, saveFinalSnapshot } from './final-snapshot.mjs';
import { refreshTodayRegistrationCharts } from './today-registration-charts.mjs';
import { refreshCohortLoginCharts } from './cohort-login-charts.mjs';
import { fetchGa4Realtime, ga4OrBlank } from './ga4-realtime.mjs';
import axios from 'axios';
import { refreshAgeChart } from './age-verification-chart.js';
import * as cheerio from 'cheerio';
import { google } from 'googleapis';
import { pathToFileURL } from 'node:url';
import { fetchClickSummary } from './cats-clicks.js';
import {acquisitionRegistrationUrl,codeSnapshotCell,collectCodeBilling,enableAcquisitionCodeColumn,enableMonthAgeColumns,parseAcquisitionRegistrations} from './acquisition-code-snapshot.mjs';
import {parseKaidanMetrics,parseKaidanMonth} from './kaidan-report.js';
import { parseGrossSales,parseMalePointActivity,parsePaidMaleAllUsagePt,parsePaidMalePointSpending } from './gross-sales-report.js';
import { fetchPaymentPoints } from './payment-points.js';
import { enablePointActivityColumns, enablePointBalanceColumns, storePaidSpending } from './point-activity-columns.mjs';
import { parseMalePointBalance } from './male-point-balance.mjs';
import {isReceiveRecoveryTime,parseReceiveHours,parseReplyHours,prepareReceiveHours,
  receiveReportUrl,recordReceiveHours,repairReceiveHours,withReceiveQuotaRetry} from './receive-hours.mjs';
import {collectDailyPoints,pointHistoryDates,pointReportUrl,saveDailyPoints} from './daily-point-spending.mjs';
import {grossSalesHeader,saveGrossSales} from './gross-sales-snapshot.mjs';
import { hourlyVoluntaryLeaves, fetchVoluntaryLeaves } from './voluntary-leaves.js';
import { withSheetsQuotaRetry } from './sheets-quota-retry.mjs';
import {closeJournalDirectory,closeMetricKeys,loadCloseMetrics,markCloseMetricsApplied,recordCloseMetric,replayCloseMetrics} from './close-metrics.mjs';
import {setTimeout as delay} from 'node:timers/promises';
import {queueCollectedSheet8} from './sheet8-direct-queue.mjs';

const BASE = 'https://log.digicafe.jp/partner/';
const SHEET = "'シート8'";
const paidActivityColumns={login:1,message_sent:2};
const TODAY_BILLING_HEADERS = ['当日登録の当日課金者数','当日登録の当日課金額'];
const MONTH_BILLING_HEADERS = ['当月登録の当月課金者数','当月登録の当月課金額'];
const PAID_LOGIN_HEADERS = ["入金履歴あり男性ログイン数（当月登録）","入金履歴あり男性ログイン数（前月登録）","入金履歴あり男性ログイン数（前々月以前の登録）"];
const PAID_SENDER_HEADERS = ["入金履歴あり男性送信ユーザー数（当月登録）","入金履歴あり男性送信ユーザー数（前月登録）","入金履歴あり男性送信ユーザー数（前々月以前の登録）"];
async function storePaidCohorts(sheets,spreadsheetId,width,rowNumber,timestamp,counts,senders,cachedLabels) {
  if(width<96||(!counts.some(Number.isSafeInteger)&&!senders))return;
  const values=sheets.spreadsheets.values;
  const sheetId=1467610996;
  let senderColumns=false;
  if(width===96){
    const tail=await values.get({spreadsheetId,range:`${SHEET}!CR1`});
    if(tail.data.values?.[0]?.[0]!=='有料男性メール送信以外の消費Pt')throw Error('シート8のCR列を確認できません。');
    await sheets.spreadsheets.batchUpdate({spreadsheetId,requestBody:{requests:[
      {appendDimension:{sheetId,dimension:'COLUMNS',length:PAID_LOGIN_HEADERS.length}},
      {updateCells:{start:{sheetId,rowIndex:0,columnIndex:96},rows:[{values:PAID_LOGIN_HEADERS.map(stringValue=>({userEnteredValue:{stringValue}}))}],fields:'userEnteredValue'}},
    ]}});
  }else{
    if(width<99)throw Error('入金履歴ありのログイン集計列を確認できません。');
    const labels=cachedLabels??(await values.get({spreadsheetId,range:`${SHEET}!CS1:${width>=102?'CX':'CU'}1`,valueRenderOption:'UNFORMATTED_VALUE'})).data.values?.[0]??[];
    if(PAID_LOGIN_HEADERS.some((label,i)=>labels[i]!==label))throw Error('入金履歴ありのログイン集計列の列名が一致しません。');
    if(senders&&width===99){
      try{
        await sheets.spreadsheets.batchUpdate({spreadsheetId,requestBody:{requests:[
          {appendDimension:{sheetId,dimension:'COLUMNS',length:PAID_SENDER_HEADERS.length}},
          {updateCells:{start:{sheetId,rowIndex:0,columnIndex:99},rows:[{values:PAID_SENDER_HEADERS.map(stringValue=>({userEnteredValue:{stringValue}}))}],fields:'userEnteredValue'}},
        ]}});
        senderColumns=true;
      }catch(error){console.warn('WARNING: 登録時期別の送信人数の列を追加できません。 '+safeFetchFailure(error));}
    }else if(senders){
      senderColumns=PAID_SENDER_HEADERS.every((label,i)=>labels[i+3]===label);
    }
    if(senders&&!senderColumns)console.warn('WARNING: 登録時期別の送信人数の列を確認できません。');
  }
  if(!senderColumns&&!counts.some(Number.isSafeInteger))return;
  const stamp=await values.get({spreadsheetId,range:`${SHEET}!A${rowNumber}`,valueRenderOption:'UNFORMATTED_VALUE'});
  if(stamp.data.values?.[0]?.[0]!==timestamp)throw Error('登録時期別集計の対象行が移動しました。');
  const range=`${SHEET}!CS${rowNumber}:${senderColumns?'CX':'CU'}${rowNumber}`;
  const row=senderColumns?[...counts,...senders]:counts;
  const result=await values.update({spreadsheetId,range,valueInputOption:'RAW',includeValuesInResponse:true,
    responseValueRenderOption:'UNFORMATTED_VALUE',requestBody:{values:[row]}});
  const saved=result.data.updatedData?.values??(await values.get({spreadsheetId,range,valueRenderOption:'UNFORMATTED_VALUE'})).data.values;
  if(row.some((count,i)=>count!==(saved?.[0]?.[i]??'')))throw Error('登録時期別集計の保存内容が一致しません。');
  if(senderColumns)console.log(JSON.stringify({paidSenderCohortsSaved:{timestamp,counts:senders}}));
}
export function validateSnapshotDestination(sheets) {
  const sheet = sheets?.find(s => s.properties?.sheetId === 1467610996)?.properties;
  if (!sheet || sheet.title !== 'シート8' || sheet.gridProperties?.columnCount < 78) throw new Error('シート8の書き込み先を確認できません。');
}
const compact = (s) => String(s ?? '').replace(/\s/g, '');
function number(s) {
  const value = compact(s).replace(/,/g, '');
  if (!/^\d+$/.test(value)) throw new Error('集計値が整数ではありません。書き込みを中止します。');
  const n = Number(value);
  if (!Number.isSafeInteger(n)) throw new Error('集計値が範囲外です。');
  return n;
}
export function jstTimestamp(now = new Date()) {
  return new Date(now.getTime() + 9 * 3600000).toISOString().slice(0, 19).replace('T', ' ');
}
export function slot(timestamp) {
  if (!/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(timestamp)) return null;
  return timestamp.slice(0, 14) + String(Math.floor(Number(timestamp.slice(14, 16)) / 5) * 5).padStart(2, '0');
}
export function collectionWindowValid(start, end) {
  return end >= start && end - start < 240000 && jstTimestamp(start).slice(0,10) === jstTimestamp(end).slice(0,10);
}
export function acquisitionNote(timestamp,results){
 const fresh=results.filter(r=>r.status==='fresh').map(r=>r.metric),failed=results.filter(r=>r.status==='failed').map(r=>r.metric);
 return `取得日時: ${timestamp}\n取得成功: ${fresh.join('、')||'なし'}\n取得失敗・前回値補完対象: ${failed.join('、')||'なし'}\n正常な取得値0には既存の同日補完ルールを適用。入金ポイントは専用処理で更新。`;
}
export function parseAllReceived(html) {
  const $ = cheerio.load(html);
  const tables = $('table').toArray().filter(t => compact($(t).find('tr').first().text()) === '全体受信データ');
  if (tables.length !== 1) throw new Error('全体受信データの表を特定できません。');
  const rows = $(tables[0]).find('tr').toArray().map(r => $(r).children('th,td').toArray().map(c => compact($(c).text())));
  const header = rows.findIndex(r => r.includes('メール総数'));
  const data = header < 0 ? [] : rows.slice(header + 1).filter(r => r.some(Boolean));
  if (header < 0 || data.length !== 1) throw new Error('全体受信データの集計行を特定できません。');
  return number(data[0][rows[header].indexOf('メール総数')].replace(/通$/, ''));
}

export function parseInteractions(html) {
  const $ = cheerio.load(html);
  const title = 'UF_MKT系データ(ログインアカウント別/時間毎)';
  const h = $('h1,h2,h3,h4,h5,h6').toArray().find(e => compact($(e).text()) === title);
  if (!h) throw new Error('時間毎のログインアカウント別表がありません。');
  let table;
  for (const e of $(h).nextAll().toArray()) {
    if (/^h[1-6]$/i.test(e.tagName)) break;
    const candidate = $(e).is('table') ? $(e) : $(e).find('table').first();
    if (candidate.length) { table = candidate; break; }
  }
  if (!table) throw new Error('時間毎表を取得できません。');
  const rows = table.find('tr').toArray().map(r => $(r).children('th,td').toArray().map(c => compact($(c).text())));
  const metricIndexes = [0, 1, 5, 6];
  const expectedMetrics = ['やり取り送信', 'やり取り受信', '同報配信', '同報受信'];
  if (rows[0]?.[1] !== '全体' || metricIndexes.some((index, i) => rows[1]?.[index] !== expectedMetrics[i])) {
    throw new Error('全体・送受信の列配置が変わりました。');
  }
  const total = rows.filter(r => r[0] === '合計');
  const hours = rows.filter(r => /^\d+時$/.test(r[0]));
  if (total.length !== 1 || hours.length !== 24 || new Set(hours.map(r => r[0])).size !== 24) throw new Error('時間別24行または合計が不正です。');
  const result = metricIndexes.map(index => number(total[0][index + 1]));
  const sums = hours.reduce((a, r) => metricIndexes.map((index,i) => a[i] + number(r[index + 1])), [0, 0, 0, 0]);
  if (result.some((v, i) => v !== sums[i])) throw new Error('時間毎合計と合計行が一致しません。');
  return result;
}
export function parsePayers(html, date) {
  const $ = cheerio.load(html);
  for (const table of $('table').toArray()) {
    const rows = $(table).find('tr').toArray().map(r => $(r).children('th,td').toArray().flatMap(c => Array(Number($(c).attr('colspan') || 1)).fill(compact($(c).text()))));
    const groups = rows.find(r => r.includes('有料男性'));
    const header = rows.find(r => r.includes('日時') && r.includes('課金者数'));
    const data = rows.filter(r => r[0]?.replaceAll('/', '-') === date);
    if (!groups || !header || data.length !== 1) continue;
    const indexes = ['課金者数', '売上'].map(label => header.map((v, i) => v === label && groups[i] === '有料男性' ? i : -1).filter(i => i >= 0));
    if (indexes.some(a => a.length !== 1)) throw new Error('有料男性の入金列が一意ではありません。');
    return indexes.map(a => number(data[0][a[0]]));
  }
  throw new Error('対象日の有料男性入金データがありません。');
}

function dailyPointReport(html,date){
  const [,spending]=parseMalePointActivity(html,date);
  const [,sales]=parsePayers(html,date);
  let usage=null;
  try { usage=parsePaidMaleAllUsagePt(html,{iso:date}); } catch {}
  return [date,spending,sales,usage];
}
export function parseMembers(html) {
  const $ = cheerio.load(html);
  const match = $.root().text().match(/抽出件数\s*([\d,]+)\s*件/);
  if (!match) throw new Error('会員一覧の抽出件数が取得できません。');
  const count = number(match[1]);
  if (count >= 10000) throw new Error('会員一覧の上限に達しています。');
  return count;
}
export function parsePaidSenderCohorts(html,date,total,observedDate=date) {
  const $=cheerio.load(html);
  const form=$('input[name="sum"]').closest('form');
  if(form.length!==1||!form.find('[name="sex"][value="0"]:checked').length||
    !form.find('[name="is_paying"][value="1"]:checked').length||
    !['start','end'].every(bound=>{
      const registration=form.find(`[name="regist_${bound}"]`);
      return form.find(`[name="message_sent_${bound}"]`).val()===date&&
        registration.length===1&&(registration.attr('value')??'')==='';
    }))
    throw Error('送信会員一覧の集計条件が一致しません。');
  const counts=[0,0,0];
  if(total===0)return counts;
  const table=$('table').filter((_,element)=>$(element).find('tr').first().text().includes('保持Pt'));
  if(table.length!==1)throw Error('送信会員一覧の表を特定できません。');
  const rows=table.find('tr');
  const labels=rows.first().children('th,td').map((_,cell)=>memberListHeading($(cell).text())).get();
  const [idIndex,registrationIndex,sendIndex]=['ユーザID','登録日時','最終送信'].map(label=>labels.indexOf(label));
  if([idIndex,registrationIndex,sendIndex].includes(-1))throw Error('送信会員一覧の列が一致しません。');
  const previousMonth=new Date(Date.UTC(Number(date.slice(0,4)),Number(date.slice(5,7))-2,1)).toISOString().slice(0,7);
  const datePart=(value)=>value.trim().slice(0,10).replaceAll('/','-');
  const seen=new Set();
  for(const row of rows.slice(1).toArray()){
    const cells=$(row).children('td');
    if(cells.length!==labels.length)continue;
    const id=cells.eq(idIndex).text().trim();
    const registered=datePart(cells.eq(registrationIndex).text());
    const sent=datePart(cells.eq(sendIndex).text());
    const registrationDate=new Date(registered+'T00:00:00Z');
    const sendDate=new Date(sent+'T00:00:00Z');
    // The date filter matches sends on the requested day. The displayed last send may be newer.
    if(!/^\d+$/.test(id)||seen.has(id)||sent<date||sent>observedDate||!Number.isFinite(sendDate.getTime())||
      sendDate.toISOString().slice(0,10)!==sent||!Number.isFinite(registrationDate.getTime())||
      registrationDate.toISOString().slice(0,10)!==registered||registered>date)
      throw Error('送信会員一覧の行を確認できません。');
    seen.add(id);
    const month=registered.slice(0,7);
    counts[month===date.slice(0,7)?0:month===previousMonth?1:2]++;
  }
  if(seen.size!==total)throw Error('送信会員一覧の件数が一致しません。');
  return counts;
}
export function maleReceiveUrl(date) {
  const day = new Date(`${date}T00:00:00Z`);
  if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0,10) !== date) throw new Error('日付が不正です。');
  day.setUTCDate(day.getUTCDate() + 1);
  const url = new URL('http://log.digicafe.jp:8081/admin/data/user/mail');
  url.search = new URLSearchParams({sex:'0',type:'2',mail_start:date,mail_end:day.toISOString().slice(0,10),code:'',frm:'',created_at_start:`${date.slice(0,7)}-01`,created_at_end:date,sum:'集計'});
  return url.href;
}
export function parseMaleReceive(html, date) {
  const $ = cheerio.load(html);
  const q = new URL(maleReceiveUrl(date)).searchParams;
  const form = $('input[name="mail_start"]').closest('form');
  for (const name of ['mail_start','mail_end']) {
    if (form.find(`input[name="${name}"]`).attr('value') !== q.get(name)) throw new Error('男性受信の検索期間が一致しません。');
  }
  for (const [name,value] of [['sex','0'],['type','2']]) {
    if (form.find(`input[name="${name}"][value="${value}"][checked]`).length !== 1) throw new Error('男性・受信の条件が一致しません。');
  }
  if (form.find('input[name="is_create"][checked]').length) throw new Error('登録日を考慮する設定が有効です。');
  const candidates = [];
  for (const table of $('table').toArray()) {
    const rows = $(table).find('tr').toArray().map(r => $(r).children('th,td').toArray().map(c => compact($(c).text())));
    if (rows[0]?.[0] !== 'メール総数' || rows[0]?.[1] !== '人数' || rows.length !== 2) continue;
    candidates.push([number(rows[1][0].replace(/通$/, '')),number(rows[1][1].replace(/人$/, ''))]);
  }
  if (candidates.length !== 1) throw new Error('男性受信のメール総数・人数が一意に取得できません。');
  return candidates[0];
}
export function memberQuery(html, date, type, {paidWithin180Days=false}={}) {
  const $ = cheerio.load(html);
  const form = $('input[name="sum"]').closest('form');
  if (form.length !== 1 || !form.find('input[name="message_sent_start"]').length) throw new Error('会員検索フォームが変わりました。');
  const q = new URLSearchParams();
  form.find('input[name],select[name]').each((_, e) => {
    const input = $(e), name = input.attr('name'), t = input.attr('type');
    if (input.is('[disabled]') || ['button','file','reset'].includes(t)) return;
    if (['checkbox','radio'].includes(t) && !input.is('[checked]')) return;
    const value = input.is('select') ? input.val() : input.attr('value') ?? '';
    for (const v of Array.isArray(value) ? value : [value]) q.append(name, v ?? '');
  });
  for (const name of ['regist','login','paid','used','message_sent']) {
    q.set(`${name}_start`, ''); q.set(`${name}_end`, '');
  }
  q.set('mode','1'); q.set('sex','0'); q.set('is_paying','1'); q.set('is_confirmed_identity','0');
  q.set(`${type}_start`, date); q.set(`${type}_end`, date);
  if(paidWithin180Days){
    if(!form.find('[name="payment_start"]').length||!form.find('[name="payment_end"]').length)
      throw Error('会員検索に課金期間の指定がありません。');
    const first=new Date(Date.parse(date+'T00:00:00Z')-179*86_400_000).toISOString().slice(0,10);
    q.set('is_paying','0');
    q.set('payment_start',first);
    q.set('payment_end',date);
  }
  q.set('sum','この条件で集計');
  return q;
}

export function parsePaidActivityCount(html,query,type){
  const $=cheerio.load(html);
  const form=$('input[name="sum"]').closest('form');
  const matches=['payment_start','payment_end',`${type}_start`,`${type}_end`]
    .every(name=>form.find(`input[name="${name}"]`).val()===query.get(name));
  if(form.length!==1||!matches||!['sex','is_paying','is_confirmed_identity']
    .every(name=>form.find(`input[name="${name}"]:checked`).val()===query.get(name)))
    throw Error('180日課金の抽出条件が応答に一致しません。');
  return parseMembers(html);
}

async function paidActivityCount(get,form,date,type){
  const url=new URL('list',BASE);
  const query=memberQuery(form,date,type,{paidWithin180Days:true});
  url.search=query;
  return parsePaidActivityCount(await get(url.href),query,type);
}

async function recordPaidActivity(get,form,date,stamp){
  const results=await Promise.allSettled(Object.entries(paidActivityColumns).map(async([type,column])=>{
    const value=await paidActivityCount(get,await form,date,type);
    if(jstTimestamp().slice(0,10)!==date)throw Error('対象日が変わりました。');
    if(!queueCollectedSheet8('paidActivity',stamp,[[column,value]]))throw Error('男性実績を保存できません。');
    console.log(JSON.stringify({paidActivity180:{stamp,type,value}}));
  }));
  if(results.some(result=>result.status==='rejected'))
    console.warn('::warning title=180日課金の男性実績::一部を取得できませんでした。');
  return results.every(result=>result.status==='fulfilled');
}
// Last-login membership is captured prospectively, rather than reconstructed later.
export function cohortLoginQuery(html, date, previousMonth = false, paidOnly = false) {
  const day = new Date(`${date}T00:00:00Z`);
  if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0,10) !== date) throw new Error('集計日が不正です。');
  const month = day.getUTCMonth() - (previousMonth ? 1 : 0);
  const start = new Date(Date.UTC(day.getUTCFullYear(),month,1));
  const end = new Date(Date.UTC(day.getUTCFullYear(),month+1,0));
  const q = memberQuery(html,date,'login');
  q.set('is_paying',paidOnly?'1':'0');
  q.set('regist_start',start.toISOString().slice(0,10));
  q.set('regist_end',end.toISOString().slice(0,10));
  return q;
}
export function existingCohortLoginQuery(html, date, paidOnly = false) {
  const q = cohortLoginQuery(html,date,true);
  const priorStart = new Date(`${q.get('regist_start')}T00:00:00Z`);
  priorStart.setUTCDate(priorStart.getUTCDate()-1);
  q.set('regist_start','');
  q.set('regist_end',priorStart.toISOString().slice(0,10));
  if (paidOnly) q.set('is_paying','1'); // Same lifetime-payment scope as column E.
  return q;
}
export async function cohortLoginOrBlank(collect, warn = message => console.warn(message), report=()=>{}) {
  try {
    const count = await collect();
    if (!Number.isSafeInteger(count) || count < 0) throw new Error();
    report({status:'fresh',values:[count]});return count;
  } catch (error) {
    report({status:'failed',reason:safeFetchFailure(error)});
    warn(`WARNING: 登録月別ログイン人数の取得に失敗しました（${safeFetchFailure(error)}）。同日の直前値で補完を試みます。`);
    return '';
  }
}
export function carryForwardCohortLogins(values, history, timestamp, warn=message=>console.warn(message)) {
  const valid=n=>Number.isSafeInteger(n)&&n>=0;
  const result=values.map(v=>valid(v)?v:'');
  for(let c=0;c<result.length;c++) {
    if(valid(result[c]))continue;
    const prior=history.filter(r=>slot(String(r[0]))&&String(r[0]).slice(0,10)===timestamp.slice(0,10)&&String(r[0])<timestamp&&valid(r[c+1])).sort((a,b)=>String(b[0]).localeCompare(String(a[0])))[0];
    if(prior){result[c]=prior[c+1];warn(`WARNING: ${['AB','AC','AD','AE'][c]}列は未取得のため同日直前 ${prior[0]} の値で補完しました。`);}
  }
  return result;
}
function required(name) { if (!process.env[name]) throw new Error(`${name} is missing`); return process.env[name]; }
export function registrationUrl(date,from=date) {
  const url=new URL('kaidan',BASE);
  url.search=new URLSearchParams({category:'1',sex:'0',registed_at_start:from,registed_at_end:date,search:'',keywords:'',term:'d',sum:'集計'});
  return url.href;
}
export function parseRegistrationMetrics(html,date) {
  return parseKaidanMetrics(html,{iso:date,display:date.replaceAll('-','/'),label:`${Number(date.slice(5,7))}/${Number(date.slice(8,10))}`});
}
export function parseRegistrations(html,date) {
  return parseRegistrationMetrics(html,date).registrations;
}
export function cohortMailUrl(date, previousMonth = false) {
  const day = new Date(`${date}T00:00:00Z`);
  if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0,10) !== date) throw new Error('集計日が不正です。');
  const monthStart = new Date(Date.UTC(day.getUTCFullYear(),day.getUTCMonth(),1));
  const priorStart = new Date(Date.UTC(day.getUTCFullYear(),day.getUTCMonth()-1,1));
  const priorEnd = new Date(monthStart.getTime()-86400000);
  const url = new URL('mailnum_uf',BASE);
  url.search = new URLSearchParams({sex:'0',sort:'times',mail_start:date,mail_end:date,code:'',frm:'',created_at_start:(previousMonth?priorStart:monthStart).toISOString().slice(0,10),created_at_end:previousMonth?priorEnd.toISOString().slice(0,10):date,is_create:'1',disp_type:'',folder_rcv_source:'point',account_scope:'all',sum:'集計'});
  return url.href;
}
export function todayRegistrationMailUrl(date) {
  const url = new URL(cohortMailUrl(date));
  url.searchParams.set('created_at_start',date);
  url.searchParams.set('created_at_end',date);
  return url.href;
}
export function parseCohortMail(html) {
  const $ = cheerio.load(html);
  const tables = $('table').toArray().filter(t=>compact($(t).find('tr').first().text()) === '全体送信データ');
  if (tables.length !== 1) throw new Error('全体送信データの表が一意ではありません。');
  const rows=$(tables[0]).find('tr').toArray().map(r=>$(r).children('th,td').toArray().map(c=>compact($(c).text())));
  const index=rows.findIndex(r=>r.includes('メール総数')&&r.includes('メール人数'));
  if(index<0 || !rows[index+1]) throw new Error('全体送信データの集計行がありません。');
  return ['メール人数','メール総数'].map(label=>{
    const col=rows[index].indexOf(label);
    return number(rows[index+1][col].replace(/(?:人|通)$/,''));
  });
}
export function cohortSalesUrl(date, scope = false, frm = '') {
  const cohort = new URL(scope === 'today' ? todayRegistrationMailUrl(date) : cohortMailUrl(date, scope === true)).searchParams;
  const registrationStart = cohort.get('created_at_start');
  const url = new URL('http://log.digicafe.jp:8081/admin/data/user/sales');
  url.search = new URLSearchParams({start:scope==='monthToDate'?registrationStart:date,end:date,code:'',frm,reg_start:registrationStart,reg_end:cohort.get('created_at_end'),reg_flg:'1',sex:'0',sum:'集計'});
  return url.href;
}
export function parseCohortSales(html, date, scope = false, frm = '') {
  // The verified same-day registration report returns two empty total rows on a zero-payment day.
  return parseCohortSalesReport(html,new URL(cohortSalesUrl(date, scope, frm)).searchParams,{allowBlank:scope==='today'||Boolean(frm)});
}
export function parseCohortSalesReport(html, expected, {allowBlank=false,unfilteredRegistration=false}={}){
  const $ = cheerio.load(html);
  const frm=expected.get('frm');
  const form = $('input[name="start"]').closest('form');
  if (form.length !== 1) throw new Error('登録月別課金の検索フォームがありません。');
  if (frm && (form.find('[name="frm"]').length!==1 || form.find('[name="frm"]').val()!==frm)) throw new Error('集客コードの検索条件が一致しません。');
  const registration=!unfilteredRegistration;
  for (const name of registration?['start','end','reg_start','reg_end']:['start','end']) {
    if (form.find(`input[name="${name}"]`).attr('value') !== expected.get(name)) throw new Error('登録月別課金の検索期間が一致しません。');
  }
  if(form.find('input[name="sex"][value="0"][checked]').length!==1||
   form.find('input[name="reg_flg"][value="1"][checked]').length!==Number(registration))
   throw new Error('性別・登録日考慮の条件が一致しません。');
  const totals = [];
  for (const table of $('table').toArray()) {
    const rows = $(table).find('tr').toArray().map(r => $(r).children('th,td').toArray().map(c => compact($(c).text())));
    if (rows[0]?.[0] !== '区切り' || rows[0]?.at(-1) !== '合計') continue;
    const pair = ['人','￥'].map(label => {
      const matching = rows.filter(r => r[0]?.replace('¥','￥') === label);
      if (matching.length !== 1) throw new Error('登録月別課金の合計が一意ではありません。');
      const row = matching[0];
      if(row.length!==rows[0].length)throw new Error('課金の内訳列が一致しません。');
      const total = allowBlank && row.slice(1).every(v=>v==='') ? 0 : number(row.at(-1));
      const sum = row.slice(1,-1).reduce((a,s) => a + number(s || '0'),0);
      if (sum !== total) throw new Error('登録月別課金の内訳と合計が一致しません。');
      return total;
    });
    totals.push(pair);
  }
  if (totals.length !== 1) throw new Error('登録月別課金の集計表が一意ではありません。');
  if(allowBlank && (totals[0][0]===0)!==(totals[0][1]===0))throw new Error('課金者数と金額が一致しません。');
  return totals[0]; // [期間内の課金者実人数, 課金額]。課金期間と登録期間を別々に検証済み。
}
export function buildSnapshotRow(v) {
  return [v.timestamp,v.sent,v.received,v.senders,v.logins,v.payers,v.amount,v.broadcastSent,v.broadcastReceived,v.maleReceived,v.maleReceivers,v.clicks,v.registrations,v.currentDau,v.currentReceived,v.currentCohortPayers,v.currentCohortAmount,v.priorDau,v.priorReceived,v.priorCohortPayers,v.priorCohortAmount,v.allUsagePt,v.paymentPoints,v.voluntaryLeaves,v.ageVerifications];
}
export async function metricOrZero(label, width, collect, warn = message => console.warn(message)) {
  try {
    const values = await collect();
    if (!Array.isArray(values) || values.length !== width || values.some(v => !Number.isSafeInteger(v) || v < 0)) throw new Error();
    return values;
  } catch (error) {
    // Never print raw network errors: request configs may contain credentials.
    warn(`WARNING: ${label} の取得に失敗（${safeFetchFailure(error)}）。${width}項目を0扱いとし、同日直前の記録値があれば補完します。`);
    return Array(width).fill(0);
  }
}
export function carryForwardZeros(row, previous, warn = message => console.warn(message)) {
  const result = [...row];
  if (!previous || !slot(String(previous[0])) || String(previous[0]).slice(0,10) !== String(row[0]).slice(0,10) || String(previous[0]) >= String(row[0])) return result;
  const copied = [];
  for (let i=1;i<result.length;i++) {
    if (result[i] === 0 && Number.isSafeInteger(previous[i]) && previous[i] >= 0) {
      result[i] = previous[i];
      if (previous[i] > 0) copied.push(String.fromCharCode(65+i));
    }
  }
  if (copied.length) warn(`WARNING: 取得値0のため同日直前 ${previous[0]} の値を補完: ${copied.join(',')}列`);
  return result;
}
/** Refresh only the three graph controls after a verified, current snapshot. */
export function graphControlsForSnapshot(timestamp) {
  const bucket = slot(timestamp);
  if (!bucket) throw new Error('グラフ更新日時が不正です。');
  const date = timestamp.slice(0,10);
  const midnight = Date.parse(date + 'T00:00:00Z');
  if (!Number.isFinite(midnight) || new Date(midnight).toISOString().slice(0,10) !== date ||
      Number(bucket.slice(11,13)) > 23 || Number(timestamp.slice(14,16)) > 59) {
    throw new Error('グラフ更新日時が不正です。');
  }
  return [
    {range:"'グラフ'!B3",values:[[midnight / 86400000 + 25569]]},
    {range:"'グラフ'!E3",values:[['=B3-1']]},
    {range:"'グラフ'!K3",values:[[(Number(bucket.slice(11,13))*60 + Number(bucket.slice(14,16))) / 1440]]}
  ];
}
export async function refreshGraphSnapshotTime(sheets, spreadsheetId, timestamp) {
  // One sparse request: no intervening cells, formatting, or validation are changed.
  await sheets.spreadsheets.values.batchUpdate({
    spreadsheetId,
    requestBody:{valueInputOption:'USER_ENTERED',data:graphControlsForSnapshot(timestamp)}
  });
  console.log('グラフの対象日・比較日・時刻を更新: ' + slot(timestamp));
}

export async function readSnapshotIndex(values,spreadsheetId,headerRange){
  const range=`${SHEET}!A2:A`;
  if(!headerRange){
    const result=await values.get({spreadsheetId,range,valueRenderOption:'UNFORMATTED_VALUE'});
    return {timestamps:result.data.values??[],headers:undefined};
  }
  const result=await values.batchGet({spreadsheetId,ranges:[range,headerRange],valueRenderOption:'UNFORMATTED_VALUE'});
  const [index,headers]=result.data.valueRanges??[];
  return {timestamps:index?.values??[],headers:headers?.values?.[0]??[]};
}

function queueProtectedClose(date,record){
  if(!record)return;
  const starts={senders:3,logins:4,verified:24,balance:87};
  const cells=Object.entries(record.metrics).flatMap(([key,observation])=>observation.values.map((value,i)=>[starts[key]+i,value]));
  queueCollectedSheet8('close',date+' 23:59:59',cells);
}

async function captureCloseMetrics(date, {probe = false, cutoff = Date.parse(date + 'T23:59:59.999+09:00') + 1} = {}) {
  const directory = probe ? null : closeJournalDirectory();
  const list = new URL('list', BASE);
  const pool = createPartnerReportPool({
    account: required('LOG_ACCOUNT'), password: required('LOG_PASSWORD'), size: 4, deadline: cutoff,
  });
  // Prepare independent authenticated sessions early so the four reports can start together.
  const warmed = await Promise.allSettled(closeMetricKeys.map(() => pool.get(list.href)));
  const form = warmed.find(result => result.status === 'fulfilled')?.value;
  if (!form) throw Error('締め実績の会員検索画面を開けません。');
  if (!probe) await delay(Math.max(0, cutoff - 38_000 - Date.now()));
  const urlFor = (type, balance = false) => {
    const url = new URL(list);
    const query = memberQuery(form, date, type);
    if (balance) {
      query.set('is_paying', '0');
      query.set('pt_start', '1');
    }
    url.search = query;
    return url.href;
  };
  const reports = {
    senders: async () => {
      const html = await pool.get(urlFor('message_sent'));
      const total = parseMembers(html);
      let cohorts;
      try { cohorts = parsePaidSenderCohorts(html, date, total); } catch {}
      return {values: [total], cohorts};
    },
    logins: async () => ({values: [parseMembers(await pool.get(urlFor('login')))]}),
    verified: async () => ({values: [parseRegistrationMetrics(await pool.get(registrationUrl(date)), date).ageVerifications]}),
    balance: async () => ({values: parseMalePointBalance(await pool.get(urlFor('login', true)), date)}),
  };
  const saveStandard = key => async () => {
    const requestStarted = Date.now();
    const observation = {...await reports[key](), observedAt: jstTimestamp()};
    if (!probe && Date.now() >= cutoff) throw Error('締め時刻を過ぎた応答は採用できません。');
    if (!probe) recordCloseMetric(directory, date, key, observation);
    console.log(JSON.stringify({closeMetric: {date, key, ...observation, probe, elapsedMs: Date.now() - requestStarted}}));
  };
  const includePaidActivity=probe||process.env.DC_SHEET8_DIRECT==='true';
  const savedPaidTypes=new Set();
  const savePaid = ([type,column]) => async () => {
    const value=await paidActivityCount(url=>pool.get(url),form,date,type);
    if(!probe&&Date.now()>=cutoff)throw Error('締め時刻を過ぎた応答は採用できません。');
    const stamp=date+' 23:59:59';
    if(!probe&&!queueCollectedSheet8('paidActivity',stamp,[[column,value]]))throw Error('男性の締め実績を保存できません。');
    savedPaidTypes.add(type);
    console.log(JSON.stringify({paidActivity180:{stamp,type,value,observedAt:jstTimestamp(),probe}}));
  };
  const collect = () => Promise.allSettled([
    ...closeMetricKeys.map(saveStandard),
    ...(includePaidActivity?Object.entries(paidActivityColumns).map(savePaid):[]),
  ].map(report=>report()));
  const result = await collect();
  if (!probe && Date.now() < cutoff - 12_000) {
    // Keep the earlier observations if a request in the final seconds cannot finish before midnight.
    await delay(cutoff - 12_000 - Date.now());
    await collect();
  }
  const saved = probe ? null : loadCloseMetrics(directory, date);
  if(saved)queueProtectedClose(date,saved);
  const missing = closeMetricKeys.filter((key, index) => probe ? result[index].status === 'rejected' : !saved?.metrics[key]);
  if(includePaidActivity&&savedPaidTypes.size!==Object.keys(paidActivityColumns).length)missing.push('paidActivity180');
  if (missing.length) throw Error('締め実績の未取得項目 ' + missing.join(', '));
}

async function main() {
  const start = new Date(), actualTimestamp = jstTimestamp(start);
  const expectedClose = finalSnapshotTimestamp(actualTimestamp);
  const closeDirectory = process.env.DC_CLOSE_ENABLED === 'true' ? closeJournalDirectory() : null;
  const protectedClose = closeDirectory ? loadCloseMetrics(closeDirectory, expectedClose.slice(0,10)) : null;
  const scheduledFinal = isFinalSnapshotRun(actualTimestamp);
  const retryFinal = isFinalSnapshotRetry(actualTimestamp);
  // Keep retrying an outstanding close beyond midnight's first retries, outside the regular 30-minute slots.
  const recoverProtectedClose = protectedClose && !protectedClose.applied && actualTimestamp.slice(11,16) >= '00:35'
    && !fullCollectionDue(actualTimestamp);
  const finalSnapshot = process.env.FINAL_PREVIOUS_DAY === 'true' || scheduledFinal || retryFinal || recoverProtectedClose;
  const lateFinal = finalSnapshot && !scheduledFinal;
  const timestamp = finalSnapshot ? expectedClose : actualTimestamp, date = timestamp.slice(0,10);
  if (process.env.LEAVE_PROBE_ONLY === 'true') {
    console.log(JSON.stringify({leaveProbe:{timestamp,count:await fetchVoluntaryLeaves(timestamp)}}));
    return;
  }
  if (process.env.PAYMENT_PROBE_ONLY === 'true') {
    const points = await fetchPaymentPoints(timestamp,process.env.ADMIN_DIGICAFE_USERNAME,process.env.ADMIN_DIGICAFE_PASSWORD);
    console.log(JSON.stringify({paymentProbe:{timestamp,points}}));
    return;
  }
  if (process.env.GA4_PROBE_ONLY === 'true') { console.log(JSON.stringify({ga4Probe:{timestamp,activeUsers:await fetchGa4Realtime()}})); return; }
  // Old queued dispatches must not manufacture historical snapshots.
  if (process.env.GITHUB_RUN_ID && process.env.GITHUB_TOKEN) {
    const r = await fetch(`https://api.github.com/repos/${required('GITHUB_REPOSITORY')}/actions/runs/${process.env.GITHUB_RUN_ID}`, {headers:{Authorization:`Bearer ${process.env.GITHUB_TOKEN}`}});
    if (!r.ok) throw new Error('起動時刻を確認できません。');
    const run = await r.json(), lag = start - new Date(run.created_at);
    if (!Number.isFinite(lag)) throw new Error('起動時刻が不正です。');
    if (lag >= 300000) {
      if (finalSnapshot) { console.log('SKIPPED: delayed previous-day request'); return; }
      console.log('::warning::Dispatch delayed; collecting current-time data after checking the last saved snapshot.');
    }
  }
  const sheets = google.sheets({version:'v4',auth:new google.auth.GoogleAuth({credentials:JSON.parse(required('GOOGLE_SERVICE_ACCOUNT_JSON')),scopes:['https://www.googleapis.com/auth/spreadsheets']})});
  const spreadsheetId = required('SPREADSHEET_ID');
  const retryRead=operation=>withSheetsQuotaRetry(operation,{deadline:start.getTime()+120000,label:'シート8の読み取り'});
  // A:Y positions are fixed by agreement; display labels may be renamed.
  const metadata = await retryRead(()=>sheets.spreadsheets.get({spreadsheetId,fields:'sheets(properties(sheetId,title,gridProperties(columnCount)))'}));
  validateSnapshotDestination(metadata.data.sheets);
  if(process.env.GROSS_SALES_RANGE){
    const dates=pointHistoryDates(process.env.GROSS_SALES_RANGE,actualTimestamp.slice(0,10));
    if(dates.length>62)throw Error('グロス売上の再集計は62日以内で指定してください。');
    const index=(await sheets.spreadsheets.values.get({spreadsheetId,range:`${SHEET}!A2:A`})).data.values??[];
    const finals=new Map();
    index.forEach(([stamp],i)=>{
      const day=typeof stamp==='string'?stamp.slice(0,10):'';
      if(stamp===day+' 23:59:59'&&dates.includes(day)){
        if(finals.has(day))throw Error('シート8の日末記録が重複しています。');
        finals.set(day,i+2);
      }
    });
    const pool=createPartnerReportPool({account:required('LOG_ACCOUNT'),password:required('LOG_PASSWORD'),deadline:start.getTime()+250000});
    const days=dates.filter(day=>finals.has(day));
    if(!days.length)throw Error('対象期間にシート8の日末記録がありません。');
    const records=await collectDailyPoints(days,(from,to)=>pool.get(pointReportUrl(BASE,from,to)),
      (html,day)=>[day,parseGrossSales(html,{iso:day})]);
    if(records.length!==days.length)throw Error('対象期間のグロス売上をすべて確認できません。');
    const width=metadata.data.sheets.find(s=>s.properties?.sheetId===1467610996).properties.gridProperties.columnCount;
    await saveGrossSales(sheets,spreadsheetId,width,records.map(([day,sales])=>[finals.get(day),sales]));
    console.log(JSON.stringify({grossSalesBackfill:{days:records.length,from:days[0],to:days.at(-1),last:records.at(-1)}}));
    return;
  }
  if(process.env.POINT_HISTORY_RANGE){
    const dates=pointHistoryDates(process.env.POINT_HISTORY_RANGE,actualTimestamp.slice(0,10));
    const pool=createPartnerReportPool({account:required('LOG_ACCOUNT'),password:required('LOG_PASSWORD'),deadline:start.getTime()+250000});
    const records=await collectDailyPoints(dates,(from,to)=>pool.get(pointReportUrl(BASE,from,to)),dailyPointReport);
    const savedDays=new Set(records.map(row=>row[0]));
    await saveDailyPoints(sheets,spreadsheetId,metadata.data.sheets,records);
    console.log(JSON.stringify({dailyPointsSaved:records.length,allUsageSaved:records.filter(row=>row[3]!==null).length,from:dates[0],to:dates.at(-1),missing:dates.filter(day=>!savedDays.has(day))}));
    if(!records.length)throw Error('指定期間の日別消費Ptを取得できませんでした。');
    return;
  }
  const mailUrl = new URL('mailnum_uf', BASE);
  mailUrl.search = new URLSearchParams({sex:'1',sort:'times',mail_start:date,mail_end:date,created_at_start:date,created_at_end:date,folder_rcv_source:'point',account_scope:'all',sum:'集計'});
  const retryReceive=operation=>withReceiveQuotaRetry(operation,{deadline:start.getTime()+285000,label:'時間帯別受信'});
  const recoverReceive=async()=>{
    let pool;
    const result=await repairReceiveHours({
      sheets,spreadsheetId,metadata:metadata.data.sheets,timestamp:actualTimestamp,retry:retryReceive,
      fetchReport:day=>{
        pool??=createPartnerReportPool({account:required('LOG_ACCOUNT'),password:required('LOG_PASSWORD'),deadline:start.getTime()+210000});
        return pool.get(receiveReportUrl(mailUrl,day));
      },
    });
    console.log(JSON.stringify({receiveHoursRecovery:result}));
  };
  if(process.env.RECEIVE_HISTORY_DAYS==='missing'){await recoverReceive();return;}
  if(process.env.RECEIVE_HISTORY_DAYS){
    const input=process.env.RECEIVE_HISTORY_DAYS;
    const pool=createPartnerReportPool({account:required('LOG_ACCOUNT'),password:required('LOG_PASSWORD'),deadline:start.getTime()+255000});
    const destination=await retryReceive(()=>prepareReceiveHours(sheets,spreadsheetId,metadata.data.sheets));
    const today=actualTimestamp.slice(0,10);
    const dateRange=input.match(/^(\d{4}-\d\d-\d\d):(\d{4}-\d\d-\d\d)$/);
    const days=Number(input);
    const dayAt=offset=>new Date(Date.parse(today+'T00:00:00Z')-offset*86400000).toISOString().slice(0,10);
    let dates;
    if(dateRange){
      const [from,to]=dateRange.slice(1);
      const startDate=Date.parse(from+'T00:00:00Z');
      const endDate=Date.parse(to+'T00:00:00Z');
      const length=(endDate-startDate)/86400000+1;
      if(!Number.isInteger(length)||length<1||length>14||to>=today||[from,to].some(value=>new Date(value+'T00:00:00Z').toISOString().slice(0,10)!==value))
        throw Error('受信の再集計は、前日までの1〜14日を指定してください。');
      dates=Array.from({length},(_,i)=>new Date(startDate+i*86400000).toISOString().slice(0,10));
    }else{
      if(!Number.isInteger(days)||days<1||days>14)throw Error('受信の再集計日数は1〜14日です。');
      dates=Array.from({length:days+1},(_,i)=>dayAt(days-i));
    }
    const tasks=dates.map(day=>({day,throughHour:day===today?Number(actualTimestamp.slice(11,13)):24})).filter(x=>x.throughHour>0);
    const fetched=await Promise.allSettled(tasks.map(async ({day,throughHour})=>{
      const html=await pool.get(receiveReportUrl(mailUrl,day));
      const hours=parseReceiveHours(html,day,throughHour);
      const replies=parseReplyHours(html,throughHour);
      if(dateRange&&[hours,replies].some(series=>series.some(row=>!row||row.includes(null))))
        throw Error('全体とA/B/C/Eの受信・返信24時間分がそろっていません。');
      return {hours,replies};
    }));
    let saved=0;
    for(const [i,{day}] of tasks.entries()){
      try{
        const result=fetched[i];
        if(result.status==='rejected')throw result.reason;
        await retryReceive(()=>recordReceiveHours(sheets,spreadsheetId,destination,day,day===today?actualTimestamp:day+' 23:59:59',result.value.hours,result.value.replies));
        saved++;
      }catch(error){console.warn(`WARNING: ${day}の受信集計を記録できませんでした。${error.message}`);}
    }
    console.log(JSON.stringify({receiveHoursSaved:saved}));
    if(saved!==tasks.length)throw Error('時間帯別受信に未取得日があります。');
    return;
  }
  if(process.env.ACCOUNT_ACTIVITY_ONLY==='true'){
    const pool=createPartnerReportPool({account:required('LOG_ACCOUNT'),password:required('LOG_PASSWORD'),deadline:start.getTime()+120000});
    const accounts=parseAccountHourlySends(await pool.get(mailUrl.href),Number(timestamp.slice(11,13)));
    await recordAccountHourlySends(sheets,spreadsheetId,timestamp,accounts);
    console.log(JSON.stringify({accountHourlySaved:{date,accountCount:accounts.length,throughHour:Number(timestamp.slice(11,13))}}));
    return;
  }
  if(process.env.FORECAST_SETUP_ONLY==='true'){
    await refreshHistoricalForecast(sheets,spreadsheetId,{force:true,backupPath:'forecast-formula-backup.json'});
    console.log('Historical forecast setup complete; no source data was changed.');return;
  }
  if(process.env.BOX_ACTIVITY_CHARTS_ONLY==='true'){await refreshBoxActivityCharts(sheets,spreadsheetId);console.log('BOX activity charts refreshed: no snapshot appended.');return;}
  if(process.env.COHORT_GRAPH_SETUP_ONLY==='true'){await refreshCohortLoginCharts(sheets,spreadsheetId);console.log('Graph setup only: no snapshot was appended.');return;}
  const ga4AtClose=finalSnapshot?ga4OrBlank():null;
  async function saveGa4AtClose(){
    const count=await ga4AtClose;
    if(!Number.isSafeInteger(count))return;
    try{await recordGa4Snapshot(sheets,spreadsheetId,actualTimestamp,count);}
    catch{console.warn('WARNING: 締め処理中のGA4を保存できませんでした。');}
  }
  const gridWidth=metadata.data.sheets.find(s=>s.properties?.sheetId===1467610996).properties.gridProperties.columnCount;
  const headerEnd=gridWidth>=112?recentUnreadEndColumn:gridWidth>=103?'CY':gridWidth>=82?'CD':'CB';
  const headerRange=gridWidth>=80?`${SHEET}!CA1:${headerEnd}1`:null;
  const force=process.env.FORCE_FULL_COLLECTION==='true';
  const preloadHeaders=finalSnapshot||force||fullCollectionDue(timestamp);
  const {timestamps,headers}=await retryRead(()=>readSnapshotIndex(sheets.spreadsheets.values,spreadsheetId,preloadHeaders?headerRange:null));
  if (finalSnapshot && timestamps.some(([stamp]) => stamp === timestamp)) {
    if (protectedClose && !protectedClose.applied) {
      queueProtectedClose(date,protectedClose);
      await retryRead(()=>replayCloseMetrics(sheets.spreadsheets.values,spreadsheetId,timestamps,closeDirectory,protectedClose));
      console.log(JSON.stringify({closeMetricsApplied:{date,metrics:protectedClose.metrics,mode:'replay'}}));
    }
    console.log('前日の締め記録は取得済みです。');
    await saveGa4AtClose();
    return;
  }
  const plan=collectionPlan(timestamp,timestamps,{finalSnapshot,force});
  if(plan.recovery) console.log(`::warning::Snapshot recovery: last saved ${plan.previous??'none'}; saving actual current time ${timestamp}.`);
  if (!plan.full) {
    try{
      await recordGa4Snapshot(sheets,spreadsheetId,timestamp,await fetchGa4Realtime());
      await refreshGa4Chart(sheets,spreadsheetId);
      console.log('GA4-only collection complete; normal metrics run every 30 minutes.');
    }finally{
      if(isReceiveRecoveryTime(actualTimestamp)){
        try{await recoverReceive();}
        catch(error){console.warn('WARNING: 時間帯別受信の補完は次の実行で再試行します。 '+safeFetchFailure(error));}
      }
    }
    return;
  }
  const billingHeaders=headers??(headerRange?(await retryRead(()=>sheets.spreadsheets.values.get({
    spreadsheetId,range:headerRange,valueRenderOption:'UNFORMATTED_VALUE',
  }))).data.values?.[0]??[]:[]);
  const lastLoadedColumn=gridWidth>=112?112:gridWidth>=103?103:0;
  const loadedHeaders=(start,end)=>end<=lastLoadedColumn?billingHeaders.slice(start-78,end-78):undefined;
  const todayBillingEnabled=TODAY_BILLING_HEADERS.every((label,i)=>billingHeaders[i]===label);
  const monthBillingEnabled=todayBillingEnabled&&MONTH_BILLING_HEADERS.every((label,i)=>billingHeaders[i+2]===label);
  if (!finalSnapshot && timestamps.slice(-100).some(r => slot(String(r[0])) === slot(timestamp))) { await refreshCohortLoginCharts(sheets,spreadsheetId); await refreshGa4Chart(sheets,spreadsheetId); console.log('SKIPPED: snapshot for this 5-minute slot exists; charts refreshed'); return; }
  const codeSnapshotEnabled=monthBillingEnabled&&await enableAcquisitionCodeColumn(sheets,spreadsheetId,gridWidth,loadedHeaders(82,83)).catch(()=>{
    console.warn('WARNING: 集客コード別30分実績の列を確認できません。');return false;
  });
  const monthAgeEnabled=codeSnapshotEnabled&&await enableMonthAgeColumns(sheets,spreadsheetId,Math.max(83,gridWidth),loadedHeaders(83,85)).catch(()=>{
    console.warn('WARNING: 当月登録者の年確列を確認できません。');return false;
  });
  let previous;
  for (let i=lateFinal?-1:timestamps.length-1;i>=0;i--) {
    const candidate = String(timestamps[i][0]);
    if (!slot(candidate) || candidate >= timestamp) continue;
    if (candidate.slice(0,10) === date) {
      previous = (await retryRead(()=>sheets.spreadsheets.values.get({spreadsheetId,range:`${SHEET}!A${i+2}:AS${i+2}`,valueRenderOption:'UNFORMATTED_VALUE'}))).data.values?.[0];
    }
    break;
  }
  const ga4Promise = finalSnapshot ? Promise.resolve('') : ga4OrBlank();
  const paymentPromise = process.env.PAYMENT_POINTS_EXTERNAL === 'true' ? Promise.resolve([0]) : metricOrZero('W 入金ポイント',1,async()=>[await fetchPaymentPoints(timestamp,process.env.ADMIN_DIGICAFE_USERNAME,process.env.ADMIN_DIGICAFE_PASSWORD)]);
  const leavePromise = lateFinal?fetchVoluntaryLeaves(timestamp).then(value=>[value]).catch(()=>['']):
    metricOrZero('X 男性自主退会数（毎時）',1,async()=>[await (finalSnapshot ? fetchVoluntaryLeaves(timestamp) : hourlyVoluntaryLeaves(sheets,spreadsheetId,timestamp))]);
  const acquisition=[];
  const readMetric=async(label,width,collect)=>{
    try{
      const values=await collect();
      if(!Array.isArray(values)||values.length!==width||values.some(v=>!Number.isSafeInteger(v)||v<0))throw Error();
      acquisition.push({metric:label,status:'fresh',values});return values;
    }catch(error){acquisition.push({metric:label,status:'failed',reason:safeFetchFailure(error)});throw error;}
  };
  const collectMetric=(label,width,collect)=>lateFinal?
    readMetric(label,width,collect).catch(()=>Array(width).fill('')):
    metricOrZero(label,width,()=>readMetric(label,width,collect));
  const pool=createPartnerReportPool({account:required('LOG_ACCOUNT'),password:required('LOG_PASSWORD'),deadline:start.getTime()+225000});
  const partnerGet=url=>pool.get(url);
  const pointBalancePromise=finalSnapshot?Promise.resolve(['','']):partnerGet(new URL('list',BASE).href).then(async form=>{
    const query=memberQuery(form,date,'login');
    query.set('is_paying','0');
    query.set('pt_start','1');
    const url=new URL('list',BASE);
    url.search=query;
    return parseMalePointBalance(await partnerGet(url.href),date);
  }).catch(()=>{
    console.warn('WARNING: 当日ログイン男性の保有Ptは未取得です。');
    return ['',''];
  });
  // The finalized previous-day run executes after midnight. Keep age totals
  // for the actual observation date rather than attaching newer cohort status to it.
  const monthAgePromise=monthAgeEnabled&&!finalSnapshot?partnerGet(registrationUrl(date,date.slice(0,7)+'-01'))
    .then(html=>{
      const value=parseKaidanMonth(html,date);
      console.log(JSON.stringify({monthlyAgeVerification:{date,...value}}));
      return [value.registrations,value.ageVerifications];
    }).catch(error=>{
      console.warn('WARNING: 当月登録者の年確実績は空欄です。 '+safeFetchFailure(error));return ['',''];
    }):Promise.resolve(['','']);
  // Unread is an instantaneous stock: retain real zero, leave failures blank,
  // and never write next-day current values into a historical final snapshot.
  const unreadPromise=finalSnapshot?Promise.resolve(Array(36).fill('')):partnerGet(BOX_UNREAD_URL).then(html=>{
    const values=boxSnapshotValues(html);
    console.log(JSON.stringify({boxAcquisition:{boxes:['A','B','C','E','H','I','J','M','Q'],availableFields:values.map(v=>v!==''),source:BOX_UNREAD_URL}}));
    return values;
  }).catch(()=>{console.warn('WARNING: BOX取得に失敗。AH:BQは空欄で記録します。');return Array(36).fill('');});
  const blankUnread={aged:Array(9).fill(''),recent:Array(9).fill('')};
  const unreadWindowsPromise=finalSnapshot?Promise.resolve(blankUnread):pool.getUnreadWindows().catch(error=>{
    console.warn('WARNING: BOX未読の経過時間別件数を取得できません。 '+safeFetchFailure(error));
    return blankUnread;
  });
  // Independent metric groups run concurrently. One missing table, failed
  // request, or authentication failure cannot abort the remaining metrics.
  // Share the existing female report request; no additional heavy aggregation.
  const mailHtml = partnerGet(mailUrl.href);
  mailHtml.catch(() => {});
  const formHtml = lateFinal?Promise.resolve(null):partnerGet(new URL('list', BASE).href).catch(()=>null);
  // A later member search only reflects the latest login and send dates.
  const cohortLoginPromise = lateFinal?Promise.resolve(['','','','']):Promise.all([false,true,'existing','existingPaid'].map((prior,i) => cohortLoginOrBlank(async()=>{
    const html = await formHtml;
    if (!html) throw new Error();
    const url = new URL('list',BASE);
    url.search = typeof prior==='string' ? existingCohortLoginQuery(html,date,prior==='existingPaid') : cohortLoginQuery(html,date,prior);
    return parseMembers(await partnerGet(url.href));
  },message=>console.warn(message),result=>acquisition.push({metric:['AB 当月登録ログイン','AC 2ヶ月目登録ログイン','AD 既存登録ログイン','AE 入金済既存ログイン'][i],...result}))));
  const paidCohortLoginPromise=!lateFinal&&gridWidth>=96?Promise.all([false,true].map((previousMonth,i)=>cohortLoginOrBlank(async()=>{
    const html=await formHtml;
    if(!html)throw Error('会員検索フォームがありません。');
    const url=new URL('list',BASE);
    url.search=cohortLoginQuery(html,date,previousMonth,true);
    return parseMembers(await partnerGet(url.href));
  },message=>console.warn(message),result=>acquisition.push({metric:['CS 入金履歴あり当月登録ログイン','CT 入金履歴あり前月登録ログイン'][i],...result})))):Promise.resolve(['','']);
  let paidSenderCohorts=finalSnapshot?protectedClose?.metrics.senders?.cohorts??null:null;
  async function memberCount(type) {
    const html = await formHtml;
    if (!html) throw new Error('会員検索フォームがありません。');
    const url = new URL('list',BASE);
    url.search = memberQuery(html,date,type);
    const report=await partnerGet(url.href);
    const total=parseMembers(report);
    if(type==='message_sent'){
      try{paidSenderCohorts=parsePaidSenderCohorts(report,date,total,finalSnapshot?actualTimestamp.slice(0,10):date);}
      catch(error){console.warn('WARNING: 登録時期別の送信人数を集計できません。 '+safeFetchFailure(error));}
    }
    return [total];
  }
  const ptHtml = partnerGet(pointReportUrl(BASE,date)).catch(()=>null);
  const publicGet=(url,label,timeout=90000)=>networkRetry(label,async()=>{const remaining=start.getTime()+225000-Date.now();if(remaining<=0)throw new Error('Collection deadline');return axios.get(url,{timeout:Math.min(timeout,remaining),maxRedirects:0,headers:{'User-Agent':'Mozilla/5.0'}});},{attempts:2});
  const billingOrBlank=(enabled,scope,range)=>enabled?publicGet(cohortSalesUrl(date,scope),'registration cohort billing',12_000)
    .then(response=>parseCohortSales(response.data,date,scope)).catch(error=>{
      console.warn(`WARNING: 登録日別課金を取得できません。${range}を空欄で記録します。 `+safeFetchFailure(error));
      return ['',''];
    }):Promise.resolve([]);
  const todayBillingPromise=billingOrBlank(todayBillingEnabled,'today','CA:CB');
  const monthBillingPromise=billingOrBlank(monthBillingEnabled,'monthToDate','CC:CD');
  const codeBillingPromise=codeSnapshotEnabled?collectCodeBilling(async(code,timeout)=>{
    const response=await axios.get(cohortSalesUrl(date,'today',code),{timeout,maxRedirects:0,headers:{'User-Agent':'Mozilla/5.0'}});
    return parseCohortSales(response.data,date,'today',code);
  },{deadline:start.getTime()+105_000}):Promise.resolve({});
  let clicksByCode=null;
  const [allUsagePt] = await collectMetric('V 有料男性全利用Pt',1,async()=>[parsePaidMaleAllUsagePt(await ptHtml,{iso:date})]);
  const paidActivity=finalSnapshot||process.env.DC_SHEET8_DIRECT!=='true'?null:
    recordPaidActivity(partnerGet,formHtml,date,timestamp);
  // This endpoint has no partner navigation/logout link; validate its actual
  // form conditions and summary table instead. Never send credentials to it.
  const [[sent,received,broadcastSent,broadcastReceived],[senders],[logins],[payers,amount],[maleReceived,maleReceivers],[clicks],[registrations,ageVerifications],[currentDau,currentReceived],[priorDau,priorReceived],[currentCohortPayers,currentCohortAmount],[priorCohortPayers,priorCohortAmount],[todayDau,todayReceived]] = await Promise.all([
    collectMetric('B/C/H/I 送受信・同報',4,async()=>parseInteractions(await mailHtml)),
    finalSnapshot?['']:collectMetric('D 送信ユーザー数',1,()=>memberCount('message_sent')),
    finalSnapshot?['']:collectMetric('E ログイン数',1,()=>memberCount('login')),
    collectMetric('F/G 入金者数・入金額',2,async()=>parsePayers(await ptHtml,date)),
    collectMetric('J/K 男性メール受信数・人数',2,async()=>{
      const response = await publicGet(maleReceiveUrl(date),'male received report');
      return parseMaleReceive(response.data,date);
    }),
    collectMetric('L 広告クリック数',1,async()=>{
      const summary=await fetchClickSummary(timestamp,process.env.CATS_API_TOKEN);
      clicksByCode=summary.byCode;
      return [summary.clicks];
    }),
    collectMetric(finalSnapshot?'M 新規登録数':'M 新規登録数 / Y 年確数',finalSnapshot?1:2,async()=>{
      const metrics = parseRegistrationMetrics(await partnerGet(registrationUrl(date)),date);
      return finalSnapshot?[metrics.registrations]:[metrics.registrations,metrics.ageVerifications];
    }),
    collectMetric('N/O 当月DAU・受信数',2,async()=>parseCohortMail(await partnerGet(cohortMailUrl(date)))),
    collectMetric('R/S 2ヶ月目DAU・受信数',2,async()=>parseCohortMail(await partnerGet(cohortMailUrl(date,true)))),
    ...[false,true].map(prior => collectMetric(prior?'T/U 2ヶ月目課金者・課金額':'P/Q 当月課金者・課金額',2,async()=>{
      // Anonymous HTTP endpoint: no partner cookies or credentials are sent.
      const response = await publicGet(cohortSalesUrl(date,prior),'cohort sales report');
      return parseCohortSales(response.data,date,prior);
    })),
    collectMetric('AF/AG 当日登録者DAU・受信数',2,async()=>parseCohortMail(await partnerGet(todayRegistrationMailUrl(date))))
  ]);
  const [allReceived] = await collectMetric('AA 全体受信数',1,async()=>[parseAllReceived(await mailHtml)]);
  const [paymentPoints] = await paymentPromise;
  const [voluntaryLeaves] = await leavePromise;
  const ga4ActiveUsers = await ga4Promise;
  let cohortLogins = await cohortLoginPromise;
  // Keep the fresh existing-payer count before the legacy cohort row can carry it forward.
  const paidCohortLogins=[...await paidCohortLoginPromise,cohortLogins[3]];
  if(!lateFinal&&cohortLogins.some(v=>!Number.isSafeInteger(v)||v<0)) {
    let history=previous?[[previous[0],previous[27],previous[28],previous[29],previous[30]]]:[];
    const eligible=timestamps.map((r,i)=>({stamp:String(r[0]),i})).filter(r=>slot(r.stamp)&&r.stamp.slice(0,10)===date&&r.stamp<timestamp);
    if(eligible.length)try{
      const first=Math.min(...eligible.map(r=>r.i)),last=Math.max(...eligible.map(r=>r.i));
      const counts=(await sheets.spreadsheets.values.get({spreadsheetId,range:`${SHEET}!AB${first+2}:AE${last+2}`,valueRenderOption:'UNFORMATTED_VALUE'})).data.values??[];
      history=eligible.map(r=>[r.stamp,counts[r.i-first]?.[0],counts[r.i-first]?.[1],counts[r.i-first]?.[2],counts[r.i-first]?.[3]]);
    }catch{console.warn('WARNING: 登録月別ログイン数の過去値読込に失敗。確認済みの直前行のみ使用します。');}
    cohortLogins=carryForwardCohortLogins(cohortLogins,history,timestamp);
  }
  const codeRegistrationsPromise=codeSnapshotEnabled&&!lateFinal?partnerGet(acquisitionRegistrationUrl(date))
    .then(html=>parseAcquisitionRegistrations(html,date)).catch(error=>{
      console.warn('WARNING: 集客コード別の登録数・年確数を取得できません。 '+safeFetchFailure(error));
      return {};
    }):Promise.resolve({});
  const [boxUnread,unreadWindows,todayBilling,monthBilling,codeBilling,monthAge,codeRegistrations,pointBalance] = await Promise.all([
    unreadPromise,unreadWindowsPromise,todayBillingPromise,monthBillingPromise,codeBillingPromise,monthAgePromise,codeRegistrationsPromise,pointBalancePromise,
  ]);
  await paidActivity;
  if (!collectionWindowValid(start,new Date())) throw new Error('取得が4分以上経過、または日付が変わりました。追記しません。');
  const snapshot = buildSnapshotRow({timestamp,sent,received,senders,logins,payers,amount,broadcastSent,broadcastReceived,maleReceived,maleReceivers,clicks,registrations,currentDau,currentReceived,currentCohortPayers,currentCohortAmount,priorDau,priorReceived,priorCohortPayers,priorCohortAmount,allUsagePt,paymentPoints,voluntaryLeaves,ageVerifications});
  const row = lateFinal?snapshot:carryForwardZeros(snapshot,previous);
  if(lateFinal){
    if(process.env.PAYMENT_POINTS_EXTERNAL==='true')row[22]='';
  }
  if(finalSnapshot){
    // 直前の累計や翌日取得値で、保存した締め実績（0を含む）を上書きしない。
    row[3]=protectedClose?.metrics.senders?.values[0]??'';
    row[4]=protectedClose?.metrics.logins?.values[0]??'';
    row[24]=protectedClose?.metrics.verified?.values[0]??'';
    const missing=closeMetricKeys.filter(key=>!protectedClose?.metrics[key]);
    if(missing.length)console.warn('::warning title=日次締め実績の未取得::'+timestamp+' '+missing.join(', '));
  }
  // Realtime is not cumulative: preserve genuine zero and never copy stale values.
  row.push(ga4ActiveUsers);
  // Apply the existing same-day zero fallback only to AA, never to realtime GA4.
  row.push(lateFinal?allReceived:carryForwardZeros([...row.slice(0,25),0,allReceived],previous)[26]);
  // AB:AD use all males; AE uses the paid-male scope of E. Keep real zero in all four.
  row.push(...cohortLogins);
  // Same-day cumulative fallback matches the existing N/O cohort metrics.
  row.push(todayDau,todayReceived);
  if(!lateFinal){
    const todayPair = carryForwardZeros([timestamp,...Array(30).fill(''),todayDau,todayReceived],previous);
    row[31]=todayPair[31]; row[32]=todayPair[32];
  }
  row.push(...boxUnread,...unreadWindows.aged,...todayBilling,...monthBilling);
  if(codeSnapshotEnabled){
    row.push(codeSnapshotCell(clicksByCode,codeBilling,codeRegistrations));
    const available=code=>({registration:codeRegistrations[code]?.map(Number.isSafeInteger)??[],billing:codeBilling[code]?.map(Number.isSafeInteger)??[]});
    console.log(JSON.stringify({acquisitionCodeSnapshot:{timestamp,clickCodes:Object.keys(clicksByCode??{}).length,
      billingCodes:Object.keys(codeBilling).length,registrationCodes:Object.keys(codeRegistrations).length,
      none:available('none'),yahoo:available('yahoo')}}));
  }
  if(monthAgeEnabled)row.push(...monthAge);
  const pointActivityEnabled=monthAgeEnabled&&await enablePointActivityColumns(sheets,spreadsheetId,Math.max(85,gridWidth),loadedHeaders(85,87)).catch(()=>{
    console.warn('WARNING: ポイント分析の書き込み列を確認できません。');
    return false;
  });
  if(pointActivityEnabled){
    try { row.push(...parseMalePointActivity(await ptHtml,date)); }
    catch { console.warn('WARNING: 男性ログイン付与Ptと消費Ptは未取得です。'); row.push('',''); }
  }
  // Balance is a current stock. The next-day final run cannot restore the previous 23:59 balance.
  const pointBalanceEnabled=pointActivityEnabled&&(!finalSnapshot||!!protectedClose?.metrics.balance)&&await enablePointBalanceColumns(sheets,spreadsheetId,Math.max(87,gridWidth),loadedHeaders(87,89)).catch(()=>{
    console.warn('WARNING: 男性保有Ptの書き込み列を確認できません。');
    return false;
  });
  if(pointBalanceEnabled)row.push(...(finalSnapshot?protectedClose.metrics.balance.values:pointBalance));
  let gross;
  try{gross=parseGrossSales(await ptHtml,{iso:date});}
  catch(error){console.warn('WARNING: グロス売上は未取得です。 '+safeFetchFailure(error));}
  if(lateFinal&&gross===undefined)throw Error('グロス売上を確認できないため、締めの補完を見送ります。');
  const appendGross=gross!==undefined&&billingHeaders[24]===grossSalesHeader;
  // Null cells are skipped by Sheets updates, preserving separately collected metrics.
  let values=appendGross?[...row,...Array(102-row.length).fill(null),gross]:row;
  let endColumn=appendGross?'CY':pointBalanceEnabled?'CK':pointActivityEnabled?'CI':monthAgeEnabled?'CG':codeSnapshotEnabled?'CE':monthBillingEnabled?'CD':todayBillingEnabled?'CB':'BZ';
  let appendRecentUnread=false;
  if(!finalSnapshot&&unreadWindows.recent.some(Number.isSafeInteger)){
    try{
      await ensureRecentUnreadColumns(sheets,spreadsheetId,gridWidth,loadedHeaders(103,112));
      values=[...values,...Array(recentUnreadStart-values.length).fill(null),...unreadWindows.recent];
      endColumn=recentUnreadEndColumn;
      appendRecentUnread=true;
    }catch(error){console.warn('WARNING: 6時間以内のBOX未読数の記録列を確認できません。 '+safeFetchFailure(error));}
  }else if(!finalSnapshot){
    console.warn('WARNING: 6時間以内のBOX未読数が応答にありません。');
  }
  const verifiedSenderCohorts=paidSenderCohorts?.reduce((sum,count)=>sum+count,0)===row[3]?paidSenderCohorts:null;
  let paidSpending=null;
  if(gridWidth>=95){
    try{paidSpending=parsePaidMalePointSpending(await ptHtml,date);}
    catch(error){console.warn('WARNING: 有料男性の利用項目別Ptを取得できませんでした。 '+error.message);}
  }
  const directCells=values.flatMap((value,column)=>column===0||value==null?[]:[[column,value]]);
  if(gross!==undefined&&!appendGross)directCells.push([102,gross]);
  if(paidSpending)directCells.push(...paidSpending.map((value,index)=>[90+index,value]));
  if(gridWidth>=99&&paidCohortLogins.some(Number.isSafeInteger))directCells.push(...paidCohortLogins.flatMap((value,index)=>value==null?[]:[[96+index,value]]));
  if(gridWidth>=102&&verifiedSenderCohorts)directCells.push(...verifiedSenderCohorts.map((value,index)=>[99+index,value]));
  queueCollectedSheet8('snapshot',timestamp,directCells);

  const result = finalSnapshot ? await saveFinalSnapshot(sheets,spreadsheetId,timestamps,values) :
    await sheets.spreadsheets.values.append({
      spreadsheetId,range:`${SHEET}!A:${endColumn}`,valueInputOption:'RAW',insertDataOption:'INSERT_ROWS',
      includeValuesInResponse:true,responseValueRenderOption:'UNFORMATTED_VALUE',requestBody:{values:[values]},
    });
  const range = result.data.updates?.updatedRange;
  if (!range) throw new Error('追記結果の範囲がありません。');
  const read = result.data.updates.updatedData?.values??
    (await sheets.spreadsheets.values.get({spreadsheetId,range,valueRenderOption:'UNFORMATTED_VALUE'})).data.values;
  const verified = read?.[0]?.slice(0,row.length)??[];
  while (verified.length < row.length && row.slice(verified.length).every(v => v === '')) verified.push('');
  if (JSON.stringify(verified) !== JSON.stringify(row)) throw new Error('追記後の照合に失敗しました。');
  if(appendRecentUnread){
    if(unreadWindows.recent.some((count,i)=>count!==(read?.[0]?.[recentUnreadStart+i]??'')))throw Error('6時間以内のBOX未読数の追記後の照合に失敗しました。');
    console.log(JSON.stringify({recentBoxUnreadSaved:{timestamp,boxesRecorded:unreadWindows.recent.filter(Number.isSafeInteger).length}}));
  }
  console.log(JSON.stringify({range,timestamp:row[0],fieldCount:row.length,boxFieldsAvailable:row.slice(33).map(v=>v!=='')}));
  if(finalSnapshot&&protectedClose&&!protectedClose.applied){
    try{
      markCloseMetricsApplied(closeDirectory,protectedClose,read?.[0]);
      console.log(JSON.stringify({closeMetricsApplied:{date,metrics:protectedClose.metrics,mode:'close'}}));
    }
    catch{console.warn('WARNING: 締め実績の一時保存を保持し、次回の処理で反映を再試行します。');}
  }
  if(gross!==undefined)try{
    if(appendGross){
      if(read?.[0]?.[102]!==gross)throw Error('グロス売上の追記後の照合に失敗しました。');
    }else{
      const rowNumber=Number(range.match(/!A(\d+):/)?.[1]);
      await saveGrossSales(sheets,spreadsheetId,appendRecentUnread?Math.max(gridWidth,recentUnreadStart+unreadWindows.recent.length):gridWidth,[[rowNumber,gross]]);
    }
    console.log(JSON.stringify({grossSalesSaved:{timestamp,amount:gross}}));
  }catch(error){console.warn('WARNING: グロス売上を照合できません。 '+safeFetchFailure(error));}
  try{
    const rowNumber=Number(range.match(/!A(\d+):/)?.[1]);
    if(Number.isSafeInteger(rowNumber)&&rowNumber>=2)await storePaidCohorts(sheets,spreadsheetId,gridWidth,rowNumber,timestamp,paidCohortLogins,verifiedSenderCohorts,loadedHeaders(96,102));
  }catch(error){console.warn('WARNING: 入金履歴ありの登録時期別集計を保存できません。 '+safeFetchFailure(error));}
  if(gridWidth>=90){
    try{
      const rowNumber=Number(range.match(/!A(\d+):/)?.[1]);
      if(!Number.isSafeInteger(rowNumber)||rowNumber<2)throw Error('シート8の記録行を確認できません。');
      const spending=gridWidth>=95?paidSpending:parsePaidMalePointSpending(await ptHtml,date);
      if(spending){
        const savedRange=await storePaidSpending(sheets,spreadsheetId,gridWidth,rowNumber,timestamp,spending,loadedHeaders(90,95));
        console.log(JSON.stringify({paidSpendingSaved:{timestamp,range:savedRange}}));
      }
    }catch(error){console.warn(`WARNING: 有料男性の利用項目別Ptを保存できませんでした。${error.message}`);}
  }
  if(finalSnapshot){
    try{await saveDailyPoints(sheets,spreadsheetId,metadata.data.sheets,[dailyPointReport(await ptHtml,date)]);}
    catch{console.warn('WARNING: 日別消費Ptと入金額を保存できませんでした。');}
  }
  try{
    const throughHour=finalSnapshot?24:Number(timestamp.slice(11,13));
    if(throughHour){
      const html=await mailHtml;
      const hours=parseReceiveHours(html,date,throughHour);
      let replies=null;
      try{replies=parseReplyHours(html,throughHour);}
      catch(error){console.warn(`WARNING: 時間帯別返信を取得できませんでした。${error.message}`);}
      await retryReceive(async()=>{
        const destination=await prepareReceiveHours(sheets,spreadsheetId,metadata.data.sheets);
        await recordReceiveHours(sheets,spreadsheetId,destination,date,timestamp,hours,replies);
      });
    }
  }catch(error){console.warn(`WARNING: 時間帯別受信は未取得です。${error.message}`);}
  try{
    const accounts=parseAccountHourlySends(await mailHtml,Number(timestamp.slice(11,13)));
    await recordAccountHourlySends(sheets,spreadsheetId,timestamp,accounts);
    console.log(JSON.stringify({accountHourlySaved:{date,accountCount:accounts.length,throughHour:Number(timestamp.slice(11,13))}}));
  }catch{console.warn('WARNING: アカウント別の時間帯送信件数を記録できませんでした。');}
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `snapshot_timestamp=${timestamp}\n`);
  console.log(JSON.stringify({snapshotAcquisition:{timestamp,results:acquisition}}));
  const failed=acquisition.filter(r=>r.status==='failed');
  if(failed.length)console.warn(`::warning title=シート8の一部取得失敗::${failed.map(r=>r.metric).join('、')} は新規取得できず、既存の補完ルールを適用しています。`);
  try{
    const rowIndex=Number(range.match(/!A(\d+):/)?.[1])-1;
    const note=acquisitionNote(timestamp,acquisition)+(finalSnapshot&&protectedClose
      ? '\n締め直前の取得時刻: '+Object.entries(protectedClose.metrics).map(([key,value])=>key+' '+value.observedAt.slice(11)).join('、'):'');
    if(Number.isSafeInteger(rowIndex)&&rowIndex>=1)await sheets.spreadsheets.batchUpdate({spreadsheetId,requestBody:{requests:[{updateCells:{start:{sheetId:1467610996,rowIndex,columnIndex:0},rows:[{values:[{note}]}],fields:'note'}}]}});
  }catch{console.warn('WARNING: 取得状況メモの追記に失敗。実行ログを確認してください。記録値は保存済みです。');}
  if (finalSnapshot) await saveGa4AtClose();
  else if (Number.isSafeInteger(ga4ActiveUsers)) await recordGa4Snapshot(sheets,spreadsheetId,timestamp,ga4ActiveUsers);
  if (!finalSnapshot) await refreshGraphSnapshotTime(sheets,spreadsheetId,timestamp);
  try { await refreshCohortLoginCharts(sheets,spreadsheetId); } catch { console.warn('WARNING: 登録月別ログイン数のグラフ設定を次回に持ち越します。記録は完了しています。'); }
  try { await refreshBoxActivityCharts(sheets,spreadsheetId); } catch { console.warn('WARNING: BOX送受信数のグラフ系列確認は次回に持ち越します。'); }
  try { await refreshBoxUnreadCharts(sheets,spreadsheetId); } catch { console.warn('WARNING: BOX未読数のグラフ系列確認は次回に持ち越します。'); }
  try { await refreshTodayRegistrationCharts(sheets,spreadsheetId); } catch { console.warn('WARNING: 当日登録者グラフの系列確認を次回に持ち越します。記録は完了しています。'); }
  try { await refreshGa4Chart(sheets,spreadsheetId); } catch { console.warn('WARNING: GA4 chart refresh deferred; snapshot saved.'); }
  try { await refreshAgeChart(sheets,spreadsheetId); } catch { console.warn('WARNING: 年確数グラフの系列確認を次回に持ち越します。記録は完了しています。'); }
  try { await refreshHistoricalForecast(sheets,spreadsheetId); } catch { console.warn('WARNING: 過去実績予測モデルの更新は次回に持ち越します。取得データは保存済みです。'); }
}
async function run() {
  const now = jstTimestamp();
  const time = now.slice(11);
  if (process.argv[2] === '--close-probe') {
    await captureCloseMetrics(now.slice(0,10), {probe: true, cutoff: Date.now() + 90_000});
    return;
  }
  if(process.argv[2]==='--paid-activity-only'){
    const pool=createPartnerReportPool({account:required('LOG_ACCOUNT'),password:required('LOG_PASSWORD'),size:2});
    const ok=await recordPaidActivity(url=>pool.get(url),pool.get(new URL('list',BASE).href),now.slice(0,10),now);
    if(!ok)process.exitCode=1;
    return;
  }
  if (process.env.DC_CLOSE_ENABLED !== 'true' || time < '23:54:00' || time > '23:59:35') {
    await main();
    return;
  }
  const [usual, closing] = await Promise.allSettled([main(), captureCloseMetrics(now.slice(0,10))]);
  if (closing.status === 'rejected') console.warn('::warning title=締め実績の取得::'+closing.reason.message);
  if (usual.status === 'rejected') throw usual.reason;
  if (closing.status === 'rejected') process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) run().catch(e => { console.error(e.message); process.exitCode = 1; });
