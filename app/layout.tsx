import type { Metadata } from "next";
import { Providers } from "./providers";
import "./style.css";

export const metadata: Metadata = { title: "LendLoop | Neighborhood tool share", description: "Find an available tool or lend one to a neighbor." };
export default function RootLayout({ children }: Readonly<{children: React.ReactNode}>) {
  return <html lang="en"><body><Providers>{children}</Providers></body></html>;
}
