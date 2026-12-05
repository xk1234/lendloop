import { fetchQuery } from "convex/nextjs";
import { api } from "../convex/_generated/api";
import { Board } from "./board";

export const dynamic = "force-dynamic";
export default async function Home() {
  const initialTools = await fetchQuery(api.board.publicTools).catch(() => undefined);
  return <Board initialTools={initialTools} />;
}
