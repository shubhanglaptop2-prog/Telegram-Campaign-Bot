import { Telegraf, Markup } from "telegraf";
import { message } from "telegraf/filters";
import { logger } from "../lib/logger.js";
import { getUser, updateUser, isPremiumActive, getAllUsers, PaymentRecord } from "./session.js";

const ADMIN_BOT_TOKEN = process.env["ADMIN_BOT_TOKEN"];
const ADMIN_ID = parseInt(process.env["ADMIN_ID"] ?? "0");

const PLANS: Record<string, { label: string; price: string; days: number }> = {
  plan_1day:   { label: "1 Day",   price: "₹15",  days: 1  },
  plan_3day:   { label: "3 Days",  price: "₹45",  days: 3  },
  plan_7day:   { label: "7 Days",  price: "₹80",  days: 7  },
  plan_1month: { label: "1 Month", price: "₹150", days: 30 },
};

export let adminBot: Telegraf | null = null;

let adminAction: "awaiting_ban_id" | "awaiting_unban_id" | null = null;

function isAdmin(userId: number): boolean {
  return userId === ADMIN_ID;
}

const adminPanel = Markup.inlineKeyboard([
  [
    Markup.button.callback("👥 Users", "adm_users"),
    Markup.button.callback("💳 Payments", "adm_payments"),
  ],
  [Markup.button.callback("⏳ Payments Pending", "adm_pending")],
  [
    Markup.button.callback("🚫 Ban User", "adm_ban"),
    Markup.button.callback("✅ Unban User", "adm_unban"),
  ],
]);

