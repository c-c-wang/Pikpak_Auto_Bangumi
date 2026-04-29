import { createLogger } from "../logger.ts";

const logger = createLogger("notification-center");

export interface NotificationEvent {
  id: number;
  type: string;
  level: "info" | "warn" | "error";
  message: string;
  context?: Record<string, unknown>;
  createdAt: string;
}

const events: NotificationEvent[] = [];
let nextId = 1;

export function emitNotification(event: Omit<NotificationEvent, "id" | "createdAt">): NotificationEvent {
  const created = {
    ...event,
    id: nextId,
    createdAt: new Date().toISOString(),
  } satisfies NotificationEvent;
  nextId += 1;
  events.unshift(created);
  if (events.length > 100) {
    events.length = 100;
  }
  logger.info("Notification emitted", { type: created.type, level: created.level, message: created.message });
  return created;
}

export function listNotifications(): NotificationEvent[] {
  return [...events];
}

export function clearNotifications(): void {
  events.length = 0;
  nextId = 1;
}