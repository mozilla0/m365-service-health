// M365 Service Health Notifier – Azure Function (Flex Consumption) + Storage + optional Sentinel
targetScope = 'resourceGroup'

@description('Präfix für Ressourcennamen (klein, ohne Sonderzeichen).')
@maxLength(12)
param namePrefix string = 'svchealth'

param location string = resourceGroup().location

@description('Absenderpostfach für E-Mails. Leer = kein E-Mail-Versand.')
param mailSender string = ''

@description('Anzeigename des Tenants in Betreff/Meldungen, z. B. "Joker IT".')
param tenantLabel string = ''

@description('Name des Log-Analytics-Workspaces mit Sentinel. Leer = keine Sentinel-Anbindung.')
param sentinelWorkspaceName string = ''

@description('Resource Group des Workspaces (falls abweichend).')
param sentinelWorkspaceResourceGroup string = resourceGroup().name

@description('Client-ID einer App-Registrierung für die Anmeldung am Admin-UI (Easy Auth). Leer = Easy Auth nicht konfigurieren.')
param adminAppClientId string = ''

@description('App-Rolle, die für das Admin-UI verlangt wird (leer = jede angemeldete Person des Tenants).')
param adminRole string = 'ServiceHealth.Admin'

@description('Threema-Gateway-ID (Basic Mode, beginnt mit *). Leer = kein Threema.')
param threemaGatewayId string = ''

@description('Threema-Gateway-Secret. Besser als Key-Vault-Referenz nachträglich setzen.')
@secure()
param threemaSecret string = ''

@description('Secret für die HMAC-Signatur generischer Webhooks (Header X-Signature-256). Leer = unsigniert.')
@secure()
param webhookSigningSecret string = ''

@description('Watchdog: Warnung nach so vielen fehlgeschlagenen Abfragen in Folge.')
param watchdogThreshold int = 3

@description('Regel, deren Kanäle die Watchdog-Warnung erhalten (Servicename oder *).')
param watchdogRoute string = '*'

@description('Optional: Heartbeat-URL eines externen Dead-Man\'s-Switch (z. B. healthchecks.io).')
param heartbeatUrl string = ''

@description('CRON-Ausdruck für die Abfrage (Sekunden zuerst).')
param pollSchedule string = '0 */5 * * * *'

var suffix = uniqueString(resourceGroup().id)
var storageName = take(toLower('${namePrefix}${suffix}'), 24)
var useSentinel = !empty(sentinelWorkspaceName)

// ---------- Storage ----------
resource storage 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: storageName
  location: location
  kind: 'StorageV2'
  sku: { name: 'Standard_LRS' }
  properties: {
    minimumTlsVersion: 'TLS1_2'
    allowBlobPublicAccess: false
    allowSharedKeyAccess: false
    supportsHttpsTrafficOnly: true
  }
}

resource blobService 'Microsoft.Storage/storageAccounts/blobServices@2023-05-01' = {
  parent: storage
  name: 'default'
}

resource deployContainer 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-05-01' = {
  parent: blobService
  name: 'deploymentpackage'
}

// ---------- Monitoring ----------
resource logs 'Microsoft.OperationalInsights/workspaces@2023-09-01' = {
  name: '${namePrefix}-log-${suffix}'
  location: location
  properties: { sku: { name: 'PerGB2018' }, retentionInDays: 30 }
}

resource insights 'Microsoft.Insights/components@2020-02-02' = {
  name: '${namePrefix}-ai-${suffix}'
  location: location
  kind: 'web'
  properties: { Application_Type: 'web', WorkspaceResourceId: logs.id }
}

// ---------- Function App ----------
resource plan 'Microsoft.Web/serverfarms@2024-04-01' = {
  name: '${namePrefix}-plan-${suffix}'
  location: location
  kind: 'functionapp'
  sku: { tier: 'FlexConsumption', name: 'FC1' }
  properties: { reserved: true }
}

