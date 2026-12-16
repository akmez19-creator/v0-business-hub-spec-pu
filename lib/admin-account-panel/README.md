# Admin account panel — work in progress

This branch is a foundation, not full account impersonation. Do not release it as a completed mobile workspace.

Implemented:
- Admin-only searchable directory and a phone-shaped right panel.
- Server-signed capability bound to the admin and selected account, expiring after ten minutes.
- Opening any account starts read-only. Confirmed mode changes rotate the view identifier.
- The contact update endpoint rejects read-only, expired, forged, stale, non-admin and wrong-target requests.
- Allowed edits: profile name and phone only. No login/session replacement, role/approval/email/password changes, payment actions or delivery updates.
- Rider and contractor home summaries now reuse the real dashboard components and shared calculation loaders. Embedded mode removes links that would escape into the admin account.
- Other roles currently expose account details only; remaining operational pages and mutations are not connected.
- Local HTML preview uses clearly labeled sample accounts and never calls production services.

Validation:
`npx vitest run --config vitest.account-panel.config.ts`
21 tests pass, covering capability enforcement, selected-rider scoping, per-delivery/daily pay, contractor team scoping, client-stop deduplication and private identity-field redaction. Targeted TypeScript check for the endpoint, panel and refactored rider/contractor pages passes. The wider navigation type check still reports the existing incomplete role configuration in role-switcher.tsx.
Browser preview verified: opening read-only, confirmation, enabling actions, switching from rider to contractor resets to read-only.

Still required to fulfill the request:
- Connect the remaining role homes and operational subpages to an explicit selected-account context without replacing the admin session. Rider and contractor home reads are implemented, not their complete apps.
- Audit every mutation entry point used by those pages (server actions, HTTP routes and browser Supabase calls), with read-only checks at the server/database boundary and explicit admin actor attribution.
- Validate non-admin mobile-only layouts independently from the admin's desktop/tablet/mobile layout.
- Integration tests against a non-production service boundary; production is shared by current previews.
- Responsive browser verification of the complete workspace and a reviewed release.

The existing role switcher only changes navigation. Existing rider/contractor pages select their data from the authenticated user, so embedding those pages in an iframe would not accomplish this request. Do not remove authorization checks or mint a writable user session to simulate read-only access.
