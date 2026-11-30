# Discord 음성방 알림 봇 — Cloudflare Workers

Cloudflare Workers와 **SQLite 기반 Durable Object 하나**로 디스코드 Gateway 연결, 음성방 입장 알림, 약속 알림을 처리합니다. Express 서버나 별도 keep-alive 사이트가 필요하지 않습니다. 기존 개인별·랜덤 환영 멘트는 유지합니다.

## 제공 기능

| 명령어 | 사용 예 | 동작 |
|---|---|---|
| `/약속 등록` | `시간:내일 21:00 내용:같이 게임하기` | 명령을 입력한 텍스트 채널에 기본 10분 전·약속 시간 알림 |
| `/약속 등록` | `시간:2026-12-05 20:30 내용:레이드 대상역할:@레이드 미리알림:30` | 멘션 가능한 지정 역할에 30분 전·정시 알림 |
| `/약속 목록` | | 예정 약속 20개까지 표시 |
| `/약속 취소` | `번호:목록에 표시된 ID` | 본인 약속 취소. 서버 관리자는 다른 약속도 취소 가능 |
| `/알림설정` | `채널:#입장알림 입장:참 퇴장:거짓 이동:참 재입장제한:30` | 음성방 알림 설정. 서버 관리 권한 필요 |
| `/환영멘트` | `대상:@친구 내용:어서오세요!` | 개인별 환영 멘트 저장. 내용 생략 시 랜덤 멘트 사용 |
| `/상태` | | 디스코드 연결 상태, 예정 약속 수, 최근 전송 실패 건수 확인 |

시간은 모두 **Asia/Seoul(한국 시간)**입니다. `21:00`이 이미 지났으면 다음 날 21시, `오늘 21:00`이 지났으면 오류를 반환합니다. `미리알림:0`은 사전 알림을 끕니다. 대상 역할을 생략하면 등록한 사람을 멘션합니다. `@everyone`·`@here` 등 본문에 입력한 멘션은 발동하지 않으며, 지정된 대상만 알립니다.

기본값은 입장 알림만 켜짐, 퇴장·이동 알림 꺼짐, 재입장 알림 간격 30초입니다. 약속은 서버당 최대 20개, 일반 사용자는 본인 약속 최대 5개입니다. 한 개의 디스코드 서버만 허용합니다.

일반 입장 멘트는 기존 18개를 포함해 총 60개이며, 기본 개인 환영 멘트도 여러 버전 중에서 선택됩니다. 같은 사용자에게 직전에 보낸 멘트는 다음 입장 때 제외하며, 재시작 후에도 이 기록이 유지됩니다. `/환영멘트`로 직접 지정한 문구는 고정으로 우선 적용됩니다. 랜덤 멘트로 되돌리려면 `/환영멘트 대상:@사용자`처럼 내용을 생략하세요.

## 설치 및 배포

### 1. Discord 준비

Discord Developer Portal의 기존 애플리케이션에서 다음 값을 준비합니다. 토큰은 저장소·채팅에 올리지 않습니다.

- `BOT_TOKEN`: Bot 탭의 봇 토큰
- `DISCORD_APPLICATION_ID`: General Information의 Application ID
- `DISCORD_PUBLIC_KEY`: General Information의 Public Key
- `DISCORD_GUILD_ID`: 사용할 서버 ID (Discord 개발자 모드에서 ID 복사)

서버에 봇을 설치할 때 `bot`, `applications.commands` 범위를 선택하고, 알림을 보낼 채널의 **채널 보기·메시지 보내기** 권한을 허용합니다. **Message Content, Server Members 같은 privileged intent는 필요하지 않습니다.**

### 2. 로컬 설정과 명령어 등록

Node.js 22.12 이상을 사용합니다. 테스트의 `node:sqlite`는 Node.js 24에서 검증했습니다.

```sh
npm ci
# .dev.vars.example을 .dev.vars로 복사한 뒤 실제 값을 입력
npm run commands
```

명령어 등록은 해당 서버에 이 프로젝트의 명령어 목록 전체를 설정합니다. 같은 애플리케이션에 다른 서버 명령어가 있으면 `src/commands.js`에 합친 뒤 실행하세요. 개발용 토큰으로 로컬 봇과 운영 봇을 동시에 켜지 마세요.

### 3. Cloudflare 설정

Cloudflare 계정의 Workers Free 플랜에서 SQLite 기반 Durable Objects를 사용합니다. 유료 플랜으로 바꿀 필요 없이 시작할 수 있지만 무료 한도를 지켜야 합니다.

