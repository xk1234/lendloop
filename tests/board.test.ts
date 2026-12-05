import { convexTest } from "convex-test";
import { describe, expect, it, afterEach, vi } from "vitest";
import schema from "../convex/schema";
import { api, internal } from "../convex/_generated/api";
import { signed } from "../convex/signing";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { createHmac, timingSafeEqual } from "node:crypto";

const modules = import.meta.glob("../convex/**/*.{ts,js}");
const drill = { name: "Cordless drill", category: "Power tools", condition: "Good", description: "Battery included." };
const dates = { start: "2099-03-02", end: "2099-03-06" };

function board() {
  const t = convexTest(schema, modules);
  return {
    t,
    owner: t.withIdentity({ subject: "owner" }),
    borrower: t.withIdentity({ subject: "borrower" }),
    neighbor: t.withIdentity({ subject: "neighbor" }),
    admin: t.withIdentity({ subject: "admin" }),
  };
}

afterEach(() => vi.unstubAllEnvs());

describe("listing and loan access", () => {
  it("projects public listings to name and category and enforces ownership", async () => {
    const { t, owner, neighbor, admin } = board();
    const id = await owner.mutation(api.board.addTool, drill);
    expect(await t.query(api.board.publicTools)).toEqual([{ name: drill.name, category: drill.category }]);
    await expect(t.mutation(api.board.addTool, drill)).rejects.toThrow(/Sign in/);
    await expect(neighbor.mutation(api.board.updateTool, { tool: id, ...drill })).rejects.toThrow(/only your/);
    await expect(neighbor.mutation(api.board.removeTool, { tool: id })).rejects.toThrow(/cannot remove/);
    await expect(neighbor.mutation(api.board.trustLender, { tool: id })).rejects.toThrow(/Administrator/);
    vi.stubEnv("ADMIN_SUBJECTS", "admin");
    await admin.mutation(api.board.trustLender, { tool: id });
    await owner.mutation(api.board.updateTool, { tool: id, ...drill, condition: "Like new" });
    const browse = await neighbor.query(api.board.dashboard);
    expect(browse.tools[0]).toMatchObject({ trusted: true, condition: "Like new" });
    expect(browse.tools[0]).not.toHaveProperty("owner");
    await admin.mutation(api.board.removeTool, { tool: id });
    expect(await t.query(api.board.publicTools)).toEqual([]);
  });

  it("prevents unauthorized actions and overlapping approvals and supports return", async () => {
    const { t, owner, borrower, neighbor, admin } = board();
    const tool = await owner.mutation(api.board.addTool, drill);
    await expect(owner.mutation(api.board.borrow, { tool, ...dates })).rejects.toThrow(/cannot be borrowed/);
    await expect(borrower.mutation(api.board.borrow, { tool, start: "2099-02-30", end: dates.end })).rejects.toThrow(/valid date/);
    const loan = await borrower.mutation(api.board.borrow, { tool, ...dates });
    const competing = await neighbor.mutation(api.board.borrow, { tool, ...dates });
    await expect(borrower.mutation(api.board.changeLoan, { loan, to: "approved" })).rejects.toThrow(/cannot change/);
    await owner.mutation(api.board.changeLoan, { loan, to: "approved" });
    await expect(owner.mutation(api.board.changeLoan, { loan: competing, to: "approved" })).rejects.toThrow(/overlaps/);
    expect((await neighbor.query(api.board.dashboard)).outgoing.map(row => row._id)).toEqual([competing]);
    vi.stubEnv("ADMIN_SUBJECTS", "admin");
    expect((await admin.query(api.board.dashboard)).allLoans).toHaveLength(2);
    expect((await borrower.query(api.board.dashboard)).allLoans).toEqual([]);
    await owner.mutation(api.board.changeLoan, { loan, to: "returned" });
    await owner.mutation(api.board.changeLoan, { loan: competing, to: "declined" });
    const events = await t.run(async ({ db }) => db.query("events").collect());
    expect(events.map(event => [event.state, event.recipient])).toEqual([
      ["pending","owner"], ["pending","owner"], ["approved","borrower"], ["returned","borrower"], ["declined","neighbor"],
    ]);
  });
});

