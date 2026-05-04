import { TelegramClient } from "telegram";
import { StringSession } from "telegram/sessions/index.js";
import { logger } from "../lib/logger.js";

const API_ID = parseInt(process.env["API_ID"] ?? "0");
const API_HASH = process.env["API_HASH"] ?? "";

const clientMap = new Map<number, TelegramClient>();

export function createClient(sessionString = ""): TelegramClient {
  return new TelegramClient(new StringSession(sessionString), API_ID, API_HASH, {
    connectionRetries: 10,
    retryDelay: 2000,
    useWSS: false,
    autoReconnect: true,
  });
}

export async function getOrCreateClient(
  userId: number,
  sessionString = "",
): Promise<TelegramClient> {
  let client = clientMap.get(userId);
  if (!client) {
    client = createClient(sessionString);
    await client.connect();
    clientMap.set(userId, client);
    logger.info({ userId }, "TelegramClient created and connected");
  }
  return client;
}

export async function ensureConnected(userId: number): Promise<TelegramClient | undefined> {
  const client = clientMap.get(userId);
  if (!client) return undefined;
  try {
    if (!client.connected) {
      await client.connect();
      logger.info({ userId }, "TelegramClient reconnected");
    }
  } catch (err) {
    logger.warn({ err, userId }, "Reconnect failed");
  }
  return client;
}

export function getClient(userId: number): TelegramClient | undefined {
  return clientMap.get(userId);
}

export function removeClient(userId: number): void {
  const client = clientMap.get(userId);
  if (client) {
    client.disconnect().catch(() => {});
    clientMap.delete(userId);
    logger.info({ userId }, "TelegramClient removed");
  }
}

export { API_ID, API_HASH };
