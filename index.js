// Roster bot for Bulgarian Alliance - EU PvP
// Keeps an always-up-to-date list of members (class / spec / interests) in one channel.
require('dotenv').config();
const { Client, GatewayIntentBits, Events, Partials } = require('discord.js');

const TOKEN = process.env.DISCORD_TOKEN;
const GUILD_ID = process.env.GUILD_ID;
const CHANNEL_ID = process.env.ROSTER_CHANNEL_ID;
const LOG_CHANNEL_ID = process.env.LOG_CHANNEL_ID; // #bot-log: DM history (also used as the bot's memory)
const OFFICERS_CHANNEL_ID = process.env.OFFICERS_CHANNEL_ID; // weekly report goes here
const ROLES_CHANNEL_ID = process.env.ROLES_CHANNEL_ID;
const MODE = process.env.MODE || 'update'; // 'update' (every 10 min) or 'report' (weekly)
// Only DM people who joined after this moment (ISO date). Empty = everyone.
const DM_SINCE = process.env.DM_SINCE ? new Date(process.env.DM_SINCE).getTime() : 0;
const BNET_ID = process.env.BNET_CLIENT_ID;
const BNET_SECRET = process.env.BNET_CLIENT_SECRET;
const WOW_GUILD = process.env.WOW_GUILD_SLUG; // e.g. "bulgarian-alliance"
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

if (!TOKEN || !GUILD_ID || !CHANNEL_ID) {
  console.error('Missing DISCORD_TOKEN, GUILD_ID or ROSTER_CHANNEL_ID in environment.');
  process.exit(1);
}

// Role names exactly as they are in the server. Emoji prefixes are ignored when matching.
const CLASSES = [
  { name: 'Warrior', icon: '🪓' },
  { name: 'Paladin', icon: '🔨' },
  { name: 'Hunter', icon: '🏹' },
  { name: 'Rogue', icon: '🗡️' },
  { name: 'Priest', icon: '✨' },
  { name: 'Shaman', icon: '⚡' },
  { name: 'Mage', icon: '🔮' },
  { name: 'Warlock', icon: '💀' },
  { name: 'Druid', icon: '🐻' },
];
const SPECS = [
  { name: 'Tank', icon: '🛡️' },
  { name: 'Healer', icon: '💚' },
  { name: 'DPS', icon: '⚔️' },
];
const INTERESTS = ['PvP', 'Raider', 'Casual', 'Hybrid'];

const MAX_MSG = 1900; // Discord limit is 2000; keep a margin

// Strip emoji / symbols so "🛡️ Tank" matches "Tank".
const clean = (s) => s.replace(/[^\p{L}\p{N}\s-]/gu, '').trim().toLowerCase();

function rolesOf(member, list) {
  const names = member.roles.cache.map((r) => clean(r.name));
  return list.filter((item) => names.includes(clean(typeof item === 'string' ? item : item.name)));
}

function buildRoster(guild, nickCheck) {
  const members = guild.members.cache
    .filter((m) => !m.user.bot)
    .sort((a, b) => a.displayName.localeCompare(b.displayName));

  const verified = nickCheck ? nickCheck.okIds : new Set();
  const rows = members.map((m) => ({
    name: m.displayName + (verified.has(m.id) ? ' ✅' : ''),
    classes: rolesOf(m, CLASSES),
    specs: rolesOf(m, SPECS),
    interests: rolesOf(m, INTERESTS),
  }));

  const complete = rows.filter((r) => r.classes.length && r.specs.length && r.interests.length);
  const incomplete = rows.filter((r) => !(r.classes.length && r.specs.length && r.interests.length));

  const count = (list, key) =>
    list.map((x) => {
      const n = rows.filter((r) => r[key].some((y) => (y.name || y) === (x.name || x))).length;
      return `${x.icon ? x.icon + ' ' : ''}${x.name || x}: **${n}**`;
    }).join(' · ');

  const lines = [];
  const now = Math.floor(Date.now() / 1000);
  lines.push(`# 📋 Ростер на гилдията`);
  lines.push(`Членове: **${rows.length}** · с избрани роли: **${complete.length}** · обновено <t:${now}:R>`);
  lines.push('');
  lines.push(`**Специализации:** ${count(SPECS, 'specs')}`);
  lines.push(`**Интереси:** ${count(INTERESTS, 'interests')}`);
  lines.push(`**Класове:** ${count(CLASSES, 'classes')}`);
  if (nickCheck) lines.push('✅ = никът съвпада с герой в гилдията (име, фамилия и клас)');
  lines.push('');

  // Group by first chosen class (players with alts appear under their first class, alts listed after the name)
  for (const cls of CLASSES) {
    const inClass = complete.filter((r) => r.classes[0].name === cls.name);
    if (!inClass.length) continue;
    lines.push(`## ${cls.icon} ${cls.name} (${inClass.length})`);
    for (const r of inClass) {
      const alts = r.classes.slice(1).map((c) => c.name);
      const specs = r.specs.map((s) => `${s.icon} ${s.name}`).join(', ');
      lines.push(
        `• **${r.name}** — ${specs} · ${r.interests.join(', ')}${alts.length ? ` · алтове: ${alts.join(', ')}` : ''}`
      );
    }
    lines.push('');
  }

  if (incomplete.length) {
    lines.push(`## ❔ Не са избрали всичко (${incomplete.length})`);
    for (const r of incomplete) {
      const missing = [
        !r.classes.length && 'клас',
        !r.specs.length && 'специализация',
        !r.interests.length && 'интереси',
      ].filter(Boolean);
      lines.push(`• ${r.name} — липсва: ${missing.join(', ')}`);
    }
  }

  if (nickCheck) {
    lines.push('');
    lines.push(`## 🎮 Ник срещу играта — съвпадат: ${nickCheck.ok}, за проверка: ${nickCheck.problems.length}`);
    lines.push(...nickCheck.problems);
    if (nickCheck.notInDiscord.length) {
      const list = nickCheck.notInDiscord.slice(0, 40).join(', ');
      const more = nickCheck.notInDiscord.length > 40 ? ` … и още ${nickCheck.notInDiscord.length - 40}` : '';
      lines.push(`**В гилдията, но не са в Discord (${nickCheck.notInDiscord.length}):** ${list}${more}`);
    }
  }

  return lines;
}

