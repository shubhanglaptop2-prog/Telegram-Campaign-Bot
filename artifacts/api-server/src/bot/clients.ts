import { TelegramClient } from "telegram";
import { StringSession } from "telegram/sessions/index.js";
import { logger } from "../lib/logger.js";

const API_ID = parseInt(process.env["API_ID"] ?? "0");
const API_HASH = process.env["API_HASH"] ?? "";

const clientMap = new Map<number, TelegramClient>();

export function createClient(sessionString = ""): TelegramClient {
  return new TelegramClient(new StringSession(sessionString), API_ID, API_HASH, {
    connectionRetries: 5,
    useWSS: false,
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

export function getClient(userId: number): TelegramClient | undefined {
  return clientMap.get(userId);
}

export function removeClient(userId: number): void {
  const client = clientMap.get(userId);
  if (client) {
    client.disconnect().catch(() => {});
    clientMap.delete(userId);
  }
}

export { API_ID, API_HASH };
