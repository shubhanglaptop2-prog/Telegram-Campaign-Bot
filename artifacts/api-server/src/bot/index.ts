import fs from "fs";
import path from "path";
import { Telegraf, Markup } from "telegraf";
import { message } from "telegraf/filters";
import { Api } from "telegram";
import { computeCheck } from "telegram/Password.js";
import { logger } from "../lib/logger.js";
import { getUser, updateUser, getSavedSessions, resetTransientStates, isPremiumActive } from "./session.js";
import { adminBot } from "./admin.js";
import {
  getOrCreateClient,
  getClient,
  ensureConnected,
  removeClient,
  API_ID,
  API_HASH,
} from "./clients.js";

const BOT_TOKEN = process.env["BOT_TOKEN"];
if (!BOT_TOKEN) throw new Error("BOT_TOKEN is required");

export const bot = new Telegraf(BOT_TOKEN);

const runningCampaigns = new Set<number>();

const WELCOME_IMAGE = path.join(process.cwd(), "assets", "welcome.jpg");
let cachedWelcomeFileId: string | null = null;

const QR_IMAGE = path.join(process.cwd(), "assets", "qr.jpg");
let cachedQrFileId: string | null = null;

const UPI_ID = process.env["UPI_ID"] ?? "shubhang-is-nxt@fam";
const ADMIN_ID = parseInt(process.env["ADMIN_ID"] ?? "0");

const PLANS: Record<string, { label: string; price: string; amount: number; days: number }> = {
  plan_1day:   { label: "1 Day",   price: "₹15",  amount: 15,  days: 1  },
  plan_3day:   { label: "3 Days",  price: "₹45",  amount: 45,  days: 3  },
  plan_7day:   { label: "7 Days",  price: "₹80",  amount: 80,  days: 7  },
  plan_1month: { label: "1 Month", price: "₹150", amount: 150, days: 30 },
};