resource sentinelWs 'Microsoft.OperationalInsights/workspaces@2023-09-01' existing = if (useSentinel) {
  name: sentinelWorkspaceName
  scope: resourceGroup(sentinelWorkspaceResourceGroup)
}

resource func 'Microsoft.Web/sites@2024-04-01' = {
  name: '${namePrefix}-func-${suffix}'
  location: location
  kind: 'functionapp,linux'
  identity: { type: 'SystemAssigned' }
  properties: {
    serverFarmId: plan.id
    httpsOnly: true
    functionAppConfig: {
      deployment: {
        storage: {
          type: 'blobContainer'
          value: '${storage.properties.primaryEndpoints.blob}deploymentpackage'
          authentication: { type: 'SystemAssignedIdentity' }
        }
      }
      scaleAndConcurrency: { maximumInstanceCount: 40, instanceMemoryMB: 2048 }
      runtime: { name: 'node', version: '22' }
    }
    siteConfig: {
      minTlsVersion: '1.2'
      appSettings: [
        { name: 'AzureWebJobsStorage__accountName', value: storage.name }
        { name: 'APPLICATIONINSIGHTS_CONNECTION_STRING', value: insights.properties.ConnectionString }
        { name: 'STATE_TABLE_ACCOUNT_URL', value: storage.properties.primaryEndpoints.table }
        { name: 'POLL_SCHEDULE', value: pollSchedule }
        { name: 'MAIL_SENDER', value: mailSender }
        { name: 'TENANT_LABEL', value: tenantLabel }
        { name: 'BASELINE_ON_FIRST_RUN', value: 'true' }
        { name: 'REQUIRE_EASYAUTH', value: 'true' }
        { name: 'ADMIN_ROLE', value: adminRole }
        { name: 'SENTINEL_DCE_ENDPOINT', value: useSentinel ? dce.properties.logsIngestion.endpoint : '' }
        { name: 'SENTINEL_DCR_IMMUTABLE_ID', value: useSentinel ? dcr.properties.immutableId : '' }
        { name: 'SENTINEL_DCR_STREAM', value: 'Custom-M365ServiceHealth_CL' }
        { name: 'SENTINEL_WORKSPACE_RESOURCE_ID', value: useSentinel ? sentinelWs.id : '' }
        { name: 'THREEMA_GATEWAY_ID', value: threemaGatewayId }
        { name: 'THREEMA_SECRET', value: threemaSecret }
        { name: 'WEBHOOK_SIGNING_SECRET', value: webhookSigningSecret }
        { name: 'WATCHDOG_THRESHOLD', value: string(watchdogThreshold) }
        { name: 'WATCHDOG_ROUTE', value: watchdogRoute }
        { name: 'HEARTBEAT_URL', value: heartbeatUrl }
      ]
    }
  }
}

// Easy Auth fürs Admin-UI (Entra ID, ohne Client Secret – ID-Token-Ausstellung in der App-Registrierung aktivieren)
resource auth 'Microsoft.Web/sites/config@2024-04-01' = if (!empty(adminAppClientId)) {
  parent: func
  name: 'authsettingsV2'
  properties: {
    platform: { enabled: true }
    globalValidation: {
      requireAuthentication: true
      unauthenticatedClientAction: 'RedirectToLoginPage'
      redirectToProvider: 'azureactivedirectory'
    }
    identityProviders: {
      azureActiveDirectory: {
        enabled: true
        registration: {
          clientId: adminAppClientId
          openIdIssuer: '${environment().authentication.loginEndpoint}${tenant().tenantId}/v2.0'
        }
        validation: { allowedAudiences: [ adminAppClientId, 'api://${adminAppClientId}' ] }
      }
    }
    login: { tokenStore: { enabled: true } }
  }
}

