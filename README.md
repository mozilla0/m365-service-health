# m365-service-health

Azure Function (Node 22 / TypeScript), die den Microsoft-365-Dienststatus überwacht und bei betroffenen Services **pro Service gesteuert** eine Meldung versendet:

- **E-Mail** über Microsoft Graph (`sendMail`) an frei wählbare Empfänger
- **Microsoft Sentinel**, wahlweise
  - **Incident** – ein Sentinel-Incident pro M365-Issue, wird bei Updates aktualisiert (Kommentar mit der neusten Microsoft-Meldung) und bei «behoben» automatisch geschlossen
  - **Log** – Datensatz in der Tabelle `M365ServiceHealth_CL` (Logs Ingestion API), Incidents dann über eine eigene Analyseregel
- **Microsoft Teams** – Adaptive Card in einen Kanal oder Chat (Workflows-Webhook)
- **Threema** – Nachricht über das Threema Gateway an Threema-IDs, Telefonnummern oder E-Mail-Adressen
- **Slack** – Incoming Webhook
- **Webhook** – JSON-POST an beliebige HTTPS-Endpunkte (z. B. ntfy, n8n, ServiceNow, eigene Systeme), optional HMAC-signiert

Alle Kanäle lassen sich pro Service frei kombinieren.

> Die im Ticket verlinkte *Office 365 Service Communications API* (`manage.office.com`) ist eingestellt. Diese Lösung verwendet den Nachfolger in Microsoft Graph: `GET /admin/serviceAnnouncement/issues` und `/healthOverviews` (Permission `ServiceHealth.Read.All`).

![Admin-Oberfläche (Mockup)](docs/admin-ui.svg)

## Funktionsweise

```mermaid
flowchart LR
    T[Timer<br/>alle 5 Min.] --> G[Graph<br/>serviceAnnouncement/issues]
    G --> D{Vergleich mit Zustand<br/>Table Storage}
    D -->|neu / Update / behoben| R[Routing-Regel des Service<br/>sonst Standardregel «*»]
    D -->|unverändert| X[nichts tun]
    R --> M[E-Mail<br/>Graph sendMail]
    R --> C[Teams · Threema ·<br/>Slack · Webhook]
    R --> S{Sentinel}
    S -->|Incident| I[Incident anlegen,<br/>kommentieren, schliessen]
    S -->|Log| L[M365ServiceHealth_CL<br/>+ NRT-Analyseregel]
    A[Admin-UI /admin] -. pflegt .-> R
    G -. Abfrage scheitert n× .-> W[Watchdog-Warnung<br/>über Kanäle der Standardregel]
```

