import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../src/store.js';
import { BotService } from '../src/service.js';
import { Gateway } from '../src/gateway.js';
import { processJobs, deliver, nonceFor } from '../src/transport.js';
import { parseKoreanTime } from '../src/time.js';
import worker, { verifyDiscord } from '../src/worker.js';
import { commands } from '../src/commands.js';
import { chooseGreeting, randomMessages, customMentions } from '../src/greetings.js';

const now = Date.parse('2026-11-30T11:00:00Z'); // 20:00 KST
const env = { DISCORD_GUILD_ID: '100', TEXT_CHANNEL_ID: '200', BOT_TOKEN: 'test-token', DISCORD_APPLICATION_ID: '300' };
function setup(extra = {}) {
  const db = new DatabaseSync(':memory:');
  const store = new Store({ exec: (sql, ...args) => db.prepare(sql).all(...args) });
  const service = new BotService(store, { ...env, ...extra });
  return { db, store, service };
}
function appointment(id = '100000000000000001', values = {}, user = '1') {
  return { id, guild_id: '100', channel_id: '200', application_id: '300', app_permissions: '3072', channel: { type: 0 },
    member: { user: { id: user }, permissions: '0' },
    data: { name: '약속', options: [{ name: '등록', options: Object.entries({ 시간: '21:00', 내용: '게임 @everyone', ...values })
      .map(([name, value]) => ({ name, value })) }] } };
}
function subcommand(name, options = {}, user = '1', permissions = '0') {
  return { id: crypto.randomUUID(), guild_id: '100', member: { user: { id: user }, permissions },
    data: { name: '약속', options: [{ name, options: Object.entries(options).map(([name, value]) => ({ name, value })) }] } };
}
function baseline(service) {
  service.dispatch('GUILD_CREATE', { id: '100', channels: [{ id: '400', name: '게임방' }, { id: '401', name: '대기방' }], voice_states: [] }, 'base', now);
}
function voice(service, channel, id, at = now, user = '1') {
  service.dispatch('VOICE_STATE_UPDATE', { guild_id: '100', user_id: user, channel_id: channel,
    member: { user: { id: user, username: '친구 @everyone' } } }, id, at);
}

