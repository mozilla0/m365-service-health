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
