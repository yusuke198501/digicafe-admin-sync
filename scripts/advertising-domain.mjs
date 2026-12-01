export const MEDIA=[
 ['tec766','MR_3289_p8352','SEXFRIEND APP'],['tec744','MR_2522_p8352','Matching Queen(SEO)'],
 ['tec577','MR_2821_p7595','マッハラブ'],['tec553','MR_2777_p6816','りゅうのすけX'],
 ['tec814','MR_3356_p8162','MatchingSEO_B'],['tec813','MR_3355_p8162','MatchingSEO_A'],
 ['tec510','MR_2596_p6602','FM出会いSEO'],['tec949','MR_3514_p586','X_コミュニティ枠'],
 ['tec531','MR_2644_p6815','SEOパック'],['tec958','MR_3514_p8836','X_コミュニティ枠'],
].map(([code,managementId,name])=>{const [,siteId,contentId]=managementId.match(/^MR_(\d+)_p(\d+)$/);return {code,managementId,name,siteId,contentId,contractPrice:['tec949','tec958'].includes(code)?3000:null};});
export const DC_FIELDS={revenue:'男性課金額',maleRegistrations:'男性登録数',maleVerified:'男性年認完了数',femaleRegistrations:'女性登録数',femaleVerified:'女性年認完了数',payers:'男性課金者数'};
export function validDate(s){return typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s;}
export function days(start,end){if(!validDate(start)||!validDate(end)||start>end||Date.parse(end)-Date.parse(start)>366*86400000)throw Error('日付範囲が不正です');const a=[];for(let t=Date.parse(start);t<=Date.parse(end);t+=86400000)a.push(new Date(t).toISOString().slice(0,10));return a;}
export function nonnegative(v){return Number.isSafeInteger(v)&&v>=0;}
export function normalizeProbe(p){
 if(p.errors?.length||!p.cats||!p.dc||p.dc.registrationStart!==p.start||p.dc.registrationEnd!==p.end)throw Error('取得未完了のデータは保存できません');
 const dates=days(p.start,p.end);if(dates.length>31||p.start.slice(0,7)!==p.end.slice(0,7))throw Error('月別に保存してください');
 const records=[];
 for(const date of dates)for(const media of MEDIA){
  const groups=p.cats.groups.filter(g=>g.date===date&&g.siteId===media.siteId&&g.contentId===media.contentId&&g.partnerId==='42');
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
 return p.records.map(r=>{const m=MEDIA.find(m=>m.code===r.code);return {...r,cost:m.contractPrice===null?r.apiCost:r.cv*m.contractPrice,costBasis:m.contractPrice===null?'api':'contract',fetchedAt:p.fetchedAt};});
}
export function ratio(a,b){return a===null||b===null||!b?null:a/b;}
/** @returns {Record<string, number|null>} */
export function aggregate(rows){const keys=['cv','cost','apiCost',...Object.keys(DC_FIELDS)];const a={};for(const k of keys){const vs=rows.map(r=>r[k]).filter(v=>v!==null&&v!==undefined);a[k]=vs.length?vs.reduce((s,v)=>s+v,0):null;}return {...a,recovery:ratio(a.revenue,a.cost),cpa:ratio(a.cost,a.cv),payerRate:ratio(a.payers,a.maleRegistrations),dcMissing:rows.filter(r=>r.revenue===null).length};}
