const FATAL_CLOSE_CODES = new Set([4004, 4010, 4011, 4012, 4013, 4014]);
const GATEWAY = 'https://gateway.discord.gg/?v=10&encoding=json';

export class Gateway {
  constructor(store, env, dispatch, keepAlive, { fetcher = (...args) => fetch(...args), now = Date.now } = {}) {
    Object.assign(this, { store, env, dispatch, keepAlive, fetcher, now });
    this.session = store.get('session');
    this.ws = null; this.connecting = null; this.ready = false;
    this.chain = Promise.resolve(); this.awaitingAck = false;
    this.lastAck = 0; this.heartbeatMs = 45_000; this.timer = null;
  }
  status() {
    return { ready: this.ready && Boolean(this.ws) && this.store.get('baselineReady', false) && this.now() - this.lastAck < this.heartbeatMs * 2,
      connecting: Boolean(this.connecting), lastAck: this.lastAck,
      blocked: this.store.get('gatewayBlocked'), reconnectAt: this.store.get('reconnectAt', 0) };
  }
  async ensure(force = false) {
    if (force) { this.store.delete('gatewayBlocked'); this.store.put('reconnectAt', 0); }
    if (this.ws && this.now() - this.lastAck > Math.max(90_000, this.heartbeatMs * 2)) this.disconnect('Heartbeat timed out');
    if (this.ws || this.connecting || this.store.get('gatewayBlocked')) return;
    if (this.now() < this.store.get('reconnectAt', 0)) return;
    if (!this.env.BOT_TOKEN || !/^\d+$/.test(this.env.DISCORD_GUILD_ID ?? '')) {
      this.store.put('gatewayBlocked', 'BOT_TOKEN or DISCORD_GUILD_ID is missing'); return;
    }
    this.connecting = this.connect().catch((error) => {
      console.warn(JSON.stringify({ event: 'gateway_connect_failed', error: error.message }));
      this.backoff();
    }).finally(() => { this.connecting = null; });
    await this.connecting;
  }
  async connect() {
    let url = GATEWAY;
    if (this.session?.resumeUrl) {
      const resume = new URL(this.session.resumeUrl);
      if (resume.protocol === 'wss:' && (resume.hostname === 'gateway.discord.gg' || resume.hostname.endsWith('.discord.gg'))) {
        resume.protocol = 'https:'; resume.search = '?v=10&encoding=json'; url = resume.toString();
      }
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10_000);
    let response;
    try {
      response = await this.fetcher(url, { headers: { Upgrade: 'websocket' }, signal: controller.signal });
    } finally { clearTimeout(timeout); }
    const socket = response.webSocket;
    if (!socket) { await response.body?.cancel(); throw new Error(`Gateway upgrade failed: HTTP ${response.status}`); }
    this.ws = socket;
    this.lastAck = this.now();
    socket.accept();
    console.log(JSON.stringify({ event: 'gateway_connected' }));
    socket.addEventListener('message', (event) => {
      if (this.ws !== socket) return;
      this.chain = this.chain.then(async () => {
        if (this.ws !== socket) return;
        if (typeof event.data !== 'string') throw new Error('Unexpected binary gateway payload');
        await this.receive(JSON.parse(event.data));
      }).catch((error) => {
        console.warn(JSON.stringify({ event: 'gateway_packet_failed', error: error.message }));
        this.disconnect('Packet handler failed');
      });
      this.keepAlive(this.chain);
    });
    socket.addEventListener('close', (event) => {
      if (this.ws !== socket) return;
      this.ws = null; this.ready = false; clearTimeout(this.timer);
      console.log(JSON.stringify({ event: 'gateway_closed', code: event.code }));
      if (FATAL_CLOSE_CODES.has(event.code)) {
        this.store.put('gatewayBlocked', `Discord closed the connection: ${event.code}`);
        console.error(JSON.stringify({ event: 'gateway_blocked', code: event.code }));
      } else {
        if ([4007, 4009].includes(event.code)) this.clearSession();
        this.backoff();
      }
    });
    socket.addEventListener('error', () => { if (this.ws === socket) this.disconnect('WebSocket error'); });
  }
  send(op, d) { if (this.ws) this.ws.send(JSON.stringify({ op, d })); }
  backoff() {
    const failures = Math.min(this.store.get('failures', 0) + 1, 7);
    this.store.put('failures', failures);
    this.store.put('reconnectAt', this.now() + Math.min(300_000, 5000 * 2 ** (failures - 1)));
  }
  clearSession() {
    this.session = null; this.store.delete('session'); this.store.put('baselineReady', false);
  }
  disconnect(reason) {
    console.log(JSON.stringify({ event: 'gateway_disconnect', reason }));
    clearTimeout(this.timer);
    const socket = this.ws; this.ws = null; this.ready = false;
    try { socket?.close(4000, reason); } catch { /* already closed */ }
    this.backoff();
  }
  heartbeat() {
    if (!this.ws) return;
    if (this.awaitingAck) { this.disconnect('Missing heartbeat acknowledgement'); return; }
    this.awaitingAck = true;
    this.send(1, this.session?.seq ?? null);
    this.timer = setTimeout(() => this.heartbeat(), this.heartbeatMs);
  }
  async receive(packet) {
    if (packet.op === 10) {
      console.log(JSON.stringify({ event: 'gateway_hello' }));
      this.heartbeatMs = packet.d.heartbeat_interval;
      if (!Number.isFinite(this.heartbeatMs) || this.heartbeatMs < 1000 || this.heartbeatMs > 120_000)
        throw new Error('Invalid heartbeat interval');
      this.awaitingAck = false;
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.heartbeat(), Math.random() * this.heartbeatMs);
      if (this.session?.id && Number.isInteger(this.session.seq)) {
        this.send(6, { token: this.env.BOT_TOKEN, session_id: this.session.id, seq: this.session.seq });
      } else {
        this.send(2, { token: this.env.BOT_TOKEN, intents: 1 | 128,
          properties: { os: 'linux', browser: 'cloudflare-worker', device: 'cloudflare-worker' } });
      }
      return;
    }
    if (packet.op === 11) { this.awaitingAck = false; this.lastAck = this.now(); return; }
    if (packet.op === 1) { this.send(1, this.session?.seq ?? null); return; }
    if (packet.op === 7) { this.disconnect('Discord requested reconnect'); return; }
    if (packet.op === 9) {
      if (!packet.d) this.clearSession();
      this.disconnect('Invalid session'); return;
    }
    if (packet.op !== 0) return;
    if (packet.t === 'READY') {
      console.log(JSON.stringify({ event: 'gateway_ready' }));
      this.session = { id: packet.d.session_id, resumeUrl: packet.d.resume_gateway_url, seq: packet.s, botId: packet.d.user.id };
      this.store.put('baselineReady', false);
      this.ready = true;
    } else {
      if (this.session && packet.s <= this.session.seq) return;
      if (packet.t === 'RESUMED') this.ready = true;
      await this.dispatch(packet.t, packet.d, `${this.session?.id ?? 'new'}:${packet.s}`);
      if (this.session) this.session.seq = packet.s;
    }
    if (this.session) this.store.put('session', this.session);
    if (this.ready) { this.store.put('failures', 0); this.store.put('reconnectAt', 0); }
  }
}
