import { config } from "./config";
import { findRoute } from "./detect";
import { dispatch } from "./runner";
import { getMeta, listRoutes, setMeta } from "./store";
import { DetectedEvent, EventType } from "./types";

export interface WatchdogState {
  fails: number;
  alerted: boolean;
}

export type WatchdogAction = "alert" | "recover" | "none";

/**
 * Reine Entscheidungslogik:
 * - Fehler zählt hoch; beim Erreichen der Schwelle einmalig «alert».
 * - Erfolg nach einem Alarm → «recover», Zähler zurück auf 0.
 */
export function nextWatchdog(prev: WatchdogState, success: boolean, threshold: number): { state: WatchdogState; action: WatchdogAction } {
  if (success) {
    return { state: { fails: 0, alerted: false }, action: prev.alerted ? "recover" : "none" };
  }
  const fails = prev.fails + 1;
  if (!prev.alerted && fails >= threshold) return { state: { fails, alerted: true }, action: "alert" };
  return { state: { fails, alerted: prev.alerted }, action: "none" };
}

export const WATCHDOG_ISSUE_ID = "WATCHDOG-SERVICEHEALTH";

export function watchdogEvent(action: "alert" | "recover", fails: number, lastError: string): DetectedEvent {
  const now = new Date().toISOString();
  const type: EventType = action === "alert" ? "new" : "resolved";
  return {
    type,
    issue: {
      id: WATCHDOG_ISSUE_ID,
      service: "Service-Health-Überwachung",
      title:
        action === "alert"
          ? `Dienststatus kann seit ${fails} Abfragen nicht gelesen werden – möglicher Grossausfall von Microsoft 365`
          : "Abfrage des Dienststatus funktioniert wieder",
      classification: "incident",
      status: action === "alert" ? "serviceInterruption" : "serviceRestored",
      isResolved: action === "recover",
      startDateTime: now,
      lastModifiedDateTime: now,
      impactDescription:
        action === "alert"
          ? "Die Microsoft-Graph-Service-Health-API antwortet nicht. Meldungen zu einzelnen Services fehlen, bis die Abfrage wieder funktioniert. Status zusätzlich unter https://status.cloud.microsoft prüfen."
          : "Die Überwachung läuft wieder normal; ausstehende Änderungen werden beim nächsten Lauf gemeldet.",
      posts: lastError ? [{ createdDateTime: now, description: { contentType: "text", content: `Letzter Fehler: ${lastError.slice(0, 500)}` } }] : [],
    },
  };
}

type Log = { info: (...a: unknown[]) => void; error: (...a: unknown[]) => void };

async function readState(): Promise<WatchdogState> {
  const [fails, alerted] = await Promise.all([getMeta("watchdogFails"), getMeta("watchdogAlerted")]);
  return { fails: Number(fails ?? 0) || 0, alerted: alerted === "true" };
}

async function writeState(s: WatchdogState): Promise<void> {
  await Promise.all([setMeta("watchdogFails", String(s.fails)), setMeta("watchdogAlerted", String(s.alerted))]);
}

/** Wird nach jedem Lauf aufgerufen. Fehler im Watchdog selbst werden nur geloggt. */
export async function recordRun(success: boolean, lastError: string, log: Log): Promise<void> {
  try {
    const prev = await readState();
    const { state, action } = nextWatchdog(prev, success, config.watchdogThreshold);
    if (state.fails !== prev.fails || state.alerted !== prev.alerted) await writeState(state);

    if (action !== "none") {
      const routes = await listRoutes();
      const route = findRoute(config.watchdogRoute, routes);
      if (route?.enabled) {
        const errors = await dispatch(watchdogEvent(action, prev.fails + (success ? 0 : 1), lastError), route);
        errors.forEach((e) => log.error(`Watchdog: ${e}`));
        log.info(`Watchdog: ${action} über Regel «${route.key}» versendet.`);
      } else {
        log.error(`Watchdog: ${action}, aber keine aktive Regel «${config.watchdogRoute}» gefunden.`);
      }
    }
  } catch (e: any) {
    log.error(`Watchdog fehlgeschlagen: ${e?.message ?? e}`);
  }

  // Dead-Man's-Switch: externer Dienst (z. B. healthchecks.io) alarmiert, wenn der Ping ausbleibt.
  const hb = config.heartbeatUrl;
  if (hb) {
    try {
      await fetch(success ? hb : `${hb.replace(/\/$/, "")}/fail`, { method: "POST", signal: AbortSignal.timeout(10000) });
    } catch (e: any) {
      log.error(`Heartbeat fehlgeschlagen: ${e?.message ?? e}`);
    }
  }
}