- **Erster Lauf:** Bestehende Issues werden nur als Ausgangslage gespeichert, es geht keine Meldungsflut raus (`BASELINE_ON_FIRST_RUN=true`).
- **Watchdog:** Scheitert die Abfrage selbst mehrmals in Folge (Standard 3× = 15 Min.), geht eine Warnung über die Kanäle der Standardregel raus, sobald es wieder klappt eine Entwarnung. Siehe [Überwachung der Überwachung](#überwachung-der-überwachung).
- **Fehler beim Versand:** Der Zustand des Issues wird nicht nachgeführt, der nächste Lauf versucht es erneut. Dadurch kann ein bereits erfolgreicher Kanal (z. B. E-Mail) doppelt zustellen, es geht aber nichts verloren. Sentinel-Incidents sind idempotent.

## Routing pro Service

Admin-Oberfläche unter `https://<functionapp>/admin`:

| Feld | Bedeutung |
|---|---|
| Aktiv | Regel ein/aus (aus = für diesen Service gar nichts melden) |
| E-Mail-Empfänger | mehrere mit `;` getrennt, leer = keine E-Mail |
| Sentinel | `aus`, `Log (Tabelle)` oder `Incident` |
| Weitere Kanäle | aufklappbar: Teams-Webhooks, Threema-Empfänger, Slack-Webhooks, generische Webhooks |
| Klassifizierung | `Vorfall` (incident) und/oder `Hinweis` (advisory) |
| Melden bei | neu, Update, behoben |

- Die Zeile **Standardregel** gilt für alle Services ohne eigene Regel.
- Services ohne eigene Regel sind mit «erbt Standardregel» markiert; Speichern legt eine eigene Regel an, ✕ entfernt sie wieder.
- **Test** sendet eine Testmeldung über die eingestellten Kanäle; **Jetzt prüfen** löst einen Lauf sofort aus.

Die Regeln liegen in der Tabelle `SvcHealthRoutes`, der Issue-Zustand in `SvcHealthState`.

> Webhook-URLs von Teams und Slack enthalten ein Zugriffstoken. Sie liegen in der Routing-Tabelle und sind im Admin-UI sichtbar – das UI deshalb nur einem kleinen Kreis über die App-Rolle freigeben.

REST-API (gleiche Anmeldung wie das UI): `GET /api/overview`, `PUT /api/routes`, `POST /api/routes/delete`, `POST /api/test`, `POST /api/run`.

## Überwachung der Überwachung

Bei einem Grossausfall wie am 12./13. November 2026 kann auch die Service-Health-API in Microsoft Graph betroffen sein – genau dann, wenn man die Meldung am dringendsten braucht. Darum gibt es zwei zusätzliche Sicherungen:

1. **Watchdog** – Jeder fehlgeschlagene Lauf wird gezählt. Ab `WATCHDOG_THRESHOLD` Fehlern in Folge (Standard 3) wird einmalig eine Warnung «Dienststatus kann nicht gelesen werden – möglicher Grossausfall» versendet, und zwar über alle Kanäle der Regel `WATCHDOG_ROUTE` (Standard `*`). Funktioniert die Abfrage wieder, folgt eine Entwarnung; im Sentinel-Modus «Incident» wird derselbe Incident geschlossen.
   **Empfehlung:** In der Standardregel mindestens einen Kanal ausserhalb von Microsoft 365 eintragen (Threema, Slack oder Webhook) – E-Mail über Graph und Teams fallen bei einem M365-Ausfall womöglich ebenfalls aus.
2. **Heartbeat (Dead-Man's-Switch)** – Mit `HEARTBEAT_URL` (z. B. [healthchecks.io](https://healthchecks.io) oder Uptime Kuma Push) pingt die Function nach jedem erfolgreichen Lauf; bei einem fehlgeschlagenen Lauf ruft sie `<URL>/fail` auf. Bleibt der Ping aus – etwa weil die Function oder Azure selbst nicht läuft –, alarmiert der externe Dienst.

Der aktuelle Watchdog-Zustand wird in der Kopfzeile des Admin-UI angezeigt.

## Deployment

### 1. App-Registrierung fürs Admin-UI (Easy Auth)

```bash
APP_ID=$(az ad app create --display-name "M365 Service Health Notifier – Admin" \
  --sign-in-audience AzureADMyOrg --enable-id-token-issuance true \
  --query appId -o tsv)
```

Danach in der App-Registrierung:
- App-Rolle `ServiceHealth.Admin` (Mitgliedstyp *Users/Groups*) anlegen und den zuständigen Personen/Gruppen über die Enterprise App zuweisen.
- Nach dem Deployment die Redirect-URI `https://<functionapp>.azurewebsites.net/.auth/login/aad/callback` (Plattform *Web*) eintragen.

### 2. Infrastruktur

```bash
az deployment group create -g rg-m365-servicehealth -f infra/main.bicep -p \
  namePrefix=svchealth \
  mailSender=servicehealth@contoso.ch \
  tenantLabel="Contoso" \
  sentinelWorkspaceName=law-sentinel sentinelWorkspaceResourceGroup=rg-sentinel \
  adminAppClientId=$APP_ID
```

Erstellt: Storage (ohne Shared Keys), Flex-Consumption-Function mit System-Managed-Identity, Application Insights und – falls `sentinelWorkspaceName` gesetzt – Tabelle `M365ServiceHealth_CL`, DCE, DCR sowie die Rollen *Monitoring Metrics Publisher* (DCR) und *Microsoft Sentinel Responder* (Workspace).

### 3. Berechtigungen für die Managed Identity

```powershell
./scripts/Grant-NotifierPermissions.ps1 -ManagedIdentityObjectId <functionPrincipalId> -MailSender servicehealth@contoso.ch -WhatIf
./scripts/Grant-NotifierPermissions.ps1 -ManagedIdentityObjectId <functionPrincipalId> -MailSender servicehealth@contoso.ch
```

| Berechtigung | Wo | Zweck |
|---|---|---|
| `ServiceHealth.Read.All` (Application) | Microsoft Graph | Issues und Service-Status lesen |
| `Application Mail.Send`, eingeschränkt aufs Absenderpostfach | Exchange Online (RBAC for Applications) | E-Mail-Versand |
| Monitoring Metrics Publisher | DCR | Modus «Log» |
| Microsoft Sentinel Responder | Sentinel-Workspace | Modus «Incident» |

`Mail.Send` wird bewusst **nicht** in Entra ID vergeben – sonst dürfte die Identität aus jedem Postfach senden.

### 4. Code deployen

```bash
npm ci && npm run build
func azure functionapp publish <functionAppName>
```

### 5. Sentinel (nur Modus «Log»)

NRT-Analyseregel mit der Abfrage aus `sentinel/analytic-rule.kql` anlegen, Incident-Gruppierung nach `IssueId`.

### 6. Weitere Kanäle einrichten

**Teams:** Die alten Office-365-Connectors («Incoming Webhook») werden abgelöst. Stattdessen im Ziel-Kanal *Workflows* → Vorlage «Beim Empfang einer Teams-Webhookanforderung in einem Kanal posten» erstellen und die erzeugte URL im Admin-UI eintragen. Der Dienst sendet eine Adaptive Card.

**Threema:** Beim [Threema Gateway](https://gateway.threema.ch) eine *Basic*-ID (beginnt mit `*`) bestellen und Credits laden. ID und Secret als `THREEMA_GATEWAY_ID` / `THREEMA_SECRET` setzen (Secret am besten als Key-Vault-Referenz). Empfänger im UI: Threema-ID (`ECHOECHO`), Telefonnummer mit `+` (`+41791234567`) oder E-Mail-Adresse. Im Basic Mode verschlüsselt der Threema-Server die Nachricht; Nachrichten sind auf 3500 Bytes begrenzt und werden bei Bedarf gekürzt.

**Slack:** Incoming Webhook für den gewünschten Kanal anlegen und die URL eintragen.

**Webhook:** Der Dienst sendet `POST` mit `Content-Type: application/json`:

```json
{
  "source": "m365-service-health",
  "tenant": "Contoso",
  "eventType": "new | updated | resolved",
  "subject": "…",
  "issue": { "id": "EX123456", "service": "Exchange Online", "status": "serviceDegradation", "isResolved": false, "…": "…" },
  "adminCenterUrl": "https://admin.microsoft.com/#/servicehealth"
}
```

Ist `WEBHOOK_SIGNING_SECRET` gesetzt, enthält der Header `X-Signature-256` den Wert `sha256=<HMAC-SHA256 des Bodys>` zur Prüfung beim Empfänger.

## App-Settings

| Setting | Beschreibung |
|---|---|
| `POLL_SCHEDULE` | CRON (6-stellig), Standard `0 */5 * * * *` |
| `STATE_TABLE_ACCOUNT_URL` / `STATE_TABLE_CONNECTION_STRING` | Table Storage (URL = Managed Identity) |
| `MAIL_SENDER` | Absenderpostfach |
| `SENTINEL_DCE_ENDPOINT`, `SENTINEL_DCR_IMMUTABLE_ID`, `SENTINEL_DCR_STREAM` | Modus «Log» |
| `SENTINEL_WORKSPACE_RESOURCE_ID` | Modus «Incident» |
| `THREEMA_GATEWAY_ID`, `THREEMA_SECRET` | Threema Gateway (Basic Mode) |
| `WEBHOOK_SIGNING_SECRET` | HMAC-Signatur für generische Webhooks (optional) |
| `WATCHDOG_THRESHOLD`, `WATCHDOG_ROUTE` | Watchdog: Fehler in Folge bis zur Warnung (Standard 3), Regel für die Kanäle (Standard `*`) |
| `HEARTBEAT_URL` | externer Dead-Man's-Switch (optional) |
| `TENANT_LABEL` | Präfix im Betreff, z. B. `[Contoso]` |
| `BASELINE_ON_FIRST_RUN` | erster Lauf ohne Meldungen (Standard `true`) |
| `REQUIRE_EASYAUTH`, `ADMIN_ROLE` | Schutz des Admin-UI |

## Lokal entwickeln

```bash
cp local.settings.sample.json local.settings.json
azurite --silent &          # Table Storage lokal
az login                    # Graph-Token via Azure CLI (Konto braucht Service-Health-Leserechte)
npm install && npm start    # UI: http://localhost:7071/admin
npm test                    # Unit-Tests (Änderungserkennung, Routing, Validierung, Kanäle)
```

## Lizenz

MIT
