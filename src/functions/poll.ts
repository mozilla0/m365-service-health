import { app, InvocationContext, Timer } from "@azure/functions";
import { runPoll } from "../runner";

app.timer("pollServiceHealth", {
  // Standard: alle 5 Minuten, überschreibbar mit App-Setting POLL_SCHEDULE
  schedule: "%POLL_SCHEDULE%",
  runOnStartup: false,
  handler: async (_timer: Timer, context: InvocationContext) => {
    const s = await runPoll({ info: context.log, warn: context.warn, error: context.error });
    context.log(`Lauf beendet: ${JSON.stringify(s)}`);
    if (s.errors.length) throw new Error(`${s.errors.length} Meldung(en) fehlgeschlagen – siehe Log.`);
  },
});
