import {openReader} from './daily-reply-within-24h.mjs';

const roles = [
  [1, 'DC_SEND_LOG_MYSQL'],
  [2, 'DC_MAIL_DETAIL_MYSQL'],
];
const tables = /login|visit|auth|cert|ident|nenrei|kakunin|member|user|point|pay|charge|credit|summary|aggregate|history/i;
const checkDates = ['2026-12-22', '2026-12-23', '2026-12-24'];
async function checkMailDatabase(read) {
  const historyColumns = await read(
    "SELECT TABLE_NAME AS history_table,COLUMN_NAME,DATA_TYPE,COLUMN_KEY FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA='digicafe' AND LOWER(TABLE_NAME) REGEXP 'access|session|daily|log_|user.*del|del.*user|withdraw|quit|leave|taikai|removed|retire|suspend|ban|reject' AND (LOWER(COLUMN_NAME) REGEXP 'uid|member_id|created_at|lastlogin|login|send|sex|confirm|date|time|action|registered|paid|point|frm' OR ORDINAL_POSITION=1) ORDER BY TABLE_NAME,ORDINAL_POSITION LIMIT 350",
    'history_table',
  );
  console.log(JSON.stringify({historyColumns}));
  const leaveFields = await read("SELECT COLUMN_NAME AS archive_field,DATA_TYPE FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA='digicafe' AND TABLE_NAME='leave_log' ORDER BY ORDINAL_POSITION", 'archive_field');
  console.log(JSON.stringify({leaveFields}));
  const ledgerColumns = await read(
    "SELECT TABLE_NAME AS ledger_table,COLUMN_NAME,DATA_TYPE,COLUMN_KEY FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA='digicafe' AND TABLE_NAME IN ('payment','credit','point_log','member_point_histories','member_search','user_data','mail_data') ORDER BY TABLE_NAME,ORDINAL_POSITION LIMIT 350",
    'ledger_table',
  );
  console.log(JSON.stringify({ledgerColumns: ledgerColumns.filter(([table, column]) => !['user_data', 'mail_data'].includes(table) || /uid|payment|paying|sex|created|login|point|send|status|soushinn|jushinn/i.test(column))}));
  for (const day of checkDates) {
    const next = "DATE_ADD('" + day + "', INTERVAL 1 DAY)";
    const age = await read(
      "SELECT COUNT(DISTINCT u.uid) AS registered,COUNT(DISTINCT IF(u.is_confirmed_identity=1,u.uid,NULL)) AS verified_now,COUNT(DISTINCT IF(i.created_at<" + next + ",u.uid,NULL)) AS verified_by_close,COUNT(DISTINCT IF(i.created_at<" + next + " AND i.created_at<='" + day + " 23:30:59',u.uid,NULL)) AS verified_by_2330 FROM digicafe.user_data u LEFT JOIN digicafe.identity_confirmation i ON i.member_id=u.uid WHERE u.sex=0 AND u.created_at>='" + day + "' AND u.created_at<" + next,
      'registered',
    );
    const mail = await read(
      "SELECT COUNT(*) AS male_senders,SUM(u.is_paying=1) AS paid_as_of_today,SUM(EXISTS(SELECT 1 FROM digicafe.payment p WHERE p.uid=u.uid AND p.pay>0 AND p.paydate<" + next + ")) AS paid_by_close FROM (SELECT DISTINCT m.SOUSHINN_UID FROM digicafe.mail_data m FORCE INDEX (SOUSHINN_DATE) WHERE m.SOUSHINN_DATE>='" + day + "' AND m.SOUSHINN_DATE<" + next + ") s STRAIGHT_JOIN digicafe.user_data u ON u.uid=s.SOUSHINN_UID AND u.sex=0",
      'male_senders',
    );
    const senderCrosscheck = await read(
      "SELECT SUM(EXISTS(SELECT 1 FROM digicafe.mail_data n FORCE INDEX (SOUSHINN_UID_2) WHERE n.SOUSHINN_UID=u.uid AND n.SOUSHINN_DATE>=" + next + " AND n.SOUSHINN_DATE<DATE_ADD(" + next + ",INTERVAL 10 MINUTE))) AS next_midnight_10m,SUM(EXISTS(SELECT 1 FROM digicafe.mail_data n FORCE INDEX (SOUSHINN_UID_2) WHERE n.SOUSHINN_UID=u.uid AND n.SOUSHINN_DATE>=" + next + " AND n.SOUSHINN_DATE<DATE_ADD(" + next + ",INTERVAL 15 MINUTE))) AS next_midnight_15m FROM (SELECT DISTINCT m.SOUSHINN_UID FROM digicafe.mail_data m FORCE INDEX (SOUSHINN_DATE) WHERE m.SOUSHINN_DATE>='" + day + "' AND m.SOUSHINN_DATE<" + next + ") s STRAIGHT_JOIN digicafe.user_data u ON u.uid=s.SOUSHINN_UID AND u.sex=0 WHERE EXISTS(SELECT 1 FROM digicafe.payment p WHERE p.uid=u.uid AND p.pay>0 AND p.paydate<" + next + ")",
      'next_midnight_10m',
    );
    console.log(JSON.stringify({day, age, mail, senderCrosscheck}));
  }
}
for (const [server, key] of roles) {
  try {
    const read = await openReader(server, process.env[key + '_USER'], process.env[key + '_PASSWORD']);
    const candidates = await read(
      "SELECT TABLE_NAME AS candidate FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA='digicafe' AND LOWER(TABLE_NAME) REGEXP 'login|visit|auth|cert|ident|nenrei|kakunin|member|user|point|pay|charge|credit|summary|aggregate|history' ORDER BY TABLE_NAME LIMIT 200",
      'candidate',
    );
    const names = candidates.flat().filter(name => /^[a-z0-9_]+$/i.test(name) && tables.test(name));
    console.log(JSON.stringify({server, tables: names}));
    if (!names.length) continue;
    const shortlisted = names.filter(name => /login|auth|cert|ident|nenrei|kakunin/i.test(name) || /^user_data$/i.test(name));
    if (!shortlisted.length) continue;
    const keys = shortlisted.map(name => "'" + name + "'").join(',');
    const columns = await read(
      "SELECT TABLE_NAME AS source_table,COLUMN_NAME,DATA_TYPE FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA='digicafe' AND TABLE_NAME IN (" + keys + ") AND (TABLE_NAME<>'user_data' OR LOWER(COLUMN_NAME) REGEXP 'login|send|message|sex|age|point|pay|charg|auth|cert|ident|created|withdraw|delete|taikai') ORDER BY TABLE_NAME,ORDINAL_POSITION LIMIT 350",
      'source_table',
    );
    console.log(JSON.stringify({server, columns}));
    if (server === 2) await checkMailDatabase(read);
  } catch (error) {
    console.warn(JSON.stringify({server, status: /^[a-z0-9_]+$/.test(error.message) ? error.message : error.name}));
  }
}
