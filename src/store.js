// Claims are committed synchronously before network I/O.
export class Store {
  constructor(sql) {
    this.sql = sql;
    sql.exec(`CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)`);
    sql.exec(`CREATE TABLE IF NOT EXISTS meetings (
      id TEXT PRIMARY KEY, guild TEXT NOT NULL, creator TEXT NOT NULL,
      channel TEXT NOT NULL, title TEXT NOT NULL, at INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'active')`);
    sql.exec(`CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY, meeting TEXT, target TEXT NOT NULL, channel TEXT NOT NULL,
      payload TEXT NOT NULL, due INTEGER NOT NULL, expires INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
      attempts INTEGER NOT NULL DEFAULT 0, claimed INTEGER, error TEXT, completed INTEGER)`);
    sql.exec(`CREATE INDEX IF NOT EXISTS jobs_due ON jobs(status, due)`);
    sql.exec(`CREATE TABLE IF NOT EXISTS voices (user TEXT PRIMARY KEY, channel TEXT NOT NULL)`);
  }
  rows(query, ...args) { return [...this.sql.exec(query, ...args)]; }
  get(key, fallback = null) {
    const row = this.rows('SELECT value FROM kv WHERE key = ?', key)[0];
    return row ? JSON.parse(row.value) : fallback;
  }
  put(key, value) {
    this.sql.exec('INSERT OR REPLACE INTO kv(key,value) VALUES (?,?)', key, JSON.stringify(value));
  }
  delete(key) { this.sql.exec('DELETE FROM kv WHERE key = ?', key); }
  addJob(job) {
    this.sql.exec(`INSERT OR IGNORE INTO jobs(id,meeting,target,channel,payload,due,expires)
      VALUES (?,?,?,?,?,?,?)`, job.id, job.meeting ?? null, job.target, job.channel, JSON.stringify(job.payload), job.due,
      job.expires ?? job.due + (job.meeting ? 6 * 3_600_000 : 5 * 60_000));
  }
  due(now) { return this.rows(`SELECT * FROM jobs WHERE status='pending' AND due<=? ORDER BY due,id LIMIT 10`, now); }
  claim(id, now) {
    return this.rows(`UPDATE jobs SET status='sending',claimed=?,attempts=attempts+1
      WHERE id=? AND status='pending' RETURNING *`, now, id)[0];
  }
  finish(id, now) { this.sql.exec(`UPDATE jobs SET status='sent',completed=?,error=NULL WHERE id=?`, now, id); }
  fail(id, error, due, permanent) {
    this.sql.exec(`UPDATE jobs SET status=?,error=?,due=?,claimed=NULL WHERE id=?`,
      permanent ? 'failed' : 'pending', String(error).slice(0, 180), due, id);
  }
  recover(now) {
    // A crash can happen after Discord accepted a message. Nonces deduplicate recent retries.
    this.sql.exec(`UPDATE jobs SET status='pending',claimed=NULL WHERE status='sending' AND claimed<?`, now - 120_000);
  }
  nextDue() { return this.rows(`SELECT MIN(due) AS due FROM jobs WHERE status='pending'`)[0]?.due ?? null; }
  cleanup(now) {
    this.sql.exec(`DELETE FROM jobs WHERE status IN ('sent','failed','cancelled') AND due<?`, now - 7 * 86_400_000);
    this.sql.exec(`DELETE FROM meetings WHERE at<?`, now - 7 * 86_400_000);
  }
  voice(user) { return this.rows('SELECT channel FROM voices WHERE user=?', user)[0]?.channel ?? null; }
  setVoice(user, channel) {
    if (channel) this.sql.exec('INSERT OR REPLACE INTO voices(user,channel) VALUES (?,?)', user, channel);
    else this.sql.exec('DELETE FROM voices WHERE user=?', user);
  }
  baseline(voices) {
    this.sql.exec('DELETE FROM voices');
    for (const v of voices) if (v.channel_id) this.setVoice(v.user_id, v.channel_id);
  }
  addMeeting(m) {
    this.sql.exec('INSERT INTO meetings(id,guild,creator,channel,title,at) VALUES (?,?,?,?,?,?)',
      m.id, m.guild, m.creator, m.channel, m.title, m.at);
  }
  meeting(id) { return this.rows('SELECT * FROM meetings WHERE id=?', id)[0]; }
  meetings(guild, now) {
    return this.rows(`SELECT * FROM meetings WHERE guild=? AND status='active' AND at>? ORDER BY at LIMIT 20`, guild, now);
  }
  cancelMeeting(id) {
    if (this.rows(`SELECT id FROM jobs WHERE meeting=? AND status='sending'`, id).length) return false;
    this.sql.exec(`UPDATE meetings SET status='cancelled' WHERE id=?`, id);
    this.sql.exec(`UPDATE jobs SET status='cancelled' WHERE meeting=? AND status='pending'`, id);
    return true;
  }
}
