import { Telegraf, Markup } from "telegraf";
import { logger } from "../lib/logger.js";
import { getUser, updateUser, isPremiumActive, getAllUsers } from "./session.js";

const ADMIN_BOT_TOKEN = process.env["ADMIN_BOT_TOKEN"];
const ADMIN_ID = parseInt(process.env["ADMIN_ID"] ?? "0");

const PLANS: Record<string, { label: string; price: string; days: number }> = {
  plan_1day:   { label: "1 Day",   price: "₹15",  days: 1  },
  plan_3day:   { label: "3 Days",  price: "₹45",  days: 3  },
  plan_7day:   { label: "7 Days",  price: "₹80",  days: 7  },
  plan_1month: { label: "1 Month", price: "₹150", days: 30 },
};

export let adminBot: Telegraf | null = null;

function isAdmin(userId: number): boolean {
  return userId === ADMIN_ID;
}

export async function launchAdminBot(): Promise<void> {
  if (!ADMIN_BOT_TOKEN) {
    logger.warn("ADMIN_BOT_TOKEN not set — admin bot disabled");
    return;
  }
  if (!ADMIN_ID) {
    logger.warn("ADMIN_ID not set — admin bot disabled");
    return;
  }

  const bot = new Telegraf(ADMIN_BOT_TOKEN);
  adminBot = bot;

  bot.start(async (ctx) => {
    if (!isAdmin(ctx.from.id)) {
      return ctx.reply("⛔ Unauthorized.");
    }
    await ctx.reply(
      `👑 <b>Admin Panel</b>\n\nWelcome back! Here's what you can do:\n\n` +
      `• Payment requests arrive here automatically with Approve/Reject buttons.\n` +
      `• Use /users to list all registered users.\n` +
      `• Use /grant <userID> <plan> to manually grant premium.\n` +
      `• Use /revoke <userID> to remove premium.\n` +
      `• Use /check <userID> to check a user's status.`,
      { parse_mode: "HTML" },
    );
  });

  bot.command("users", async (ctx) => {
    if (!isAdmin(ctx.from.id)) return ctx.reply("⛔ Unauthorized.");

    const store = getAllUsers();
    const allUsers: string[] = [];

    for (const [id, data] of Object.entries(store)) {
      const u = data;
      const premium = isPremiumActive(parseInt(id));
      const expiry = u.premiumExpiry
        ? new Date(u.premiumExpiry).toLocaleDateString("en-IN")
        : "—";
      const state = u.authState ?? "idle";
      allUsers.push(
        `• <code>${id}</code> — ${state}${premium ? ` ⭐ (expires ${expiry})` : ""}`,
      );
    }

    if (!allUsers.length) return ctx.reply("No users yet.");

    const chunks: string[] = [];
    let current = `👥 <b>Users (${allUsers.length})</b>\n\n`;
    for (const line of allUsers) {
      if ((current + line).length > 3800) {
        chunks.push(current);
        current = "";
      }
      current += line + "\n";
    }
    if (current) chunks.push(current);

    for (const chunk of chunks) {
      await ctx.reply(chunk, { parse_mode: "HTML" });
    }
  });

  bot.command("check", async (ctx) => {
    if (!isAdmin(ctx.from.id)) return ctx.reply("⛔ Unauthorized.");
    const parts = ctx.message.text.split(/\s+/);
    const targetId = parseInt(parts[1] ?? "");
    if (isNaN(targetId)) return ctx.reply("Usage: /check <userID>");

    const u = getUser(targetId);
    const premium = isPremiumActive(targetId);
    const expiry = u.premiumExpiry
      ? new Date(u.premiumExpiry).toLocaleString("en-IN")
      : "—";

    await ctx.reply(
      `🔍 <b>User</b> <code>${targetId}</code>\n\n` +
      `Auth state: <code>${u.authState}</code>\n` +
      `Phone: <code>${u.phone ?? "—"}</code>\n` +
      `Premium: ${premium ? "⭐ Active" : "❌ None"}\n` +
      `Expiry: ${expiry}\n` +
      `Pending plan: ${u.pendingPlan ?? "—"}\n` +
      `Pending UTR: <code>${u.pendingUtr ?? "—"}</code>`,
      { parse_mode: "HTML" },
    );
  });

  bot.command("grant", async (ctx) => {
    if (!isAdmin(ctx.from.id)) return ctx.reply("⛔ Unauthorized.");
    const parts = ctx.message.text.split(/\s+/);
    const targetId = parseInt(parts[1] ?? "");
    const planKey = parts[2] ?? "";
    const plan = PLANS[planKey];

    if (isNaN(targetId) || !plan) {
      return ctx.reply(
        "Usage: /grant <userID> <plan>\n\nPlans: plan_1day, plan_3day, plan_7day, plan_1month",
      );
    }

    const expiryMs = Date.now() + plan.days * 24 * 60 * 60 * 1000;
    const expiryDate = new Date(expiryMs).toLocaleDateString("en-IN", {
      day: "numeric", month: "long", year: "numeric",
    });

    updateUser(targetId, {
      premiumExpiry: expiryMs,
      pendingPlan: undefined,
      pendingUtr: undefined,
    });

    await bot.telegram.sendMessage(
      targetId,
      `✅ <b>Premium Activated!</b>\n\n🎉 Your <b>${plan.label}</b> Premium plan has been granted by admin.\n\n📅 Expires: <b>${expiryDate}</b>`,
      { parse_mode: "HTML" },
    ).catch(() => {});

    await ctx.reply(
      `✅ Granted <b>${plan.label}</b> premium to user <code>${targetId}</code>.\nExpires: ${expiryDate}`,
      { parse_mode: "HTML" },
    );
    logger.info({ targetId, plan: plan.label }, "Premium manually granted by admin");
  });

  bot.command("revoke", async (ctx) => {
    if (!isAdmin(ctx.from.id)) return ctx.reply("⛔ Unauthorized.");
    const parts = ctx.message.text.split(/\s+/);
    const targetId = parseInt(parts[1] ?? "");
    if (isNaN(targetId)) return ctx.reply("Usage: /revoke <userID>");

    updateUser(targetId, { premiumExpiry: undefined });

    await bot.telegram.sendMessage(
      targetId,
      `⚠️ Your premium access has been revoked by admin.`,
    ).catch(() => {});

    await ctx.reply(`✅ Revoked premium for user <code>${targetId}</code>.`, { parse_mode: "HTML" });
    logger.info({ targetId }, "Premium revoked by admin");
  });

  bot.action(/^pay_ok_\d+$/, async (ctx) => {
    if (!isAdmin(ctx.from!.id)) return ctx.answerCbQuery("⛔ Unauthorized.");
    await ctx.answerCbQuery("✅ Payment approved!");

    const targetUserId = parseInt(String(ctx.callbackQuery!.data).replace("pay_ok_", ""));
    const user = getUser(targetUserId);
    const plan = user.pendingPlan ? PLANS[user.pendingPlan] : null;

    if (!plan) {
      return ctx.reply(`⚠️ No pending plan found for user <code>${targetUserId}</code>.`, { parse_mode: "HTML" });
    }

    const expiryMs = Date.now() + plan.days * 24 * 60 * 60 * 1000;
    const expiryDate = new Date(expiryMs).toLocaleDateString("en-IN", {
      day: "numeric", month: "long", year: "numeric",
    });

    updateUser(targetUserId, {
      premiumExpiry: expiryMs,
      pendingPlan: undefined,
      pendingUtr: undefined,
      authState: "authenticated",
    });

    await bot.telegram.sendMessage(
      targetUserId,
      `✅ <b>Payment Verified!</b>\n\n🎉 Your <b>${plan.label}</b> Premium plan is now active!\n\n📅 Expires: <b>${expiryDate}</b>\n\nEnjoy unlimited campaigns and all premium features!`,
      { parse_mode: "HTML" },
    ).catch(() => {});

    await ctx.editMessageReplyMarkup({ inline_keyboard: [] }).catch(() => {});
    await ctx.reply(
      `✅ Approved! Premium activated for user <code>${targetUserId}</code> (${plan.label}).`,
      { parse_mode: "HTML" },
    );
    logger.info({ targetUserId, plan: plan.label }, "Premium approved via admin bot");
  });

  bot.action(/^pay_no_\d+$/, async (ctx) => {
    if (!isAdmin(ctx.from!.id)) return ctx.answerCbQuery("⛔ Unauthorized.");
    await ctx.answerCbQuery("❌ Payment rejected.");

    const targetUserId = parseInt(String(ctx.callbackQuery!.data).replace("pay_no_", ""));
    const user = getUser(targetUserId);
    const utr = user.pendingUtr ?? "N/A";

    updateUser(targetUserId, {
      pendingPlan: undefined,
      pendingUtr: undefined,
      authState: "authenticated",
    });

    await bot.telegram.sendMessage(
      targetUserId,
      `❌ <b>Payment Declined</b>\n\nWe could not verify your transaction (UTR: <code>${utr}</code>).\n\nPlease check the payment and try again, or contact support.`,
      { parse_mode: "HTML" },
    ).catch(() => {});

    await ctx.editMessageReplyMarkup({ inline_keyboard: [] }).catch(() => {});
    await ctx.reply(
      `❌ Rejected UTR <code>${utr}</code> for user <code>${targetUserId}</code>.`,
      { parse_mode: "HTML" },
    );
    logger.info({ targetUserId, utr }, "Premium rejected via admin bot");
  });

  process.once("SIGINT", () => bot.stop("SIGINT"));
  process.once("SIGTERM", () => bot.stop("SIGTERM"));

  logger.info("Admin bot starting polling…");
  launchAdminBotWithRetry(bot).catch((err) =>
    logger.error({ err }, "Fatal: admin bot polling stopped"),
  );
}

async function launchAdminBotWithRetry(bot: Telegraf): Promise<void> {
  for (;;) {
    try {
      await bot.launch({ dropPendingUpdates: false });
      break;
    } catch (err: any) {
      if (err?.message?.includes("terminated by other getUpdates request")) {
        logger.warn("Another admin bot instance detected, waiting 5s...");
        await new Promise((r) => setTimeout(r, 5000));
      } else {
        logger.error({ err }, "Admin bot launch error, retrying in 10s");
        await new Promise((r) => setTimeout(r, 10000));
      }
    }
  }
}

export async function notifyAdmin(
  message: string,
  keyboard?: ReturnType<typeof Markup.inlineKeyboard>,
): Promise<void> {
  if (!adminBot || !ADMIN_ID) return;
  try {
    await adminBot.telegram.sendMessage(ADMIN_ID, message, {
      parse_mode: "HTML",
      ...(keyboard ?? {}),
    });
  } catch (err) {
    logger.error({ err }, "Failed to send admin notification");
  }
}
