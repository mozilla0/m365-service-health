import { TableClient, odata } from "@azure/data-tables";
import { getCredential } from "./auth";
import { config } from "./config";
import { EventType, IssueState, Route, SentinelMode } from "./types";

function table(name: string): TableClient {
  const full = `${config.tablePrefix}${name}`;
  if (config.tableAccountUrl) return new TableClient(config.tableAccountUrl, full, getCredential());
  const cs = config.tableConnectionString;
  if (!cs) throw new Error("STATE_TABLE_ACCOUNT_URL oder STATE_TABLE_CONNECTION_STRING setzen.");
  return TableClient.fromConnectionString(cs, full, { allowInsecureConnection: cs.includes("UseDevelopmentStorage") });
}

const ensured = new Set<string>();
async function ready(name: string): Promise<TableClient> {
  const t = table(name);
  if (!ensured.has(name)) {
    await t.createTable(); // idempotent
    ensured.add(name);
  }
  return t;
}

/** Table-Storage-RowKeys dürfen kein / \ # ? enthalten. */
export function rowKeyOf(key: string): string {
  return key === "*" ? "_default" : Buffer.from(key.trim().toLowerCase(), "utf8").toString("base64url");
}

// ---------- Issue-Zustand ----------

export async function loadState(): Promise<Map<string, IssueState>> {
  const t = await ready("State");
  const map = new Map<string, IssueState>();
  for await (const e of t.listEntities<Record<string, unknown>>({ queryOptions: { filter: odata`PartitionKey eq 'issue'` } })) {
    map.set(e.rowKey as string, {
      id: e.rowKey as string,
      lastModifiedDateTime: e.lastModifiedDateTime as string,
      status: e.status as string,
      isResolved: Boolean(e.isResolved),
    });
  }
  return map;
}

export async function saveState(s: IssueState): Promise<void> {
  const t = await ready("State");
  await t.upsertEntity({ partitionKey: "issue", rowKey: s.id, lastModifiedDateTime: s.lastModifiedDateTime, status: s.status, isResolved: s.isResolved }, "Replace");
}

export async function getMeta(key: string): Promise<string | undefined> {
  const t = await ready("State");
  try {
    const e = await t.getEntity<{ value: string }>("meta", key);
    return e.value;
  } catch (err: any) {
    if (err?.statusCode === 404) return undefined;
    throw err;
  }
}

export async function setMeta(key: string, value: string): Promise<void> {
  const t = await ready("State");
  await t.upsertEntity({ partitionKey: "meta", rowKey: key, value }, "Replace");
}

// ---------- Routing ----------

const MODES: SentinelMode[] = ["off", "log", "incident"];
const EVENTS: EventType[] = ["new", "updated", "resolved"];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const THREEMA_RE = /^([A-Z0-9*]{8}|\+\d{7,15}|[^\s@]+@[^\s@]+\.[^\s@]+)$/;

function list(value: unknown, split = /[;,\s]+/): string[] {
  const arr = Array.isArray(value) ? value : String(value ?? "").split(split);
  return [...new Set(arr.map((s) => String(s).trim()).filter(Boolean))];
}

function httpsUrls(value: unknown, label: string): string[] {
  const urls = list(value, /[\s;]+/);
  for (const u of urls) {
    let ok = false;
    try {
      ok = new URL(u).protocol === "https:";
    } catch {
      /* ungültig */
    }
    if (!ok) throw new Error(`${label}: nur HTTPS-URLs erlaubt (${u.slice(0, 60)})`);
  }
  return urls;
}

/** Validiert und normalisiert eine Regel aus dem Admin-UI. Wirft bei ungültigen Werten. */
export function sanitizeRoute(input: any): Route {
  const key = String(input?.key ?? "").trim();
  if (!key) throw new Error("key (Servicename oder *) fehlt.");
  const emailRecipients = list(input.emailRecipients);
  const bad = emailRecipients.filter((m) => !EMAIL_RE.test(m));
  if (bad.length) throw new Error(`Ungültige E-Mail-Adresse(n): ${bad.join(", ")}`);
  const threemaRecipients = list(input.threemaRecipients).map((r) => (/^[a-z0-9*]{8}$/i.test(r) && !r.includes("@") ? r.toUpperCase() : r));
  const badThreema = threemaRecipients.filter((r) => !THREEMA_RE.test(r));
  if (badThreema.length) throw new Error(`Ungültige Threema-Empfänger: ${badThreema.join(", ")} (Threema-ID, +41… oder E-Mail)`);
  const teamsWebhooks = httpsUrls(input.teamsWebhooks, "Teams");
  const slackWebhooks = httpsUrls(input.slackWebhooks, "Slack");
  const webhooks = httpsUrls(input.webhooks, "Webhook");
  const sentinel = MODES.includes(input.sentinel) ? input.sentinel : "off";
  const classifications = (Array.isArray(input.classifications) ? input.classifications : ["incident"])
    .map((c: string) => String(c).toLowerCase())
    .filter((c: string) => c === "incident" || c === "advisory");
  const notifyOn = (Array.isArray(input.notifyOn) ? input.notifyOn : EVENTS).filter((e: EventType) => EVENTS.includes(e));
  return {
    key,
    enabled: input.enabled !== false,
    emailRecipients,
    sentinel,
    teamsWebhooks,
    threemaRecipients,
    slackWebhooks,
    webhooks,
    classifications,
    notifyOn,
  };
}

export async function listRoutes(): Promise<Route[]> {
  const t = await ready("Routes");
  const routes: Route[] = [];
  for await (const e of t.listEntities<{ json: string }>()) {
    try {
      routes.push(sanitizeRoute(JSON.parse(e.json)));
    } catch {
      /* defekte Zeile ignorieren */
    }
  }
  return routes.sort((a, b) => (a.key === "*" ? -1 : b.key === "*" ? 1 : a.key.localeCompare(b.key)));
}

export async function upsertRoute(route: Route): Promise<void> {
  const t = await ready("Routes");
  await t.upsertEntity({ partitionKey: "route", rowKey: rowKeyOf(route.key), json: JSON.stringify(route) }, "Replace");
}

export async function deleteRoute(key: string): Promise<void> {
  const t = await ready("Routes");
  try {
    await t.deleteEntity("route", rowKeyOf(key));
  } catch (err: any) {
    if (err?.statusCode !== 404) throw err;
  }
}
