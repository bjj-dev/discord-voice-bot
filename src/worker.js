const encoder = new TextEncoder();
const json = (data, status = 200) => Response.json(data, { status });
const singleton = (env) => env.VOICE_BOT.get(env.VOICE_BOT.idFromName('discord-bot-v1'));
const hex = (s) => Uint8Array.from(s.match(/.{2}/g) ?? [], (b) => parseInt(b, 16));

export async function verifyDiscord(request, body, publicKey, now = Date.now()) {
  const signature = request.headers.get('X-Signature-Ed25519') ?? '';
  const timestamp = request.headers.get('X-Signature-Timestamp') ?? '';
  if (!/^[0-9a-f]{128}$/i.test(signature) || !/^[0-9a-f]{64}$/i.test(publicKey ?? '') || !/^\d+$/.test(timestamp)) return false;
  if (Math.abs(now - Number(timestamp) * 1000) > 5 * 60_000) return false;
  try {
    const key = await crypto.subtle.importKey('raw', hex(publicKey), { name: 'Ed25519' }, false, ['verify']);
    return await crypto.subtle.verify('Ed25519', key, hex(signature), encoder.encode(timestamp + body));
  } catch { return false; }
}

async function adminAuthorized(request, secret) {
  if (!secret || secret.length < 32) return false;
  const actual = await crypto.subtle.digest('SHA-256', encoder.encode(request.headers.get('Authorization') ?? ''));
  const expected = await crypto.subtle.digest('SHA-256', encoder.encode(`Bearer ${secret}`));
  const a = new Uint8Array(actual), b = new Uint8Array(expected);
  return a.reduce((diff, value, index) => diff | (value ^ b[index]), 0) === 0;
}

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (path === '/' && request.method === 'GET') return json({ service: 'discord-voice-bot', health: '/health' });
    if (path === '/health' && request.method === 'GET') return singleton(env).fetch('https://bot/health');
    if (path === '/interactions' && request.method === 'POST') {
      if (Number(request.headers.get('Content-Length') ?? 0) > 65_536) return new Response('Too large', { status: 413 });
      const body = await request.text();
      if (body.length > 65_536) return new Response('Too large', { status: 413 });
      if (!await verifyDiscord(request, body, env.DISCORD_PUBLIC_KEY)) return new Response('Invalid signature', { status: 401 });
      let interaction;
      try { interaction = JSON.parse(body); } catch { return new Response('Invalid JSON', { status: 400 }); }
      if (interaction.type === 1) return json({ type: 1 });
      if (interaction.type !== 2) return json({ type: 4, data: { content: '지원하지 않는 요청입니다.', flags: 64 } });
      if (interaction.application_id !== env.DISCORD_APPLICATION_ID) return new Response('Wrong application', { status: 403 });
      return singleton(env).fetch('https://bot/interaction', { method: 'POST', body: JSON.stringify(interaction) });
    }
    if (path.startsWith('/admin/')) {
      if (!await adminAuthorized(request, env.ADMIN_SECRET)) return new Response('Unauthorized', { status: 401 });
      if (path === '/admin/start' && request.method === 'POST') return singleton(env).fetch('https://bot/start', {
        method: 'POST', headers: { 'X-Force-Start': 'true' }
      });
      if (path === '/admin/status' && request.method === 'GET') return singleton(env).fetch('https://bot/status');
    }
    return new Response('Not found', { status: 404 });
  },
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(singleton(env).fetch('https://bot/start', { method: 'POST' }).then((r) => {
      if (!r.ok) throw new Error(`Watchdog failed: ${r.status}`);
    }));
  }
};
