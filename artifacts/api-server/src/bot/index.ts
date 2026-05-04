import { Telegraf, Markup } from "telegraf";
import { message } from "telegraf/filters";
import { Api } from "telegram";
import { computeCheck } from "telegram/Password.js";
import { logger } from "../lib/logger.js";
import { getUser, updateUser, getSavedSessions } from "./session.js";
import {
  getOrCreateClient,
  getClient,
  removeClient,
  API_ID,
  API_HASH,
} from "./clients.js";

const BOT_TOKEN = process.env["BOT_TOKEN"];
if (!BOT_TOKEN) throw new Error("BOT_TOKEN is required");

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

function statusText(userId: number): string {
  const u = getUser(userId);
  const target = u.targetChannel
    ? `✅ <b>Target:</b> ${u.targetChannel}`
    : `❌ <b>Target:</b> Not set`;
  const msg = u.dmMessage
    ? `✅ <b>DM Message:</b> Set`
    : `❌ <b>DM Message:</b> Not set`;
  return `${target}\n${msg}`;
}

async function showMainMenu(ctx: any, userId: number) {
  await ctx.reply(
    `✅ <b>Logged in successfully!</b>\n\n${statusText(userId)}\n\nChoose an option:`,
    { ...mainMenu, parse_mode: "HTML" },
  );
}

async function logOutUser(userId: number, ctx: any): Promise<void> {
  const client = getClient(userId);
  try {
    if (client) {
      await client.invoke(new Api.auth.LogOut());
    }
  } catch (err) {
    logger.warn({ err, userId }, "LogOut API call failed, clearing session anyway");
  } finally {
    removeClient(userId);
    updateUser(userId, {
      authState: "idle",
      sessionString: undefined,
      phone: undefined,
      phoneCodeHash: undefined,
    });
  }
  await ctx.reply(
    "🔒 Your account has been logged out safely. Don't worry. Don't be concerned.\n\nSend /start any time to log in again.",
    { parse_mode: "HTML" },
  );
  logger.info({ userId }, "User logged out after campaign");
}

async function restoreSession(userId: number, sessionString: string): Promise<boolean> {
  try {
    const client = await getOrCreateClient(userId, sessionString);
    const me = await client.getMe();
    logger.info({ userId, username: (me as any).username }, "Session restored");
    return true;
  } catch {
    removeClient(userId);
    return false;
  }
}

bot.start(async (ctx) => {
  const userId = ctx.from.id;
  const user = getUser(userId);

  if (user.authState === "authenticated" && user.sessionString) {
    const ok = await restoreSession(userId, user.sessionString);
    if (ok) {
      return showMainMenu(ctx, userId);
    }
    updateUser(userId, { authState: "idle", sessionString: undefined });
  }

  updateUser(userId, { authState: "awaiting_phone" });
  await ctx.reply(
    "👋 <b>Welcome!</b>\n\nTo get started, please enter your <b>phone number</b> with country code.\n\nExample: <code>+12025551234</code>",
    { parse_mode: "HTML" },
  );
});

bot.action("set_target", async (ctx) => {
  await ctx.answerCbQuery();
  const userId = ctx.from!.id;
  const user = getUser(userId);
  if (user.authState !== "authenticated") {
    return ctx.reply("Please log in first by sending /start.");
  }
  updateUser(userId, { authState: "awaiting_target" });
  await ctx.reply(
    "📢 Send the <b>username or link</b> of your channel.\n\nExample: <code>@mychannel</code> or <code>https://t.me/mychannel</code>",
    { parse_mode: "HTML" },
  );
});

bot.action("set_message", async (ctx) => {
  await ctx.answerCbQuery();
  const userId = ctx.from!.id;
  const user = getUser(userId);
  if (user.authState !== "authenticated") {
    return ctx.reply("Please log in first by sending /start.");
  }
  updateUser(userId, { authState: "awaiting_message" });
  await ctx.reply(
    "✏️ Type the <b>DM message</b> you want to send to each join requester:",
    { parse_mode: "HTML" },
  );
});

bot.action("premium", async (ctx) => {
  await ctx.answerCbQuery();
  await ctx.reply(
    "⭐ <b>Premium Plan</b>\n\n• Unlimited campaigns per day\n• Unlimited recipients\n• Scheduling & auto-campaigns\n• Priority support\n\nContact @admin to upgrade.",
    { parse_mode: "HTML" },
  );
});

