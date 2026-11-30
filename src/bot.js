import { Store } from './store.js';
import { BotService } from './service.js';
import { Gateway } from './gateway.js';
import { processJobs } from './transport.js';

export class VoiceBot {
  constructor(ctx, env) {
    this.ctx = ctx; this.env = env;
    this.store = new Store(ctx.storage.sql);
    this.service = new BotService(this.store, env);
    this.gateway = new Gateway(this.store, env, async (...args) => {
      ctx.storage.transactionSync(() => this.service.dispatch(...args));
      await this.schedule();
    }, (promise) => ctx.waitUntil(promise));
  }
  async schedule() {
    const desired = Math.max(Date.now() + 500, Math.min(this.store.nextDue() ?? Infinity, Date.now() + 60_000));
    const alarm = await this.ctx.storage.getAlarm();
    if (!alarm || alarm > desired) await this.ctx.storage.setAlarm(desired);
  }
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/health') {
      const status = this.gateway.status();
      return Response.json({ ready: status.ready }, { status: status.ready ? 200 : 503 });
    }
    if (url.pathname === '/status') return Response.json(this.gateway.status());
    if (url.pathname === '/start') {
      // Persist recovery scheduling before the first network operation.
      await this.schedule();
      await this.gateway.ensure(request.headers.get('X-Force-Start') === 'true');
      return Response.json(this.gateway.status());
    }
    if (url.pathname === '/interaction') {
      const interaction = await request.json();
      const result = this.ctx.storage.transactionSync(() => this.service.command(interaction, this.gateway.status()));
      await this.schedule();
      return Response.json(result);
    }
    return new Response('Not found', { status: 404 });
  }
  async alarm() {
    // Re-arm first: a crash or a rejected network call must not leave the bot asleep forever.
    await this.ctx.storage.setAlarm(Date.now() + 60_000);
    await this.gateway.ensure();
    await processJobs(this.store, this.env);
    if (Date.now() - this.store.get('lastCleanup', 0) > 3_600_000) {
      this.service.cleanup(Date.now()); this.store.put('lastCleanup', Date.now());
    }
    await this.schedule();
  }
}
