import {openReader} from './daily-reply-within-24h.mjs';

const roles = [
  [1, 'DC_SEND_LOG_MYSQL'],
  [2, 'DC_MAIL_DETAIL_MYSQL'],
];
const tables = /login|visit|auth|cert|ident|nenrei|kakunin|member|user|point|pay|charge|credit|summary|aggregate|history/i;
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
  } catch (error) {
    console.warn(JSON.stringify({server, status: /^[a-z0-9_]+$/.test(error.message) ? error.message : error.name}));
  }
}
