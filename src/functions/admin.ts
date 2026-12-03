import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { app, HttpRequest, HttpResponseInit } from "@azure/functions";
import { checkAdmin } from "../auth";
import { config } from "../config";
import { listHealthOverviews } from "../graph";
import { runPoll, sendTest } from "../runner";
import { deleteRoute, getMeta, listRoutes, sanitizeRoute, upsertRoute } from "../store";

const json = (status: number, body: unknown): HttpResponseInit => ({
  status,
  jsonBody: body,
  headers: { "Cache-Control": "no-store" },
});

function guard(req: HttpRequest): HttpResponseInit | undefined {
  const err = checkAdmin(req.headers.get("x-ms-client-principal"));
  return err ? json(401, { error: err }) : undefined;
}

function wrap(handler: (req: HttpRequest) => Promise<HttpResponseInit>) {
  return async (req: HttpRequest): Promise<HttpResponseInit> => {
    const denied = guard(req);
    if (denied) return denied;
    try {
      return await handler(req);
    } catch (e: any) {
      return json(400, { error: e?.message ?? String(e) });
    }
  };
}

// Admin-Oberfläche
app.http("adminUi", {
  route: "admin",
  methods: ["GET"],
  authLevel: "anonymous",
  handler: wrap(async () => {
    const html = await readFile(join(__dirname, "..", "..", "..", "public", "admin.html"), "utf8");
    return {
      status: 200,
      body: html,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'",
      },
    };
  }),
});

// Services (aktueller Status) + Regeln + Konfigurationsstand
app.http("apiOverview", {
  route: "api/overview",
  methods: ["GET"],
  authLevel: "anonymous",
  handler: wrap(async () => {
    const [services, routes, lastRun, initialized, watchdogFails, watchdogAlerted] = await Promise.all([
      listHealthOverviews(),
      listRoutes(),
      getMeta("lastRun"),
      getMeta("initialized"),
      getMeta("watchdogFails"),
      getMeta("watchdogAlerted"),
    ]);
    return json(200, {
      services: services.map((s) => ({ service: s.service, status: s.status })).sort((a, b) => a.service.localeCompare(b.service)),
      routes,
      lastRun,
      initialized,
      watchdog: {
        fails: Number(watchdogFails ?? 0) || 0,
        alerted: watchdogAlerted === "true",
        threshold: config.watchdogThreshold,
        route: config.watchdogRoute,
        heartbeat: Boolean(config.heartbeatUrl),
      },
      channels: {
        email: Boolean(config.mailSender),
        sentinelLog: Boolean(config.dceEndpoint && config.dcrImmutableId),
        sentinelIncident: Boolean(config.sentinelWorkspaceResourceId),
        threema: Boolean(config.threemaGatewayId && config.threemaSecret),
      },
    });
  }),
});

app.http("apiRoutesPut", {
  route: "api/routes",
  methods: ["PUT", "POST"],
  authLevel: "anonymous",
  handler: wrap(async (req) => {
    const route = sanitizeRoute(await req.json());
    await upsertRoute(route);
    return json(200, route);
  }),
});

app.http("apiRoutesDelete", {
  route: "api/routes/delete",
  methods: ["POST"],
  authLevel: "anonymous",
  handler: wrap(async (req) => {
    const { key } = (await req.json()) as { key: string };
    await deleteRoute(key);
    return json(200, { deleted: key });
  }),
});

app.http("apiTest", {
  route: "api/test",
  methods: ["POST"],
  authLevel: "anonymous",
  handler: wrap(async (req) => {
    const route = sanitizeRoute(await req.json());
    const errors = await sendTest(route);
    return json(errors.length ? 502 : 200, { ok: !errors.length, errors });
  }),
});

app.http("apiRun", {
  route: "api/run",
  methods: ["POST"],
  authLevel: "anonymous",
  handler: wrap(async () => json(200, await runPoll(console))),
});
