import { DetectedEvent, IssueState, Route, ServiceHealthIssue } from "./types";

/**
 * Vergleicht die aktuellen Issues mit dem gespeicherten Zustand.
 * - neu & offen            → "new"
 * - war offen, jetzt gelöst → "resolved"
 * - lastModified geändert   → "updated"
 * Neue, bereits gelöste Issues werden nur still in den Zustand übernommen.
 */
export function detectEvents(issues: ServiceHealthIssue[], state: Map<string, IssueState>): DetectedEvent[] {
  const events: DetectedEvent[] = [];
  for (const issue of issues) {
    const prev = state.get(issue.id);
    if (!prev) {
      if (!issue.isResolved) events.push({ type: "new", issue });
      continue;
    }
    if (!prev.isResolved && issue.isResolved) {
      events.push({ type: "resolved", issue, previous: prev });
    } else if (prev.lastModifiedDateTime !== issue.lastModifiedDateTime) {
      events.push({ type: "updated", issue, previous: prev });
    }
  }
  return events;
}

export function toState(issue: ServiceHealthIssue): IssueState {
  return {
    id: issue.id,
    lastModifiedDateTime: issue.lastModifiedDateTime,
    status: issue.status,
    isResolved: issue.isResolved,
  };
}

const norm = (s: string) => s.trim().toLowerCase();

/** Sucht die Regel für einen Service: exakter Name (case-insensitive), sonst Standardregel "*". */
export function findRoute(service: string, routes: Route[]): Route | undefined {
  return routes.find((r) => norm(r.key) === norm(service)) ?? routes.find((r) => r.key === "*");
}

/** Prüft, ob ein Ereignis gemäss Regel gemeldet werden soll. */
export function shouldNotify(event: DetectedEvent, route: Route | undefined): route is Route {
  if (!route || !route.enabled) return false;
  if (!route.notifyOn.includes(event.type)) return false;
  const cls = norm(event.issue.classification ?? "");
  return route.classifications.map(norm).includes(cls);
}

/** Schweregrad für Sentinel aus Klassifizierung und Status ableiten. */
export function severityOf(issue: ServiceHealthIssue): "High" | "Medium" | "Low" | "Informational" {
  if (issue.isResolved) return "Informational";
  if (norm(issue.classification) !== "incident") return "Low";
  return norm(issue.status) === "serviceinterruption" ? "High" : "Medium";
}
