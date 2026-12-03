function env(name: string, fallback?: string): string {
  const v = process.env[name];
  if (v === undefined || v === "") {
    if (fallback !== undefined) return fallback;
    throw new Error(`App-Setting ${name} fehlt.`);
  }
  return v;
}

function optional(name: string): string | undefined {
  const v = process.env[name];
  return v === undefined || v === "" ? undefined : v;
}

export const config = {
  /** Client-ID einer user-assigned Managed Identity (leer = system-assigned bzw. lokal Azure CLI). */
  get managedIdentityClientId() { return optional("AZURE_CLIENT_ID"); },

  /** Table Storage: entweder URL (Managed Identity) oder Connection String. */
  get tableAccountUrl() { return optional("STATE_TABLE_ACCOUNT_URL"); },
  get tableConnectionString() { return optional("STATE_TABLE_CONNECTION_STRING") ?? optional("AzureWebJobsStorage"); },
  get tablePrefix() { return env("STATE_TABLE_PREFIX", "SvcHealth"); },

  /** Absender-Postfach für E-Mails (Graph sendMail, Application Permission Mail.Send). */
  get mailSender() { return optional("MAIL_SENDER"); },

  /** Sentinel Log-Modus: Logs Ingestion API. */
  get dceEndpoint() { return optional("SENTINEL_DCE_ENDPOINT"); },
  get dcrImmutableId() { return optional("SENTINEL_DCR_IMMUTABLE_ID"); },
  get dcrStream() { return env("SENTINEL_DCR_STREAM", "Custom-M365ServiceHealth_CL"); },

  /** Sentinel Incident-Modus: Workspace-Ressourcen-ID. */
  get sentinelWorkspaceResourceId() { return optional("SENTINEL_WORKSPACE_RESOURCE_ID"); },

  /** Threema Gateway (Basic Mode). Secret als Key-Vault-Referenz hinterlegen. */
  get threemaGatewayId() { return optional("THREEMA_GATEWAY_ID"); },
  get threemaSecret() { return optional("THREEMA_SECRET"); },

  /** Optionales Secret für die HMAC-Signatur (Header X-Signature-256) bei generischen Webhooks. */
  get webhookSigningSecret() { return optional("WEBHOOK_SIGNING_SECRET"); },

  /** Watchdog: nach so vielen fehlgeschlagenen Abfragen in Folge wird gewarnt. */
  get watchdogThreshold() { return Math.max(1, Number(env("WATCHDOG_THRESHOLD", "3")) || 3); },
  /** Regel (Servicename oder *), deren Kanäle die Watchdog-Warnung erhalten. */
  get watchdogRoute() { return env("WATCHDOG_ROUTE", "*"); },
  /** Optional: Heartbeat-URL eines externen Dead-Man's-Switch (z. B. healthchecks.io). */
  get heartbeatUrl() { return optional("HEARTBEAT_URL"); },

  /** Beim allerersten Lauf nur Zustand aufnehmen, keine Meldungen versenden. */
  get baselineOnFirstRun() { return env("BASELINE_ON_FIRST_RUN", "true").toLowerCase() === "true"; },

  /** Admin-UI: verlangt Easy Auth und optional eine App-Rolle. */
  get requireEasyAuth() { return env("REQUIRE_EASYAUTH", "true").toLowerCase() === "true"; },
  get adminRole() { return optional("ADMIN_ROLE"); },

  /** Link in Meldungen. */
  get adminCenterUrl() { return env("ADMIN_CENTER_URL", "https://admin.microsoft.com/#/servicehealth"); },
  get tenantLabel() { return env("TENANT_LABEL", ""); },
};
