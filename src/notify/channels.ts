import { createHmac } from "node:crypto";
import { config } from "../config";
import { DetectedEvent, Route } from "../types";
import { plainText, teamsCard, webhookPayload } from "./render";

/** POST mit Retry bei 429/5xx. URLs werden in Fehlermeldungen gekürzt (enthalten oft Secrets). */
async function post(url: string, body: string, headers: Record<string, string>, attempt = 1): Promise<Response> {
  const res = await fetch(url, { method: "POST", body, headers, signal: AbortSignal.timeout(15000) });
  if ((res.status === 429 || res.status >= 500) && attempt <= 3) {
    const wait = Number(res.headers.get("Retry-After")) || attempt * 3;
    await new Promise((r) => setTimeout(r, wait * 1000));
    return post(url, body, headers, attempt + 1);
  }
  if (!res.ok) {
    throw new Error(`${new URL(url).host} → ${res.status}: ${(await res.text()).slice(0, 300)}`);
  }
  return res;
}

const json = { "Content-Type": "application/json" };

async function each(targets: string[], send: (t: string) => Promise<unknown>): Promise<void> {
  const errors: string[] = [];
  for (const t of targets) {
    try {
      await send(t);
    } catch (e: any) {
      errors.push(e?.message ?? String(e));
    }
  }
  if (errors.length) throw new Error(errors.join(" | "));
}

// ---------- Teams (Workflows / Power Automate) ----------
export function notifyTeams(ev: DetectedEvent, route: Route): Promise<void> {
  const body = JSON.stringify(teamsCard(ev));
  return each(route.teamsWebhooks, (url) => post(url, body, json));
}

// ---------- Slack ----------
export function notifySlack(ev: DetectedEvent, route: Route): Promise<void> {
  const body = JSON.stringify({ text: plainText(ev, 1500) });
  return each(route.slackWebhooks, (url) => post(url, body, json));
}

// ---------- Generischer Webhook ----------
export function signPayload(body: string, secret: string): string {
  return "sha256=" + createHmac("sha256", secret).update(body).digest("hex");
}

export function notifyWebhooks(ev: DetectedEvent, route: Route): Promise<void> {
  const body = JSON.stringify(webhookPayload(ev));
  const secret = config.webhookSigningSecret;
  const headers = { ...json, ...(secret ? { "X-Signature-256": signPayload(body, secret) } : {}) };
  return each(route.webhooks, (url) => post(url, body, headers));
}

// ---------- Threema Gateway (Basic Mode) ----------
const THREEMA_MAX_BYTES = 3500;

/** Kürzt auf die maximale Byte-Länge von Threema, ohne UTF-8-Zeichen zu zerschneiden. */
export function truncateBytes(text: string, max = THREEMA_MAX_BYTES): string {
  if (Buffer.byteLength(text, "utf8") <= max) return text;
  let out = "";
  for (const ch of text) {
    if (Buffer.byteLength(out + ch + " …", "utf8") > max) break;
    out += ch;
  }
  return out + " …";
}

/** Bestimmt das Empfängerfeld: Threema-ID, Telefonnummer (ohne +) oder E-Mail. */
export function threemaRecipientField(recipient: string): [string, string] {
  if (recipient.includes("@")) return ["email", recipient];
  if (recipient.startsWith("+")) return ["phone", recipient.slice(1)];
  return ["to", recipient.toUpperCase()];
}

export function notifyThreema(ev: DetectedEvent, route: Route): Promise<void> {
  const from = config.threemaGatewayId;
  const secret = config.threemaSecret;
  if (!from || !secret) return Promise.reject(new Error("THREEMA_GATEWAY_ID / THREEMA_SECRET fehlen."));
  const text = truncateBytes(plainText(ev));
  return each(route.threemaRecipients, (r) => {
    const [field, value] = threemaRecipientField(r);
    const form = new URLSearchParams({ from, [field]: value, text, secret });
    return post("https://msgapi.threema.ch/send_simple", form.toString(), {
      "Content-Type": "application/x-www-form-urlencoded",
    }).catch((e) => {
      throw new Error(`Threema ${r}: ${e.message}`);
    });
  });
}
