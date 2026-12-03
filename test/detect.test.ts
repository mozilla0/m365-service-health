import { test } from "node:test";
import assert from "node:assert/strict";
import { detectEvents, findRoute, severityOf, shouldNotify } from "../src/detect";
import { incidentIdFor } from "../src/notify/sentinel";
import { signPayload, threemaRecipientField, truncateBytes } from "../src/notify/channels";
import { plainText, teamsCard } from "../src/notify/render";
import { nextWatchdog, watchdogEvent, WATCHDOG_ISSUE_ID } from "../src/watchdog";
import { rowKeyOf, sanitizeRoute } from "../src/store";
import { IssueState, Route, ServiceHealthIssue } from "../src/types";

const issue = (p: Partial<ServiceHealthIssue>): ServiceHealthIssue => ({
  id: "EX1",
  title: "t",
  service: "Exchange Online",
  classification: "incident",
  status: "investigating",
  isResolved: false,
  lastModifiedDateTime: "2026-12-01T10:00:00Z",
  ...p,
});

const route = (p: Partial<Route>): Route => ({
  key: "*",
  enabled: true,
  emailRecipients: ["a@b.ch"],
  sentinel: "off",
  teamsWebhooks: [],
  threemaRecipients: [],
  slackWebhooks: [],
  webhooks: [],
  classifications: ["incident"],
  notifyOn: ["new", "updated", "resolved"],
  ...p,
});

test("erkennt neue, aktualisierte und behobene Issues", () => {
  const state = new Map<string, IssueState>([
    ["EX2", { id: "EX2", lastModifiedDateTime: "2026-12-01T09:00:00Z", status: "investigating", isResolved: false }],
    ["EX3", { id: "EX3", lastModifiedDateTime: "2026-12-01T09:00:00Z", status: "investigating", isResolved: false }],
    ["EX4", { id: "EX4", lastModifiedDateTime: "2026-12-01T09:00:00Z", status: "investigating", isResolved: false }],
  ]);
  const ev = detectEvents(
    [
      issue({ id: "EX1" }),
      issue({ id: "EX2", lastModifiedDateTime: "2026-12-01T11:00:00Z", status: "restoringService" }),
      issue({ id: "EX3", isResolved: true, status: "serviceRestored", lastModifiedDateTime: "2026-12-01T12:00:00Z" }),
      issue({ id: "EX4", lastModifiedDateTime: "2026-12-01T09:00:00Z" }),
      issue({ id: "EX5", isResolved: true }),
    ],
    state,
  );
  assert.deepEqual(ev.map((e) => `${e.issue.id}:${e.type}`), ["EX1:new", "EX2:updated", "EX3:resolved"]);
});

test("Routing: Service-Regel vor Standardregel, case-insensitive", () => {
  const routes = [route({ key: "*" }), route({ key: "Microsoft Teams", emailRecipients: ["teams@x.ch"] })];
  assert.equal(findRoute("microsoft teams", routes)?.emailRecipients[0], "teams@x.ch");
  assert.equal(findRoute("SharePoint Online", routes)?.key, "*");
  assert.equal(findRoute("SharePoint Online", [route({ key: "Exchange Online" })]), undefined);
});

test("shouldNotify berücksichtigt aktiv, Klassifizierung und Ereignis", () => {
  const ev = { type: "updated" as const, issue: issue({ classification: "Advisory" }) };
  assert.equal(shouldNotify(ev, route({})), false);
  assert.equal(shouldNotify(ev, route({ classifications: ["incident", "advisory"] })), true);
  assert.equal(shouldNotify(ev, route({ classifications: ["advisory"], notifyOn: ["new"] })), false);
  assert.equal(shouldNotify(ev, route({ classifications: ["advisory"], enabled: false })), false);
});

test("Schweregrad", () => {
  assert.equal(severityOf(issue({ status: "serviceInterruption" })), "High");
  assert.equal(severityOf(issue({ status: "serviceDegradation" })), "Medium");
  assert.equal(severityOf(issue({ classification: "advisory" })), "Low");
  assert.equal(severityOf(issue({ isResolved: true })), "Informational");
});

