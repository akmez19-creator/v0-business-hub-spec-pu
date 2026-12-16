# Admin account view

The account picker opens the existing dashboard or supplier portal in an independent phone viewport. It uses real pages, permissions and mobile navigation. There is no separate copy of the delivery or payment logic.

## Access boundary

- A verified administrator can select an approved account. Selection starts in read-only mode. Changes require confirmation, a matching target and the current signed view. Changing mode rotates the identifier. Only one view is current per browser. It expires after ten minutes.
- A view identifier alone grants no access. Middleware verifies the admin login, the HTTP-only capability, the actor's current role and the target's approval. It strips parent credentials and sends a signed request context downstream. Unmarked parent requests keep their own identity.
- Browse requests cannot write, even after enabling actions. Read-only requests reject mutation verbs before Next handlers run. The server also guards service-client traffic and suppresses automatic stock rescheduling, supplier creation and ad cache updates. A read that relies on a POST may require actions mode.
- Ordinary data requests use the target's authenticated PostgREST role with a short lifetime and admin attribution. The database credential stays server-side. Browser queries use a same-origin endpoint limited to the native app's data resources. Server handlers retain their usual business checks. Login, password changes, linked-account switching and nested account views are outside this interface.
- The operational path requires the project's existing compatible Supabase JWT signing secret. If support authorization or role checks fail, never fall back to a service identity for ordinary queries.

## Checks

Run the account panel Vitest configuration. Test mutation paths with isolated data only. Production and Vercel previews can share real business records. Verify native home, menu, orders, payments and return-to-admin navigation without submitting changes.
