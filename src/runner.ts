import { config } from "./config";
import { detectEvents, findRoute, shouldNotify, toState } from "./detect";
import { listIssues } from "./graph";
import { notifyEmail } from "./notify/email";
import { notifySentinel } from "./notify/sentinel";
import { notifySlack, notifyTeams, notifyThreema, notifyWebhooks } from "./notify/channels";
import { getMeta, listRoutes, loadState, saveState, setMeta } from "./store";
import { DetectedEvent, Route } from "./types";

type Log = { info: (...a: unknown[]) => void; warn: (...a: unknown[]) => void; error: (...a: unknown[]) => void };

export interface RunSummary {
  baseline: boolean;
  issues: number;
  events: number;
  notified: number;
  errors: string[];
}

/** Versendet ein Ereignis über alle Kanäle der Regel. Liefert Fehlermeldungen zurück. */
export async function dispatch(ev: DetectedEvent, route: Route): Promise<string[]> {
  const errors: string[] = [];
  const jobs: Array<[string, () => Promise<void>]> = [];
  if (route.emailRecipients.length) jobs.push(["E-Mail", () => notifyEmail(ev, route)]);
  if (route.sentinel !== "off") jobs.push([`Sentinel (${route.sentinel})`, () => notifySentinel(ev, route)]);
  if (route.teamsWebhooks.length) jobs.push(["Teams", () => notifyTeams(ev, route)]);
  if (route.threemaRecipients.length) jobs.push(["Threema", () => notifyThreema(ev, route)]);
  if (route.slackWebhooks.length) jobs.push(["Slack", () => notifySlack(ev, route)]);
  if (route.webhooks.length) jobs.push(["Webhook", () => notifyWebhooks(ev, route)]);
  for (const [name, job] of jobs) {
    try {
      await job();
    } catch (e: any) {
      errors.push(`${ev.issue.id} → ${name}: ${e?.message ?? e}`);
    }
  }
  return errors;
}

export async function runPoll(log: Log): Promise<RunSummary> {
  const [issues, state, routes] = await Promise.all([listIssues(), loadState(), listRoutes()]);
  const summary: RunSummary = { baseline: false, issues: issues.length, events: 0, notified: 0, errors: [] };

  if (config.baselineOnFirstRun && !(await getMeta("initialized"))) {
    for (const i of issues) await saveState(toState(i));
    await setMeta("initialized", new Date().toISOString());
    summary.baseline = true;
    log.info(`Erster Lauf: ${issues.length} bestehende Issues als Ausgangslage gespeichert, keine Meldungen versendet.`);
    return summary;
  }

  const events = detectEvents(issues, state);
  summary.events = events.length;
  const touched = new Set(events.map((e) => e.issue.id));

  for (const ev of events) {
    const route = findRoute(ev.issue.service, routes);
    if (!shouldNotify(ev, route)) {
      await saveState(toState(ev.issue));
      continue;
    }
    const errors = await dispatch(ev, route);
    if (errors.length) {
      // Zustand nicht speichern → nächster Lauf versucht es erneut.
      summary.errors.push(...errors);
      errors.forEach((e) => log.error(e));
    } else {
      summary.notified++;
      await saveState(toState(ev.issue));
      log.info(`${ev.type}: ${ev.issue.service} ${ev.issue.id} → gemeldet (${route.key})`);
    }
  }

  // Neue, bereits gelöste Issues still übernehmen.
  for (const i of issues) {
    if (!state.has(i.id) && !touched.has(i.id)) await saveState(toState(i));
  }

  await setMeta("lastRun", new Date().toISOString());
  if (!(await getMeta("initialized"))) await setMeta("initialized", new Date().toISOString());
  return summary;
}

/** Testmeldung für eine Regel (aus dem Admin-UI). */
export async function sendTest(route: Route): Promise<string[]> {
  const now = new Date().toISOString();
  const ev: DetectedEvent = {
    type: "new",
    issue: {
      id: `TEST${Date.now().toString().slice(-6)}`,
      title: "Testmeldung des M365 Service Health Notifiers",
      service: route.key === "*" ? "Standardregel" : route.key,
      classification: "incident",
      status: "investigating",
      isResolved: false,
      startDateTime: now,
      lastModifiedDateTime: now,
      impactDescription: "Dies ist eine Testmeldung. Es liegt keine echte Störung vor.",
      posts: [{ createdDateTime: now, description: { contentType: "text", content: "Testmeldung – bitte ignorieren." } }],
    },
  };
  return dispatch(ev, route);
}
