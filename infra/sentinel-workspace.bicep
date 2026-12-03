// Wird im Resource-Group-Scope des Log-Analytics-/Sentinel-Workspaces ausgeführt.
param workspaceName string
param principalId string
param createTable bool
param grantIncidentRole bool

resource ws 'Microsoft.OperationalInsights/workspaces@2023-09-01' existing = {
  name: workspaceName
}

resource table 'Microsoft.OperationalInsights/workspaces/tables@2022-10-01' = if (createTable) {
  parent: ws
  name: 'M365ServiceHealth_CL'
  properties: {
    retentionInDays: 90
    schema: {
      name: 'M365ServiceHealth_CL'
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
}

// Microsoft Sentinel Responder – Incidents anlegen, aktualisieren, schliessen, kommentieren
resource responder 'Microsoft.Authorization/roleAssignments@2022-04-01' = if (grantIncidentRole) {
  scope: ws
  name: guid(ws.id, principalId, 'sentinel-responder')
  properties: {
    principalId: principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '3e150937-b8fe-4cfb-8069-0eaf05ecd056')
  }
}

output workspaceId string = ws.id