bot.action("start_campaign", async (ctx) => {
  await ctx.answerCbQuery();
  const userId = ctx.from!.id;
  const user = getUser(userId);

  if (user.authState !== "authenticated") {
    return ctx.reply("Please log in first by sending /start.");
  }
  if (!user.targetChannel) {
    return ctx.reply("⚠️ Set a target channel first using 🎯 Set Target.");
  }
  if (!user.dmMessage) {
    return ctx.reply("⚠️ Set a DM message first using ✉️ Set DM Message.");
  }

  const client = getClient(userId);
  if (!client) {
    return ctx.reply("Session expired. Please /start again.");
  }

  await ctx.reply(`🚀 <b>Campaign started</b> for ${user.targetChannel}…`, {
    parse_mode: "HTML",
  });

  try {
    const peer = await client.getInputEntity(user.targetChannel);
    let offsetDate = 0;
    let offsetUser: Api.TypeInputUser = new Api.InputUserEmpty();
    let sent = 0;
    let failed = 0;

    while (true) {
      const result = await client.invoke(
        new Api.messages.GetChatInviteImporters({
          peer,
          requested: true,
          limit: 100,
          offsetDate,
          offsetUser,
        }),
      );

      if (!result.importers || result.importers.length === 0) break;

      for (const imp of result.importers) {
        try {
          await client.sendMessage(imp.userId, { message: user.dmMessage! });
          sent++;
          await new Promise((r) => setTimeout(r, 1000));
        } catch (e) {
          failed++;
        }
      }

      if (result.importers.length < 100) break;
      const last = result.importers[result.importers.length - 1]!;
      offsetDate = last.date;
      offsetUser = new Api.InputUser({ userId: last.userId, accessHash: BigInt(0) });
    }

    await ctx.reply(
      `✅ <b>Campaign complete!</b>\n\n📨 Sent: <b>${sent}</b>\n❌ Failed: <b>${failed}</b>`,
      { parse_mode: "HTML" },
    );

    await logOutUser(userId, ctx);
  } catch (err: any) {
    logger.error({ err }, "Campaign error");
    await ctx.reply(
      `❌ <b>Campaign failed.</b>\n\n<code>${err?.message ?? "Unknown error"}</code>\n\nMake sure you are an admin of the channel with join request access.`,
      { ...mainMenu, parse_mode: "HTML" },
    );
  }
});