describe("signed n8n integration", () => {
  it("rejects unsigned, tampered, stale and cross-route inputs", async () => {
    vi.stubEnv("N8N_INBOUND_SECRET", "fixture-key");
    const { t } = board();
    const request = await signed("overdue", {}, "fixture-key");
    for (const envelope of [{}, {...request, payload: '{"operation":"reminder-ack"}'}, {...request,timestamp: request.timestamp - 400_000}]) {
      expect((await t.fetch("/automation/overdue", { method: "POST", body: JSON.stringify(envelope) })).status).toBe(401);
    }
    expect((await t.fetch("/automation/request-ack", { method: "POST", body: JSON.stringify(request) })).status).toBe(401);
  });

  it("exports n8n Code nodes that interoperate with Convex and deduplicate write-backs", async () => {
    vi.stubEnv("N8N_INBOUND_SECRET", "inbound-test");
    const { t, owner, borrower } = board();
    const tool = await owner.mutation(api.board.addTool, drill);
    const loan = await borrower.mutation(api.board.borrow, { tool, ...dates });
    const [event] = await t.mutation(internal.automation.claim, {});
    expect(await t.mutation(internal.automation.claim, {})).toEqual([]);
    const request = await signed("notify-request", { eventId: event.id, recipient: event.recipient, status: event.status }, "outbound-test");
    const verify = exportedCode("request-notification", "Verify event and sign receipt");
    const reminder = exportedCode("overdue-reminders", "Sign one reminder per loan");
    const lookup = exportedCode("overdue-reminders", "Sign overdue lookup");
    const send = async (path: string, payload: unknown) => t.fetch("/automation/" + path, { method: "POST", body: JSON.stringify(payload) });
    const [{json: receipt}] = runCode(verify, { body: request });
    expect(() => runCode(verify, { body: { ...request, signature: "0".repeat(64) } })).toThrow(/signature/);
    expect(await (await send("request-ack", receipt)).json()).toEqual({ recorded: true });
    expect(await (await send("request-ack", receipt)).json()).toEqual({ recorded: true });
    await t.run(async ({ db }) => db.patch(loan, { status: "approved", start: "2000-01-01", end: "2000-01-02" }));
    const [{json: lookupRequest}] = runCode(lookup, {});
    const overdue = await (await send("overdue", lookupRequest)).json();
    expect(overdue.loans[0]).toMatchObject({ loanId: loan, recipient: "borrower" });
    expect(Object.keys(overdue.loans[0]).sort()).toEqual(["day", "loanId", "recipient"]);
    const [{json: writeBack}] = runCode(reminder, overdue);
    expect(await (await send("reminder-ack", writeBack)).json()).toEqual({ recorded: true, duplicate: false });
    expect(await (await send("reminder-ack", writeBack)).json()).toEqual({ recorded: true, duplicate: true });
    expect(await (await send("overdue", lookupRequest)).json()).toEqual({ loans: [] });
    expect(await t.run(async ({ db }) => db.query("reminders").collect())).toHaveLength(1);
  });
});

function exportedCode(file: string, name: string): string {
  const flow = JSON.parse(readFileSync(new URL(`../n8n/${file}.json`, import.meta.url), "utf8"));
  return flow.nodes.find((node: {name: string}) => node.name === name).parameters.jsCode;
}

function runCode(code: string, input: unknown) {
  return runInNewContext("(function(){\n" + code + "\n})()", {
    require: () => ({ createHmac, timingSafeEqual }), Buffer,
    $env: { N8N_INBOUND_SECRET: "inbound-test", N8N_OUTBOUND_SECRET: "outbound-test" },
    $input: { first: () => ({ json: input }) },
  }) as {json: unknown}[];
}
