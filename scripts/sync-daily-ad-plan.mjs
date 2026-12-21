const firstDay = '2026-12-20';
const lastDay = '2026-12-31';
const planTab = '日ごと想定';
const planSheetId = 59379588;
const summarySpreadsheetId = '1ZRmMQTiTcYR8aWsbF_ZnPccnILKhjEXW9zgqPgHgzik';
const summaryCostColumn = 37; // AL
const dayMillis = 86400000;
const known = new Map([
  [5, 'none'], [6, 'tec923'], [7, 'tec559'], [8, 'tec872'], [9, 'tec835'],
  [10, 'bbridgepid19466'], [12, 'tec970'],
]);
const amount = value => Number.isFinite(value) && value >= 0;
const count = value => Number.isSafeInteger(value) && value >= 0;
const sum = values => values.reduce((total, value) => total + value, 0);
const iso = value => new Date(value).toISOString().slice(0, 10);
const serial = day => Date.parse(day) / dayMillis + 25569;
const jstToday = () => iso(Date.now() + 9 * 3600000);
const column = index => (index >= 26 ? column(Math.floor(index / 26) - 1) : '') + String.fromCharCode(65 + index % 26);

function planColumns(grid, day) {
  const start = grid[0].indexOf(serial(day));
  const actual = start + 2;
  if (start < 7 || grid[1][start] !== '目標' || grid[1][actual] !== '実績' ||
      grid[2][actual] !== '広告費' || grid[2][actual + 1] !== 'CV' ||
      [...known].some(([row, code]) => grid[row - 1]?.[0] !== code) ||
      ['自社媒体SEO', '管理費/デザイン', 'それ以外'].some((label, i) => grid[[10, 12, 13][i]]?.[1] !== label)) {
    throw new Error(`${day} の実績列または内訳の見出しを確認できません`);
  }
  return {goal: column(start), actual, expense: column(actual), cv: column(actual + 1)};
}

function registrations(rows, codeAt, valueAt, total) {
  const results = new Map();
  for (const row of rows) {
    const code = typeof row[codeAt] === 'string' ? row[codeAt].trim().toLowerCase() : '';
    if (!code || results.has(code)) return null;
    const value = row[valueAt];
    if (value != null && value !== '' && !count(value)) return null;
    results.set(code, value || 0);
  }
  return rows.length && sum([...results.values()]) === total ? results : null;
}

function dailyAdCosts(rows) {
  if (rows[0]?.[summaryCostColumn - 2] !== '広告費原価' || rows[1]?.[summaryCostColumn] !== '結果') {
    throw new Error('DC集計「総合」のAL列に広告費原価の結果を確認できません');
  }
  const costs = new Map();
  for (const row of rows.slice(2)) {
    const date = row[0];
    if (!Number.isSafeInteger(date)) continue;
    if (costs.has(date)) throw new Error('DC集計「総合」の日付が重複しています');
    costs.set(date, row[summaryCostColumn]);
  }
  return costs;
}

