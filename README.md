# ParkPulse

ParkPulse is a mobile-first installable workplace parking PWA for **5 car spaces and 10 bike spaces**.

## Employee flow

- Create an account with name, mobile number and password.
- Sign in with mobile number and password.
- Tap an available car or bike space to park.
- Occupancy updates for other signed-in users through Supabase Realtime.
- Occupied car and bike tiles show only the current occupant's first name.
- Tap **Check out** when leaving.
- Active parking is automatically cleared at 7:00 PM IST.
- Completed parking history older than 30 days is cleaned up automatically.
- Password recovery uses a one-time recovery code shown when the account is created and rotated after a successful recovery.
- Users can opt in to **Parking alerts** from Profile. Car parking alerts are sent after each manual car-space claim and checkout, including a dedicated parking-full alert.

## Admin recovery-code reset

In **Profile → Admin account recovery**, the designated ParkPulse administrator can replace a verified employee’s lost recovery code. Verify the employee through your approved process, enter their registered number and a case reference, and hand off the replacement privately. Use a reference only, without private verification details. The replacement is shown once, and the old code is invalidated. This action preserves the existing account and parking records.

The server verifies the signed-in account and current ParkPulse admin role. The feature is disabled until `PARKPULSE_RECOVERY_ADMIN_ID` is set to the approved administrator’s existing Auth user ID in Supabase Edge Function secrets. It accepts one ID. Keep the ID out of frontend configuration and use `PARKPULSE_APP_ORIGIN` only if the app is served from a different trusted origin.

For a reviewed release, apply the recovery migration to a staging copy of the ParkPulse schema first. Deploy and test `phone-auth`, then allow ten minutes after the cutover before deploying `admin-recovery` with JWT verification enabled. This gives workers running the older `phone-auth` version time to stop before the admin action can run. Publish the client after checking access for the designated administrator and denial for a second admin and a regular employee. Repeat the approved release steps in production. Disable admin recovery before rolling back `phone-auth` to a version that predates the lock.

## Parking notifications

- Notifications are optional per device and can be enabled or disabled from **Profile → Parking alerts**.
- When a car space is occupied, subscribed users other than the person who parked receive the remaining car-space count.
- When the last car space is occupied, subscribed users receive a **Parking full** notification.
- When a user checks out of a car space, subscribed users other than that user receive a **Space available** notification with the new free count.
- The scheduled daily reset does not send a burst of parking notifications.
- Background notifications use standards-based Web Push. On supported iPhones, ParkPulse must be installed to the Home Screen and notification permission must be granted.
- Version 24 fixes notification tap navigation to open the ParkPulse dashboard instead of GitHub Pages 404, including previously delivered notifications after service-worker update.
- Version 23 restores the secure Web Push sender configuration and automatically renews earlier device subscriptions when users reopen ParkPulse. Existing Car/Bike choices are retained during renewal; no new notification permission prompt should be needed if permission is still granted.

## Architecture

- Static frontend / PWA hosted on GitHub Pages.
- Supabase Auth and Edge Function for phone-number-style password authentication without SMS.
- PostgreSQL + RLS for profiles and parking data.
- Atomic database RPCs prevent two people taking the same space and prevent one user holding two active spaces.
- `parking_presence` exposes occupancy and only the current occupant's first name; other employees' user/session IDs, full names and parking history are not exposed to the client.
- Push subscriptions are stored server-side and Web Push delivery is handled by a Supabase Edge Function. The private VAPID key is never exposed to the browser.

## Validation

Every push to `main` runs `.github/workflows/validate.yml`, which checks JavaScript syntax, service-worker syntax, required DOM elements, Home-page landing behavior, privacy-safe occupancy access, location controls, notification controls, release/cache versions, and removal of obsolete OTP/invite-code UI.

The GitHub Pages deployment workflow publishes the current `main` branch after changes are committed.

Run `deno test supabase/functions/admin-recovery/handler_test.ts` to check recovery authorization, verification input, and one-time response behavior with test data.
