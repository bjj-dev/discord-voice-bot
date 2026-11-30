import { commands } from '../src/commands.js';
const { BOT_TOKEN, DISCORD_APPLICATION_ID, DISCORD_GUILD_ID } = process.env;
if (![BOT_TOKEN, DISCORD_APPLICATION_ID, DISCORD_GUILD_ID].every(Boolean))
  throw new Error('.dev.vars에 BOT_TOKEN, DISCORD_APPLICATION_ID, DISCORD_GUILD_ID를 설정해 주세요.');
const response = await fetch(`https://discord.com/api/v10/applications/${DISCORD_APPLICATION_ID}/guilds/${DISCORD_GUILD_ID}/commands`, {
  method: 'PUT', headers: { Authorization: `Bot ${BOT_TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify(commands)
});
if (!response.ok) throw new Error(`명령어 등록 실패: HTTP ${response.status}`);
console.log(`서버에 명령어 ${commands.length}개를 등록했습니다.`);
