import { config } from "../config";
import { DetectedEvent, ServiceHealthIssue } from "../types";

const EVENT_LABEL = { new: "Neue Störung", updated: "Aktualisierung", resolved: "Behoben" } as const;

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export function stripHtml(s: string): string {
  return s
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function latestPost(issue: ServiceHealthIssue): { html: string; text: string; createdDateTime?: string } | undefined {
  const posts = [...(issue.posts ?? [])].sort((a, b) => b.createdDateTime.localeCompare(a.createdDateTime));
  const p = posts[0];
  if (!p?.description?.content) return undefined;
  const isHtml = (p.description.contentType ?? "").toLowerCase() === "html";
  const raw = p.description.content;
  return {
    html: isHtml ? raw : escapeHtml(raw).replace(/\n/g, "<br>"),
    text: isHtml ? stripHtml(raw) : raw,
    createdDateTime: p.createdDateTime,
  };
}

function fmt(dt?: string | null): string {
  if (!dt) return "–";
  return new Date(dt).toLocaleString("de-CH", { timeZone: "Europe/Zurich", dateStyle: "short", timeStyle: "short" });
}

export function subjectOf(ev: DetectedEvent): string {
  const tenant = config.tenantLabel ? `[${config.tenantLabel}] ` : "";
  const cls = ev.issue.classification?.toLowerCase() === "incident" ? "Vorfall" : "Hinweis";
  return `${tenant}M365 ${EVENT_LABEL[ev.type]}: ${ev.issue.service} – ${ev.issue.title} (${ev.issue.id}, ${cls})`;
}

const EVENT_ICON = { new: "🔴", updated: "🟠", resolved: "🟢" } as const;

/** Kurzer Klartext für Chat-Kanäle (Threema, Slack). */
export function plainText(ev: DetectedEvent, maxPostChars = 600): string {
  const i = ev.issue;
  const icon = ev.type === "new" && i.classification?.toLowerCase() !== "incident" ? "🟡" : EVENT_ICON[ev.type];
  const post = latestPost(i)?.text;
  return [
    `${icon} ${subjectOf(ev)}`,
    `Status: ${i.status}${ev.previous && ev.previous.status !== i.status ? ` (vorher ${ev.previous.status})` : ""}`,
    i.impactDescription ? `Auswirkung: ${i.impactDescription}` : "",
    post ? `\n${post.length > maxPostChars ? post.slice(0, maxPostChars) + " …" : post}` : "",
    `\n${config.adminCenterUrl}`,
  ]
    .filter(Boolean)
    .join("\n");
}

/** Adaptive Card für Teams (Workflows-Webhook). */
export function teamsCard(ev: DetectedEvent): object {
  const i = ev.issue;
  const color = ev.type === "resolved" ? "Good" : i.classification?.toLowerCase() === "incident" ? "Attention" : "Warning";
  const post = latestPost(i)?.text;
  return {
    type: "message",
    attachments: [
      {
        contentType: "application/vnd.microsoft.card.adaptive",
        content: {
          $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
          type: "AdaptiveCard",
          version: "1.4",
          msteams: { width: "Full" },
          body: [
            { type: "TextBlock", text: EVENT_LABEL[ev.type], color, weight: "Bolder", size: "Small" },
            { type: "TextBlock", text: `${i.service}: ${i.title}`, weight: "Bolder", size: "Medium", wrap: true },
            {
              type: "FactSet",
              facts: [
                { title: "ID", value: i.id },
                { title: "Klassifizierung", value: i.classification ?? "" },
                { title: "Status", value: i.status },
                { title: "Beginn", value: fmt(i.startDateTime) },
                { title: "Auswirkung", value: i.impactDescription ?? "–" },
              ],
            },
            ...(post ? [{ type: "TextBlock", text: post.slice(0, 2000), wrap: true, isSubtle: true }] : []),
          ],
          actions: [{ type: "Action.OpenUrl", title: "Im Admin Center öffnen", url: config.adminCenterUrl }],
        },
      },
    ],
  };
}

/** Neutrales JSON für generische Webhooks. */
export function webhookPayload(ev: DetectedEvent): object {
  const i = ev.issue;
  return {
    source: "m365-service-health",
    tenant: config.tenantLabel,
    eventType: ev.type,
    subject: subjectOf(ev),
    issue: {
      id: i.id,
      service: i.service,
      feature: i.feature,
      featureGroup: i.featureGroup,
      title: i.title,
      classification: i.classification,
      status: i.status,
      previousStatus: ev.previous?.status,
      isResolved: i.isResolved,
      startDateTime: i.startDateTime,
      endDateTime: i.endDateTime,
      lastModifiedDateTime: i.lastModifiedDateTime,
      impactDescription: i.impactDescription,
      latestPost: latestPost(i)?.text,
    },
    adminCenterUrl: config.adminCenterUrl,
  };
}

export function mailHtml(ev: DetectedEvent): string {
  const i = ev.issue;
  const color = ev.type === "resolved" ? "#107c10" : i.classification?.toLowerCase() === "incident" ? "#c50f1f" : "#bc4b09";
  const post = latestPost(i);
  const row = (k: string, v: string) =>
    `<tr><td style="padding:4px 12px 4px 0;color:#605e5c;vertical-align:top">${k}</td><td style="padding:4px 0">${v}</td></tr>`;
  const prevStatus = ev.previous && ev.previous.status !== i.status ? ` (vorher: ${escapeHtml(ev.previous.status)})` : "";
  return `<!DOCTYPE html><html><body style="font-family:Segoe UI,Arial,sans-serif;font-size:14px;color:#323130">
<div style="border-left:6px solid ${color};padding:8px 16px;margin-bottom:16px">
  <div style="font-size:12px;text-transform:uppercase;color:${color};font-weight:600">${EVENT_LABEL[ev.type]}</div>
  <div style="font-size:18px;font-weight:600">${escapeHtml(i.service)}: ${escapeHtml(i.title)}</div>
</div>
<table style="border-collapse:collapse">
${row("ID", escapeHtml(i.id))}
${row("Klassifizierung", escapeHtml(i.classification ?? ""))}
${row("Status", escapeHtml(i.status) + prevStatus)}
${row("Feature", escapeHtml([i.featureGroup, i.feature].filter(Boolean).join(" / ") || "–"))}
${row("Beginn", fmt(i.startDateTime))}
${row("Ende", fmt(i.endDateTime))}
${row("Zuletzt geändert", fmt(i.lastModifiedDateTime))}
${row("Auswirkung", escapeHtml(i.impactDescription ?? "–"))}
</table>
${post ? `<h3 style="margin-top:20px">Letzte Meldung von Microsoft (${fmt(post.createdDateTime)})</h3><div>${post.html}</div>` : ""}
<p style="margin-top:20px"><a href="${config.adminCenterUrl}">Im Microsoft 365 Admin Center öffnen</a></p>
</body></html>`;
}
