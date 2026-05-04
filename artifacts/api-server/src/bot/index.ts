import { Telegraf, Markup } from "telegraf";
import { message } from "telegraf/filters";
import { logger } from "../lib/logger";
import { getSession, setSession } from "./session";

const BOT_TOKEN = process.env["BOT_TOKEN"];

if (!BOT_TOKEN) {
  throw new Error("BOT_TOKEN environment variable is required");
}

export const bot = new Telegraf(BOT_TOKEN);

const mainMenu = Markup.inlineKeyboard([
  [
    Markup.button.callback("🎯 Set Target", "set_target"),
    Markup.button.callback("✉️ Set DM Message", "set_message"),
  ],
  [
    Markup.button.callback("⭐ Premium", "premium"),
    Markup.button.callback("🚀 Start Campaign", "start_campaign"),
  ],
]);

function formatStatus(userId: number): string {
  const session = getSession(userId);
  const target = session.targetChannel
    ? `✅ <b>Target:</b> ${session.targetChannel}`
    : `❌ <b>Target:</b> Not set`;
  const msg = session.dmMessage
    ? `✅ <b>DM Message:</b> Set`
    : `❌ <b>DM Message:</b> Not set`;
  return `${target}\n${msg}`;
}

bot.start((ctx) => {
  const name = ctx.from?.first_name ?? "there";
  ctx.reply(
    `👋 Welcome, ${name}!\n\nI help you reach members with pending join requests in your Telegram channel.\n\n${formatStatus(ctx.from!.id)}\n\nChoose an option below:`,
    { ...mainMenu, parse_mode: "HTML" },
  );
});

bot.action("set_target", (ctx) => {
  ctx.answerCbQuery();
  setSession(ctx.from!.id, { awaiting: "target" });
  ctx.reply(
    "📢 Please send me the <b>username or invite link</b> of your channel.\n\nExample: <code>@mychannel</code> or <code>https://t.me/mychannel</code>\n\n⚠️ Make sure this bot is already added as an <b>admin</b> of that channel.",
    { parse_mode: "HTML" },
  );
});

bot.action("set_message", (ctx) => {
  ctx.answerCbQuery();
  setSession(ctx.from!.id, { awaiting: "message" });
  ctx.reply(
    "✏️ Please type the <b>DM message</b> you want to send to each member with a pending join request:",
    { parse_mode: "HTML" },
  );
});

bot.action("premium", (ctx) => {
  ctx.answerCbQuery();
  ctx.reply(
    "⭐ <b>Premium Plan</b>\n\nUnlock the following with Premium:\n\n• Unlimited campaigns per day\n• Send to unlimited join request members\n• Scheduling & auto-campaigns\n• Priority support\n\nContact @admin to upgrade.",
    { parse_mode: "HTML" },
  );
});

bot.action("start_campaign", async (ctx) => {
  ctx.answerCbQuery();
  const userId = ctx.from!.id;
  const session = getSession(userId);

  if (!session.targetChannel) {
    return ctx.reply("⚠️ Please set a <b>target channel</b> first by tapping 🎯 Set Target.", {
      parse_mode: "HTML",
    });
  }

  if (!session.dmMessage) {
    return ctx.reply("⚠️ Please set a <b>DM message</b> first by tapping ✉️ Set DM Message.", {
      parse_mode: "HTML",
    });
  }

  await ctx.reply(`🚀 Starting campaign for <b>${session.targetChannel}</b>…`, {
    parse_mode: "HTML",
  });

  try {
    let sent = 0;
    let failed = 0;
    let fetched = true;
    let offset = 0;

    while (fetched) {
      const requests = await ctx.telegram.callApi("getChatJoinRequests", {
        chat_id: session.targetChannel,
        limit: 100,
        offset,
      } as Parameters<typeof ctx.telegram.callApi>[1]);

      const list = requests as Array<{ user: { id: number } }>;

      if (!list || list.length === 0) {
        fetched = false;
        break;
      }

      for (const req of list) {
        try {
          await ctx.telegram.sendMessage(req.user.id, session.dmMessage!);
          sent++;
        } catch {
          failed++;
        }
      }

      offset += list.length;
    }

    ctx.reply(
      `✅ <b>Campaign complete!</b>\n\n📨 Sent: <b>${sent}</b>\n❌ Failed (user blocked DMs): <b>${failed}</b>`,
      { ...mainMenu, parse_mode: "HTML" },
    );
  } catch (err) {
    logger.error({ err }, "Campaign error");
    ctx.reply(
      "❌ <b>Error running campaign.</b>\n\nMake sure:\n• The bot is an <b>admin</b> of the channel\n• The bot has the <b>Invite Users</b> permission\n• The channel username is correct",
      { ...mainMenu, parse_mode: "HTML" },
    );
  }
});

bot.on(message("text"), async (ctx) => {
  const userId = ctx.from.id;
  const session = getSession(userId);
  const text = ctx.message.text.trim();

  if (session.awaiting === "target") {
    const raw = text.replace("https://t.me/", "@").replace(/^@+/, "@");
    const handle = raw.startsWith("@") ? raw : `@${raw}`;

    try {
      const admins = await ctx.telegram.getChatAdministrators(handle);
      const botInfo = await ctx.telegram.getMe();
      const isBotAdmin = admins.some((a) => a.user.id === botInfo.id);
      const isUserAdmin = admins.some((a) => a.user.id === userId);

      if (!isUserAdmin) {
        setSession(userId, { awaiting: null });
        return ctx.reply(
          `❌ You are not an admin of <b>${handle}</b>. Please provide a channel where you have admin rights.`,
          { parse_mode: "HTML" },
        );
      }

      if (!isBotAdmin) {
        setSession(userId, { awaiting: null });
        return ctx.reply(
          `⚠️ I am not an admin of <b>${handle}</b> yet.\n\nPlease add me as an admin with the <b>Invite Users</b> permission, then set the target again.`,
          { parse_mode: "HTML" },
        );
      }

      setSession(userId, { targetChannel: handle, awaiting: null });
      ctx.reply(
        `✅ Target set to <b>${handle}</b>!\n\n${formatStatus(userId)}`,
        { ...mainMenu, parse_mode: "HTML" },
      );
    } catch (err) {
      logger.error({ err }, "getChatAdministrators error");
      setSession(userId, { awaiting: null });
      ctx.reply(
        `❌ Could not verify <b>${handle}</b>.\n\nMake sure:\n• The channel username is correct\n• The bot is already an admin of that channel`,
        { parse_mode: "HTML" },
      );
    }
  } else if (session.awaiting === "message") {
    setSession(userId, { dmMessage: text, awaiting: null });
    ctx.reply(
      `✅ DM message saved!\n\n<blockquote>${text}</blockquote>\n\n${formatStatus(userId)}`,
      { ...mainMenu, parse_mode: "HTML" },
    );
  } else {
    ctx.reply("Use the menu to get started:", mainMenu);
  }
});

export function launchBot(): void {
  bot.launch({ dropPendingUpdates: true });
  logger.info("Telegram bot launched (long polling)");

  process.once("SIGINT", () => bot.stop("SIGINT"));
  process.once("SIGTERM", () => bot.stop("SIGTERM"));
}
