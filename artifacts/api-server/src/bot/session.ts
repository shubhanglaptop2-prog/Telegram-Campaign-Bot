import fs from "fs";
import path from "path";
import { logger } from "../lib/logger.js";

const DATA_FILE = path.join(process.cwd(), "data", "sessions.json");

export type AuthState =
  | "idle"
  | "awaiting_phone"
  | "awaiting_code"
  | "awaiting_2fa"
  | "authenticated"
  | "awaiting_target"
  | "awaiting_message"
  | "awaiting_utr";

export interface PaymentRecord {
  plan: string;
  price: string;
  utr: string;
  approvedAt: number;
}

export interface UserData {
  authState: AuthState;
  phone?: string;
  phoneCodeHash?: string;
  sessionString?: string;
  targetChannel?: string;
  dmMessage?: string;
  pendingPlan?: string;
  pendingUtr?: string;
  premiumExpiry?: number;
  freeCampaignUsed?: boolean;
  banned?: boolean;
  displayName?: string;
  paymentHistory?: PaymentRecord[];
}

let store: Record<string, UserData> = {};
let saveTimer: ReturnType<typeof setTimeout> | null = null;

function loadFromDisk(): void {
  try {
    if (fs.existsSync(DATA_FILE)) {
      const raw = fs.readFileSync(DATA_FILE, "utf-8");
      store = JSON.parse(raw);
      logger.info({ count: Object.keys(store).length }, "Sessions loaded from disk");
    }
  } catch (err) {
    logger.warn({ err }, "Could not load sessions, starting fresh");
    store = {};
  }
}

function saveToDisk(): void {
  try {
    fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
    fs.writeFileSync(DATA_FILE, JSON.stringify(store, null, 2));
  } catch (err) {
    logger.warn({ err }, "Could not save sessions to disk");
  }
}

function scheduleSave(): void {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    saveToDisk();
  }, 300);
}

loadFromDisk();

export function getUser(userId: number): UserData {
  const key = String(userId);
  if (!store[key]) {
    store[key] = { authState: "idle" };
  }
  return store[key]!;
}

export function updateUser(userId: number, patch: Partial<UserData>): void {
  const key = String(userId);
  store[key] = { ...getUser(userId), ...patch };
  scheduleSave();
}

export function getAllUsers(): Record<string, UserData> {
  return store;
}

export function getSavedSessions(): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, val] of Object.entries(store)) {
    if (val.sessionString) {
      result[key] = val.sessionString;
    }
  }
  return result;
}

export function isPremiumActive(userId: number): boolean {
  const u = getUser(userId);
  return !!u.premiumExpiry && u.premiumExpiry > Date.now();
}

export function resetTransientStates(): void {
  let changed = 0;
  for (const [key, val] of Object.entries(store)) {
    if (val.authState === "awaiting_code" || val.authState === "awaiting_2fa") {
      store[key] = { ...val, authState: "awaiting_phone", phoneCodeHash: undefined };
      changed++;
    } else if (
      val.authState === "awaiting_target" ||
      val.authState === "awaiting_message" ||
      val.authState === "awaiting_utr"
    ) {
      store[key] = { ...val, authState: val.sessionString ? "authenticated" : "idle" };
      changed++;
    }
  }
  if (changed > 0) {
    saveToDisk();
    logger.info({ changed }, "Reset transient auth states on startup");
  }
}