bot.on(message("text"), async (ctx) => {
  const userId = ctx.from.id;
  const user = getUser(userId);
  const text = ctx.message.text.trim();

  if (text.startsWith("/")) return;

  switch (user.authState) {
    case "awaiting_phone": {
      const phone = text.startsWith("+") ? text : `+${text}`;
      await ctx.reply("⏳ Sending code to your Telegram account…");
      try {
        const client = await getOrCreateClient(userId);
        const result = await client.sendCode({ apiId: API_ID, apiHash: API_HASH }, phone);
        updateUser(userId, {
          authState: "awaiting_code",
          phone,
          phoneCodeHash: result.phoneCodeHash,
        });
        await ctx.reply(
          "📱 A verification code has been sent to your Telegram app.\n\nPlease enter the code:",
          { parse_mode: "HTML" },
        );
      } catch (err: any) {
        logger.error({ err }, "sendCode error");
        removeClient(userId);
        updateUser(userId, { authState: "awaiting_phone" });
        await ctx.reply(
          `❌ Could not send code: <code>${err?.message ?? "Unknown error"}</code>\n\nPlease check the phone number and try again.`,
          { parse_mode: "HTML" },
        );
      }
      break;
    }

    case "awaiting_code": {
      const code = text.replace(/\s+/g, "");
      try {
        const client = getClient(userId);
        if (!client) {
          updateUser(userId, { authState: "awaiting_phone" });
          return ctx.reply("Session lost. Please /start again.");
        }
        await client.invoke(
          new Api.auth.SignIn({
            phoneNumber: user.phone!,
            phoneCodeHash: user.phoneCodeHash!,
            phoneCode: code,
          }),
        );
        const sessionString = String(client.session.save());
        updateUser(userId, { authState: "authenticated", sessionString });
        await showMainMenu(ctx, userId);
      } catch (err: any) {
        if (err?.errorMessage === "SESSION_PASSWORD_NEEDED") {
          updateUser(userId, { authState: "awaiting_2fa" });
          await ctx.reply(
            "🔐 Your account has <b>2-Step Verification</b> enabled.\n\nPlease enter your 2FA password:",
            { parse_mode: "HTML" },
          );
        } else if (err?.errorMessage === "PHONE_CODE_INVALID") {
          await ctx.reply("❌ Invalid code. Please enter the correct code:");
        } else if (err?.errorMessage === "PHONE_CODE_EXPIRED") {
          removeClient(userId);
          updateUser(userId, { authState: "awaiting_phone" });
          await ctx.reply("❌ Code expired. Please /start again.");
        } else {
          logger.error({ err }, "SignIn error");
          await ctx.reply(
            `❌ Login failed: <code>${err?.message ?? "Unknown error"}</code>`,
            { parse_mode: "HTML" },
          );
        }
      }
      break;
    }

    case "awaiting_2fa": {
      try {
        const client = getClient(userId);
        if (!client) {
          updateUser(userId, { authState: "awaiting_phone" });
          return ctx.reply("Session lost. Please /start again.");
        }
        const pwdInfo = await client.invoke(new Api.account.GetPassword());
        const srpCheck = await computeCheck(pwdInfo, text);
        await client.invoke(new Api.auth.CheckPassword({ password: srpCheck }));
        const sessionString = String(client.session.save());
        updateUser(userId, { authState: "authenticated", sessionString });
        await showMainMenu(ctx, userId);
      } catch (err: any) {
        logger.error({ err }, "2FA error");
        if (err?.errorMessage === "PASSWORD_HASH_INVALID") {
          await ctx.reply("❌ Incorrect password. Please try again:");
        } else {
          await ctx.reply(
            `❌ 2FA failed: <code>${err?.message ?? "Unknown error"}</code>`,
            { parse_mode: "HTML" },
          );
        }
      }
      break;
    }

    case "awaiting_target": {
      const raw = text
        .replace("https://t.me/", "")
        .replace(/^@+/, "")
        .trim();
      const handle = `@${raw}`;

      const client = getClient(userId);
      if (!client) {
        updateUser(userId, { authState: "authenticated" });
        return ctx.reply("Session expired. Please /start again.");
      }

      await ctx.reply("⏳ Verifying channel…");
      try {
        const participants = await client.invoke(
          new Api.channels.GetParticipants({
            channel: await client.getInputEntity(handle),
            filter: new Api.ChannelParticipantsAdmins(),
            offset: 0,
            limit: 200,
            hash: BigInt(0),
          }),
        );
        const me = await client.getMe();
        const meId = (me as any).id?.toString();
        const isAdmin = (participants as any).participants?.some(
          (p: any) =>
            p.userId?.toString() === meId ||
            p.className === "ChannelParticipantCreator",
        );

        if (!isAdmin) {
          updateUser(userId, { authState: "authenticated" });
          return ctx.reply(
            `❌ You are not an admin of <b>${handle}</b>.\n\nPlease provide a channel where you have admin rights.`,
            { parse_mode: "HTML" },
          );
        }

        updateUser(userId, { authState: "authenticated", targetChannel: handle });
        await ctx.reply(
          `✅ Target set to <b>${handle}</b>!\n\n${statusText(userId)}`,
          { ...mainMenu, parse_mode: "HTML" },
        );
      } catch (err: any) {
        logger.error({ err }, "Set target error");
        updateUser(userId, { authState: "authenticated" });
        await ctx.reply(
          `❌ Could not verify <b>${handle}</b>.\n\n<code>${err?.message ?? "Unknown error"}</code>`,
          { parse_mode: "HTML" },
        );
      }
      break;
    }

    case "awaiting_message": {
      updateUser(userId, { authState: "authenticated", dmMessage: text });
      await ctx.reply(
        `✅ Message saved!\n\n<blockquote>${text}</blockquote>\n\n${statusText(userId)}`,
        { ...mainMenu, parse_mode: "HTML" },
      );
      break;
    }

    default: {
      await ctx.reply("Send /start to begin.", { parse_mode: "HTML" });
      break;
    }
  }
});

export async function launchBot(): Promise<void> {
  const saved = getSavedSessions();
  for (const [userIdStr, sessionString] of Object.entries(saved)) {
    const userId = parseInt(userIdStr);
    await restoreSession(userId, sessionString).catch(() => {});
  }

  bot.launch({ dropPendingUpdates: true });
  logger.info("Telegram bot launched with MTProto support");

  process.once("SIGINT", () => bot.stop("SIGINT"));
  process.once("SIGTERM", () => bot.stop("SIGTERM"));
}