// Split lines into chunks under MAX_MSG characters.
function chunk(lines) {
  const out = [];
  let cur = '';
  for (const line of lines) {
    if ((cur + '\n' + line).length > MAX_MSG) {
      out.push(cur);
      cur = line;
    } else {
      cur = cur ? cur + '\n' + line : line;
    }
  }
  if (cur) out.push(cur);
  return out;
}

// ---------- Nickname check against the in-game guild roster (Battle.net API, WoW Forever) ----------

const CLASS_BY_ID = { 1: 'Warrior', 2: 'Paladin', 3: 'Hunter', 4: 'Rogue', 5: 'Priest', 7: 'Shaman', 8: 'Mage', 9: 'Warlock', 11: 'Druid' };
const norm = (s) =>
  String(s || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N} ]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

async function fetchGuildRoster() {
  if (!BNET_ID || !BNET_SECRET || !WOW_GUILD) return null;
  const tokRes = await fetch('https://oauth.battle.net/token', {
    method: 'POST',
    headers: {
      Authorization: 'Basic ' + Buffer.from(`${BNET_ID}:${BNET_SECRET}`).toString('base64'),
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: 'grant_type=client_credentials',
  });
  if (!tokRes.ok) throw new Error(`Battle.net token: HTTP ${tokRes.status}`);
  const { access_token } = await tokRes.json();

  const url = `https://eu.api.blizzard.com/data/wow/guild/${encodeURIComponent(WOW_GUILD)}/roster?namespace=profile-forever-eu&locale=en_GB`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${access_token}` } });
  if (!res.ok) throw new Error(`Guild roster: HTTP ${res.status}`);
  const data = await res.json();
  const members = (data.members || []).map((x) => {
    const c = x.character || {};
    const surname = typeof c.surname === 'string' ? c.surname : c.surname?.name || '';
    return {
      first: c.name || '',
      full: [c.name, surname].filter(Boolean).join(' '),
      cls: CLASS_BY_ID[c.playable_class?.id] || null,
    };
  });
  if (members.length) console.log(`guild roster: ${members.length} characters (fields: ${Object.keys(data.members[0].character || {}).join(', ')})`);
  return members;
}

// Compare every Discord member's server nickname with the guild roster.
function checkNicknames(guild, roster) {
  const byFull = new Map();
  const byFirst = new Map();
  for (const ch of roster) {
    byFull.set(norm(ch.full), ch);
    const k = norm(ch.first);
    byFirst.set(k, byFirst.has(k) ? 'many' : ch);
  }
  const used = new Set();
  const problems = [];
  const renames = []; // { member, ch } — nickname is only the first name of a unique character
  let ok = 0;
  const okIds = new Set();
  for (const m of guild.members.cache.values()) {
    if (m.user.bot) continue;
    const nick = norm(m.displayName);
    let ch = byFull.get(nick);
    let partial = false;
    if (!ch) {
      const f = byFirst.get(nick.split(' ')[0]);
      if (f && f !== 'many') (ch = f), (partial = true);
    }
    if (!ch) {
      problems.push(`• ❌ **${m.displayName}** — няма такъв герой в гилдията`);
      continue;
    }
    used.add(ch);
    const chosen = rolesOf(m, CLASSES).map((c) => c.name);
    if (ch.cls && chosen.length && !chosen.includes(ch.cls)) {
      problems.push(`• ⚠️ **${m.displayName}** — героят ${ch.full} е **${ch.cls}**, а в Discord: ${chosen.join(', ')}`);
    } else if (partial) {
      if (nick === norm(ch.first)) renames.push({ member: m, ch });
      problems.push(`• ⚠️ **${m.displayName}** — само първото име съвпада (в играта: ${ch.full})`);
    } else ok++, okIds.add(m.id);
  }
  const notInDiscord = roster.filter((c) => !used.has(c)).map((c) => c.full);
  return { ok, okIds, problems, notInDiscord, renames };
}

// Rename "Azshron" -> "Azshron Farstrider" and tell the member why. Returns how many were renamed.
const GM_CONTACT = process.env.GM_CONTACT || 'GM-а или някой от офицерите';
async function autoRename(guild, renames) {
  const logChannel = LOG_CHANNEL_ID ? await client.channels.fetch(LOG_CHANNEL_ID) : null;
  const log = (text) => logChannel?.send({ content: text, allowedMentions: { parse: [] } }).catch(() => {});
  let done = 0;
  for (const { member, ch } of renames.slice(0, 10)) {
    const oldNick = member.displayName;
    const newNick = ch.full.slice(0, 32);
    if (!member.manageable) continue; // owner or higher role — stays in the report for a manual fix
    try {
      await member.setNickname(newNick, 'Nickname = in-game character (guild roster)');
      done++;
      let dm = '📨 DM изпратен';
      try {
        await member.send(
          [
            `Здрасти! 👋 В сървъра **${guild.name}** ботът смени ника ти от **${oldNick}** на **${newNick}**, за да съвпада с героя ти в гилдията.`,
            `Ако това е грешка и това не е твоят герой, свържи се с ${GM_CONTACT}.`,
          ].join('\n')
        );
      } catch {
        dm = '❌ DM не стигна';
      }
      await log(`✏️ Преименуван → <@${member.id}> **${oldNick}** → **${newNick}** (${dm})`);
    } catch (err) {
      await log(`⏭️ Преименуване → <@${member.id}> **${oldNick}** → ${newNick}: неуспешно (${err.message})`);
    }
  }
  if (done) console.log(`renamed: ${done}`);
  return done;
}

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers],
  partials: [Partials.GuildMember],
});

// One-shot mode: log in, update the roster once, then exit.
// GitHub Actions runs this on a schedule (see .github/workflows/roster.yml).
async function refresh() {
  const guild = await client.guilds.fetch(GUILD_ID);
  await guild.members.fetch(); // full member list (needs Server Members Intent)
  const channel = await client.channels.fetch(CHANNEL_ID);

  let nickCheck = null;
  try {
    const roster = await fetchGuildRoster();
    if (roster) {
      nickCheck = checkNicknames(guild, roster);
      if (nickCheck.renames.length && (await autoRename(guild, nickCheck.renames))) {
        nickCheck = checkNicknames(guild, roster); // re-check with the new nicknames
      }
    }
  } catch (err) {
    console.error('Nickname check skipped:', err.message);
  }

  const parts = chunk(buildRoster(guild, nickCheck));

  // Reuse the bot's own messages in the channel (oldest first), edit them in place.
  const history = await channel.messages.fetch({ limit: 100 });
  const mine = [...history.filter((m) => m.author.id === client.user.id).values()]
    .sort((a, b) => a.createdTimestamp - b.createdTimestamp);

  for (let i = 0; i < parts.length; i++) {
    if (mine[i]) {
      await mine[i].edit({ content: parts[i], allowedMentions: { parse: [] } });
    } else {
      await channel.send({ content: parts[i], allowedMentions: { parse: [] } });
    }
  }
  // Remove leftover messages if the roster got shorter.
  for (let i = parts.length; i < mine.length; i++) await mine[i].delete().catch(() => {});

  console.log(`[${new Date().toISOString()}] roster updated (${parts.length} message(s))`);
}

// ---------- Reminders (DMs) ----------

function missingOf(m) {
  return [
    !rolesOf(m, CLASSES).length && 'клас',
    !rolesOf(m, SPECS).length && 'специализация',
    !rolesOf(m, INTERESTS).length && 'интереси',
  ].filter(Boolean);
}

// Read the bot's own lines in #bot-log: "... 1/2 → <@id> ..." -> { id: { count, last } }
async function readDmLog(logChannel) {
  const state = {};
  let before;
  for (let page = 0; page < 20; page++) {
    const batch = await logChannel.messages.fetch({ limit: 100, before });
    if (!batch.size) break;
    for (const msg of batch.values()) {
      if (msg.author.id !== client.user.id) continue;
      const m = msg.content.match(/(\d)\/2\*{0,2} → <@!?(\d+)>/);
      if (!m) continue;
      const cur = state[m[2]] || { count: 0, last: 0 };
      cur.count = Math.max(cur.count, Number(m[1]));
      cur.last = Math.max(cur.last, msg.createdTimestamp);
      state[m[2]] = cur;
    }
    before = batch.last().id;
    if (batch.size < 100) break;
  }
  return state;
}

function dmText(guild, missing) {
  return [
    `Здрасти! 👋 В сървъра **${guild.name}** още не си избрал: **${missing.join(', ')}**.`,
    `Влез в <#${ROLES_CHANNEL_ID}> и натисни емотиконките (клас → специализация → интереси).`,
    `Каналите на сървъра се отключват, след като избереш интерес.`,
  ].join('\n');
}

