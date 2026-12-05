import { ClerkFailed, ClerkLoading, SignUp } from "@clerk/nextjs";

export default function AccountPage() {
  return <main className="shell account">
    <a href="/">← Back to LendLoop</a>
    <h1>Welcome to LendLoop</h1>
    <ClerkLoading><p role="status">Loading the secure account form…</p></ClerkLoading>
    <ClerkFailed><p role="alert">The account form could not load. Reload to create an account.</p></ClerkFailed>
    <SignUp />
  </main>;
}