test("Incident-ID ist stabil und GUID-förmig", () => {
  const a = incidentIdFor("EX123");
  assert.equal(a, incidentIdFor("EX123"));
  assert.notEqual(a, incidentIdFor("EX124"));
  assert.match(a, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});

test("sanitizeRoute validiert Eingaben", () => {
  const r = sanitizeRoute({ key: " Exchange Online ", emailRecipients: "a@b.ch; c@d.ch", sentinel: "bogus", classifications: ["Incident", "x"] });
  assert.deepEqual(r.emailRecipients, ["a@b.ch", "c@d.ch"]);
  assert.equal(r.sentinel, "off");
  assert.deepEqual(r.classifications, ["incident"]);
  assert.equal(r.key, "Exchange Online");
  assert.throws(() => sanitizeRoute({ key: "x", emailRecipients: ["kaputt"] }));
  assert.throws(() => sanitizeRoute({ key: "" }));
  assert.equal(rowKeyOf("*"), "_default");
  assert.doesNotMatch(rowKeyOf("Dynamics 365 / Power Apps"), /[\/\\#?]/);
});

test("sanitizeRoute: weitere Kanäle", () => {
  const r = sanitizeRoute({
    key: "Microsoft Teams",
    teamsWebhooks: "https://prod.westeurope.logic.azure.com/workflows/x\nhttps://prod.westeurope.logic.azure.com/workflows/x",
    threemaRecipients: "echoecho; +41791234567; it@contoso.ch",
    webhooks: ["https://ntfy.sh/m365-alerts"],
  });
  assert.deepEqual(r.teamsWebhooks, ["https://prod.westeurope.logic.azure.com/workflows/x"]);
  assert.deepEqual(r.threemaRecipients, ["ECHOECHO", "+41791234567", "it@contoso.ch"]);
  assert.deepEqual(r.slackWebhooks, []);
  assert.throws(() => sanitizeRoute({ key: "x", webhooks: ["http://intern/hook"] }), /HTTPS/);
  assert.throws(() => sanitizeRoute({ key: "x", threemaRecipients: ["0791234567"] }), /Threema/);
});

test("Threema: Empfängerfeld und Byte-Grenze", () => {
  assert.deepEqual(threemaRecipientField("ECHOECHO"), ["to", "ECHOECHO"]);
  assert.deepEqual(threemaRecipientField("+41791234567"), ["phone", "41791234567"]);
  assert.deepEqual(threemaRecipientField("a@b.ch"), ["email", "a@b.ch"]);
  const long = "ä".repeat(3000); // 6000 Bytes
  const cut = truncateBytes(long);
  assert.ok(Buffer.byteLength(cut, "utf8") <= 3500);
  assert.ok(cut.endsWith(" …"));
  assert.equal(truncateBytes("kurz"), "kurz");
});

test("Texte und Teams-Karte", () => {
  const ev = { type: "resolved" as const, issue: issue({ isResolved: true, status: "serviceRestored", impactDescription: "Mails verzögert" }) };
  const txt = plainText(ev);
  assert.match(txt, /^🟢 .*Behoben: Exchange Online/);
  assert.match(txt, /Auswirkung: Mails verzögert/);
  const card: any = teamsCard(ev);
  assert.equal(card.attachments[0].contentType, "application/vnd.microsoft.card.adaptive");
  assert.equal(card.attachments[0].content.body[0].color, "Good");
});

test("Webhook-Signatur", () => {
  assert.equal(signPayload("{}", "geheim"), signPayload("{}", "geheim"));
  assert.match(signPayload("{}", "geheim"), /^sha256=[0-9a-f]{64}$/);
});

test("Watchdog: Warnung bei Schwelle, Entwarnung nach Erfolg", () => {
  let s = { fails: 0, alerted: false };
  const actions: string[] = [];
  for (const ok of [false, false, false, false, true, true]) {
    const r = nextWatchdog(s, ok, 3);
    s = r.state;
    actions.push(r.action);
  }
  assert.deepEqual(actions, ["none", "none", "alert", "none", "recover", "none"]);
  assert.deepEqual(s, { fails: 0, alerted: false });
  // Einzelner Fehler ohne Alarm → Erfolg ohne Entwarnung
  assert.equal(nextWatchdog({ fails: 1, alerted: false }, true, 3).action, "none");
});

test("Watchdog-Ereignis: gleicher Issue für Alarm und Entwarnung", () => {
  const a = watchdogEvent("alert", 3, "Graph 503");
  const r = watchdogEvent("recover", 0, "");
  assert.equal(a.issue.id, WATCHDOG_ISSUE_ID);
  assert.equal(r.issue.id, WATCHDOG_ISSUE_ID);
  assert.equal(a.type, "new");
  assert.equal(r.type, "resolved");
  assert.match(a.issue.title, /3 Abfragen/);
  assert.equal(r.issue.isResolved, true);
});