// ---------- Rollen auf dem Storage ----------
var storageRoles = {
  blobOwner: 'b7e6dc6d-f1e8-4753-8033-0f276bb0955b'
  queueContributor: '974c5e8b-45b9-4653-ba55-5f855dd0fb88'
  tableContributor: '0a9a7e1f-b9d0-4cc4-a60d-0319b160aaa3'
}

resource storageRoleAssignments 'Microsoft.Authorization/roleAssignments@2022-04-01' = [for r in items(storageRoles): {
  scope: storage
  name: guid(storage.id, func.id, r.value)
  properties: {
    principalId: func.identity.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', r.value)
  }
}]

// ---------- Sentinel: Tabelle, DCE, DCR, Rollen ----------
// Tabelle zuerst (ohne Bezug zur Function → kein Zirkelbezug), Rolle erst nach der Function
module sentinelTable 'sentinel-workspace.bicep' = if (useSentinel) {
  name: 'sentinel-table'
  scope: resourceGroup(sentinelWorkspaceResourceGroup)
  params: {
    workspaceName: sentinelWorkspaceName
    principalId: ''
    createTable: true
    grantIncidentRole: false
  }
}

module sentinelRole 'sentinel-workspace.bicep' = if (useSentinel) {
  name: 'sentinel-role'
  scope: resourceGroup(sentinelWorkspaceResourceGroup)
  params: {
    workspaceName: sentinelWorkspaceName
    principalId: func.identity.principalId
    createTable: false
    grantIncidentRole: true
  }
}

resource dce 'Microsoft.Insights/dataCollectionEndpoints@2023-03-11' = if (useSentinel) {
  name: '${namePrefix}-dce-${suffix}'
  location: location
  properties: { networkAcls: { publicNetworkAccess: 'Enabled' } }
}

resource dcr 'Microsoft.Insights/dataCollectionRules@2023-03-11' = if (useSentinel) {
  name: '${namePrefix}-dcr-${suffix}'
  location: location
  dependsOn: [ sentinelTable ]
  properties: {
    dataCollectionEndpointId: dce.id
    streamDeclarations: {
      'Custom-M365ServiceHealth_CL': {
        columns: [
          { name: 'TimeGenerated', type: 'datetime' }
          { name: 'EventType', type: 'string' }
          { name: 'IssueId', type: 'string' }
          { name: 'Service', type: 'string' }
          { name: 'Feature', type: 'string' }
          { name: 'FeatureGroup', type: 'string' }
          { name: 'Title', type: 'string' }
          { name: 'Classification', type: 'string' }
          { name: 'Status', type: 'string' }
          { name: 'PreviousStatus', type: 'string' }
          { name: 'IsResolved', type: 'boolean' }
          { name: 'Severity', type: 'string' }
          { name: 'ImpactDescription', type: 'string' }
          { name: 'StartDateTime', type: 'datetime' }
          { name: 'EndDateTime', type: 'datetime' }
          { name: 'LastModifiedDateTime', type: 'datetime' }
          { name: 'LatestPost', type: 'string' }
          { name: 'Tenant', type: 'string' }
        ]
      }
    }
    destinations: {
      logAnalytics: [ { name: 'sentinel', workspaceResourceId: sentinelWs.id } ]
    }
    dataFlows: [
      {
        streams: [ 'Custom-M365ServiceHealth_CL' ]
        destinations: [ 'sentinel' ]
        transformKql: 'source'
        outputStream: 'Custom-M365ServiceHealth_CL'
      }
    ]
  }
}

// Monitoring Metrics Publisher auf der DCR (Logs Ingestion API)
resource dcrPublisher 'Microsoft.Authorization/roleAssignments@2022-04-01' = if (useSentinel) {
  scope: dcr
  name: guid(dcr.id, func.id, 'metrics-publisher')
  properties: {
    principalId: func.identity.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '3913510d-42f4-4e42-8a64-420c390055eb')
  }
}

output functionAppName string = func.name
output functionPrincipalId string = func.identity.principalId
output adminUrl string = 'https://${func.properties.defaultHostName}/admin'
