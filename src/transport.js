export class DeliveryError extends Error {
  constructor(message, { permanent = false, retryAfter = 0 } = {}) {
    super(message); this.permanent = permanent; this.retryAfter = retryAfter;
  }
}

export async function nonceFor(value) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
  // Discord accepts a string nonce of at most 25 characters.
  return [...hash.slice(0, 12)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function deliver(job, env, fetcher = fetch) {
  const payload = JSON.parse(job.payload);
  let url, body, authorization;
  if (job.target === 'discord') {
    url = `https://discord.com/api/v10/channels/${job.channel}/messages`;
    authorization = `Bot ${env.BOT_TOKEN}`;
    body = { ...payload, nonce: await nonceFor(job.id), enforce_nonce: true };
  } else if (job.target === 'kakao') {
    if (env.KAKAO_ENABLED !== 'true' || !env.KAKAO_BOT_TOKEN || !env.KAKAO_BOT_GROUP_KEY)
      throw new DeliveryError('Kakao integration is disabled or not configured', { permanent: true });
    url = 'https://kapi.kakao.com/v1/bot/send_message';
    authorization = `KakaoAK ${env.KAKAO_BOT_TOKEN}`;
    body = { botGroupKey: env.KAKAO_BOT_GROUP_KEY, skillResponse: {
      version: '2.0', template: { outputs: [{ simpleText: { text: payload.text.slice(0, 1000) } }] }
    } };
  } else throw new DeliveryError('Unknown delivery target', { permanent: true });
  const response = await fetcher(url, {
    method: 'POST', headers: { Authorization: authorization, 'Content-Type': 'application/json' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(10_000)
  });
  if (!response.ok) {
    let retryAfter = 0;
    if (response.status === 429) {
      const data = await response.json().catch(() => ({}));
      retryAfter = Number(data.retry_after ?? response.headers.get('Retry-After') ?? 60) * 1000;
      if (!Number.isFinite(retryAfter)) retryAfter = 60_000;
    } else await response.body?.cancel();
    throw new DeliveryError(`${job.target} HTTP ${response.status}`, {
      permanent: response.status >= 400 && response.status < 500 && response.status !== 429,
      retryAfter
    });
  }
  const data = await response.json().catch(() => ({}));
  if (job.target === 'kakao' && (Number(data.errorCount) > 0 || data.sendCount !== 1))
    throw new DeliveryError('Kakao returned an unsuccessful send result', { permanent: true });
}

export async function processJobs(store, env, fetcher = fetch, now = Date.now) {
  const clock = typeof now === 'function' ? now : () => now;
  store.recover(clock());
  for (const item of store.due(clock())) {
    const job = store.claim(item.id, clock());
    if (!job) continue;
    // Old voice notices are confusing after a long outage. Meetings remain deliverable for 6 hours.
    if (clock() >= job.expires) {
      store.fail(job.id, 'Delivery expired', clock(), true); continue;
    }
    try {
      await deliver(job, env, fetcher);
      store.finish(job.id, clock());
    } catch (error) {
      const delay = Math.max(error.retryAfter || 0, Math.min(300_000, 5000 * 2 ** (job.attempts - 1)));
      store.fail(job.id, error.message, clock() + delay, Boolean(error.permanent) || job.attempts >= 8);
      console.warn(JSON.stringify({ event: 'delivery_failed', target: job.target, attempt: job.attempts, error: error.message }));
    }
  }
}
