import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_FILE = path.join(__dirname, "../../data/sessions.json");

export type AuthState =
  | "idle"
  | "awaiting_phone"
  | "awaiting_code"
  | "awaiting_2fa"
  | "authenticated"
  | "awaiting_target"
  | "awaiting_message";

export interface UserData {
  authState: AuthState;
  phone?: string;
  phoneCodeHash?: string;
  sessionString?: string;
  targetChannel?: string;
  dmMessage?: string;
}

let store: Record<string, UserData> = {};

function loadFromDisk(): void {
  try {
    if (fs.existsSync(DATA_FILE)) {
      store = JSON.parse(fs.readFileSync(DATA_FILE, "utf-8"));
    }
  } catch {
    store = {};
  }
}

function saveToDisk(): void {
  try {
    fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
    fs.writeFileSync(DATA_FILE, JSON.stringify(store, null, 2));
  } catch {
  }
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
  saveToDisk();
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
