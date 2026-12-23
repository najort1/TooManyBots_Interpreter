import Database from 'better-sqlite3';
const db = new Database('data/fun/analytics.db', { readonly: true, fileMustExist: true });
console.log('bot rows total:', db.prepare("SELECT COUNT(*) n FROM fun_journal_messages WHERE source='bot'").get());
console.log('sources:', db.prepare('SELECT source, COUNT(*) n FROM fun_journal_messages GROUP BY source').all());
console.log('latest bot rows:');
for (const r of db.prepare("SELECT occurred_at, scope_key, message_text FROM fun_journal_messages WHERE source='bot' ORDER BY occurred_at DESC LIMIT 10").all()) {
  console.log(new Date(r.occurred_at).toISOString(), r.scope_key, String(r.message_text).replace(/\n/g, ' ').slice(0, 120));
}
db.close();