async function sendChunked(ctx: any, lines: string[], header: string): Promise<void> {
  if (!lines.length) {
    await ctx.reply(`${header}\n\n<i>Nothing to show.</i>`, { parse_mode: "HTML" });
    return;
  }
  const chunks: string[] = [];
  let current = `${header}\n\n`;
  for (const line of lines) {
    if ((current + line + "\n").length > 3800) {
      chunks.push(current);
      current = "";
    }
    current += line + "\n";
  }
  if (current) chunks.push(current);
  for (const chunk of chunks) {
    await ctx.reply(chunk, { parse_mode: "HTML" });
  }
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
    if (!isAdmin(ctx.from.id)) return ctx.reply("⛔ Unauthorized.");
    adminAction = null;
    const store = getAllUsers();
    const total = Object.keys(store).length;
    const premium = Object.values(store).filter(u => isPremiumActive(
      parseInt(Object.keys(store).find(k => store[k] === u) ?? "0")
    )).length;
    const banned = Object.values(store).filter(u => u.banned).length;
    const pending = Object.values(store).filter(u => u.pendingPlan && u.pendingUtr).length;

    await ctx.reply(
      `👑 <b>Admin Panel</b>\n\n` +
      `📊 <b>Quick Stats</b>\n` +
      `• Total users: <b>${total}</b>\n` +
      `• Premium active: <b>${premium}</b>\n` +
      `• Payments pending: <b>${pending}</b>\n` +
      `• Banned: <b>${banned}</b>\n\n` +
      `Choose an action:`,
      { ...adminPanel, parse_mode: "HTML" },
    );
  });

  bot.action("adm_users", async (ctx) => {
    if (!isAdmin(ctx.from!.id)) return ctx.answerCbQuery("⛔ Unauthorized.");
    await ctx.answerCbQuery();
    adminAction = null;

    const store = getAllUsers();
    const lines: string[] = [];

    for (const [id, u] of Object.entries(store)) {
      const premium = isPremiumActive(parseInt(id));
      const expiry = u.premiumExpiry
        ? new Date(u.premiumExpiry).toLocaleDateString("en-IN")
        : "";
      const name = u.displayName ? `${u.displayName} ` : "";
      const tags: string[] = [];
      if (u.sessionString) tags.push("🟢 Connected");
      else tags.push("🔴 Not connected");
      if (premium) tags.push(`⭐ Premium (till ${expiry})`);
      if (u.banned) tags.push("🚫 Banned");

      lines.push(`• ${name}<code>${id}</code>\n  ${tags.join(" | ")}`);
    }

    await sendChunked(ctx, lines, `👥 <b>All Users (${lines.length})</b>`);
  });

  bot.action("adm_payments", async (ctx) => {
    if (!isAdmin(ctx.from!.id)) return ctx.answerCbQuery("⛔ Unauthorized.");
    await ctx.answerCbQuery();
    adminAction = null;

    const store = getAllUsers();
    const lines: string[] = [];

    for (const [id, u] of Object.entries(store)) {
      if (!u.paymentHistory?.length) continue;
      const name = u.displayName ? `${u.displayName} ` : "";
      for (const p of u.paymentHistory) {
        const date = new Date(p.approvedAt).toLocaleString("en-IN");
        lines.push(
          `• ${name}<code>${id}</code>\n  📦 ${p.plan} (${p.price}) | 🔢 UTR: <code>${p.utr}</code>\n  ✅ Approved: ${date}`,
        );
      }
    }

    await sendChunked(ctx, lines, `💳 <b>Approved Payments (${lines.length})</b>`);
  });

  bot.action("adm_pending", async (ctx) => {
    if (!isAdmin(ctx.from!.id)) return ctx.answerCbQuery("⛔ Unauthorized.");
    await ctx.answerCbQuery();
    adminAction = null;

    const store = getAllUsers();
    const lines: string[] = [];

    for (const [id, u] of Object.entries(store)) {
      if (!u.pendingPlan || !u.pendingUtr) continue;
      const name = u.displayName ? `${u.displayName} ` : "";
      const plan = PLANS[u.pendingPlan];
      lines.push(
        `• ${name}<code>${id}</code>\n  📦 ${plan?.label ?? u.pendingPlan} (${plan?.price ?? "?"})\n  🔢 UTR: <code>${u.pendingUtr}</code>`,
      );
    }

    await sendChunked(ctx, lines, `⏳ <b>Payments Pending (${lines.length})</b>`);
  });

  bot.action("adm_ban", async (ctx) => {
    if (!isAdmin(ctx.from!.id)) return ctx.answerCbQuery("⛔ Unauthorized.");
    await ctx.answerCbQuery();
    adminAction = "awaiting_ban_id";
    await ctx.reply(
      "🚫 <b>Ban User</b>\n\nSend the <b>User ID</b> (numeric) of the user you want to ban.\n\nSend /cancel to cancel.",
      { parse_mode: "HTML" },
    );
  });

  bot.action("adm_unban", async (ctx) => {
    if (!isAdmin(ctx.from!.id)) return ctx.answerCbQuery("⛔ Unauthorized.");
    await ctx.answerCbQuery();
    adminAction = "awaiting_unban_id";
    await ctx.reply(
      "✅ <b>Unban User</b>\n\nSend the <b>User ID</b> (numeric) of the user you want to unban.\n\nSend /cancel to cancel.",
      { parse_mode: "HTML" },
    );
  });

  bot.command("cancel", async (ctx) => {
    if (!isAdmin(ctx.from.id)) return;
    adminAction = null;
    await ctx.reply("❌ Action cancelled.", { ...adminPanel });
  });

  bot.on(message("text"), async (ctx) => {
    if (!isAdmin(ctx.from.id)) return;
    const text = ctx.message.text.trim();
    if (text.startsWith("/")) return;

    if (adminAction === "awaiting_ban_id") {
      const targetId = parseInt(text);
      if (isNaN(targetId)) return ctx.reply("❌ Invalid ID. Please send a numeric user ID.");

      updateUser(targetId, { banned: true });
      adminAction = null;

      await bot.telegram.sendMessage(
        targetId,
        "🚫 You have been <b>banned</b> from using this bot.\n\nContact support if you believe this is a mistake.",
        { parse_mode: "HTML" },
      ).catch(() => {});

      await ctx.reply(
        `🚫 User <code>${targetId}</code> has been banned.`,
        { ...adminPanel, parse_mode: "HTML" },
      );
      logger.info({ targetId }, "User banned by admin");
      return;
    }

    if (adminAction === "awaiting_unban_id") {
      const targetId = parseInt(text);
      if (isNaN(targetId)) return ctx.reply("❌ Invalid ID. Please send a numeric user ID.");

      updateUser(targetId, { banned: false });
      adminAction = null;

      await bot.telegram.sendMessage(
        targetId,
        "✅ Your ban has been <b>lifted</b>. You can now use the bot again.",
        { parse_mode: "HTML" },
      ).catch(() => {});

      await ctx.reply(
        `✅ User <code>${targetId}</code> has been unbanned.`,
        { ...adminPanel, parse_mode: "HTML" },
      );
      logger.info({ targetId }, "User unbanned by admin");
      return;
    }

    await ctx.reply("Use the buttons below or a command.", adminPanel);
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
      `Name: ${u.displayName ?? "—"}\n` +
      `Auth state: <code>${u.authState}</code>\n` +
      `Phone: <code>${u.phone ?? "—"}</code>\n` +
      `Premium: ${premium ? "⭐ Active" : "❌ None"}\n` +
      `Expiry: ${expiry}\n` +
      `Pending plan: ${u.pendingPlan ?? "—"}\n` +
      `Pending UTR: <code>${u.pendingUtr ?? "—"}</code>\n` +
      `Banned: ${u.banned ? "🚫 Yes" : "No"}\n` +
      `Payments: ${u.paymentHistory?.length ?? 0}`,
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

    const record: PaymentRecord = {
      plan: plan.label,
      price: plan.price,
      utr: user.pendingUtr ?? "N/A",
      approvedAt: Date.now(),
    };

    updateUser(targetUserId, {
      premiumExpiry: expiryMs,
      pendingPlan: undefined,
      pendingUtr: undefined,
      authState: "authenticated",
      paymentHistory: [...(user.paymentHistory ?? []), record],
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