```sh
npx wrangler login
npx wrangler secret put BOT_TOKEN
npx wrangler secret put DISCORD_PUBLIC_KEY
npx wrangler secret put DISCORD_APPLICATION_ID
npx wrangler secret put DISCORD_GUILD_ID
npx wrangler secret put ADMIN_SECRET
npm run deploy
```

`ADMIN_SECRET`은 32자 이상의 무작위 값으로 설정합니다. 로컬 `.dev.vars`와 Cloudflare Secrets는 별개이므로 운영 값도 각각 등록해야 합니다. `wrangler.jsonc`의 `TEXT_CHANNEL_ID`는 기존 알림 채널을 유지하며, 배포 후 `/알림설정`으로 바꿀 수 있습니다.

기존 Cloudflare 계정에 같은 이름의 Worker가 있다면 `wrangler.jsonc`의 `name`을 고유한 이름으로 변경하세요. Durable Object 클래스 이름·마이그레이션·싱글턴 이름은 기존 저장소를 이어 쓰는 키이므로 운영 후 임의 변경하지 마세요.

### 4. Discord HTTP 명령어 연결

배포된 Worker 주소가 `https://discord-voice-bot.YOUR-SUBDOMAIN.workers.dev`라면, Discord General Information의 **Interactions Endpoint URL**을 다음 값으로 설정합니다.

```text
https://discord-voice-bot.YOUR-SUBDOMAIN.workers.dev/interactions
```

Discord가 서명을 붙인 PING 요청을 보내 검증합니다. 공개키가 틀리면 검증에 실패합니다. 일반 웹브라우저에서 해당 주소를 여는 것은 명령어 테스트가 아닙니다.

배포 후 최대 5분 이내 Cron Trigger가 Gateway를 시작합니다. 즉시 시작하거나 인증 오류 수정 후 차단 상태를 해제하려면 아래 관리 API를 사용합니다.

```sh
curl -X POST https://YOUR-WORKER.workers.dev/admin/start \
  -H "Authorization: Bearer YOUR_ADMIN_SECRET"
curl https://YOUR-WORKER.workers.dev/admin/status \
  -H "Authorization: Bearer YOUR_ADMIN_SECRET"
```

토큰을 URL 쿼리 문자열에 넣지 마세요. `/health`는 Discord READY 상태·heartbeat 확인 결과에 따라 200 또는 503을 반환합니다. `/` 응답은 서비스 안내일 뿐, 봇 로그인 성공을 의미하지 않습니다.

### 5. 이전 완료 확인

1. **기존 Render 봇을 중지한 뒤** Cloudflare Gateway를 시작합니다. 같은 토큰으로 두 배포가 동시에 실행되면 알림이 중복될 수 있습니다.
2. `/상태`가 정상인지 확인하고 음성방 입장·퇴장·이동을 각각 테스트합니다.
3. 2~3분 뒤 약속을 등록하고 알림 채널·대상 멘션을 확인합니다.
4. 약속 등록 후 Worker를 재배포해 저장된 약속이 유지되는지 확인합니다.
5. Cloudflare 로그와 Usage를 24~48시간 확인합니다. 실계정 토큰·서버 접근 없이 수행한 자동 테스트만으로 운영 검증이 끝나지는 않습니다.

## 재연결·알림 신뢰성

- Gateway heartbeat·ACK 감시, 연결 실패 시 지수 backoff, 세션·sequence 저장과 RESUME 복구를 사용합니다. 로그인 인증·intent 오류는 무한 재시도하지 않고 상태에 표시합니다.
- 초기 연결 때 이미 음성방에 있는 사람은 입장 알림을 보내지 않습니다. 음소거·카메라 변경도 입장으로 취급하지 않습니다.
- Durable Object Alarm 하나에 다음 전송 시각과 연결 점검을 함께 예약합니다. 5분 주기 Cron은 객체가 재시작돼도 다시 시작할 수 있게 하는 보조 감시입니다.
- 약속과 전송 대기열을 저장합니다. 전송 직전에 작업을 선점해 동시 발송을 막고, 429·서버 오류는 제한적으로 재시도합니다. 403 등 영구 오류는 `/상태`의 실패 건수와 로그에서 확인합니다.
- Discord의 안정적인 nonce로 짧은 시간 내 재전송 중복을 줄입니다. 외부 API 전송 성공 직후 프로세스가 중단되는 경계에서는 **완전한 exactly-once 발송을 보장하지 않습니다.** Kakao API에는 이 코드가 사용할 수 있는 동등한 nonce가 없어 재시도 시 중복 가능성이 있습니다.
- 오래된 음성 알림은 5분 후, 사전 알림은 약속 시간이 지나면 폐기합니다. 정시 약속 알림은 장애 복구 후 최대 6시간까지 재시도합니다. 네트워크 장애·플랫폼 제한이 있으면 예정 시각보다 늦거나 누락될 수 있습니다.
- 전송 기록·지난 약속·상호작용 중복 방지 기록은 주기적으로 정리합니다.

