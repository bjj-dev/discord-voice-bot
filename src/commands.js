const str = (name, description, required = false, extra = {}) => ({ type: 3, name, description, required, ...extra });
const sub = (name, description, options = []) => ({ type: 1, name, description, options });
export const commands = [
  { name: '약속', description: '한국 시간으로 약속 알림을 관리합니다.', options: [
    sub('등록', '약속 시간에 이 채팅방으로 접속 알림을 보냅니다.', [
      str('시간', '21:00 / 내일 21:00 / 2026-12-01 21:00', true),
      str('내용', '예: 같이 게임하기', true, { max_length: 120 }),
      { type: 8, name: '대상역할', description: '알림을 받을 역할 (선택)', required: false },
      { type: 4, name: '미리알림', description: '몇 분 전에 한 번 더 알릴까요? 기본 10분, 0이면 끔', min_value: 0, max_value: 1440, required: false }
    ]),
    sub('목록', '예정된 약속과 취소용 ID를 확인합니다.'),
    sub('취소', '본인 약속을 취소합니다. 관리자는 다른 약속도 취소할 수 있습니다.', [str('번호', '목록에 표시된 약속 ID', true)])
  ] },
  { name: '알림설정', description: '음성방 알림 설정 (서버 관리 권한 필요)', default_member_permissions: '32', options: [
    { type: 7, name: '채널', description: '입장 알림을 보낼 텍스트 채널', required: true, channel_types: [0, 5] },
    { type: 5, name: '입장', description: '입장 알림 사용', required: false },
    { type: 5, name: '퇴장', description: '퇴장 알림 사용', required: false },
    { type: 5, name: '이동', description: '채널 이동 알림 사용', required: false },
    { type: 4, name: '재입장제한', description: '같은 사용자의 반복 알림을 막는 초 단위 간격', min_value: 0, max_value: 3600, required: false }
  ] },
  { name: '환영멘트', description: '사용자별 환영 멘트를 설정합니다.', default_member_permissions: '32', options: [
    { type: 6, name: '대상', description: '멘트를 지정할 사용자', required: true },
    str('내용', '지정할 멘트. 생략하면 개인 멘트를 삭제합니다.', false, { max_length: 200 })
  ] },
  { name: '상태', description: '디스코드 연결과 약속 전송 상태를 확인합니다.' }
];