test('Korean dates handle midnight, passed bare times, explicit past times and invalid dates', () => {
  assert.equal(parseKoreanTime('21:00', now), Date.parse('2026-11-30T12:00:00Z'));
  assert.equal(parseKoreanTime('19:00', now), Date.parse('2026-12-01T10:00:00Z'));
  assert.equal(parseKoreanTime('내일 0:01', now), Date.parse('2026-11-30T15:01:00Z'));
  assert.throws(() => parseKoreanTime('오늘 19:00', now), /지난/);
  assert.throws(() => parseKoreanTime('2027-02-30 21:00', now), /존재하지/);
  assert.throws(() => parseKoreanTime('24:00', now), /존재하지/);
  assert.throws(() => parseKoreanTime('21:99', now), /존재하지/);
});
test('registration survives reconstruction and duplicate interactions do not create duplicate jobs', () => {
  const { store, service } = setup();
  const i = appointment();
  const result = service.command(i, { ready: true }, now);
  assert.match(result.data.content, /등록했습니다/);
  assert.deepEqual(service.command(i, {}, now), result);
  assert.equal(store.rows('SELECT * FROM jobs').length, 2);
  const restored = new BotService(store, env);
  assert.match(restored.command(subcommand('목록'), {}, now).data.content, /게임/);
  const jobs = store.rows('SELECT * FROM jobs ORDER BY due');
  assert.equal(jobs[0].due, Date.parse('2026-11-30T11:50:00Z'));
  assert.equal(jobs[1].due, Date.parse('2026-11-30T12:00:00Z'));
  assert.deepEqual(JSON.parse(jobs[1].payload).allowed_mentions, { parse: [], roles: [], users: ['1'] });
});
test('late registration skips the already-passed advance reminder', () => {
  const { store, service } = setup();
  service.command(appointment('2', { 시간: '20:05' }), {}, now);
  assert.equal(store.rows('SELECT * FROM jobs').length, 1);
});
test('cancellation enforces ownership, cancels both reminders and preserves other appointments', () => {
  const { store, service } = setup();
  service.command(appointment('2'), {}, now);
  service.command(appointment('3', {}, '2'), {}, now);
  assert.match(service.command(subcommand('취소', { 번호: '2' }, '2'), {}, now).data.content, /본인이/);
  assert.match(service.command(subcommand('취소', { 번호: '2' }), {}, now).data.content, /취소했습니다/);
  assert.equal(store.rows("SELECT * FROM jobs WHERE meeting='2' AND status='pending'").length, 0);
  assert.equal(store.rows("SELECT * FROM jobs WHERE meeting='3' AND status='pending'").length, 2);
});
test('an in-flight reminder cannot be reported as successfully cancelled', () => {
  const { store, service } = setup(); service.command(appointment('2'), {}, now);
  store.claim('meeting:2:due:discord', now);
  assert.match(service.command(subcommand('취소', { 번호: '2' }), {}, now).data.content, /발송 중/);
  assert.equal(store.meeting('2').status, 'active');
});
test('cross-server commands, absent app permissions and everyone role are rejected', () => {
  const { store, service } = setup();
  const other = appointment('2'); other.guild_id = 'other';
  assert.match(service.command(other, {}, now).data.content, /이 서버/);
  const missing = appointment('3'); missing.app_permissions = '1024';
  assert.match(service.command(missing, {}, now).data.content, /권한/);
  assert.match(service.command(appointment('4', { 대상역할: '100' }), {}, now).data.content, /everyone/);
  assert.equal(store.rows('SELECT * FROM jobs').length, 0);
});
test('only managers can change alert settings or personal greetings', () => {
  const { store, service } = setup();
  const i = appointment(); i.data = { name: '환영멘트', options: [{ name: '대상', value: '1' }, { name: '내용', value: '환영해요' }] };
  assert.match(service.command(i, {}, now).data.content, /관리 권한/);
  i.id = '2'; i.member.permissions = '32';
  assert.match(service.command(i, {}, now).data.content, /저장/);
  assert.equal(store.get('greeting:1'), '환영해요');
});
test('initial members, mute changes and repeated packets do not produce false joins', () => {
  const { store, service } = setup();
  service.dispatch('GUILD_CREATE', { id: '100', voice_states: [{ user_id: '1', channel_id: '400' }] }, 'base', now);
  voice(service, '400', '1');
  assert.equal(store.rows('SELECT * FROM jobs').length, 0);
  voice(service, null, '2'); voice(service, '400', '3'); voice(service, '400', '3');
  assert.equal(store.rows('SELECT * FROM jobs').length, 1);
});
test('greeting pools exclude the previous message while explicit personal text stays fixed', () => {
  assert.equal(randomMessages.length, 60);
  assert.equal(new Set(randomMessages).size, 60);
  assert.notEqual(chooseGreeting(null, randomMessages[0], () => 0), randomMessages[0]);
  const personal = customMentions['349680428723994624'];
  assert.equal(chooseGreeting(personal, personal[0], () => 0), personal[1]);
  assert.equal(chooseGreeting('직접 지정한 멘트', '직접 지정한 멘트'), '직접 지정한 멘트');
});

test('the last join greeting survives reconstruction, departures and rejected duplicate joins', () => {
  const { store, service } = setup(); baseline(service);
  voice(service, '400', 'first');
  const first = store.get('last:1').greeting;
  voice(service, null, 'leave');
  const restored = new BotService(store, env);
  voice(restored, '400', 'too-soon', now + 1000);
  assert.equal(store.get('last:1').greeting, first);
  voice(restored, null, 'leave-again', now + 2000);
  voice(restored, '400', 'next', now + 31_000);
  assert.notEqual(store.get('last:1').greeting, first);
  const jobs = store.rows('SELECT * FROM jobs ORDER BY due');
  assert.equal(jobs.length, 2);
  assert.notEqual(JSON.parse(jobs[0].payload).content, JSON.parse(jobs[1].payload).content);
});

