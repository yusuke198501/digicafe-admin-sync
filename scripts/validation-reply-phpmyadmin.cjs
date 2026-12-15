'use strict';

const csvColumns = ['target_uid', 'JUSHINN_UID', 'first_send_date', 'first_reply_date', 'JUSHINN_OP_FLG', 'is_paying', 'is_confirmed_identity'];

function required(name) {
  if (!process.env[name]) throw Object.assign(new Error(), {code:'SETUP_MISSING'});
  return process.env[name];
}
function safe(condition, code) {
  if (!condition) throw Object.assign(new Error(), {code});
}
const pmBase = new URL('https://log.digicafe.jp/phpMyAdmin/');
const {load} = require('cheerio');
const cookieJar = new Map();

async function phpMyAdminRequest(route, form, referer = pmBase) {
  let target = new URL(route, pmBase);
  let data = form;
  for (let i = 0; i < 7; i++) {
    safe(target.origin === pmBase.origin && target.pathname.startsWith(pmBase.pathname) &&
      !target.username && !target.password, 'PHPADMIN_UNEXPECTED_REDIRECT');
    const cookie = [...cookieJar].map(([name,value]) => name + '=' + value).join('; ');
    const headers = {Cookie:cookie, 'User-Agent':'Mozilla/5.0', Referer:String(referer)};
    if (data) {
      headers.Origin = pmBase.origin;
      headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8';
    }
    let response;
    try {
      response = await fetch(target, {method:data?'POST':'GET',headers,body:data?.toString(),redirect:'manual',signal:AbortSignal.timeout(100000)});
    } catch {
      safe(false, 'PHPADMIN_CONNECTION_FAILED');
    }
    for (const set of response.headers.getSetCookie()) {
      const entry = set.split(';', 1)[0];
      const equals = entry.indexOf('=');
      if (equals > 0) cookieJar.set(entry.slice(0,equals),entry.slice(equals+1));
    }
    if ([301,302,303,307,308].includes(response.status)) {
      const location = response.headers.get('location');
      safe(location, 'PHPADMIN_UNEXPECTED_REDIRECT');
      referer = target;
      target = new URL(location,target);
      if ([301,302,303].includes(response.status)) data = undefined;
      continue;
    }
    safe(response.ok, 'PHPADMIN_HTTP_' + response.status);
    return {url:target,text:await response.text(),type:response.headers.get('content-type') || ''};
  }
  safe(false, 'PHPADMIN_REDIRECT_LIMIT');
}
function hiddenFields($, form) {
  const params = new URLSearchParams();
  form.find('input[type="hidden"][name]').each((_,input)=>{
    const field = $(input);
    params.append(field.attr('name'),field.val() ?? '');
  });
  return params;
}
function action(form,current) {
  return new URL(form.attr('action') || current,current);
}
async function authenticatePhpMyAdmin() {
  const fromSecret = new URL(required('REPLY_DB_HOST').trim());
  safe(fromSecret.hostname === pmBase.hostname, 'PHPADMIN_WRONG_HOST');
  const landing = await phpMyAdminRequest('index.php?db=digicafe&table=mail_data&server=2&target=tbl_sql.php&lang=en');
  const $ = load(landing.text);
  const login = $('form').filter((_,f)=>$(f).find('input[name="pma_username"]').length === 1).first();
  if (!login.length) return landing;
  const params = hiddenFields($,login);
  params.set('server','2');
  params.set('lang','en');
  params.set('pma_username',required('REPLY_DB_USER'));
  params.set('pma_password',required('REPLY_DB_PASSWORD'));
  const logged = await phpMyAdminRequest(action(login,landing.url),params,landing.url);
  const check = load(logged.text);
  safe(!check('input[name="pma_password"]').length,'PHPADMIN_LOGIN_REJECTED');
  return logged;
}
async function exportPhpMyAdmin(sql) {
  let page = await authenticatePhpMyAdmin();
  let $ = load(page.text);
  let form = $('form').filter((_,f)=>$(f).find('textarea[name="sql_query"]').length).first();
  if (!form.length) {
    const token = $('input[name="token"]').first().attr('value') ??
      $('a[href*="tbl_sql.php"]').toArray().map(a=>new URL($(a).attr('href'),page.url).searchParams.get('token')).find(Boolean);
    safe(token, 'PHPADMIN_SESSION_TOKEN_MISSING');
    const target = new URL('tbl_sql.php',pmBase);
    target.search = new URLSearchParams({server:'2',db:'digicafe',table:'mail_data',token}).toString();
    page = await phpMyAdminRequest(target,undefined,page.url);
    $ = load(page.text);
    form = $('form').filter((_,f)=>$(f).find('textarea[name="sql_query"]').length).first();
  }
  safe(form.length === 1, 'PHPADMIN_SQL_FORM_MISSING');
  const query = hiddenFields($,form);
  query.set('server','2');
  query.set('db','digicafe');
  query.set('table','mail_data');
  query.set('sql_query',sql);
  query.set('show_query','1');
  query.set('sql_delimiter',';');
  query.delete('ajax_request');
  query.delete('ajax_page_request');
  const result = await phpMyAdminRequest(action(form,page.url),query,page.url);
  $ = load(result.text);
  const counter = $('body').text().match(/Showing rows[\s\S]{0,70}?\(([\d,]+)\s+total\b/i);
  const count = Number((counter?.[1] || $('input[name="unlim_num_rows"]').first().val() || '').toString().replaceAll(',',''));
  if (!counter && /MySQL returned an empty result set/i.test($('body').text())) return {count:0, rows:[]};
  safe(Number.isInteger(count) && count > 0 && count < 50000 && $('th').toArray().some(th=>$(th).text().includes('target_uid')), 'PHPADMIN_SELECT_RESULT_MISSING');
  const token = $('input[name="token"]').first().attr('value') || query.get('token');
  safe(token, 'PHPADMIN_EXPORT_TOKEN_MISSING');
  const exportPageUrl = new URL('tbl_export.php',pmBase);
  exportPageUrl.search = new URLSearchParams({server:'2',db:'digicafe',table:'mail_data',token,sql_query:sql,single_table:'true',unlim_num_rows:String(count)}).toString();
  const exportPage = await phpMyAdminRequest(exportPageUrl,undefined,result.url);
  $ = load(exportPage.text);
  const dump = $('form[name="dump"]').first();
  safe(dump.length && dump.find('input[name="sql_query"]').val()?.trim().replace(/;$/, '') === sql.trim().replace(/;$/,''), 'PHPADMIN_EXPORT_SCOPE_MISMATCH');
  const opts = hiddenFields($,dump);
  for (const [k,v] of Object.entries({quick_or_custom:'custom',export_method:'custom',what:'csv',output_format:'sendit',charset_of_file:'utf-8',compression:'none',allrows:'0',limit_from:'0',limit_to:String(count),filename_template:'query-export',csv_separator:',',csv_enclosed:'"',csv_escaped:'"',csv_terminated:'AUTO',csv_null:'NULL',csv_columns:'yes'}))opts.set(k,v);
  const csv = await phpMyAdminRequest(action(dump,exportPage.url),opts,exportPage.url);
  const lines = csv.text.replace(/^\uFEFF/,'').trimEnd().split(/\r?\n/);
  const unpack = line => line.split(',').map(v=>v.replace(/^"|"$/g,''));
  const header = unpack(lines.shift() || '');
  const expected = csvColumns;
  safe(header.map(s=>s.toLowerCase()).join(',') === expected.map(s=>s.toLowerCase()).join(','), 'PHPADMIN_CSV_HEADERS_MISMATCH');
  safe(lines.length === count, 'PHPADMIN_CSV_ROW_COUNT_MISMATCH');
  const rows = lines.map(line=>{
    const values = unpack(line);
    safe(values.length === expected.length, 'PHPADMIN_CSV_BAD_ROW');
    return Object.fromEntries(expected.map((name,i)=>[name,values[i] === 'NULL' ? null : values[i]]));
  });
  return {count,rows};
}

module.exports = {exportPhpMyAdmin};
