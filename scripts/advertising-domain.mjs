export const MEDIA=[
 {
  "code": "tec766",
  "managementId": "MR_3289_p8352",
  "name": "SEXFRIEND APP",
  "agency": "キャナル"
 },
 {
  "code": "tec744",
  "managementId": "MR_2522_p8352",
  "name": "Matching Queen(SEO)",
  "agency": "キャナル"
 },
 {
  "code": "tec577",
  "managementId": "MR_2821_p7595",
  "name": "マッハラブ",
  "agency": "キャナル"
 },
 {
  "code": "tec553",
  "managementId": "MR_2777_p6816",
  "name": "りゅうのすけX",
  "agency": "キャナル"
 },
 {
  "code": "tec814",
  "managementId": "MR_3356_p8162",
  "name": "MatchingSEO_B",
  "agency": "キャナル"
 },
 {
  "code": "tec813",
  "managementId": "MR_3355_p8162",
  "name": "MatchingSEO_A",
  "agency": "キャナル"
 },
 {
  "code": "tec510",
  "managementId": "MR_2596_p6602",
  "name": "FM出会いSEO",
  "agency": "キャナル"
 },
 {
  "code": "tec949",
  "managementId": "MR_3514_p586",
  "name": "X_コミュニティ枠",
  "agency": "キャナル"
 },
 {
  "code": "tec531",
  "managementId": "MR_2644_p6815",
  "name": "SEOパック",
  "agency": "キャナル"
 },
 {
  "code": "tec958",
  "managementId": "MR_3514_p8836",
  "name": "X_コミュニティ枠",
  "agency": "キャナル"
 },
 {
  "agency": "グローバルネット",
  "code": "tec923",
  "managementId": "MR_3456_p8952",
  "name": "シティヘヴン（AF枠）"
 },
 {
  "agency": "グローバルネット",
  "code": "tec765",
  "managementId": "MR_3288_p586",
  "name": "出会い系サイトランキング_ラブログ_リス"
 },
 {
  "agency": "グローバルネット",
  "code": "tec725",
  "managementId": "MR_3260_p8167",
  "name": "出会いリス_コイラブ"
 },
 {
  "agency": "グローバルネット",
  "code": "tec751",
  "managementId": "MR_3278_p5350",
  "name": "サクラのいない優良サイト_リス"
 },
 {
  "agency": "グローバルネット",
  "code": "tec683",
  "managementId": "MR_3176_p586",
  "name": "TATA-KING(SEO)"
 },
 {
  "agency": "株式会社InternetSocietyPartners",
  "code": "tec786",
  "managementId": "MR_3302_p8937",
  "name": "ISP_リスティング_6"
 },
 {
  "agency": "株式会社InternetSocietyPartners",
  "code": "tecv012",
  "managementId": "MR_3543_p586",
  "name": "MATELINE"
 },
 {
  "agency": "株式会社InternetSocietyPartners",
  "code": "tec942",
  "managementId": "MR_3501_p3752",
  "name": "ADNW_男女両方"
 },
 {
  "agency": "株式会社InternetSocietyPartners",
  "code": "tec941",
  "managementId": "MR_3501_p8360",
  "name": "ADNW_男女両方"
 },
 {
  "agency": "株式会社InternetSocietyPartners",
  "code": "tec816",
  "managementId": "MR_3541_p586",
  "name": "恋とマッチの森"
 },
 {
  "agency": "HT",
  "code": "tec835",
  "managementId": "SE_3403_p8838",
  "name": "HT_Meta運用"
 },
 {
  "agency": "HT",
  "code": "tec132",
  "managementId": "MR_1647_p383",
  "name": "風俗マニアックス"
 },
 {
  "agency": "HT",
  "code": "tec319",
  "managementId": "MR_1984_p586",
  "name": "ミッドナイトエンジェル（SEO媒体共通）"
 },
 {
  "agency": "HT",
  "code": "tec055",
  "managementId": "MR_975_p383",
  "name": "PAPALIFE"
 },
 {
  "agency": "HT",
  "code": "tec054",
  "managementId": "MR_974_p383",
  "name": "bump"
 },
 {
  "agency": "HT",
  "code": "tec559",
  "managementId": "MR_2535_p586",
  "name": "fam_X_wk枠"
 },
 {
  "agency": "HT",
  "code": "tecpwa_and",
  "managementId": "SE_2191_p5062",
  "name": "FBADS運用"
 }
,{"agency":"HT","code":"tec834","managementId":"SE_3404_p586","name":"HT_動画広告運用"}].map(m=>{const [,kind,siteId,contentId]=m.managementId.match(/^(MR|SE)_(\d+)_p(\d+)$/);return {...m,siteId,contentId,costAvailable:kind==='MR',contractPrice:({"tec949":3000,"tec958":3000,"tec923":3000,"tec765":3000,"tec751":2500,"tec786":3000,"tecv012":3000,"tec942":3000,"tec941":3000,"tec816":3000,"tec319":2500,"tec559":3200})[m.code]??null};});
export const DC_FIELDS={revenue:'男性課金額',maleRegistrations:'男性登録数',maleVerified:'男性年認完了数',femaleRegistrations:'女性登録数',femaleVerified:'女性年認完了数',payers:'男性課金者数'};
export function validDate(s){return typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s;}
export function days(start,end){if(!validDate(start)||!validDate(end)||start>end||Date.parse(end)-Date.parse(start)>366*86400000)throw Error('日付範囲が不正です');const a=[];for(let t=Date.parse(start);t<=Date.parse(end);t+=86400000)a.push(new Date(t).toISOString().slice(0,10));return a;}
export function nonnegative(v){return Number.isSafeInteger(v)&&v>=0;}
export function normalizeProbe(p){
 if(p.errors?.length||!p.cats||!p.dc||p.dc.registrationStart!==p.start||p.dc.registrationEnd!==p.end)throw Error('取得未完了のデータは保存できません');
 const dates=days(p.start,p.end);if(dates.length>31||p.start.slice(0,7)!==p.end.slice(0,7))throw Error('月別に保存してください');
 const records=[];
 for(const date of dates)for(const media of MEDIA){
  const groups=p.cats.groups.filter(g=>g.date===date&&g.siteId===media.siteId&&g.contentId===media.contentId&&(media.agency!=='キャナル'||g.partnerId==='42'));
  if(groups.some(g=>!nonnegative(g.cv)||!nonnegative(g.clientActionCost)))throw Error('成果データが不正です');
  const matches=p.dc.rows.filter(d=>d.date===date&&d.code===media.code);if(matches.length>1)throw Error('DC日別データが重複しています');
  const cv=groups.reduce((s,g)=>s+g.cv,0),apiCost=groups.reduce((s,g)=>s+g.clientActionCost,0);
  const record={date,code:media.code,cv,apiCost};for(const [field,label]of Object.entries(DC_FIELDS)){const v=matches[0]?.metrics[label]??null;if(v!==null&&!nonnegative(v))throw Error('DC指標が不正です');record[field]=v;}
  records.push(record);
 }
 return {start:p.start,end:p.end,fetchedAt:p.fetchedAt,records};
}
export function validateImport(p){
 const expected=days(p.start,p.end);if(expected.length>31||p.start.slice(0,7)!==p.end.slice(0,7)||!Number.isFinite(Date.parse(p.fetchedAt)))throw Error('保存対象が不正です');
 if(!Array.isArray(p.records)||p.records.length!==expected.length*MEDIA.length)throw Error('日別・媒体別データが不足しています');
 const seen=new Set();for(const r of p.records){const m=MEDIA.find(m=>m.code===r.code),key=r.date+'|'+r.code;if(!m||!expected.includes(r.date)||seen.has(key)||!nonnegative(r.cv)||!nonnegative(r.apiCost))throw Error('日付・媒体・件数が不正です');seen.add(key);for(const k of Object.keys(DC_FIELDS))if(r[k]!==null&&!nonnegative(r[k]))throw Error('DC指標が不正です');}
 return p.records.map(r=>{const m=MEDIA.find(m=>m.code===r.code);return {...r,cost:!m.costAvailable?0:m.contractPrice===null?r.apiCost:r.cv*m.contractPrice,costBasis:!m.costAvailable?'unavailable':m.contractPrice===null?'api':'contract',fetchedAt:p.fetchedAt};});
}
export function ratio(a,b){return a===null||b===null||!b?null:a/b;}
/** @returns {Record<string, number|null>} */
export function aggregate(rows){const keys=['cv','cost','apiCost',...Object.keys(DC_FIELDS)];const a={};for(const k of keys){const vs=rows.map(r=>r[k]).filter(v=>v!==null&&v!==undefined);a[k]=vs.length?vs.reduce((s,v)=>s+v,0):null;}if(rows.some(r=>r.cost===null))a.cost=null;return {...a,recovery:ratio(a.revenue,a.cost),cpa:ratio(a.cost,a.cv),payerRate:ratio(a.payers,a.maleRegistrations),femaleVerificationRate:ratio(a.femaleVerified,a.femaleRegistrations),maleVerificationRate:ratio(a.maleVerified,a.maleRegistrations),dcMissing:rows.filter(r=>r.revenue===null).length};}