const mainMenu = Markup.inlineKeyboard([
  [
    Markup.button.callback("🎯 Set Target", "set_target"),
    Markup.button.callback("✉️ Set DM Message", "set_message"),
  ],
  [
    Markup.button.callback("⭐ Premium", "premium"),
    Markup.button.callback("🚀 Start Campaign", "start_campaign"),
  ],
  [
    Markup.button.callback("➕ Add Account", "add_account"),
    Markup.button.callback("📞 Support", "support"),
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

async function showWelcomeScreen(ctx: any, userId: number): Promise<void> {
  const user = getUser(userId);
  const client = getClient(userId);
  const isConnected = !!user.sessionString;
  let userName = "";
  let accountId = "";

  if (client && isConnected) {
    try {
      const me = await Promise.race([
        client.getMe() as Promise<any>,
        new Promise<null>((_, r) => setTimeout(() => r(new Error("timeout")), 8000)),
      ]) as any;
      const firstName = me?.firstName ?? me?.first_name ?? "";
      const lastName = me?.lastName ?? me?.last_name ?? "";
      userName = [firstName, lastName].filter(Boolean).join(" ") || me?.username || "";
      accountId = String(me?.id ?? userId);
      if (userName) updateUser(userId, { displayName: userName });
    } catch {
    }
  }

  const accountLine = isConnected
    ? `👤 <b>Account:</b> ${userName || "Connected"}\n🆔 <b>ID:</b> <code>${accountId || userId}</code>`
    : `👤 <b>Account:</b> ❌ Not connected\n\n<i>Tap ➕ Add Account to connect your Telegram account and start sending DMs.</i>`;

  const caption =
    `🌙 <b>Midnight Auto DM &amp; Networking Hub</b>\n\n` +
    `Welcome to the most powerful automated network engine on Telegram. Designed for seamless mass direct messaging, rapid pending request approvals, and highly efficient message forwarding.\n\n` +
    accountLine +
    (isConnected ? `\n\n${statusText(userId)}` : "");

  try {
    const photoSource = cachedWelcomeFileId
      ? cachedWelcomeFileId
      : { source: fs.createReadStream(WELCOME_IMAGE) };

    const sent = await ctx.replyWithPhoto(photoSource, {
      caption,
      parse_mode: "HTML",
      ...mainMenu,
    });

    if (!cachedWelcomeFileId && sent.photo?.length) {
      cachedWelcomeFileId = sent.photo[sent.photo.length - 1]!.file_id;
      logger.info("Welcome image file_id cached");
    }
  } catch (err) {
    logger.warn({ err }, "Could not send welcome photo, falling back to text");
    await ctx.reply(caption, { ...mainMenu, parse_mode: "HTML" });
  }
}

async function showMainMenu(ctx: any, userId: number, heading = "✅ <b>Done!</b>") {
  await ctx.reply(
    `${heading}\n\n${statusText(userId)}\n\nChoose an option:`,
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
  const TIMEOUT_MS = 10_000;
  try {
    const client = await getOrCreateClient(userId, sessionString);
    await Promise.race([
      client.getMe(),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("restoreSession timeout")), TIMEOUT_MS),
      ),
    ]);
    logger.info({ userId }, "Session restored");
    return true;
  } catch (err) {
    logger.warn({ err, userId }, "Session restore failed");
    removeClient(userId);
    return false;
  }
}

function isFloodWait(err: any): number {
  if (typeof err?.seconds === "number") return err.seconds;
  const match = String(err?.errorMessage ?? "").match(/FLOOD_WAIT_(\d+)/);
  if (match) return parseInt(match[1]!);
  return 0;
}

function isPhoneValid(phone: string): boolean {
  return /^\+\d{7,15}$/.test(phone);
}

bot.catch((err: any, ctx: any) => {
  logger.error({ err, userId: ctx?.from?.id }, "Unhandled bot error");
  ctx?.reply?.("⚠️ An unexpected error occurred. Please try again or send /start.").catch(() => {});
});

bot.use(async (ctx, next) => {
  const userId = ctx.from?.id;
  if (userId) {
    const u = getUser(userId);
    if (u.banned) {
      await (ctx as any).reply?.(
        "🚫 You have been banned from using this bot.\n\nContact support if you believe this is a mistake.",
      ).catch(() => {});
      return;
    }
  }
  return next();
});

bot.command("start", async (ctx) => {
  const userId = ctx.from.id;

  try {
    const user = getUser(userId);

    // Restore session if one exists (silently — don't ask for phone)
    if (user.sessionString) {
      const ok = await restoreSession(userId, user.sessionString);
      if (ok) {
        updateUser(userId, { authState: "authenticated" });
      } else {
        updateUser(userId, {
          authState: "idle",
          sessionString: undefined,
          phone: undefined,
          phoneCodeHash: undefined,
        });
        removeClient(userId);
      }
    } else {
      // Cancel any mid-flow state so the welcome screen shows cleanly
      const state = getUser(userId).authState;
      if (!["authenticated", "idle"].includes(state)) {
        updateUser(userId, { authState: "idle" });
      }
    }

    await showWelcomeScreen(ctx, userId);
  } catch (err) {
    logger.error({ err, userId }, "/start handler error");
    await showWelcomeScreen(ctx, userId).catch(() => {
      ctx.reply("👋 Welcome! Use the buttons below to get started.", mainMenu).catch(() => {});
    });
  }
});

bot.command("cancel", async (ctx) => {
  const userId = ctx.from.id;
  const user = getUser(userId);
  if (["awaiting_target", "awaiting_message"].includes(user.authState)) {
    updateUser(userId, { authState: "authenticated" });
    return showMainMenu(ctx, userId, "↩️ <b>Cancelled.</b>");
  }
  if (["awaiting_phone", "awaiting_code", "awaiting_2fa"].includes(user.authState)) {
    removeClient(userId);
    updateUser(userId, { authState: "idle", phone: undefined, phoneCodeHash: undefined });
    return ctx.reply("↩️ Login cancelled. Send /start to try again.");
  }
  return ctx.reply("Nothing to cancel. Use /start to begin.");
});

bot.action("set_target", async (ctx) => {
  await ctx.answerCbQuery();
  const userId = ctx.from!.id;
  if (getUser(userId).authState !== "authenticated") {
    return ctx.reply("⚠️ Please connect your account first by tapping ➕ Add Account.");
  }
  updateUser(userId, { authState: "awaiting_target" });
  await ctx.reply(
    "📢 Send the <b>username or link</b> of your channel.\n\nExamples:\n• <code>@mychannel</code>\n• <code>https://t.me/mychannel</code>\n\nSend /cancel to go back.",
    { parse_mode: "HTML" },
  );
});

bot.action("set_message", async (ctx) => {
  await ctx.answerCbQuery();
  const userId = ctx.from!.id;
  if (getUser(userId).authState !== "authenticated") {
    return ctx.reply("⚠️ Please connect your account first by tapping ➕ Add Account.");
  }
  updateUser(userId, { authState: "awaiting_message" });
  await ctx.reply(
    "✏️ Type the <b>DM message</b> you want to send to each join requester.\n\nSend /cancel to go back.",
    { parse_mode: "HTML" },
  );
});

bot.action("premium", async (ctx) => {
  await ctx.answerCbQuery();
  const userId = ctx.from!.id;
  const user = getUser(userId);
  const premiumMenu = Markup.inlineKeyboard([
    [Markup.button.callback("1 Day — ₹15", "plan_1day")],
    [Markup.button.callback("3 Days — ₹45", "plan_3day")],
    [Markup.button.callback("7 Days — ₹80", "plan_7day")],
    [Markup.button.callback("1 Month — ₹150", "plan_1month")],
  ]);

  let statusLine = "";
  if (isPremiumActive(userId)) {
    const expiry = new Date(user.premiumExpiry!);
    const msLeft = user.premiumExpiry! - Date.now();
    const daysLeft = Math.ceil(msLeft / (1000 * 60 * 60 * 24));
    const expiryStr = expiry.toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric" });
    statusLine = `\n\n✅ <b>Your plan is active</b> — expires <b>${expiryStr}</b> (${daysLeft} day${daysLeft !== 1 ? "s" : ""} left)\n\nBuy another plan below to extend your access:`;
  } else if (user.premiumExpiry) {
    const expiryStr = new Date(user.premiumExpiry).toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric" });
    statusLine = `\n\n❌ <b>Your plan expired on ${expiryStr}.</b>\n\nRenew below to continue running campaigns:`;
  } else {
    statusLine = "\n\nUnlock unlimited campaigns and unlimited recipients.\n\nChoose a plan to get started:";
  }

  await ctx.reply(
    `⭐ <b>Premium Plans</b>${statusLine}`,
    { ...premiumMenu, parse_mode: "HTML" },
  );
});

for (const [planKey, plan] of Object.entries(PLANS)) {
  bot.action(planKey, async (ctx) => {
    await ctx.answerCbQuery();
    const userId = ctx.from!.id;
    updateUser(userId, { authState: "awaiting_utr", pendingPlan: planKey });

    const caption =
      `💳 <b>Payment — ${plan.label} (${plan.price})</b>\n\n` +
      `Scan the QR code or pay directly to:\n` +
      `🏦 <b>UPI ID:</b> <code>${UPI_ID}</code>\n` +
      `💰 <b>Amount:</b> <code>${plan.price}</code>\n\n` +
      `After payment, send your <b>Transaction ID / UTR number</b> here.\n\n` +
      `⚠️ UTR is a 12-digit number shown in your payment app after a successful transfer.`;

    try {
      const photoSource = cachedQrFileId
        ? cachedQrFileId
        : { source: fs.createReadStream(QR_IMAGE) };

      const sent = await ctx.replyWithPhoto(photoSource, {
        caption,
        parse_mode: "HTML",
      });

      if (!cachedQrFileId && sent.photo?.length) {
        cachedQrFileId = sent.photo[sent.photo.length - 1]!.file_id;
        logger.info("QR image file_id cached");
      }
    } catch {
      await ctx.reply(caption, { parse_mode: "HTML" });
    }
  });
}

bot.action("add_account", async (ctx) => {
  await ctx.answerCbQuery();
  const userId = ctx.from!.id;
  updateUser(userId, { authState: "awaiting_phone" });
  await ctx.reply(
    "➕ <b>Add Account</b>\n\nPlease enter your <b>phone number</b> with country code.\n\nExample: <code>+12025551234</code>\n\nSend /cancel to go back.",
    { parse_mode: "HTML" },
  );
});

bot.action("support", async (ctx) => {
  await ctx.answerCbQuery();
  const supportButton = Markup.inlineKeyboard([
    [Markup.button.url("💬 Message Support", "https://t.me/SHUBHxSELLER")],
  ]);
  await ctx.reply(
    "📞 <b>Support</b>\n\nFor any questions, issues, or payment help, tap the button below to message us directly.\n\n⏱ We typically respond within a few hours.",
    { ...supportButton, parse_mode: "HTML" },
  );
});

bot.action("start_campaign", async (ctx) => {
  await ctx.answerCbQuery();
  const userId = ctx.from!.id;
  const user = getUser(userId);

  if (user.authState !== "authenticated") {
    return ctx.reply("⚠️ Please connect your account first by tapping ➕ Add Account.");
  }
  if (!user.targetChannel) {
    return ctx.reply("⚠️ Set a target channel first using 🎯 Set Target.");
  }
  if (!user.dmMessage) {
    return ctx.reply("⚠️ Set a DM message first using ✉️ Set DM Message.");
  }
  if (runningCampaigns.has(userId)) {
    return ctx.reply("⚠️ A campaign is already running. Please wait for it to finish.");
  }

  const hasPremium = isPremiumActive(userId);

  if (!hasPremium && user.freeCampaignUsed) {
    const premiumPrompt = Markup.inlineKeyboard([
      [
        Markup.button.callback("1 Day — ₹15",   "plan_1day"),
        Markup.button.callback("3 Days — ₹45",  "plan_3day"),
      ],
      [
        Markup.button.callback("7 Days — ₹80",  "plan_7day"),
        Markup.button.callback("1 Month — ₹150","plan_1month"),
      ],
    ]);

    const hadPremium = !!user.premiumExpiry;
    const expiryStr = hadPremium
      ? new Date(user.premiumExpiry!).toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric" })
      : null;

    const msg = hadPremium
      ? `⌛ <b>Premium Expired</b>\n\nYour plan expired on <b>${expiryStr}</b>.\n\nRenew a plan below to continue sending DMs with no member cap:`
      : `⭐ <b>Free limit reached!</b>\n\nYou've already used your <b>1 free campaign</b> (100 members).\n\nUpgrade to Premium to run unlimited campaigns with no member cap. Choose a plan below:`;

    return ctx.reply(msg, { ...premiumPrompt, parse_mode: "HTML" });
  }

  const client = await ensureConnected(userId);
  if (!client) {
    return ctx.reply("❌ Session expired. Please /start again.");
  }

  runningCampaigns.add(userId);
  const freeLabel = !hasPremium
    ? "\n\n🆓 <i>Free plan — capped at 100 members</i>"
    : "";
  const progressMsg = await ctx.reply(
    `🚀 <b>Campaign started</b> for ${user.targetChannel}\n\n📊 Progress: fetching requests…${freeLabel}`,
    { parse_mode: "HTML" },
  );
  const chatId = ctx.chat!.id;
  const msgId = progressMsg.message_id;

  try {
    const peer = await client.getInputEntity(user.targetChannel);
    let offsetDate = 0;
    let offsetUser: Api.TypeInputUser = new Api.InputUserEmpty();
    let sent = 0;
    let failed = 0;
    let total = 0;
    const FREE_CAP = 100;

    while (true) {
      const batchLimit = hasPremium ? 100 : Math.min(100, FREE_CAP - total);
      if (!hasPremium && total >= FREE_CAP) break;

      const result = await client.invoke(
        new Api.messages.GetChatInviteImporters({
          peer,
          requested: true,
          limit: batchLimit,
          offsetDate,
          offsetUser,
        }),
      );

      if (!result.importers || result.importers.length === 0) break;
      total += result.importers.length;

      for (const imp of result.importers) {
        try {
          await client.sendMessage(imp.userId, { message: user.dmMessage! });
          sent++;
        } catch (sendErr: any) {
          const waitSec = isFloodWait(sendErr);
          if (waitSec > 0) {
            logger.warn({ waitSec, userId }, "FloodWait — pausing campaign");
            await ctx.telegram.editMessageText(
              chatId, msgId, undefined,
              `⏳ <b>Rate limited by Telegram.</b>\n\nWaiting ${waitSec}s before continuing…\n\n📊 Progress: ${sent} sent, ${failed} failed`,
              { parse_mode: "HTML" },
            ).catch(() => {});
            await new Promise((r) => setTimeout(r, (waitSec + 2) * 1000));
            try {
              await client.sendMessage(imp.userId, { message: user.dmMessage! });
              sent++;
            } catch {
              failed++;
            }
          } else {
            failed++;
            logger.warn({ err: sendErr, userId }, "Failed to send DM");
          }
        }

        if ((sent + failed) % 10 === 0 || sent + failed === total) {
          await ctx.telegram.editMessageText(
            chatId, msgId, undefined,
            `🚀 <b>Campaign running…</b>\n\n📊 Progress: <b>${sent}</b> sent, <b>${failed}</b> failed`,
            { parse_mode: "HTML" },
          ).catch(() => {});
        }

        await new Promise((r) => setTimeout(r, 1200));
      }

      if (!hasPremium) break;
      if (result.importers.length < 100) break;
      const last = result.importers[result.importers.length - 1]!;
      offsetDate = last.date;
      offsetUser = new Api.InputUser({ userId: last.userId, accessHash: BigInt(0) });
    }

    if (!hasPremium) {
      updateUser(userId, { freeCampaignUsed: true });
    }

    const upgradeNote = !hasPremium
      ? `\n\n🆓 <i>Free campaign used. Upgrade to ⭐ Premium for unlimited campaigns!</i>`
      : "";

    await ctx.telegram.editMessageText(
      chatId, msgId, undefined,
      `✅ <b>Campaign complete!</b>\n\n📨 Sent: <b>${sent}</b>\n❌ Failed: <b>${failed}</b>${upgradeNote}`,
      { parse_mode: "HTML" },
    ).catch(() => {});

    await logOutUser(userId, ctx);
  } catch (err: any) {
    logger.error({ err, userId }, "Campaign error");
    const waitSec = isFloodWait(err);
    const errText = waitSec > 0
      ? `Rate limited. Try again in ${waitSec} seconds.`
      : (err?.message ?? "Unknown error");
    await ctx.reply(
      `❌ <b>Campaign failed.</b>\n\n<code>${errText}</code>\n\nMake sure you are an admin of the channel.`,
      { ...mainMenu, parse_mode: "HTML" },
    );
  } finally {
    runningCampaigns.delete(userId);
  }
});

bot.on(message("text"), async (ctx) => {
  const userId = ctx.from.id;

  try {
  const user = getUser(userId);
  const text = ctx.message.text.trim();

  if (text.startsWith("/")) return;

  switch (user.authState) {
    case "awaiting_phone": {
      const phone = text.startsWith("+") ? text : `+${text}`;
      if (!isPhoneValid(phone)) {
        return ctx.reply(
          "❌ Invalid phone number format.\n\nPlease include country code, e.g. <code>+12025551234</code>",
          { parse_mode: "HTML" },
        );
      }
      await ctx.reply("⏳ Sending code to your Telegram app…");
      try {
        const client = await getOrCreateClient(userId);
        const result = await client.sendCode({ apiId: API_ID, apiHash: API_HASH }, phone);
        updateUser(userId, {
          authState: "awaiting_code",
          phone,
          phoneCodeHash: result.phoneCodeHash,
        });
        await ctx.reply(
          "📱 A verification code has been sent to your Telegram app.\n\nPlease enter it below:",
          { parse_mode: "HTML" },
        );
      } catch (err: any) {
        logger.error({ err, userId }, "sendCode error");
        removeClient(userId);
        updateUser(userId, { authState: "awaiting_phone" });
        const waitSec = isFloodWait(err);
        const msg = waitSec > 0
          ? `Too many attempts. Please wait ${waitSec} seconds and try again.`
          : (err?.message ?? "Unknown error");
        await ctx.reply(`❌ Could not send code: <code>${msg}</code>`, { parse_mode: "HTML" });
      }
      break;
    }

    case "awaiting_code": {
      const code = text.replace(/[\s\-]/g, "");
      const client = getClient(userId);
      if (!client) {
        updateUser(userId, { authState: "awaiting_phone" });
        return ctx.reply("⚠️ Session lost. Please enter your phone number again:");
      }
      try {
        await client.invoke(
          new Api.auth.SignIn({
            phoneNumber: user.phone!,
            phoneCodeHash: user.phoneCodeHash!,
            phoneCode: code,
          }),
        );
        const sessionString = String(client.session.save());
        updateUser(userId, { authState: "authenticated", sessionString });
        await ctx.reply(
          "✅ <b>Your account has been connected, now proceed.</b>",
          { parse_mode: "HTML" },
        );
        await showWelcomeScreen(ctx, userId);
      } catch (err: any) {
        if (err?.errorMessage === "SESSION_PASSWORD_NEEDED") {
          updateUser(userId, { authState: "awaiting_2fa" });
          await ctx.reply(
            "🔐 Your account has <b>2-Step Verification</b> enabled.\n\nPlease enter your 2FA password:",
            { parse_mode: "HTML" },
          );
        } else if (err?.errorMessage === "PHONE_CODE_INVALID") {
          await ctx.reply("❌ Incorrect code. Please try again:");
        } else if (err?.errorMessage === "PHONE_CODE_EXPIRED") {
          removeClient(userId);
          updateUser(userId, { authState: "awaiting_phone", phoneCodeHash: undefined });
          await ctx.reply("❌ Code expired. Please enter your phone number again:");
        } else {
          logger.error({ err, userId }, "SignIn error");
          await ctx.reply(
            `❌ Login failed: <code>${err?.message ?? "Unknown error"}</code>\n\nSend /start to try again.`,
            { parse_mode: "HTML" },
          );
        }
      }
      break;
    }

    case "awaiting_2fa": {
      const client = getClient(userId);
      if (!client) {
        updateUser(userId, { authState: "awaiting_phone" });
        return ctx.reply("⚠️ Session lost. Please enter your phone number again:");
      }
      try {
        const pwdInfo = await client.invoke(new Api.account.GetPassword());
        const srpCheck = await computeCheck(pwdInfo, text);
        await client.invoke(new Api.auth.CheckPassword({ password: srpCheck }));
        const sessionString = String(client.session.save());
        updateUser(userId, { authState: "authenticated", sessionString });
        await ctx.reply(
          "✅ <b>Your account has been connected, now proceed.</b>",
          { parse_mode: "HTML" },
        );
        await showWelcomeScreen(ctx, userId);
      } catch (err: any) {
        logger.error({ err, userId }, "2FA error");
        if (err?.errorMessage === "PASSWORD_HASH_INVALID") {
          await ctx.reply("❌ Incorrect 2FA password. Please try again:");
        } else {
          await ctx.reply(
            `❌ 2FA failed: <code>${err?.message ?? "Unknown error"}</code>\n\nSend /start to try again.`,
            { parse_mode: "HTML" },
          );
        }
      }
      break;
    }

    case "awaiting_target": {
      const raw = text
        .replace(/^https?:\/\/t\.me\//i, "")
        .replace(/\/+$/, "")
        .replace(/^@+/, "")
        .trim();
      const handle = `@${raw}`;

      const client = await ensureConnected(userId);
      if (!client) {
        updateUser(userId, { authState: "authenticated" });
        return ctx.reply("❌ Session expired. Please /start again.");
      }

      const verifyMsg = await ctx.reply("⏳ Verifying channel…");
      try {
        const entity = await client.getInputEntity(handle);
        const participants = await client.invoke(
          new Api.channels.GetParticipants({
            channel: entity,
            filter: new Api.ChannelParticipantsAdmins(),
            offset: 0,
            limit: 200,
            hash: BigInt(0),
          }),
        );
        const me = await client.getMe();
        const meId = String((me as any).id ?? "");
        const isAdmin = (participants as any).participants?.some((p: any) => {
          const pid = String(p.userId ?? p.id ?? "");
          return pid === meId || p.className === "ChannelParticipantCreator";
        });

        await ctx.telegram.deleteMessage(ctx.chat.id, verifyMsg.message_id).catch(() => {});

        if (!isAdmin) {
          updateUser(userId, { authState: "authenticated" });
          return ctx.reply(
            `❌ You are not an admin of <b>${handle}</b>.\n\nProvide a channel where you have admin rights, or /cancel to go back.`,
            { parse_mode: "HTML" },
          );
        }

        let pendingCount = 0;
        try {
          const importers = await client.invoke(
            new Api.messages.GetChatInviteImporters({
              peer: entity,
              requested: true,
              limit: 100,
              offsetDate: 0,
              offsetUser: new Api.InputUserEmpty(),
            }),
          );
          pendingCount = (importers as any).count ?? importers.importers?.length ?? 0;
        } catch {
        }

        updateUser(userId, { authState: "authenticated", targetChannel: handle });
        const pendingLine = pendingCount > 0
          ? `\n👥 <b>Pending join requests:</b> <code>${pendingCount}</code>`
          : `\n👥 <b>Pending join requests:</b> None found`;
        await showMainMenu(ctx, userId, `✅ <b>Target set to ${handle}!</b>${pendingLine}`);
      } catch (err: any) {
        await ctx.telegram.deleteMessage(ctx.chat.id, verifyMsg.message_id).catch(() => {});
        logger.error({ err, userId }, "Set target error");
        updateUser(userId, { authState: "authenticated" });
        await ctx.reply(
          `❌ Could not verify <b>${handle}</b>.\n\n<code>${err?.message ?? "Unknown error"}</code>\n\nCheck the username and try again, or /cancel to go back.`,
          { parse_mode: "HTML" },
        );
      }
      break;
    }

    case "awaiting_message": {
      updateUser(userId, { authState: "authenticated", dmMessage: text });
      await showMainMenu(ctx, userId, `✅ <b>Message saved!</b>\n\n<blockquote>${text}</blockquote>`);
      break;
    }

    case "awaiting_utr": {
      const utr = text.replace(/\s+/g, "");
      if (!/^\d{9,25}$/.test(utr)) {
        return ctx.reply(
          "❌ Invalid UTR format.\n\nPlease enter the numeric Transaction ID / UTR shown in your payment app (9–25 digits).",
          { parse_mode: "HTML" },
        );
      }

      const plan = user.pendingPlan ? PLANS[user.pendingPlan] : null;
      if (!plan) {
        updateUser(userId, { authState: "authenticated" });
        return ctx.reply("Something went wrong. Please tap ⭐ Premium again.");
      }

      updateUser(userId, { pendingUtr: utr, authState: "authenticated" });

      await ctx.reply(
        `⏳ <b>UTR received:</b> <code>${utr}</code>\n\nYour payment is being reviewed. You will be notified once verified.`,
        { parse_mode: "HTML" },
      );

      const adminKeyboard = Markup.inlineKeyboard([
        [
          Markup.button.callback("✅ Approve", `pay_ok_${userId}`),
          Markup.button.callback("❌ Reject", `pay_no_${userId}`),
        ],
      ]);

      let userName = String(ctx.from.first_name ?? "");
      if (ctx.from.last_name) userName += ` ${ctx.from.last_name}`;
      if (ctx.from.username) userName += ` (@${ctx.from.username})`;

      const notifyTarget = adminBot ?? bot;
      await notifyTarget.telegram.sendMessage(
        ADMIN_ID,
        `💳 <b>New Payment Request</b>\n\n` +
        `👤 <b>User:</b> ${userName}\n` +
        `🆔 <b>User ID:</b> <code>${userId}</code>\n` +
        `📦 <b>Plan:</b> ${plan.label} (${plan.price})\n` +
        `🔢 <b>UTR:</b> <code>${utr}</code>`,
        { ...adminKeyboard, parse_mode: "HTML" },
      ).catch((err) => logger.error({ err }, "Failed to notify admin"));

      break;
    }

    default: {
      await ctx.reply("Send /start to begin.");
      break;
    }
  }
  } catch (err) {
    logger.error({ err, userId }, "Text handler error");
    await ctx.reply("⚠️ Something went wrong. Please send /start to try again.").catch(() => {});
  }
});

async function launchWithRetry(): Promise<void> {
  while (true) {
    try {
      await bot.launch({ dropPendingUpdates: false });
      break;
    } catch (err: any) {
      if (err?.message?.includes("terminated by other getUpdates request")) {
        logger.warn("Another bot instance detected, waiting 5s...");
        await new Promise((r) => setTimeout(r, 5000));
      } else {
        logger.error({ err }, "Bot launch error, retrying in 10s");
        await new Promise((r) => setTimeout(r, 10000));
      }
    }
  }
}

export async function launchBot(): Promise<void> {
  resetTransientStates();

  const saved = getSavedSessions();
  for (const [userIdStr, sessionString] of Object.entries(saved)) {
    const userId = parseInt(userIdStr);
    await restoreSession(userId, sessionString).catch(() => {});
  }

  process.once("SIGINT", () => bot.stop("SIGINT"));
  process.once("SIGTERM", () => bot.stop("SIGTERM"));

  launchWithRetry().catch((err) =>
    logger.error({ err }, "Fatal: bot polling stopped"),
  );

  logger.info("Telegram bot launched with MTProto support");
}