## 무료 한도

Discord Gateway는 **외부로 연결하는 WebSocket**이므로 Cloudflare WebSocket Hibernation의 적용 대상이 아닙니다. 객체 하나를 24시간 실행하면 공식 128 MB 계산 기준으로 하루 약 **11,059 GB-s**이며, 현재 무료 duration 한도 13,000 GB-s/day 안에 들어갑니다. 요청·SQL·저장소·Workers 무료 한도는 별도로 적용되며 계정 내 다른 Worker 사용량도 확인해야 합니다. 테스트용 상시 객체를 여러 개 만들면 이 예상과 달라집니다.

이 구현은 Cloudflare 런타임이 객체를 교체하거나 연결을 끊을 수 있다는 전제로 재접속을 구현합니다. 서버의 무중단 실행이나 앞으로의 무료 정책을 보장하는 것은 아닙니다.

- [Durable Objects 요금](https://developers.cloudflare.com/durable-objects/platform/pricing/)
- [객체 수명과 재시작](https://developers.cloudflare.com/durable-objects/concepts/durable-object-lifecycle/)
- [WebSocket Hibernation의 outgoing 연결 제한](https://developers.cloudflare.com/durable-objects/examples/websocket-hibernation-server/)

## 카카오톡 선택 연동

기본값은 **꺼짐**입니다. 일반 카카오톡 메시지 API의 '나에게 보내기/친구에게 보내기' 대신, **카카오톡 봇 API의 그룹 메시지 전송**을 사용하도록 준비했습니다. 이 기능은 **카카오 제휴 심사 승인, 봇 생성, 목표 그룹채팅방 초대와 그룹 키 확보**가 필요합니다. 일반 REST API 키만 입력해서 임의 단체방으로 보내는 기능이 아닙니다.

승인·초대 후 `wrangler.jsonc`의 `KAKAO_ENABLED`를 `true`로 바꾸고 다음 Secrets를 등록합니다.

```sh
npx wrangler secret put KAKAO_BOT_TOKEN
npx wrangler secret put KAKAO_BOT_GROUP_KEY
npm run deploy
```

활성화하면 사용 중인 음성방 알림과 약속 알림을 **설정된 카카오 그룹 한 곳에도 전달**합니다. 해당 그룹 참여자에게 디스코드 닉네임·음성방 이름·약속 내용이 공유된다는 점을 먼저 안내하세요. Discord와 Kakao 발송은 별도 작업으로 처리하므로 한쪽 실패가 다른 쪽의 성공 기록을 취소하지 않습니다. 카카오 그룹 키는 공식 봇 이벤트/설정 절차에서 확보해야 하며, 이 저장소에는 카카오 봇 웹훅 수신·초대 자동화는 포함하지 않습니다.

공식 문서 기준 선제 발송 쿼터는 일 1,000건이며 정책·권한 변경 가능성이 있습니다. 실계정 승인 전에는 모의 API 테스트만 수행할 수 있습니다. PC 카카오톡 화면 자동 조작이나 비공식 프로토콜은 이 구현에 사용하지 않습니다.

- [카카오톡 봇 이용 안내·제휴 신청·지원 채팅방·쿼터](https://developers.kakao.com/docs/ko/bot/common)
- [그룹채팅방 메시지 전송 API](https://developers.kakao.com/docs/ko/bot/rest-api#send-message)
- [기존 카카오톡 메시지 API의 목적과 제약](https://developers.kakao.com/docs/ko/kakaotalk-message/common)

## 검증

```sh
npm test
npm run build
npm run test:runtime
```

자동 테스트는 시간 해석, 약속 저장·취소·권한, 입장 오탐·중복, 전송 선점·재시도, Kakao 장애 격리, 요청 서명과 Gateway RESUME를 확인합니다. `npm run build`는 실제 배포 없이 Wrangler 번들링만 확인합니다.

## 다음 기능 후보

1. 약속 참가·불참 버튼과 최소 인원 모집
2. 매주 같은 요일·시간의 반복 약속
3. 이미 음성방에 있는 참가자를 제외하고 미접속자만 알림
4. 야간 알림 금지 시간과 카카오톡 알림 모아 보내기
5. 음성방 이용시간·주간 통계 (기록 보관기간과 공개 범위를 함께 설정)
