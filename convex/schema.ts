import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export const status = v.union(v.literal("pending"), v.literal("approved"), v.literal("declined"), v.literal("returned"), v.literal("cancelled"));
export const categories = ["Power tools", "Garden", "Kitchen", "Camping", "Other"] as const;

export default defineSchema({
  tools: defineTable({
    owner: v.string(), name: v.string(), category: v.string(),
    condition: v.string(), description: v.string(), removed: v.boolean(),
  }).index("by_owner", ["owner"]).index("by_removed", ["removed"]),
  loans: defineTable({
    tool: v.id("tools"), toolName: v.string(), owner: v.string(), borrower: v.string(),
    start: v.string(), end: v.string(), status,
  }).index("by_tool_status", ["tool", "status"])
    .index("by_owner", ["owner"]).index("by_borrower", ["borrower"])
    .index("by_status_end", ["status", "end"]),
  trusted: defineTable({ subject: v.string() }).index("by_subject", ["subject"]),
  events: defineTable({
    loan: v.id("loans"), recipient: v.string(), state: status, attempts: v.number(),
    nextAt: v.number(), outcome: v.union(v.literal("pending"), v.literal("sent"), v.literal("failed")),
    error: v.optional(v.string()),
    attemptBase: v.optional(v.number()), requeuedAt: v.optional(v.number()),
    requeuedBy: v.optional(v.string()), deliveredAt: v.optional(v.number()),
  }).index("by_outcome_next", ["outcome", "nextAt"]).index("by_loan", ["loan"]),
  reminders: defineTable({
    loan: v.id("loans"), day: v.string(), sentAt: v.number(),
  }).index("by_loan_day", ["loan", "day"]),
});
