// Roster bot for Bulgarian Alliance - EU PvP
// Keeps an always-up-to-date list of members (class / spec / interests) in one channel.
require('dotenv').config();
const { Client, GatewayIntentBits, Events, Partials } = require('discord.js');

const TOKEN = process.env.DISCORD_TOKEN;
const GUILD_ID = process.env.GUILD_ID;
const CHANNEL_ID = process.env.ROSTER_CHANNEL_ID;
const DEBOUNCE_MS = Number(process.env.DEBOUNCE_MS || 10000);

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

function buildRoster(guild) {
  const members = guild.members.cache
    .filter((m) => !m.user.bot)
    .sort((a, b) => a.displayName.localeCompare(b.displayName));

  const rows = members.map((m) => ({
    name: m.displayName,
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

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers],
  partials: [Partials.GuildMember],
});

let timer = null;
let running = false;

async function refresh() {
  if (running) return schedule();
  running = true;
  try {
    const guild = await client.guilds.fetch(GUILD_ID);
    await guild.members.fetch(); // full member list (needs Server Members Intent)
    const channel = await client.channels.fetch(CHANNEL_ID);

    const parts = chunk(buildRoster(guild));

    // Reuse the bot's own messages in the channel (oldest first), edit them in place.
    const history = await channel.messages.fetch({ limit: 100 });
    const mine = [...history.filter((m) => m.author.id === client.user.id).values()]
      .sort((a, b) => a.createdTimestamp - b.createdTimestamp);

    for (let i = 0; i < parts.length; i++) {
      if (mine[i]) {
        if (mine[i].content !== parts[i]) await mine[i].edit({ content: parts[i], allowedMentions: { parse: [] } });
      } else {
        await channel.send({ content: parts[i], allowedMentions: { parse: [] } });
      }
    }
    // Remove leftover messages if the roster got shorter.
    for (let i = parts.length; i < mine.length; i++) await mine[i].delete().catch(() => {});

    console.log(`[${new Date().toISOString()}] roster updated (${parts.length} message(s))`);
  } catch (err) {
    console.error('Refresh failed:', err);
  } finally {
    running = false;
  }
}

// Collapse bursts of role changes into one update.
function schedule() {
  clearTimeout(timer);
  timer = setTimeout(refresh, DEBOUNCE_MS);
}

client.once(Events.ClientReady, (c) => {
  console.log(`Logged in as ${c.user.tag}`);
  refresh();
  setInterval(refresh, 60 * 60 * 1000); // safety refresh every hour
});

client.on(Events.GuildMemberUpdate, (oldM, newM) => {
  if (newM.guild.id !== GUILD_ID) return;
  if (oldM.partial || !oldM.roles.cache.equals(newM.roles.cache) || oldM.displayName !== newM.displayName) schedule();
});
client.on(Events.GuildMemberAdd, (m) => m.guild.id === GUILD_ID && schedule());
client.on(Events.GuildMemberRemove, (m) => m.guild.id === GUILD_ID && schedule());

client.login(TOKEN);
