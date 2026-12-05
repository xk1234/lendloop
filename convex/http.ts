import { httpRouter } from "convex/server";
import { httpAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { readSigned } from "./signing";
import type { Id } from "./_generated/dataModel";

const http = httpRouter();
const json = (value: unknown, status = 200) => Response.json(value, { status });

for (const operation of ["overdue", "request-ack", "reminder-ack"] as const) {
  http.route({ path: `/automation/${operation}`, method: "POST", handler: httpAction(async (ctx, request) => {
    const secret = process.env.N8N_INBOUND_SECRET;
    if (!secret) return json({ error: "Automation is not configured." }, 503);
    let data: Record<string, unknown>;
    try {
      const raw = await request.text();
      if (raw.length > 20_000) return json({ error: "Payload too large." }, 413);
      data = await readSigned(JSON.parse(raw), operation, secret);
    } catch {
      return json({ error: "Invalid signature or payload." }, 401);
    }
    if (operation === "overdue") return json({ loans: await ctx.runQuery(internal.automation.overdue, {}) });
    try {
      if (operation === "request-ack" && typeof data.eventId === "string") {
        return json(await ctx.runMutation(internal.automation.acknowledge, { event: data.eventId as Id<"events"> }));
      }
      if (operation === "reminder-ack" && typeof data.loanId === "string" && typeof data.day === "string") {
        return json(await ctx.runMutation(internal.automation.reminderSent, { loan: data.loanId as Id<"loans">, day: data.day }));
      }
    } catch (error) {
      console.error("Automation write-back failed", { operation, error });
      return json({ error: "Automation write-back failed." }, 500);
    }
    return json({ error: "Invalid payload." }, 400);
  }) });
}
export default http;
