import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction, internalMutation, internalQuery } from "./_generated/server";
import { signed } from "./signing";

const ATTEMPT_LIMIT = 5;

export const claim = internalMutation({
  args: {},
  handler: async (ctx) => {
    const at = Date.now();
    const ready = await ctx.db.query("events").withIndex("by_outcome_next", q => q.eq("outcome", "pending").lte("nextAt", at)).take(20);
    const events = [];
    for (const event of ready) {
      if (event.attempts - (event.attemptBase ?? 0) >= ATTEMPT_LIMIT) {
        await ctx.db.patch(event._id, { outcome: "failed", error: "Delivery retry limit reached." });
        continue;
      }
      const attempts = event.attempts + 1;
      await ctx.db.patch(event._id, { attempts, nextAt: at + (2 ** (attempts - (event.attemptBase ?? 0))) * 60_000 });
      events.push({ id: event._id, recipient: event.recipient, status: event.state, attempts });
    }
    return events;
  }
});

export const acknowledge = internalMutation({
  args: { event: v.id("events") },
  handler: async (ctx, { event }) => {
    const row = await ctx.db.get(event);
    if (!row) return { recorded: false };
    if (row.outcome !== "sent") await ctx.db.patch(event, { outcome: "sent", error: undefined, deliveredAt: Date.now() });
    return { recorded: true };
  }
});

export const deliveryError = internalMutation({
  args: { event: v.id("events"), attempts: v.number() },
  handler: async (ctx, { event, attempts }) => {
    const row = await ctx.db.get(event);
    if (row?.outcome === "pending" && row.attempts === attempts) {
      await ctx.db.patch(event, { error: "Workflow delivery failed. Check n8n executions.", outcome: attempts - (row.attemptBase ?? 0) >= ATTEMPT_LIMIT ? "failed" : "pending" });
    }
  }
});

export const dispatch = internalAction({
  args: {},
  handler: async (ctx) => {
    const url = process.env.N8N_REQUEST_WEBHOOK;
    const secret = process.env.N8N_OUTBOUND_SECRET;
    if (!url || !secret) { console.warn("Notification workflow is missing environment configuration."); return; }
    const events = await ctx.runMutation(internal.automation.claim, {});
    await Promise.all(events.map(async ({ id, recipient, status, attempts }) => {
      try {
        const envelope = await signed("notify-request", { eventId: id, recipient, status }, secret);
        const res = await fetch(url, { method: "POST", body: JSON.stringify(envelope),
          headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(15_000) });
        const body = res.ok ? await res.json() : null;
        if (body?.recorded !== true) throw new Error("Workflow did not acknowledge.");
      } catch {
        console.error("LendLoop notification delivery failed", { eventId: id, attempts });
        await ctx.runMutation(internal.automation.deliveryError, { event: id, attempts });
      }
    }));
  }
});

export const overdue = internalQuery({
  args: {},
  handler: async (ctx) => {
    const day = new Date().toISOString().slice(0, 10);
    const loans = await ctx.db.query("loans").withIndex("by_status_end", q => q.eq("status", "approved").lt("end", day)).collect();
    const data = await Promise.all(loans.map(async loan => {
      const reminder = await ctx.db.query("reminders").withIndex("by_loan_day", q => q.eq("loan", loan._id).eq("day", day)).unique();
      return reminder ? null : { loanId: loan._id, recipient: loan.borrower, day };
    }));
    return data.flatMap(row => row ? [row] : []).slice(0, 200);
  }
});

export const reminderSent = internalMutation({
  args: { loan: v.id("loans"), day: v.string() },
  handler: async (ctx, { loan, day }) => {
    const today = new Date().toISOString().slice(0, 10);
    const row = await ctx.db.get(loan);
    if (!row || row.status !== "approved" || row.end >= today || day !== today) return { recorded: false };
    const old = await ctx.db.query("reminders").withIndex("by_loan_day", q => q.eq("loan", loan).eq("day", day)).unique();
    if (old) return { recorded: true, duplicate: true };
    await ctx.db.insert("reminders", { loan, day, sentAt: Date.now() });
    return { recorded: true, duplicate: false };
  }
});