test('voice moves and departures are opt-in and cooldown is per event kind', () => {
  const { store, service } = setup(); baseline(service);
  store.put('config', { join: true, move: true, leave: true, cooldown: 30 });
  voice(service, '400', '1'); voice(service, '401', '2'); voice(service, null, '3'); voice(service, '400', '4', now + 1000);
  assert.equal(store.rows('SELECT * FROM jobs').length, 3);
  assert.deepEqual(JSON.parse(store.rows('SELECT * FROM jobs')[0].payload).allowed_mentions.parse, []);
});
test('delivery handles rate limits then retries with a stable Discord nonce', async () => {
  const { store, service } = setup(); baseline(service); voice(service, '400', '1');
  const nonces = [];
  const fetcher = async (_url, init) => {
    nonces.push(JSON.parse(init.body).nonce);
    return nonces.length === 1 ? Response.json({ retry_after: 7 }, { status: 429 }) : Response.json({ id: 'sent' });
  };
  await processJobs(store, env, fetcher, now);
  let job = store.rows('SELECT * FROM jobs')[0];
  assert.equal(job.status, 'pending'); assert.equal(job.due, now + 7000);
  await processJobs(store, env, fetcher, now + 7000);
  assert.equal(store.rows('SELECT * FROM jobs')[0].status, 'sent');
  assert.equal(nonces[0], nonces[1]);
});
test('permanent Discord permission errors are surfaced and do not retry endlessly', async () => {
  const { store, service } = setup(); baseline(service); voice(service, '400', '1');
  await processJobs(store, env, async () => new Response('', { status: 403 }), now);
  assert.equal(store.rows('SELECT * FROM jobs')[0].status, 'failed');
});
test('old advance notices expire at the appointment time rather than firing with the final notice', async () => {
  const { store, service } = setup(); service.command(appointment('2'), {}, now);
  let calls = 0;
  await processJobs(store, env, async () => { calls++; return Response.json({ id: 'x' }); }, now + 3_600_001);
  assert.equal(calls, 1);
  assert.equal(store.rows("SELECT * FROM jobs WHERE id='meeting:2:advance:discord'")[0].status, 'failed');
});
test('a reminder is claimed before yielding, preventing concurrent processors from sending it twice', async () => {
  const { store, service } = setup(); baseline(service); voice(service, '400', '1');
  let finish, calls = 0;
  const first = processJobs(store, env, async () => { calls++; await new Promise((r) => { finish = r; }); return Response.json({}); }, now);
  while (!finish) await new Promise((r) => setImmediate(r));
  await processJobs(store, env, async () => { calls++; return Response.json({}); }, now);
  finish(); await first; assert.equal(calls, 1);
});
test('Kakao is off by default and its failures do not prevent Discord delivery', async () => {
  const defaultSetup = setup(); baseline(defaultSetup.service); voice(defaultSetup.service, '400', '1');
  assert.equal(defaultSetup.store.rows('SELECT * FROM jobs').length, 1);
  const extra = { KAKAO_ENABLED: 'true', KAKAO_BOT_TOKEN: 'test', KAKAO_BOT_GROUP_KEY: 'grp123' };
  const { store, service } = setup(extra); baseline(service); voice(service, '400', '1');
  await processJobs(store, { ...env, ...extra }, async (url, init) => {
    if (url.includes('kakao')) {
      assert.equal(JSON.parse(init.body).botGroupKey, 'grp123');
      assert.equal(init.headers.Authorization, 'KakaoAK test');
      return Response.json({ errorCount: 1, sendCount: 0 });
    }
    return Response.json({ id: 'sent' });
  }, now);
  assert.equal(store.rows("SELECT * FROM jobs WHERE target='discord'")[0].status, 'sent');
  assert.equal(store.rows("SELECT * FROM jobs WHERE target='kakao'")[0].status, 'failed');
});
test('Discord signature verification rejects altered, expired and unsigned requests', async () => {
  const keys = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']);
  const toHex = (value) => Buffer.from(value).toString('hex');
  const publicKey = toHex(await crypto.subtle.exportKey('raw', keys.publicKey));
  const timestamp = String(Math.floor(now / 1000));
  const body = '{"type":1}';
  const signature = toHex(await crypto.subtle.sign('Ed25519', keys.privateKey, new TextEncoder().encode(timestamp + body)));
  const request = new Request('https://bot/interactions', { headers: { 'X-Signature-Ed25519': signature, 'X-Signature-Timestamp': timestamp } });
  assert.equal(await verifyDiscord(request, body, publicKey, now), true);
  assert.equal(await verifyDiscord(request, body + ' ', publicKey, now), false);
  assert.equal(await verifyDiscord(request, body, publicKey, now + 301_000), false);
  assert.equal(await verifyDiscord(new Request('https://bot'), body, publicKey, now), false);
});
test('admin endpoints require a long secret and public root does not pretend the bot is connected', async () => {
  const root = await worker.fetch(new Request('https://bot/'), {});
  assert.deepEqual(await root.json(), { service: 'discord-voice-bot', health: '/health' });
  assert.equal((await worker.fetch(new Request('https://bot/admin/start', { method: 'POST' }), {})).status, 401);
});
test('gateway default fetch preserves the runtime receiver when stored on an instance', async () => {
  const { store } = setup();
  const originalFetch = globalThis.fetch;
  let calls = 0;
  const socket = { accept() {}, addEventListener() {} };
  globalThis.fetch = function (url, init) {
    assert.ok(this === undefined || this === globalThis, 'runtime fetch must not receive the Gateway as this');
    assert.match(url, /^https:\/\/gateway\.discord\.gg\//);
    assert.equal(init.headers.Upgrade, 'websocket');
    calls++;
    return Promise.resolve({ webSocket: socket });
  };
  try {
    const gateway = new Gateway(store, env, async () => {}, () => {});
    await gateway.connect();
    assert.equal(calls, 1);
    assert.equal(gateway.ws, socket);
  } finally { globalThis.fetch = originalFetch; }
});

test('gateway IDENTIFY requests only Guilds and GuildVoiceStates, not MessageContent', async () => {
  const { store } = setup(); const sent = [];
  const gateway = new Gateway(store, env, async () => {}, () => {}, { now: () => now });
  gateway.ws = { send: (value) => sent.push(JSON.parse(value)) };
  try {
    await gateway.receive({ op: 10, d: { heartbeat_interval: 45_000 } });
    assert.equal(sent[0].op, 2); assert.equal(sent[0].d.intents, 129);
  } finally { clearTimeout(gateway.timer); }
});
test('gateway resumes a persisted session and ignores already-processed sequences', async () => {
  const { store } = setup();
  store.put('session', { id: 'session', seq: 10, resumeUrl: 'wss://gateway.discord.gg' });
  store.put('baselineReady', true);
  const sent = [], events = [];
  const gateway = new Gateway(store, env, async (...args) => { events.push(args); }, () => {}, { now: () => now });
  gateway.ws = { send: (value) => sent.push(JSON.parse(value)), close() {} };
  try {
    await gateway.receive({ op: 10, d: { heartbeat_interval: 45_000 } });
    assert.equal(sent[0].op, 6);
    await gateway.receive({ op: 0, t: 'VOICE_STATE_UPDATE', s: 10, d: {} });
    await gateway.receive({ op: 0, t: 'VOICE_STATE_UPDATE', s: 11, d: {} });
    assert.equal(events.length, 1); assert.equal(store.get('session').seq, 11);
    await gateway.receive({ op: 9, d: false });
    assert.equal(store.get('session'), null); assert.equal(store.get('baselineReady'), false);
  } finally { clearTimeout(gateway.timer); }
});
test('missing heartbeat ACK causes disconnect and a bounded retry delay', () => {
  const { store } = setup(); let closes = 0;
  const gateway = new Gateway(store, env, async () => {}, () => {}, { now: () => now });
  gateway.ws = { close() { closes++; } }; gateway.awaitingAck = true;
  gateway.heartbeat();
  assert.equal(closes, 1); assert.equal(gateway.status().ready, false);
  assert.equal(store.get('reconnectAt'), now + 5000);
});
test('command schema has required parameters first and stable command names', () => {
  assert.deepEqual(commands.map((c) => c.name), ['약속', '알림설정', '환영멘트', '상태']);
  for (const command of commands) {
    for (const options of [command.options ?? [], ...(command.options ?? []).filter((o) => o.type === 1).map((o) => o.options)]) {
      let optional = false;
      for (const option of options) {
        if (option.required) assert.equal(optional, false); else optional = true;
      }
    }
  }
});
test('a full appointment list stays within the Discord 2000-character limit', () => {
  const { store, service } = setup();
  for (let n = 0; n < 20; n++) store.addMeeting({ id: String(1000000000000000000n + BigInt(n)),
    guild: '100', creator: '1', channel: '200', title: '*'.repeat(120), at: now + 60_000 });
  const result = service.command(subcommand('목록'), {}, now);
  assert.ok(result.data.content.length <= 2000);
  assert.equal(result.data.content.split('\n').length, 20);
});
test('a Discord READY without the configured guild baseline is not reported healthy', () => {
  const { store } = setup();
  const gateway = new Gateway(store, env, async () => {}, () => {}, { now: () => now });
  gateway.ready = true; gateway.ws = {}; gateway.lastAck = now;
  assert.equal(gateway.status().ready, false);
  store.put('baselineReady', true);
  assert.equal(gateway.status().ready, true);
});
test('retry scheduling does not extend an expired voice notice lifetime', async () => {
  const { store, service } = setup(); baseline(service); voice(service, '400', '1');
  await processJobs(store, env, async () => new Response('', { status: 500 }), now);
  let calls = 0;
  await processJobs(store, env, async () => { calls++; return Response.json({}); }, now + 301_000);
  assert.equal(calls, 0); assert.equal(store.rows('SELECT * FROM jobs')[0].status, 'failed');
});