async function run() {
  const {AD_PLAN_SPREADSHEET_ID: plan, AD_PLAN_ANALYSIS_ID: analysis, GOOGLE_SERVICE_ACCOUNT_JSON: credentials,
    AD_PLAN_REPORT_DATE, AD_PLAN_DRY_RUN} = process.env;
  if (!plan || !analysis || !credentials || plan === analysis) throw new Error('集計シートの接続設定を確認してください');
  const today = jstToday();
  const target = AD_PLAN_REPORT_DATE || iso(Date.parse(today) - dayMillis);
  if (!AD_PLAN_REPORT_DATE && target > lastDay) {
    console.log('12月分の更新期間は終了しました');
    return;
  }
  if (!/^2026-12-(2\d|3[01])$/.test(target) || target < firstDay || target > lastDay || target >= today) {
    throw new Error('対象日は2026/12/20〜31の終了日を指定してください');
  }
  const {google} = await import('googleapis');
  const auth = new google.auth.GoogleAuth({credentials: JSON.parse(credentials), scopes: ['https://www.googleapis.com/auth/spreadsheets']});
  const sheets = google.sheets({version: 'v4', auth});
  const get = async (id, tab, range, valueRenderOption = 'UNFORMATTED_VALUE') =>
    (await sheets.spreadsheets.values.get({spreadsheetId: id, range: `'${tab}'!${range}`, valueRenderOption})).data.values ?? [];
  const [grid, existing, member, media, closeRows, summary] = await Promise.all([
    get(plan, planTab, 'A1:BK14'), get(plan, planTab, 'A1:BK14', 'FORMULA'),
    get(plan, '当月data', 'A1:AH1293'), get(plan, '集客総合_202612', 'A1:H357'),
    get(analysis, 'シート8', 'A1:A'), get(summarySpreadsheetId, '総合', 'A1:AL40'),
  ]);
  const seo = new Set(media.filter(row => row[1] === 'SEO' && row[2] === '自社WEB媒体' && row[4]).map(row => row[4]));
  if (!seo.size || member[0]?.[1] !== '項目') throw new Error('男性登録数または自社媒体SEOの集計元を確認できません');
  const costs = dailyAdCosts(summary);
  let fallback;
  const dryRun = AD_PLAN_DRY_RUN === 'true';
  let targetReady = false;
  for (let day = dryRun ? target : firstDay; day <= target; day = iso(Date.parse(day) + dayMillis)) {
    const {goal, actual, expense, cv} = planColumns(grid, day);
    const adCost = costs.get(serial(day));
    const matchesAdCost = amount(adCost) && grid[3][actual] === adCost;
    const hasCompleteRows = grid.slice(3, 14).every((row, index) =>
      (index === 10 ? Number.isFinite(row[actual]) : amount(row[actual])) && count(row[actual + 1]));
    if (hasCompleteRows && matchesAdCost && !dryRun && day !== target) continue;
    const close = closeRows.findLastIndex(row => String(row[0]).replaceAll('/', '-').startsWith(`${day} 23:59`));
    const total = close < 0 ? null : (await get(analysis, 'シート8', `M${close + 1}`))[0]?.[0];
    if (!count(total)) { console.log(`${day} シート8の最終CV待ち`); continue; }

    const memberColumn = member[0].indexOf(serial(day));
    let byCode = memberColumn >= 3 && member[2]?.[memberColumn] === total
      ? registrations(member.slice(1).filter(row => row[0] && row[1] === '男性登録数'), 0, memberColumn, total) : null;
    if (!byCode) {
      fallback ??= await get(analysis, '_集客コード_2026-12', 'A1:H');
      byCode = registrations(fallback.filter(row => row[0] === day), 1, 7, total);
    }
    if (!byCode) { console.log(`${day} コード別CVと最終CVが未一致`); continue; }

    const cvByRow = new Map([...known].map(([row, code]) => [row, byCode.get(code) ?? 0]));
    cvByRow.set(11, sum([...seo].map(code => byCode.get(code) ?? 0)));
    cvByRow.set(13, 0);
    const computedOtherCv = total - sum([...cvByRow.values()]);
    for (const row of cvByRow.keys()) {
      if (row !== 5 && row !== 13 && !amount(grid[row - 1][2])) throw new Error(`${day} の単価を確認できません`);
    }
    const goalAmount = grid[12][actual - 2];
    if (!count(computedOtherCv) || !amount(goalAmount)) throw new Error(`${day} の内訳と合計を照合できません`);

    const requests = [];
    const patch = (row, offset, value, note, replace = false) => {
      const col = actual + offset;
      const alreadyEntered = existing[row - 1]?.[col] != null && existing[row - 1]?.[col] !== '';
      if (alreadyEntered && !replace) return;
      const cell = {userEnteredValue: typeof value === 'number' ? {numberValue: value} : {formulaValue: value}};
      if (note) cell.note = note;
      requests.push({updateCells: {start: {sheetId: planSheetId, rowIndex: row - 1, columnIndex: col}, rows: [{values: [cell]}], fields: 'userEnteredValue,note'}});
    };
    if (amount(adCost) && (!matchesAdCost || !Number.isFinite(grid[13][actual]))) {
      patch(4, 0, `=IF(COUNT(${expense}5:${expense}14)=10,SUM(${expense}5:${expense}14),"")`,
        '合計はDC集計「総合」のAL列（広告費原価の結果）。', true);
      patch(14, 0, `=${adCost}-SUM(${expense}5:${expense}13)`,
        'DC集計「総合」AL列の広告費から、上の実績内訳を引いた差額。', true);
    }
    patch(4, 1, total);
    for (const [row, value] of cvByRow) {
      patch(row, 1, value);
      patch(row, 0, row === 5 ? 0 : row === 13 ? `=${goal}13` : `=$C${row}*${cv}${row}`);
    }
    patch(14, 1, `=$${cv}$4-SUM(${cv}5:${cv}13)`);
    if (!dryRun && requests.length) {
      await sheets.spreadsheets.batchUpdate({spreadsheetId: plan, requestBody: {requests}});
    }
    if (!dryRun || hasCompleteRows) {
      const check = await get(plan, planTab, `${expense}4:${cv}14`);
      if (check[0]?.[1] !== total || check[10]?.[1] !== computedOtherCv ||
          [...cvByRow].some(([row, value]) => check[row - 4]?.[1] !== value) ||
          amount(adCost) && (!dryRun || matchesAdCost) && check[0]?.[0] !== adCost) {
        throw new Error(`${day} の実績列が計算結果と一致しません`);
      }
    }
    if (day === target) targetReady = amount(adCost);
    const expenseStatus = amount(adCost)
      ? `DC集計「総合」AL列 ${adCost}円${dryRun && !matchesAdCost ? 'を反映予定' : 'と一致'}`
      : 'DC集計「総合」AL列の結果待ち';
    console.log(`${day} CVは照合済み、広告費は${expenseStatus}${dryRun ? ' [dry run]' : ''}`);
  }
  if (!targetReady) throw new Error(`${target} の確定データが未着。次の実行で再確認します`);
}

run().catch(error => {
  // Do not emit provider request URLs, headers, credentials or spreadsheet IDs into the public log.
  console.error(error.response ? `Google Sheets の処理に失敗しました（HTTP ${error.response.status}）` : error.message);
  process.exitCode = 1;
});
