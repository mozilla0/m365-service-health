/** Auszug aus dem Graph-Typ serviceHealthIssue (v1.0). */
export interface ServiceHealthIssue {
  id: string;
  title: string;
  service: string;
  feature?: string;
  featureGroup?: string;
  classification: string; // "incident" | "advisory" (Graph liefert teils "Incident")
  origin?: string;
  status: string;
  isResolved: boolean;
  startDateTime?: string;
  endDateTime?: string | null;
  lastModifiedDateTime: string;
  impactDescription?: string;
  posts?: Array<{
    createdDateTime: string;
    postType?: string;
    description?: { contentType?: string; content?: string };
  }>;
}

export interface ServiceHealthOverview {
  id: string;
  service: string;
  status: string;
}

export type EventType = "new" | "updated" | "resolved";
export type SentinelMode = "off" | "log" | "incident";

/** Routing-Regel für einen Service. Key "*" = Standardregel für alle Services ohne eigene Regel. */
export interface Route {
  key: string; // Servicename (z. B. "Exchange Online") oder "*"
  enabled: boolean;
  emailRecipients: string[];
  sentinel: SentinelMode;
  /** Teams: Workflows-Webhook-URLs («Bei Empfang einer Teams-Webhookanforderung»). */
  teamsWebhooks: string[];
  /** Threema: Threema-IDs (8 Zeichen), Telefonnummern (+41…) oder E-Mail-Adressen. */
  threemaRecipients: string[];
  /** Slack: Incoming-Webhook-URLs. */
  slackWebhooks: string[];
  /** Beliebige HTTPS-Endpunkte (JSON-POST, optional HMAC-signiert) – z. B. ntfy, ServiceNow, n8n. */
  webhooks: string[];
  classifications: string[]; // ["incident", "advisory"]
  notifyOn: EventType[];
}

/** Gespeicherter Zustand pro Issue (für die Änderungserkennung). */
export interface IssueState {
  id: string;
  lastModifiedDateTime: string;
  status: string;
  isResolved: boolean;
}

export interface DetectedEvent {
  type: EventType;
  issue: ServiceHealthIssue;
  previous?: IssueState;
}
