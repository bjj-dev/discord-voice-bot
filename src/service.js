import { parseKoreanTime, koreanTime, escapeMarkdown, isManager } from './time.js';
import { customMentions, chooseGreeting } from './greetings.js';

const noMentions = { parse: [] };
const reply = (content) => ({ type: 4, data: { content, flags: 64, allowed_mentions: noMentions } });
export class BotService {
  constructor(store, env) { this.store = store; this.env = env; }
  config() {
    return { channel: this.env.TEXT_CHANNEL_ID, join: true, leave: false, move: false,
      cooldown: 30, ...this.store.get('config', {}) };
  }
  kakaoEnabled() {
    return this.env.KAKAO_ENABLED === 'true' && Boolean(this.env.KAKAO_BOT_TOKEN && this.env.KAKAO_BOT_GROUP_KEY);
  }
  queue(id, content, channel, due, { meeting = null, roles = [], users = [], plain = content, expires } = {}) {
    this.store.addJob({ id: `${id}:discord`, target: 'discord', channel, due, meeting, expires,
      payload: { content, allowed_mentions: { parse: [], roles, users } } });
    if (this.kakaoEnabled()) this.store.addJob({ id: `${id}:kakao`, target: 'kakao', channel: 'configured-group', due, meeting, expires,
      payload: { text: plain } });
  }
  dispatch(type, data, eventId, now = Date.now()) {
    if (type === 'GUILD_CREATE' && data.id === this.env.DISCORD_GUILD_ID) {
      this.store.baseline(data.voice_states ?? []);
      this.store.put('channels', Object.fromEntries((data.channels ?? []).map((c) => [c.id, c.name])));
      this.store.put('baselineReady', true);
    }
    if (type === 'GUILD_DELETE' && data.id === this.env.DISCORD_GUILD_ID) this.store.put('baselineReady', false);
    if (['CHANNEL_CREATE', 'CHANNEL_UPDATE', 'CHANNEL_DELETE'].includes(type) && data.guild_id === this.env.DISCORD_GUILD_ID) {
      const channels = this.store.get('channels', {});
      if (type === 'CHANNEL_DELETE') delete channels[data.id]; else channels[data.id] = data.name;
      this.store.put('channels', channels);
    }
    if (type !== 'VOICE_STATE_UPDATE' || data.guild_id !== this.env.DISCORD_GUILD_ID) return;
    if (!this.store.get('baselineReady', false)) return;
    const before = this.store.voice(data.user_id);
    const after = data.channel_id;
    if (before === after) return; // mute/deafen/camera changes are not joins
    const kind = !before && after ? 'join' : before && !after ? 'leave' : 'move';
    const config = this.config();
    const last = this.store.get(`last:${data.user_id}`, {});
    if (config[kind] && config.channel && !data.member?.user?.bot &&
        (last[kind] === undefined || now - last[kind] >= config.cooldown * 1000)) {
      const name = data.member?.nick || data.member?.user?.global_name || data.member?.user?.username || data.user_id;
      const channels = this.store.get('channels', {});
      const target = channels[after || before] || '음성방';
      const greeting = kind === 'join' ? chooseGreeting(
        this.store.get(`greeting:${data.user_id}`, customMentions[data.user_id]), last.greeting) : last.greeting;
      let plain;
      if (kind === 'join') plain = `📢 ${name}님이 [${target}] 채널에 입장했습니다!\n${greeting}`;
      else if (kind === 'leave') plain = `👋 ${name}님이 [${target}] 채널에서 나갔습니다.`;
      else plain = `🔀 ${name}님이 [${channels[before] || '음성방'}] → [${target}] 채널로 이동했습니다.`;
      this.queue(`voice:${eventId}`, escapeMarkdown(plain), config.channel, now, { plain });
      this.store.put(`last:${data.user_id}`, { ...last, [kind]: now, greeting });
    }
    this.store.setVoice(data.user_id, after);
  }
  command(interaction, status, now = Date.now()) {
    if (interaction.guild_id !== this.env.DISCORD_GUILD_ID || !interaction.member) return reply('이 서버에서는 사용할 수 없습니다.');
    const cached = this.store.get(`interaction:${interaction.id}`);
    if (cached) return cached.response;
    let result;
    try { result = this.execute(interaction, status, now); }
    catch (error) { result = reply(error.message); }
    this.store.put(`interaction:${interaction.id}`, { response: result, expires: now + 15 * 60_000 });
    return result;
  }
  execute(i, status, now) {
    const manager = isManager(i.member.permissions);
    const creator = i.member.user.id;
    const data = i.data;
    const options = Object.fromEntries((data.options ?? []).map((o) => [o.name, o.value]));
    if (data.name === '상태') {
      const failed = this.store.rows(`SELECT COUNT(*) AS count FROM jobs WHERE status='failed'`)[0].count;
      return reply(`연결: ${status.ready ? '정상' : '연결 중 또는 연결 끊김'}\n예정 약속: ${this.store.meetings(i.guild_id, now).length}개\n최근 7일 전송 실패: ${failed}건\n카카오톡: ${this.kakaoEnabled() ? '설정됨' : '사용 안 함'}`);
    }
    if (data.name === '알림설정') {
      if (!manager) throw new Error('서버 관리 권한이 필요합니다.');
      const channel = data.resolved?.channels?.[options.채널];
      if (!channel || ![0, 5].includes(channel.type)) throw new Error('텍스트 채널을 선택해 주세요.');
      const config = this.config();
      config.channel = options.채널;
      for (const [ko, en] of [['입장', 'join'], ['퇴장', 'leave'], ['이동', 'move'], ['재입장제한', 'cooldown']])
        if (options[ko] !== undefined) config[en] = options[ko];
      this.store.put('config', config);
      return reply(`알림 채널을 <#${config.channel}>로 설정했습니다. 입장 ${config.join ? '켬' : '끔'}, 퇴장 ${config.leave ? '켬' : '끔'}, 이동 ${config.move ? '켬' : '끔'}`);
    }
    if (data.name === '환영멘트') {
      if (!manager) throw new Error('서버 관리 권한이 필요합니다.');
      if (options.내용) this.store.put(`greeting:${options.대상}`, options.내용);
      else this.store.put(`greeting:${options.대상}`, null);
      return reply(options.내용 ? '개인별 환영 멘트를 저장했습니다.' : '개인별 멘트를 해제했습니다. 랜덤 멘트가 사용됩니다.');
    }
    if (data.name !== '약속') throw new Error('알 수 없는 명령어입니다.');
    const sub = data.options?.[0];
    const opts = Object.fromEntries((sub?.options ?? []).map((o) => [o.name, o.value]));
    if (sub?.name === '목록') {
      const meetings = this.store.meetings(i.guild_id, now);
      return reply(meetings.length ? meetings.map((m) => `\`${m.id}\` · ${koreanTime(m.at)} · ${escapeMarkdown(m.title.slice(0, 16))}${m.title.length > 16 ? '…' : ''}`).join('\n') : '예정된 약속이 없습니다.');
    }
    if (sub?.name === '취소') {
      const m = this.store.meeting(opts.번호);
      if (!m || m.guild !== i.guild_id || m.status !== 'active' || m.at <= now) throw new Error('취소할 예정 약속을 찾을 수 없습니다.');
      if (m.creator !== creator && !manager) throw new Error('본인이 만든 약속만 취소할 수 있습니다.');
      if (!this.store.cancelMeeting(m.id)) throw new Error('알림을 발송 중입니다. 잠시 후 상태를 확인해 주세요.');
      return reply(`약속 \`${m.id}\`를 취소했습니다.`);
    }
    if (sub?.name !== '등록') throw new Error('약속 등록·목록·취소 중에서 선택해 주세요.');
    const title = String(opts.내용 ?? '').trim();
    if (!title || title.length > 120) throw new Error('약속 내용은 1~120자로 입력해 주세요.');
    const at = parseKoreanTime(String(opts.시간 ?? ''), now);
    const active = this.store.meetings(i.guild_id, now);
    if (active.length >= 20) throw new Error('예정 약속은 서버당 20개까지 등록할 수 있습니다.');
    if (!manager && active.filter((m) => m.creator === creator).length >= 5) throw new Error('개인별 예정 약속은 5개까지 등록할 수 있습니다.');
    const role = opts.대상역할;
    if (role && (role === i.guild_id || !data.resolved?.roles?.[role] || !data.resolved.roles[role].mentionable))
      throw new Error('@everyone 역할은 사용할 수 없습니다. 멘션 가능한 역할만 지정해 주세요.');
    const channel = i.channel;
    if (channel && ![0, 5].includes(channel.type)) throw new Error('약속은 일반 텍스트 채널에서 등록해 주세요.');
    // Check the app's effective channel permissions, not the invoking user's permissions.
    const appPermissions = BigInt(i.app_permissions ?? '0');
    if (!(appPermissions & 8n) && (appPermissions & 3072n) !== 3072n) throw new Error('이 채널에서 봇의 채널 보기·메시지 보내기 권한을 허용해 주세요.');
    const advance = opts.미리알림 ?? 10;
    if (!Number.isInteger(advance) || advance < 0 || advance > 1440) throw new Error('미리 알림은 0~1440분으로 입력해 주세요.');
    const id = i.id; // Discord interaction IDs are unique and safe under retries.
    this.store.addMeeting({ id, guild: i.guild_id, creator, channel: i.channel_id, title, at });
    const targets = role ? `<@&${role}>` : `<@${creator}>`;
    const mentions = { meeting: id, roles: role ? [role] : [], users: role ? [] : [creator] };
    const plain = `⏰ 약속 시간입니다! [${title}]\n디스코드 음성방에 접속해 주세요. (${koreanTime(at)})`;
    this.queue(`meeting:${id}:due`, `${targets} ⏰ **약속 시간입니다!**\n${escapeMarkdown(title)}\n디스코드 음성방에 접속해 주세요.`, i.channel_id, at, { ...mentions, plain });
    const preAt = at - advance * 60_000;
    if (advance > 0 && preAt > now) this.queue(`meeting:${id}:advance`, `${targets} 🔔 ${advance}분 뒤 약속입니다: ${escapeMarkdown(title)}`,
      i.channel_id, preAt, { ...mentions, expires: at, plain: `🔔 ${advance}분 뒤 약속입니다: ${title} (${koreanTime(at)})` });
    return reply(`약속을 등록했습니다.\n${koreanTime(at)} (한국 시간) · ${escapeMarkdown(title)}\n알림: <#${i.channel_id}> · ${targets}\n취소 번호: \`${id}\`${advance > 0 && preAt <= now ? '\n미리 알림 시간은 지나서 정시 알림만 보냅니다.' : ''}`);
  }
  cleanup(now) {
    for (const row of this.store.rows(`SELECT key,value FROM kv WHERE key LIKE 'interaction:%'`))
      if (JSON.parse(row.value).expires < now) this.store.delete(row.key);
    this.store.cleanup(now);
  }
}
