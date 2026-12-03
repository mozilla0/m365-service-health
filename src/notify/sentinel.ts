import { createHash } from "node:crypto";
import { LogsIngestionClient } from "@azure/monitor-ingestion";
import { getCredential, getToken } from "../auth";
import { config } from "../config";
import { severityOf } from "../detect";
import { DetectedEvent, Route } from "../types";
import { latestPost, subjectOf } from "./render";

// ---------- Modus "log": Logs Ingestion API → Tabelle M365ServiceHealth_CL ----------

let ingestion: LogsIngestionClient | undefined;

export function toLogRecord(ev: DetectedEvent) {
  const i = ev.issue;
  return {
    TimeGenerated: new Date().toISOString(),
    EventType: ev.type,
    IssueId: i.id,
    Service: i.service,
    Feature: i.feature ?? "",
    FeatureGroup: i.featureGroup ?? "",
    Title: i.title,
    Classification: i.classification ?? "",
    Status: i.status,
    PreviousStatus: ev.previous?.status ?? "",
    IsResolved: i.isResolved,
    Severity: severityOf(i),
    ImpactDescription: i.impactDescription ?? "",
    StartDateTime: i.startDateTime ?? null,
    EndDateTime: i.endDateTime ?? null,
    LastModifiedDateTime: i.lastModifiedDateTime,
    LatestPost: (latestPost(i)?.text ?? "").slice(0, 30000),
    Tenant: config.tenantLabel,
  };
}

async function sendLog(ev: DetectedEvent): Promise<void> {
  const endpoint = config.dceEndpoint;
  const dcr = config.dcrImmutableId;
  if (!endpoint || !dcr) throw new Error("SENTINEL_DCE_ENDPOINT / SENTINEL_DCR_IMMUTABLE_ID fehlen.");
  ingestion ??= new LogsIngestionClient(endpoint, getCredential());
  await ingestion.upload(dcr, config.dcrStream, [toLogRecord(ev)]);
}

// ---------- Modus "incident": Sentinel-Incident direkt anlegen/aktualisieren/schliessen ----------

const ARM = "https://management.azure.com";
const API = "api-version=2024-03-01";

/** Stabile GUID pro M365-Issue → Updates landen immer im selben Incident. */
export function incidentIdFor(issueId: string): string {
  const h = createHash("sha1").update(`m365-service-health:${issueId}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${((parseInt(h[16], 16) & 0x3) | 0x8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

async function arm(method: string, path: string, body?: unknown): Promise<Response> {
  const token = await getToken(`${ARM}/.default`);
  return fetch(`${ARM}${path}${path.includes("?") ? "&" : "?"}${API}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
}

async function upsertIncident(ev: DetectedEvent): Promise<void> {
  const ws = config.sentinelWorkspaceResourceId;
  if (!ws) throw new Error("SENTINEL_WORKSPACE_RESOURCE_ID fehlt.");
  const i = ev.issue;
  const base = `${ws.replace(/\/$/, "")}/providers/Microsoft.SecurityInsights/incidents/${incidentIdFor(i.id)}`;

  const existingRes = await arm("GET", base);
  const existing = existingRes.ok ? ((await existingRes.json()) as any) : undefined;
  if (!existingRes.ok && existingRes.status !== 404) {
    throw new Error(`Sentinel GET ${existingRes.status}: ${await existingRes.text()}`);
  }

  const description = [
    `Service: ${i.service}`,
    `Feature: ${[i.featureGroup, i.feature].filter(Boolean).join(" / ") || "–"}`,
    `Klassifizierung: ${i.classification}`,
    `Status: ${i.status}`,
    `Auswirkung: ${i.impactDescription ?? "–"}`,
    `Admin Center: ${config.adminCenterUrl}`,
  ].join("\n").slice(0, 4900);

  const props: Record<string, unknown> = {
    ...(existing?.properties ?? {}),
    title: subjectOf(ev).slice(0, 250),
    description,
    severity: i.isResolved ? existing?.properties?.severity ?? "Informational" : severityOf(i),
    status: existing?.properties?.status ?? "New",
  };
  if (ev.type === "resolved") {
    props.status = "Closed";
    props.classification = "Undetermined";
    props.classificationComment = `Von Microsoft als behoben gemeldet (${i.status}).`;
  } else if (props.status === "Closed") {
    // Wieder geöffnetes Issue
    props.status = "Active";
    delete props.classification;
    delete props.classificationReason;
    delete props.classificationComment;
  }
  // Schreibgeschützte Felder entfernen
  for (const k of ["incidentNumber", "incidentUrl", "createdTimeUtc", "lastModifiedTimeUtc", "additionalData", "relatedAnalyticRuleIds", "providerName", "providerIncidentId", "firstActivityTimeUtc", "lastActivityTimeUtc"]) {
    delete props[k];
  }

  const putRes = await arm("PUT", base, { ...(existing?.etag ? { etag: existing.etag } : {}), properties: props });
  if (!putRes.ok) throw new Error(`Sentinel PUT ${putRes.status}: ${await putRes.text()}`);

  const post = latestPost(i);
  if (post) {
    const commentId = incidentIdFor(`${i.id}:${post.createdDateTime ?? i.lastModifiedDateTime}`);
    const c = await arm("PUT", `${base}/comments/${commentId}`, { properties: { message: post.text.slice(0, 29000) } });
    if (!c.ok) throw new Error(`Sentinel Kommentar ${c.status}: ${await c.text()}`);
  }
}

export async function notifySentinel(ev: DetectedEvent, route: Route): Promise<void> {
  if (route.sentinel === "log") return sendLog(ev);
  if (route.sentinel === "incident") return upsertIncident(ev);
}
