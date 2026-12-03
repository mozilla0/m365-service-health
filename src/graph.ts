import { getToken } from "./auth";
import { ServiceHealthIssue, ServiceHealthOverview } from "./types";

const GRAPH = "https://graph.microsoft.com/v1.0";
const SCOPE = "https://graph.microsoft.com/.default";

async function graphFetch(url: string, init: RequestInit = {}, attempt = 1): Promise<Response> {
  const token = await getToken(SCOPE);
  const res = await fetch(url, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(init.headers ?? {}) },
  });
  if ((res.status === 429 || res.status >= 500) && attempt <= 4) {
    const retryAfter = Number(res.headers.get("Retry-After")) || attempt * 5;
    await new Promise((r) => setTimeout(r, retryAfter * 1000));
    return graphFetch(url, init, attempt + 1);
  }
  if (!res.ok) {
    throw new Error(`Graph ${init.method ?? "GET"} ${url} → ${res.status}: ${await res.text()}`);
  }
  return res;
}

async function getAll<T>(url: string): Promise<T[]> {
  const items: T[] = [];
  let next: string | undefined = url;
  while (next) {
    const res = await graphFetch(next, { headers: { Prefer: "odata.maxpagesize=1000" } });
    const body = (await res.json()) as { value: T[]; "@odata.nextLink"?: string };
    items.push(...body.value);
    next = body["@odata.nextLink"];
  }
  return items;
}

/** Alle Service-Health-Issues des Tenants (Graph liefert die letzten Wochen). */
export function listIssues(): Promise<ServiceHealthIssue[]> {
  return getAll<ServiceHealthIssue>(`${GRAPH}/admin/serviceAnnouncement/issues`);
}

/** Aktueller Status pro Service – dient auch als Liste der verfügbaren Services für das Routing. */
export function listHealthOverviews(): Promise<ServiceHealthOverview[]> {
  return getAll<ServiceHealthOverview>(`${GRAPH}/admin/serviceAnnouncement/healthOverviews?$select=id,service,status`);
}

export async function sendMail(sender: string, to: string[], subject: string, html: string): Promise<void> {
  await graphFetch(`${GRAPH}/users/${encodeURIComponent(sender)}/sendMail`, {
    method: "POST",
    body: JSON.stringify({
      message: {
        subject,
        body: { contentType: "HTML", content: html },
        toRecipients: to.map((address) => ({ emailAddress: { address } })),
      },
      saveToSentItems: false,
    }),
  });
}
