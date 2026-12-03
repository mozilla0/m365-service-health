import { app, InvocationContext, Timer } from "@azure/functions";
import { runPoll } from "../runner";
import { recordRun } from "../watchdog";

app.timer("pollServiceHealth", {
  // Standard: alle 5 Minuten, überschreibbar mit App-Setting POLL_SCHEDULE
  schedule: "%POLL_SCHEDULE%",
  runOnStartup: false,
  handler: async (_timer: Timer, context: InvocationContext) => {
    const log = { info: context.log, warn: context.warn, error: context.error };
    let summary;
    try {
      summary = await runPoll(log);
    } catch (e: any) {
      // Abfrage selbst fehlgeschlagen (z. B. Graph nicht erreichbar) → Watchdog zählt mit.
      await recordRun(false, e?.message ?? String(e), log);
      throw e;
    }
    await recordRun(true, "", log);
    context.log(`Lauf beendet: ${JSON.stringify(summary)}`);
    if (summary.errors.length) throw new Error(`${summary.errors.length} Meldung(en) fehlgeschlagen – siehe Log.`);
  },
});
