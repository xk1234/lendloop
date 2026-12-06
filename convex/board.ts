import { v, ConvexError } from "convex/values";
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { categories } from "./schema";
import type { Doc, Id } from "./_generated/dataModel";

async function user(ctx: QueryCtx | MutationCtx) {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) throw new ConvexError("Sign in to continue.");
  const subject = identity.subject;
  const admin = (process.env.ADMIN_SUBJECTS ?? "").split(",").map((value) => value.trim()).includes(subject);
  return { subject, admin };
}

function clean(value: string, max: number, label: string) {
  const result = value.trim();
  if (!result || result.length > max) throw new ConvexError(`${label} must be 1–${max} characters.`);
  return result;
}

function validDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(time.valueOf()) && time.toISOString().slice(0, 10) === value;
}

function today() { return new Date().toISOString().slice(0, 10); }

function listing(args: {name: string; category: string; condition: string; description: string}) {
  if (!categories.some((category) => category === args.category)) throw new ConvexError("Choose a listed category.");
  return { name: clean(args.name, 80, "Tool name"), category: args.category,
    condition: clean(args.condition, 60, "Condition"), description: clean(args.description, 500, "Description") };
}

const toolFields = { name: v.string(), category: v.string(), condition: v.string(), description: v.string() };
async function approvedLoans(ctx: QueryCtx | MutationCtx, tool: Id<"tools">) {
  return ctx.db.query("loans").withIndex("by_tool_status", q => q.eq("tool", tool).eq("status", "approved")).collect();
}

async function notify(ctx: MutationCtx, loan: Id<"loans">, recipient: string, state: Doc<"loans">["status"]) {
  await ctx.db.insert("events", { loan, recipient, state, attempts: 0, nextAt: Date.now(), outcome: "pending" });
}

export const publicTools = query({
  args: {},
  handler: async (ctx) => {
    const day = today();
    const tools = await ctx.db.query("tools").withIndex("by_removed", q => q.eq("removed", false)).collect();
    const items = await Promise.all(tools.map(async (tool) => {
      const busy = (await approvedLoans(ctx, tool._id)).some(loan => loan.start <= day && loan.end >= day);
      return busy ? null : { name: tool.name, category: tool.category };
    }));
    return items.flatMap(item => item ? [item] : []);
  }
});

export const dashboard = query({
  args: {},
  handler: async (ctx) => {
    const { subject, admin } = await user(ctx);
    const day = today();
    const active = await ctx.db.query("tools").withIndex("by_removed", q => q.eq("removed", false)).collect();
    const tools = await Promise.all(active.map(async ({ owner, removed: _removed, ...tool }) => ({
      ...tool, mine: owner === subject,
      trusted: Boolean(await ctx.db.query("trusted").withIndex("by_subject", q => q.eq("subject", owner)).unique()),
      available: !(await approvedLoans(ctx, tool._id)).some(loan => loan.start <= day && loan.end >= day),
    })));
    const outgoing = await ctx.db.query("loans").withIndex("by_borrower", q => q.eq("borrower", subject)).collect();
    const incoming = await ctx.db.query("loans").withIndex("by_owner", q => q.eq("owner", subject)).collect();
    const shape = async ({ _id, toolName, start, end, status }: Doc<"loans">) => {
      const [events, reminders] = await Promise.all([
        ctx.db.query("events").withIndex("by_loan", q => q.eq("loan", _id)).order("desc").take(4),
        ctx.db.query("reminders").withIndex("by_loan_day", q => q.eq("loan", _id)).order("desc").take(2),
      ]);
      const activity = [
        ...events.map(event => ({ kind: "notification" as const, at: event.deliveredAt ?? event.requeuedAt ?? event._creationTime,
          state: event.state, outcome: event.outcome })),
        ...reminders.map(reminder => ({ kind: "reminder" as const, at: reminder.sentAt })),
      ].sort((left, right) => right.at - left.at).slice(0, 5);
      const latest = events[0];
      return { _id, toolName, start, end, status, activity,
        retryableEvent: admin && latest?.outcome === "failed" ? latest._id : null };
    };
    const allLoans = admin ? await ctx.db.query("loans").collect() : [];
    return { tools, outgoing: await Promise.all(outgoing.map(shape)), incoming: await Promise.all(incoming.map(shape)),
      admin, allLoans: await Promise.all(allLoans.map(shape)) };
  }
});

export const addTool = mutation({
  args: toolFields,
  handler: async (ctx, args) => ctx.db.insert("tools", { ...listing(args), owner: (await user(ctx)).subject, removed: false }),
});

