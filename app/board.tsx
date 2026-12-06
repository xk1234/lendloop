"use client";

import { UserButton } from "@clerk/nextjs";
import { Authenticated, useConvexAuth, useMutation, useQuery } from "convex/react";
import { useId, useState, type FormEvent } from "react";
import { api } from "../convex/_generated/api";
import { categories } from "../convex/schema";
import type { Id } from "../convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";

type DashboardData = FunctionReturnType<typeof api.board.dashboard>;
type Tool = DashboardData["tools"][number];
type Loan = DashboardData["incoming"][number];
type Action = "approved" | "declined" | "returned" | "cancelled";

type PublicTools = FunctionReturnType<typeof api.board.publicTools>;

export function Board({ initialTools }: { initialTools?: PublicTools }) {
  const { isAuthenticated } = useConvexAuth();
  return <>
    <header className="shell header">
      <a href="/" className="logo"><span className="logo-mark" aria-hidden="true">∞</span>LendLoop</a>
      <Authenticated><UserButton /></Authenticated>
    </header>
    <main className="shell">
      <section className="hero">
        <h1>Borrow what you need.<br/>Lend what you don’t.</h1>
        <p>Share tools with your neighbors, one project at a time.</p>
        {!isAuthenticated && <a className="primary-link" href="/sign-in">Sign in to lend or borrow</a>}
      </section>
      {isAuthenticated ? <Dashboard /> : <PublicBoard initialTools={initialTools} />}
    </main>
  </>;
}

function PublicBoard({ initialTools }: { initialTools?: PublicTools }) {
  const tools = useQuery(api.board.publicTools, {}) ?? initialTools;
  return <section className="section"><h2>Available tools</h2>
    {tools === undefined ? <p role="status">Loading tools…</p>
      : tools.length ? <ul className="cards">{tools.map((tool, index) =>
        <li className="card" key={index}><h3>{tool.name}</h3><p>{tool.category}</p></li>)}</ul>
        : <p>No tools are available today.</p>}
  </section>;
}

function ToolForm({ tool, save, close }: {
  tool?: Tool; save: (values: {name: string; category: string; condition: string; description: string}) => Promise<boolean>; close: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const categoryId = useId();
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setBusy(true);
    try {
      if (await save({ name: String(data.get("name")), category: String(data.get("category")),
        condition: String(data.get("condition")), description: String(data.get("description")) })) close();
    } finally { setBusy(false); }
  }
  return <form className="card form" onSubmit={submit}>
    <h3>{tool ? "Edit listing" : "List a tool"}</h3>
    <label>Name<input required name="name" maxLength={80} defaultValue={tool?.name} /></label>
    <div className="form-field">
      <label htmlFor={categoryId}>Category</label>
      <select id={categoryId} name="category" defaultValue={tool?.category}>{categories.map(category => <option key={category}>{category}</option>)}</select>
    </div>
    <label>Condition<input required name="condition" maxLength={60} defaultValue={tool?.condition} /></label>
    <label className="wide">Description<textarea required name="description" maxLength={500} defaultValue={tool?.description} /></label>
    <div className="actions wide"><button disabled={busy} type="submit">{busy ? "Saving…" : "Save listing"}</button><button type="button" className="secondary" onClick={close}>Cancel</button></div>
  </form>;
}

const activityTime = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "medium", timeStyle: "short", timeZone: "UTC",
});

function LoanList({ items, view, change, retry }: {
  items: Loan[];
  view: "incoming" | "outgoing" | "all";
  change: (loan: Id<"loans">, to: Action) => void;
  retry: (event: Id<"events">) => void;
}) {
  if (!items.length) return <p className="empty">No loans in this view.</p>;
  return <ul className="loans">{items.map(loan => <li key={loan._id} className="card request">
    <div><h3>{loan.toolName}</h3><p>{loan.start} to {loan.end} · <span className="status">{loan.status}</span></p>
      {loan.activity.length > 0 && <details className="activity">
        <summary>Automation activity</summary>
        <ol>{loan.activity.map((item, index) => <li key={`${item.kind}-${item.at}-${index}`}>
          {item.kind === "reminder" ? "Overdue reminder recorded"
            : `${item.state === "pending" ? "Request created" : `Request ${item.state}`} · ${item.outcome === "sent" ? "notification recorded" : item.outcome === "pending" ? "notification queued" : "notification failed"}`}
          <time dateTime={new Date(item.at).toISOString()}>{activityTime.format(item.at)} UTC</time>
        </li>)}</ol>
      </details>}
    </div>
    <div className="actions">
      {view === "incoming" && loan.status === "pending" && <>
        <button onClick={() => change(loan._id, "approved")}>Approve</button>
        <button className="secondary" onClick={() => change(loan._id, "declined")}>Decline</button>
      </>}
      {view === "incoming" && loan.status === "approved" && <button onClick={() => change(loan._id, "returned")}>Mark returned</button>}
      {view === "outgoing" && loan.status === "pending" && <button className="secondary" onClick={() => change(loan._id, "cancelled")}>Cancel request</button>}
      {view === "all" && loan.retryableEvent && <button className="secondary" onClick={() => {
        if (loan.retryableEvent) retry(loan.retryableEvent);
      }}>Retry failed notification</button>}
    </div>
  </li>)}</ul>;
}

