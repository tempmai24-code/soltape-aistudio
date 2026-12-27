import { sql } from "./db";
import { CHANNELS, publish } from "./redis";

export type LogLevel = "debug" | "info" | "warn" | "error";

export async function logEvent(
  level: LogLevel,
  source: string,
  message: string,
  context: Record<string, unknown> = {},
): Promise<void> {
  const entry = {
    loggedAt: new Date().toISOString(),
    level,
    source,
    message,
    context,
  };
  try {
    await sql(
      `insert into application_logs (level, source, message, context)
       values ($1, $2, $3, $4::jsonb)`,
      [level, source, message, JSON.stringify(context)],
    );
  } catch (error) {
    console.error("Failed to persist application log:", error instanceof Error ? error.message : error);
  }
  await publish(CHANNELS.logs, entry);
  const line = `[${level}] ${source}: ${message}`;
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}

export async function journalEvent(
  sessionId: string | null,
  eventType: string,
  payload: Record<string, unknown>,
): Promise<void> {
  const event = {
    sessionId,
    eventType,
    payload,
    createdAt: new Date().toISOString(),
  };
  try {
    await sql(
      `insert into journal_events (session_id, event_type, payload)
       values ($1, $2, $3::jsonb)`,
      [sessionId, eventType, JSON.stringify(payload)],
    );
  } catch (error) {
    console.error("Failed to persist journal event:", error instanceof Error ? error.message : error);
  }
  await publish(CHANNELS.journal, event);
  await publish(CHANNELS.events, event);
}
