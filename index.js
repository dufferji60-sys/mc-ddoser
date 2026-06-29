import {
  Client, GatewayIntentBits, REST, Routes, SlashCommandBuilder,
  EmbedBuilder, Events, ActivityType,
} from "discord.js";
import mineflayer from "mineflayer";

const TOKEN     = process.env.DISCORD_BOT_TOKEN;
const CLIENT_ID = process.env.DISCORD_CLIENT_ID;
const GUILD_ID  = process.env.DISCORD_GUILD_ID;
const MAX_BOTS  = 100; // safe limit for one Render instance

// ─── State ────────────────────────────────────────────────────────────────────
let activeBots   = new Map(); // index -> { bot, reconnectTimer, shouldReconnect }
let currentCfg   = null;      // { host, port, version, count, prefix }
let statusMsgRef = null;      // { channelId, messageId } for live status

// ─── Bot Lifecycle ─────────────────────────────────────────────────────────────
function botUsername(i) {
  const prefix = currentCfg?.prefix ?? "king_khizar";
  return `${prefix}_${String(i).padStart(3, "0")}`;
}

function launchOne(index, client) {
  if (!currentCfg) return;
  const { host, port, version } = currentCfg;
  const username = botUsername(index);

  const b = mineflayer.createBot({ host, port: Number(port), username, version, auth: "offline", hideErrors: true, checkTimeoutInterval: 30000 });
  const entry = { bot: b, reconnectTimer: null, shouldReconnect: true };
  activeBots.set(index, entry);

  b.once("spawn", () => {
    console.log(`[+] Bot ${username} joined.`);
    updateStatus(client);
  });

  b.on("error", () => {});

  b.on("kicked", (reason) => {
    let msg = reason; try { msg = JSON.parse(reason)?.text ?? reason; } catch {}
    console.log(`[K] ${username} kicked: ${msg}`);
    b.end();
  });

  b.on("end", () => {
    entry.bot = null;
    if (!entry.shouldReconnect) { activeBots.delete(index); updateStatus(client); return; }
    console.log(`[R] ${username} reconnecting in 5s...`);
    entry.reconnectTimer = setTimeout(() => {
      if (entry.shouldReconnect) launchOne(index, client);
    }, 5000);
    updateStatus(client);
  });
}

function stopAll() {
  for (const [idx, entry] of activeBots) {
    entry.shouldReconnect = false;
    if (entry.reconnectTimer) { clearTimeout(entry.reconnectTimer); entry.reconnectTimer = null; }
    try { entry.bot?.quit(); } catch {}
    try { entry.bot?.end(); } catch {}
  }
  activeBots.clear();
  currentCfg = null;
}

function countOnline() { return [...activeBots.values()].filter(e => e.bot?.entity).length; }
function countConnecting() { return [...activeBots.values()].filter(e => !e.bot?.entity && e.shouldReconnect).length; }

// ─── Status Embed ──────────────────────────────────────────────────────────────
function buildStatusEmbed() {
  const online     = countOnline();
  const connecting = countConnecting();
  const total      = activeBots.size;
  const running    = !!currentCfg;

  const embed = new EmbedBuilder()
    .setTitle("⚔️ MC Server Stress Test — Live Status")
    .setColor(running ? (online > 0 ? 0x3ba55c : 0xfaa81a) : 0xed4245)
    .setTimestamp()
    .setFooter({ text: "MC Stress Tester • Made by King Khizar" });

  if (!running) {
    embed.setDescription("❌ **Test stopped.** Use `/join` to start a new test.");
  } else {
    embed.addFields(
      { name: "🖥 Server",       value: `\`${currentCfg.host}:${currentCfg.port}\``, inline: true },
      { name: "📌 Version",      value: `\`${currentCfg.version}\``, inline: true },
      { name: "👤 Username",     value: `\`${botUsername(1)} ... ${botUsername(currentCfg.count)}\``, inline: false },
      { name: "🟢 Online",       value: String(online),     inline: true },
      { name: "🟡 Connecting",   value: String(connecting), inline: true },
      { name: "🔢 Total Slots",  value: String(currentCfg.count), inline: true },
      { name: "📊 Success Rate", value: `${total > 0 ? Math.round((online / currentCfg.count) * 100) : 0}%`, inline: true },
    );
    const bar = buildBar(online, currentCfg.count);
    embed.addFields({ name: "Progress", value: bar, inline: false });
  }
  return embed;
}

function buildBar(val, max) {
  const filled = Math.round((val / Math.max(max, 1)) * 20);
  return `${"█".repeat(filled)}${"░".repeat(20 - filled)} ${val}/${max}`;
}

async function updateStatus(client) {
  if (!statusMsgRef || !client) return;
  try {
    const ch  = await client.channels.fetch(statusMsgRef.channelId).catch(() => null);
    if (!ch) return;
    const msg = await ch.messages.fetch(statusMsgRef.messageId).catch(() => null);
    if (!msg) return;
    await msg.edit({ embeds: [buildStatusEmbed()] });
  } catch {}
}

