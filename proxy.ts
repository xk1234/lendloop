import { clerkMiddleware } from "@clerk/nextjs/server";
export default clerkMiddleware();
export const config = { matcher: ["/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|png|jpe?g|svg|ico|woff2?)).*)", "/(api|trpc)(.*)", "/__clerk/(.*)"] };