function Dashboard() {
  const data = useQuery(api.board.dashboard, {});
  const add = useMutation(api.board.addTool);
  const update = useMutation(api.board.updateTool);
  const remove = useMutation(api.board.removeTool);
  const trust = useMutation(api.board.trustLender);
  const borrow = useMutation(api.board.borrow);
  const changeLoan = useMutation(api.board.changeLoan);
  const retryNotification = useMutation(api.board.retryNotification);
  const [view, setView] = useState("Browse tools");
  const filterCategoryId = useId();
  const [category, setCategory] = useState("");
  const [editor, setEditor] = useState<Tool | "new" | null>(null);
  const [requestTool, setRequestTool] = useState<Id<"tools"> | null>(null);
  const [message, setMessage] = useState({ text: "", error: false });
  const [requestPending, setRequestPending] = useState(false);
  const today = new Date().toISOString().slice(0, 10);

  async function run(action: () => Promise<unknown>, success: string) {
    setMessage({ text: "", error: false });
    try {
      await action();
      setMessage({ text: success, error: false });
      return true;
    } catch (error) {
      const publicMessage = typeof error === "object" && error && "data" in error && typeof error.data === "string"
        ? error.data : "That action did not complete. Try again.";
      setMessage({ text: publicMessage, error: true });
      return false;
    }
  }

  if (!data) return <p role="status">Loading your neighborhood board…</p>;
  const tabs = ["Browse tools", "My listings", "My requests", "Incoming requests", ...(data.admin ? ["All loans"] : [])];
  const tools = data.tools.filter(tool => view === "My listings" ? tool.mine : !category || tool.category === category);
  return <section className="section">
    <nav className="tabs" aria-label="Board views">{tabs.map(tab => <button key={tab} aria-pressed={tab === view} onClick={() => { setView(tab); setEditor(null); setRequestTool(null); }}>{tab}</button>)}</nav>
    {message.text && <p className={message.error ? "notice error" : "notice"} role={message.error ? "alert" : "status"}>{message.text}</p>}
    {(view === "Browse tools" || view === "My listings") && <>
      <div className="section-head"><h2>{view}</h2>
        {view === "My listings" ? <button onClick={() => setEditor("new")}>List a tool</button>
          : <div className="form-field"><label htmlFor={filterCategoryId}>Category</label>
            <select id={filterCategoryId} value={category} onChange={event => setCategory(event.target.value)}><option value="">All categories</option>{categories.map(value => <option key={value}>{value}</option>)}</select>
          </div>}
      </div>
      {editor && <ToolForm key={editor === "new" ? "new" : editor._id} tool={editor === "new" ? undefined : editor} close={() => setEditor(null)}
        save={values => run(() => editor === "new" ? add(values) : update({ tool: editor._id, ...values }), "Listing saved.")}/>}
      {tools.length ? <ul className="cards">{tools.map(tool => <li className="card" key={tool._id}>
        <h3>{tool.name}</h3><p>{tool.category} · {tool.condition}</p><p>{tool.description}</p>
        <p className="metadata">{tool.available ? "Available today" : "On loan today"}{tool.trusted ? " · Trusted Lender" : ""}</p>
        <div className="actions">
          {!tool.mine && <button onClick={() => setRequestTool(requestTool === tool._id ? null : tool._id)}>Request dates</button>}
          {tool.mine && view === "My listings" && <button onClick={() => setEditor(tool)}>Edit</button>}
          {(data.admin || tool.mine && view === "My listings") && <button className="secondary" onClick={() => void run(() => remove({ tool: tool._id }), "Listing removed.")}>Remove</button>}
          {data.admin && !tool.trusted && <button className="secondary" onClick={() => void run(() => trust({ tool: tool._id }), "Lender marked trusted.")}>Trust lender</button>}
        </div>
        {requestTool === tool._id && <form className="date-form" onSubmit={async event => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          setRequestPending(true);
          try {
            if (await run(() => borrow({ tool: tool._id, start: String(form.get("start")), end: String(form.get("end")) }), "Request sent.")) setRequestTool(null);
          } finally { setRequestPending(false); }
        }}>
          <label>Start (UTC)<input type="date" name="start" min={today} required /></label>
          <label>End (UTC)<input type="date" name="end" min={today} required /></label>
          <button type="submit" disabled={requestPending}>Send request</button>
        </form>}
      </li>)}</ul> : <p className="empty">No tools in this view.</p>}
    </>}
    {[["My requests", "outgoing", data.outgoing], ["Incoming requests", "incoming", data.incoming], ["All loans", "all", data.allLoans]].map(([label, kind, loans]) =>
      view === label ? <div key={String(label)}><h2>{label as string}</h2><LoanList items={loans as Loan[]} view={kind as "outgoing" | "incoming" | "all"}
        change={(loan, to) => void run(() => changeLoan({ loan, to }), "Request updated.")}
        retry={event => void run(() => retryNotification({ event }), "Notification queued for retry.")} /></div> : null)}
  </section>;
}
