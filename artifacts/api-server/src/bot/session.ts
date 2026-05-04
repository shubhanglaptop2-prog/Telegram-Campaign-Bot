export type AwaitingInput = "target" | "message" | null;

export interface UserSession {
  targetChannel: string | null;
  dmMessage: string | null;
  awaiting: AwaitingInput;
}

const sessions = new Map<number, UserSession>();

export function getSession(userId: number): UserSession {
  if (!sessions.has(userId)) {
    sessions.set(userId, { targetChannel: null, dmMessage: null, awaiting: null });
  }
  return sessions.get(userId)!;
}

export function setSession(userId: number, patch: Partial<UserSession>): void {
  const current = getSession(userId);
  sessions.set(userId, { ...current, ...patch });
}
