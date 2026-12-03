import { DefaultAzureCredential, TokenCredential } from "@azure/identity";
import { config } from "./config";

let credential: TokenCredential | undefined;

/** Managed Identity in Azure, lokal Azure CLI / VS Code Login. */
export function getCredential(): TokenCredential {
  if (!credential) {
    credential = new DefaultAzureCredential(
      config.managedIdentityClientId ? { managedIdentityClientId: config.managedIdentityClientId } : undefined,
    );
  }
  return credential;
}

export async function getToken(scope: string): Promise<string> {
  const t = await getCredential().getToken(scope);
  if (!t) throw new Error(`Kein Token für ${scope} erhalten.`);
  return t.token;
}

export interface ClientPrincipal {
  name?: string;
  roles: string[];
}

/**
 * Wertet den von App Service Authentication (Easy Auth) gesetzten Header x-ms-client-principal aus.
 * Der Header kann von aussen nicht gefälscht werden, solange Easy Auth aktiv ist.
 */
export function parseClientPrincipal(headerValue: string | null): ClientPrincipal | undefined {
  if (!headerValue) return undefined;
  try {
    const json = JSON.parse(Buffer.from(headerValue, "base64").toString("utf8"));
    const claims: Array<{ typ: string; val: string }> = json.claims ?? [];
    const roles = claims
      .filter((c) => c.typ === "roles" || c.typ === "http://schemas.microsoft.com/ws/2008/06/identity/claims/role")
      .map((c) => c.val);
    const name = claims.find((c) => c.typ === "preferred_username" || c.typ === "name")?.val;
    return { name, roles };
  } catch {
    return undefined;
  }
}

/** Liefert eine Fehlermeldung, wenn der Aufrufer nicht berechtigt ist, sonst undefined. */
export function checkAdmin(headerValue: string | null): string | undefined {
  if (!config.requireEasyAuth) return undefined;
  const principal = parseClientPrincipal(headerValue);
  if (!principal) return "Nicht angemeldet (Easy Auth erforderlich).";
  const role = config.adminRole;
  if (role && !principal.roles.includes(role)) return `App-Rolle «${role}» fehlt.`;
  return undefined;
}
