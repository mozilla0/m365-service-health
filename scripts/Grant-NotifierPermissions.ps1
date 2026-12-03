#Requires -Version 7
#Requires -Modules Microsoft.Graph.Applications, ExchangeOnlineManagement

<#
.SYNOPSIS
    Vergibt der Managed Identity des M365 Service Health Notifiers die nötigen Berechtigungen.

.DESCRIPTION
    1. Microsoft Graph Application Permission ServiceHealth.Read.All (Entra ID).
    2. Mail.Send nur für das Absenderpostfach – via «RBAC for Applications» in Exchange Online
       (bewusst NICHT als Entra-Permission, sonst dürfte die Identität aus jedem Postfach senden).

    Benötigte Rollen für die ausführende Person:
    - Privileged Role Administrator oder Global Administrator (App-Rollen-Zuweisung)
    - Exchange Administrator (RBAC for Applications)

.PARAMETER ManagedIdentityObjectId
    Object-ID (Principal-ID) der Managed Identity der Function App (Bicep-Output functionPrincipalId).

.PARAMETER MailSender
    Absenderpostfach (z. B. servicehealth@contoso.ch). Weglassen, wenn kein E-Mail-Versand gewünscht ist.

.EXAMPLE
    ./Grant-NotifierPermissions.ps1 -ManagedIdentityObjectId 00000000-0000-0000-0000-000000000000 -MailSender servicehealth@contoso.ch -WhatIf

.EXAMPLE
    ./Grant-NotifierPermissions.ps1 -ManagedIdentityObjectId 00000000-0000-0000-0000-000000000000 -MailSender servicehealth@contoso.ch
#>
[CmdletBinding(SupportsShouldProcess)]
param(
    [Parameter(Mandatory)][guid] $ManagedIdentityObjectId,
    [string] $MailSender,
    [string] $ScopeName = 'M365ServiceHealthNotifier-Sender'
)

$ErrorActionPreference = 'Stop'
$logFile = Join-Path ([IO.Path]::GetTempPath()) "Grant-NotifierPermissions_$(Get-Date -Format yyyyMMdd_HHmmss).log"
$summary = [ordered]@{ Geaendert = 0; Unveraendert = 0; Fehler = 0 }

function Write-Log([string] $Message, [string] $Level = 'INFO') {
    $line = "{0} [{1}] {2}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Level, $Message
    Write-Host $line
    Add-Content -Path $logFile -Value $line
}

# ---------- 1. Graph: ServiceHealth.Read.All ----------
try {
    Connect-MgGraph -Scopes 'AppRoleAssignment.ReadWrite.All', 'Application.Read.All' -NoWelcome
    $graphSp = Get-MgServicePrincipal -Filter "appId eq '00000003-0000-0000-c000-000000000000'"
    $miSp = Get-MgServicePrincipal -ServicePrincipalId $ManagedIdentityObjectId
    Write-Log "Managed Identity: $($miSp.DisplayName) (AppId $($miSp.AppId))"

    $role = $graphSp.AppRoles | Where-Object { $_.Value -eq 'ServiceHealth.Read.All' -and $_.AllowedMemberTypes -contains 'Application' }
    $existing = Get-MgServicePrincipalAppRoleAssignment -ServicePrincipalId $miSp.Id -All |
        Where-Object { $_.ResourceId -eq $graphSp.Id -and $_.AppRoleId -eq $role.Id }

    if ($existing) {
        Write-Log 'ServiceHealth.Read.All ist bereits zugewiesen.'
        $summary.Unveraendert++
    }
    elseif ($PSCmdlet.ShouldProcess($miSp.DisplayName, 'Graph-App-Rolle ServiceHealth.Read.All zuweisen')) {
        New-MgServicePrincipalAppRoleAssignment -ServicePrincipalId $miSp.Id -PrincipalId $miSp.Id -ResourceId $graphSp.Id -AppRoleId $role.Id | Out-Null
        Write-Log 'ServiceHealth.Read.All zugewiesen.'
        $summary.Geaendert++
    }
}
catch {
    Write-Log "Graph-Berechtigung fehlgeschlagen: $_" 'ERROR'
    $summary.Fehler++
}

# ---------- 2. Exchange Online: Mail.Send nur für das Absenderpostfach ----------
if ($MailSender -and $miSp) {
    try {
        Connect-ExchangeOnline -ShowBanner:$false

        if (-not (Get-ServicePrincipal -Identity $miSp.AppId -ErrorAction SilentlyContinue)) {
            if ($PSCmdlet.ShouldProcess($miSp.DisplayName, 'Exchange-Service-Principal anlegen')) {
                New-ServicePrincipal -AppId $miSp.AppId -ObjectId $miSp.Id -DisplayName $miSp.DisplayName | Out-Null
                Write-Log 'Exchange-Service-Principal angelegt.'
                $summary.Geaendert++
            }
        }

        $filter = "PrimarySmtpAddress -eq '$MailSender'"
        $scope = Get-ManagementScope -Identity $ScopeName -ErrorAction SilentlyContinue
        if (-not $scope) {
            if ($PSCmdlet.ShouldProcess($ScopeName, "Management Scope ($filter) anlegen")) {
                New-ManagementScope -Name $ScopeName -RecipientRestrictionFilter $filter | Out-Null
                Write-Log "Management Scope $ScopeName angelegt."
                $summary.Geaendert++
            }
        }
        elseif ($scope.RecipientFilter -ne $filter -and $PSCmdlet.ShouldProcess($ScopeName, "Filter auf $filter setzen")) {
            Set-ManagementScope -Identity $ScopeName -RecipientRestrictionFilter $filter
            Write-Log "Management Scope $ScopeName angepasst."
            $summary.Geaendert++
        }

        $assignment = Get-ManagementRoleAssignment -RoleAssignee $miSp.AppId -Role 'Application Mail.Send' -ErrorAction SilentlyContinue
        if ($assignment) {
            Write-Log 'Application Mail.Send ist bereits zugewiesen.'
            $summary.Unveraendert++
        }
        elseif ($PSCmdlet.ShouldProcess($miSp.DisplayName, "Application Mail.Send für $MailSender zuweisen")) {
            New-ManagementRoleAssignment -App $miSp.AppId -Role 'Application Mail.Send' -CustomResourceScope $ScopeName | Out-Null
            Write-Log "Application Mail.Send auf $MailSender eingeschränkt zugewiesen."
            $summary.Geaendert++
        }

        Write-Log 'Prüfung (kann bis zu 30 Min. dauern, bis wirksam):'
        Test-ServicePrincipalAuthorization -Identity $miSp.AppId -Resource $MailSender | Format-Table | Out-String | Write-Host
    }
    catch {
        Write-Log "Exchange-Berechtigung fehlgeschlagen: $_" 'ERROR'
        $summary.Fehler++
    }
    finally {
        Disconnect-ExchangeOnline -Confirm:$false -ErrorAction SilentlyContinue
    }
}

Disconnect-MgGraph -ErrorAction SilentlyContinue | Out-Null
Write-Log ("Zusammenfassung: geändert {0}, unverändert {1}, Fehler {2}. Log: {3}" -f $summary.Geaendert, $summary.Unveraendert, $summary.Fehler, $logFile)
