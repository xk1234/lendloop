import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";
const crons = cronJobs();
crons.interval("deliver request notifications", { minutes: 1 }, internal.automation.dispatch);
export default crons;