// ─── Discord Bot ───────────────────────────────────────────────────────────────
async function main() {
  if (!TOKEN || !CLIENT_ID) { console.error("Missing DISCORD_BOT_TOKEN or DISCORD_CLIENT_ID"); process.exit(1); }

  const rest = new REST().setToken(TOKEN);
  const commands = [
    new SlashCommandBuilder()
      .setName("join")
      .setDescription("Send bots to a Minecraft server (YOUR OWN SERVER ONLY)")
      .addStringOption(o  => o.setName("ip").setDescription("Server IP/Host").setRequired(true))
      .addIntegerOption(o => o.setName("bots").setDescription(`Number of bots (max ${MAX_BOTS})`).setRequired(true).setMinValue(1).setMaxValue(MAX_BOTS))
      .addIntegerOption(o => o.setName("port").setDescription("Server port (default 25565)").setRequired(false))
      .addStringOption(o  => o.setName("version").setDescription("MC version (default 1.21)").setRequired(false))
      .addStringOption(o  => o.setName("prefix").setDescription("Username prefix (default: king_khizar)").setRequired(false))
      .toJSON(),

    new SlashCommandBuilder()
      .setName("stop")
      .setDescription("Stop all bots immediately")
      .toJSON(),

    new SlashCommandBuilder()
      .setName("status")
      .setDescription("Show current stress test status")
      .toJSON(),
  ];

  try {
    if (GUILD_ID) { await rest.put(Routes.applicationGuildCommands(CLIENT_ID, GUILD_ID), { body: commands }); console.log("[Discord] Guild commands registered."); }
    else           { await rest.put(Routes.applicationCommands(CLIENT_ID), { body: commands }); console.log("[Discord] Global commands registered."); }
  } catch (e) { console.error("[Discord] Command reg failed:", e.message); }

  const client = new Client({ intents: [GatewayIntentBits.Guilds] });

  client.once(Events.ClientReady, () => {
    console.log(`[Discord] Logged in as ${client.user.tag}`);
    client.user.setActivity("Minecraft Stress Tester", { type: ActivityType.Watching });
  });

  client.on(Events.InteractionCreate, async (interaction) => {
    if (!interaction.isChatInputCommand()) return;
    const cmd = interaction.commandName;

    // ── /join ──
    if (cmd === "join") {
      const host    = interaction.options.getString("ip");
      const count   = Math.min(interaction.options.getInteger("bots"), MAX_BOTS);
      const port    = interaction.options.getInteger("port")    ?? 25565;
      const version = interaction.options.getString("version")  ?? "1.21";
      const prefix  = interaction.options.getString("prefix")   ?? "king_khizar";

      // Stop existing test first
      if (currentCfg) { stopAll(); await new Promise(r => setTimeout(r, 1000)); }

      currentCfg = { host, port, version, count, prefix };

      const embed = new EmbedBuilder()
        .setTitle("🚀 Stress Test Starting!")
        .setColor(0x5865F2)
        .addFields(
          { name: "🖥 Target Server", value: `\`${host}:${port}\``, inline: true },
          { name: "📌 Version",       value: `\`${version}\``,     inline: true },
          { name: "🤖 Bots",          value: `\`${count}\``,       inline: true },
          { name: "👤 Usernames",     value: `\`${prefix}_001\` → \`${prefix}_${String(count).padStart(3,"0")}\``, inline: false },
        )
        .setDescription("Bots are joining... Status will update below.")
        .setFooter({ text: "⚠️ Use only on YOUR OWN server! • Made by King Khizar" })
        .setTimestamp();

      await interaction.reply({ embeds: [embed] });

      // Send live status message
      const statusMsg = await interaction.channel.send({ embeds: [buildStatusEmbed()] });
      statusMsgRef = { channelId: interaction.channelId, messageId: statusMsg.id };

      // Launch bots with small delay between each (avoid network flood)
      for (let i = 1; i <= count; i++) {
        setTimeout(() => { if (currentCfg) launchOne(i, client); }, (i - 1) * 150);
      }

      // Update status every 5 seconds while running
      const interval = setInterval(() => {
        if (!currentCfg) { clearInterval(interval); return; }
        updateStatus(client);
      }, 5000);

      return;
    }

    // ── /stop ──
    if (cmd === "stop") {
      if (!currentCfg) { await interaction.reply({ content: "❌ No test is running.", ephemeral: true }); return; }
      const wasCount = currentCfg.count;
      stopAll();
      statusMsgRef = null;
      const embed = new EmbedBuilder()
        .setTitle("⏹ Stress Test Stopped")
        .setDescription(`All **${wasCount}** bots have been disconnected.`)
        .setColor(0xed4245)
        .setTimestamp()
        .setFooter({ text: "Made by King Khizar" });
      await interaction.reply({ embeds: [embed] });
      return;
    }

    // ── /status ──
    if (cmd === "status") {
      await interaction.reply({ embeds: [buildStatusEmbed()], ephemeral: true });
      return;
    }
  });

  await client.login(TOKEN);
}

main().catch(e => { console.error("[FATAL]", e); process.exit(1); });
