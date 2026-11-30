// Run after `npm run build -- --outdir .wrangler/build`.
// Uses dummy credentials and never sends a real chat message.
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import assert from 'node:assert/strict';

const secret = 'local-test-secret-with-at-least-32-characters';
const keys = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']);
const publicKey = Buffer.from(await crypto.subtle.exportKey('raw', keys.publicKey)).toString('hex');
const mf = new Miniflare(convertV4MiniflareOptions({
  modules: true, scriptPath: '.wrangler/build/index.js', compatibilityDate: '2026-11-30',
  durableObjects: { VOICE_BOT: { className: 'VoiceBot', useSQLite: true } },
  bindings: { ADMIN_SECRET: secret, DISCORD_GUILD_ID: '100', KAKAO_ENABLED: 'false',
    DISCORD_APPLICATION_ID: '300', DISCORD_PUBLIC_KEY: publicKey, TEXT_CHANNEL_ID: '200' }
}));
async function signed(payload) {
  const body = JSON.stringify(payload);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = Buffer.from(await crypto.subtle.sign('Ed25519', keys.privateKey,
    new TextEncoder().encode(timestamp + body))).toString('hex');
  return mf.dispatchFetch('https://local/interactions', { method: 'POST', body,
    headers: { 'X-Signature-Ed25519': signature, 'X-Signature-Timestamp': timestamp } });
}
try {
  assert.equal((await mf.dispatchFetch('https://local/')).status, 200);
  assert.equal((await mf.dispatchFetch('https://local/health')).status, 503);
  assert.equal((await mf.dispatchFetch('https://local/admin/start', { method: 'POST' })).status, 401);
  const start = await mf.dispatchFetch('https://local/admin/start', {
    method: 'POST', headers: { Authorization: `Bearer ${secret}` }
  });
  const result = await start.json();
  assert.equal(result.ready, false);
  assert.match(result.blocked, /BOT_TOKEN/);
  assert.equal((await mf.dispatchFetch('https://local/admin/status', {
    headers: { Authorization: `Bearer ${secret}` }
  })).status, 200);
  assert.equal((await mf.dispatchFetch('https://local/interactions', { method: 'POST', body: '{"type":1}' })).status, 401);
  assert.deepEqual(await (await signed({ type: 1 })).json(), { type: 1 });
  const tomorrow = new Date(Date.now() + 33 * 3_600_000).toISOString().slice(0, 16).replace('T', ' ');
  const base = { type: 2, application_id: '300', guild_id: '100', channel_id: '200', channel: { type: 0 },
    app_permissions: '3072', member: { user: { id: '1' }, permissions: '0' } };
  const create = { ...base, id: '100000000000000001', data: { name: '약속', options: [{ name: '등록', options: [
    { name: '시간', value: tomorrow }, { name: '내용', value: 'runtime appointment' }
  ] }] } };
  assert.match((await (await signed(create)).json()).data.content, /등록했습니다/);
  const list = { ...base, id: '100000000000000002', data: { name: '약속', options: [{ name: '목록' }] } };
  assert.match((await (await signed(list)).json()).data.content, /runtime appointm/);
  const cancel = { ...base, id: '100000000000000003', data: { name: '약속', options: [{ name: '취소', options: [
    { name: '번호', value: create.id }
  ] }] } };
  assert.match((await (await signed(cancel)).json()).data.content, /취소했습니다/);
  console.log('Cloudflare workerd + SQLite smoke test passed: routes, real Ed25519 verification, appointment create/list/cancel.');
} finally { await mf.dispose(); }