async function sendReminders(guild) {
  if (!LOG_CHANNEL_ID || !ROLES_CHANNEL_ID) return;
  const logChannel = await client.channels.fetch(LOG_CHANNEL_ID);
  const state = await readDmLog(logChannel);
  const now = Date.now();
  let sent = 0;

  for (const m of guild.members.cache.values()) {
    if (m.user.bot || !m.joinedTimestamp) continue;
    const missing = missingOf(m);
    if (!missing.length) continue;
    if (m.joinedTimestamp < DM_SINCE) continue;

    const s = state[m.id] || { count: 0, last: 0 };
    let n = 0;
    if (s.count === 0 && now - m.joinedTimestamp >= DAY) n = 1; // 1 day after joining
    else if (s.count === 1 && now - s.last >= 2 * DAY) n = 2; // 2 days after the first one
    if (!n) continue;
    if (sent >= 10) break; // max 10 DMs per run, to stay gentle

    try {
      await m.send({ content: dmText(guild, missing), allowedMentions: { parse: [] } });
      await logChannel.send({
        content: `📨 Подсещане **${n}/2** → <@${m.id}> **${m.displayName}** (липсва: ${missing.join(', ')})`,
        allowedMentions: { parse: [] },
      });
    } catch (err) {
      await logChannel.send({
        content: `❌ Подсещане ${n}/2 → <@${m.id}> **${m.displayName}** — DM не стигна (затворени лични съобщения)`,
        allowedMentions: { parse: [] },
      });
    }
    sent++;
  }
  if (sent) console.log(`reminders sent: ${sent}`);
}

