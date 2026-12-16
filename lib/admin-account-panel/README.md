# Admin account panel — work in progress

This branch is a foundation, not full account impersonation. Do not release it as a completed mobile workspace.

Implemented:
- Admin-only searchable directory and a phone-shaped right panel.
- Server-signed capability bound to the admin and selected account, expiring after ten minutes.
- Opening any account starts read-only. Confirmed mode changes rotate the view identifier.
- The contact update endpoint rejects read-only, expired, forged, stale, non-admin and wrong-target requests.
- Allowed edits: profile name and phone only. No login/session replacement, role/approval/email/password changes, payment actions or delivery updates.
- The UI is explicit that this is account details, not the full user workspace.
- Local HTML preview uses clearly labeled sample accounts and never calls production services.

Validation:
`npx vitest run --config vitest.account-panel.config.ts`
13 tests pass. Targeted TypeScript check for the endpoint and panel passes. The wider navigation type check still reports the existing incomplete role configuration in role-switcher.tsx.
Browser preview verified: opening read-only, confirmation, enabling actions, switching from rider to contractor resets to read-only.

Still required to fulfill the request:
- Connect each role's actual mobile pages and data to an explicit selected-account context without replacing the admin's authenticated session.
- Audit every mutation entry point used by those pages (server actions, HTTP routes and browser Supabase calls), with read-only checks at the server/database boundary and explicit admin actor attribution.
- Validate non-admin mobile-only layouts independently from the admin's desktop/tablet/mobile layout.
- Integration tests against a non-production service boundary; production is shared by current previews.
- Responsive browser verification of the complete workspace and a reviewed release.

The existing role switcher only changes navigation. Existing rider/contractor pages select their data from the authenticated user, so embedding those pages in an iframe would not accomplish this request. Do not remove authorization checks or mint a writable user session to simulate read-only access.
