const DAY = 86_400_000;
const OFFSET = 9 * 3_600_000;
export function parseKoreanTime(value, now = Date.now()) {
  const text = value.trim();
  let day = new Date(now + OFFSET).toISOString().slice(0, 10);
  let match, time, explicit = false;
  if ((match = /^(오늘|내일)?\s*(\d{1,2}):(\d{2})$/.exec(text))) {
    if (match[1] === '내일') day = new Date(now + OFFSET + DAY).toISOString().slice(0, 10);
    time = `${match[2].padStart(2, '0')}:${match[3]}`;
    explicit = Boolean(match[1]);
  } else if ((match = /^(\d{4}-\d{2}-\d{2})[ T](\d{1,2}):(\d{2})$/.exec(text))) {
    day = match[1]; time = `${match[2].padStart(2, '0')}:${match[3]}`; explicit = true;
  } else throw new Error('시간은 21:00, 내일 21:00 또는 2026-12-01 21:00 형식으로 입력해 주세요. (한국 시간)');
  const iso = `${day}T${time}:00`;
  let at = Date.parse(`${iso}+09:00`);
  if (!Number.isFinite(at) || new Date(at + OFFSET).toISOString().slice(0, 19) !== iso)
    throw new Error('존재하지 않는 날짜 또는 시간입니다.');
  if (!explicit && at <= now) at += DAY;
  if (at <= now) throw new Error('이미 지난 시간입니다.');
  if (at > now + 366 * DAY) throw new Error('약속은 1년 이내로 등록해 주세요.');
  return at;
}
export function koreanTime(at) {
  return new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', dateStyle: 'medium', timeStyle: 'short' }).format(new Date(at));
}
export const escapeMarkdown = (s) => String(s).replace(/[\\*_`~|>\[\]]/g, '\\$&');
export const isManager = (permissions) => (BigInt(permissions ?? '0') & (8n | 32n)) !== 0n;