// ---------- Weekly officers report ----------

async function weeklyReport(guild) {
  const channel = await client.channels.fetch(OFFICERS_CHANNEL_ID);
  const logChannel = LOG_CHANNEL_ID ? await client.channels.fetch(LOG_CHANNEL_ID) : null;
  const state = logChannel ? await readDmLog(logChannel) : {};
  const now = Date.now();

  const old = [...guild.members.cache.values()]
    .filter((m) => !m.user.bot && m.joinedTimestamp && now - m.joinedTimestamp >= 7 * DAY && missingOf(m).length)
    .sort((a, b) => a.joinedTimestamp - b.joinedTimestamp);

  const lines = [`## 📊 Седмичен отчет — без роли от над 7 дни (${old.length})`];
  if (!old.length) lines.push('Всички са си избрали роли. 🎉');
  for (const m of old) {
    const days = Math.floor((now - m.joinedTimestamp) / DAY);
    const dms = state[m.id]?.count || 0;
    lines.push(`• <@${m.id}> **${m.displayName}** — ${days} дни в сървъра · липсва: ${missingOf(m).join(', ')} · подсещания: ${dms}/2`);
  }
  for (const part of chunk(lines)) await channel.send({ content: part, allowedMentions: { parse: [] } });
  console.log(`weekly report posted (${old.length} members)`);
}

client.once(Events.ClientReady, async (c) => {
  console.log(`Logged in as ${c.user.tag} (mode: ${MODE})`);
  let code = 0;
  try {
    if (MODE === 'report') {
      const guild = await client.guilds.fetch(GUILD_ID);
      await guild.members.fetch();
      await weeklyReport(guild);
    } else {
      await refresh();
      const guild = await client.guilds.fetch(GUILD_ID);
      await sendReminders(guild);
    }
  } catch (err) {
    console.error('Run failed:', err);
    code = 1;
  }
  await client.destroy();
  process.exit(code);
});

// Safety net: never hang longer than 3 minutes.
setTimeout(() => {
  console.error('Timed out');
  process.exit(1);
}, 180000).unref();

client.login(TOKEN);