export const updateTool = mutation({
  args: { tool: v.id("tools"), ...toolFields },
  handler: async (ctx, { tool: id, ...args }) => {
    const { subject } = await user(ctx);
    const tool = await ctx.db.get(id);
    if (!tool || tool.removed || tool.owner !== subject) throw new ConvexError("You can edit only your listings.");
    await ctx.db.patch(id, listing(args));
  }
});

export const removeTool = mutation({
  args: { tool: v.id("tools") },
  handler: async (ctx, { tool: id }) => {
    const { admin, subject } = await user(ctx);
    const tool = await ctx.db.get(id);
    if (!tool || (!admin && tool.owner !== subject)) throw new ConvexError("You cannot remove this listing.");
    await ctx.db.patch(id, { removed: true });
    const pending = await ctx.db.query("loans").withIndex("by_tool_status", q => q.eq("tool", id).eq("status", "pending")).collect();
    for (const loan of pending) {
      await ctx.db.patch(loan._id, { status: "cancelled" });
      await notify(ctx, loan._id, loan.borrower, "cancelled");
    }
  }
});

export const trustLender = mutation({
  args: { tool: v.id("tools") },
  handler: async (ctx, { tool: id }) => {
    if (!(await user(ctx)).admin) throw new ConvexError("Administrator access required.");
    const tool = await ctx.db.get(id);
    if (!tool || tool.removed) throw new ConvexError("Listing not found.");
    const existing = await ctx.db.query("trusted").withIndex("by_subject", q => q.eq("subject", tool.owner)).unique();
    if (!existing) await ctx.db.insert("trusted", { subject: tool.owner });
  }
});

export const borrow = mutation({
  args: { tool: v.id("tools"), start: v.string(), end: v.string() },
  handler: async (ctx, { tool: id, start, end }) => {
    const { subject } = await user(ctx);
    const tool = await ctx.db.get(id);
    if (!tool || tool.removed || tool.owner === subject) throw new ConvexError("This listing cannot be borrowed.");
    if (!validDate(start) || !validDate(end) || start < today() || end < start)
      throw new ConvexError("Choose a valid date range starting today or later (UTC).");
    if ((await approvedLoans(ctx, id)).some(loan => loan.start <= end && loan.end >= start))
      throw new ConvexError("That date range is already booked.");
    const pending = await ctx.db.query("loans").withIndex("by_tool_status", q => q.eq("tool", id).eq("status", "pending")).collect();
    if (pending.some(loan => loan.borrower === subject && loan.start === start && loan.end === end))
      throw new ConvexError("You already requested those dates.");
    const loan = await ctx.db.insert("loans", { tool: id, toolName: tool.name, owner: tool.owner,
      borrower: subject, start, end, status: "pending" });
    await notify(ctx, loan, tool.owner, "pending");
    return loan;
  }
});

export const changeLoan = mutation({
  args: { loan: v.id("loans"), to: v.union(v.literal("approved"), v.literal("declined"), v.literal("returned"), v.literal("cancelled")) },
  handler: async (ctx, { loan: id, to }) => {
    const { subject } = await user(ctx);
    const loan = await ctx.db.get(id);
    if (!loan || (to === "cancelled" ? loan.borrower !== subject : loan.owner !== subject))
      throw new ConvexError("You cannot change this request.");
    if ((to === "returned" && loan.status !== "approved") || (to !== "returned" && loan.status !== "pending"))
      throw new ConvexError("This change is no longer available.");
    if (to === "approved") {
      const tool = await ctx.db.get(loan.tool);
      if (!tool || tool.removed || loan.end < today()) throw new ConvexError("This listing or date range is no longer available.");
      if ((await approvedLoans(ctx, loan.tool)).some(other => other.start <= loan.end && other.end >= loan.start))
        throw new ConvexError("Another approved loan overlaps these dates.");
    }
    await ctx.db.patch(id, { status: to });
    await notify(ctx, id, to === "cancelled" ? loan.owner : loan.borrower, to);
  }
});

export const retryNotification = mutation({
  args: { event: v.id("events") },
  handler: async (ctx, { event: id }) => {
    const { admin, subject } = await user(ctx);
    if (!admin) throw new ConvexError("Administrator access required.");
    const event = await ctx.db.get(id);
    if (!event || event.outcome !== "failed") throw new ConvexError("Only failed notifications can be retried.");
    const latest = await ctx.db.query("events").withIndex("by_loan", q => q.eq("loan", event.loan)).order("desc").first();
    if (latest?._id !== id) throw new ConvexError("A newer loan notification already exists.");
    const at = Date.now();
    await ctx.db.patch(id, { outcome: "pending", nextAt: at, attemptBase: event.attempts,
      error: undefined, requeuedAt: at, requeuedBy: subject });
  },
});
