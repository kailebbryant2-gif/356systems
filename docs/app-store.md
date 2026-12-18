# Dealwise on the App Store

The iOS app is the same Dealwise (the `web/` React app) wrapped with Capacitor (`ios/`). It calls the
Dealwise server on Render for searches and analysis; the RentCast key stays on the server.

## What the app adds over the website

- Installs from the App Store, opens full screen with the Dealwise icon and launch screen.
- Follow-up reminders: a phone notification at 9:00 AM on each saved deal’s follow-up date
  (skipped for deals marked Passed or Acquired). Tapping it opens the pipeline.
- Native share sheet for a deal (address, type, max offer, proposed offer, Street View link).
- Pipeline saved in native storage, so iOS won’t clear it like browser data.
- Zillow and Street View open in an in-app browser.

## Before you submit

1. **Server URL.** Put the Render service URL in `web/.env.app` (`VITE_API_BASE=https://…`, no
   trailing slash) and in `codemagic.yaml` if you build there. The app build stops if it’s missing.
2. **Render plan.** Move the service off the free plan. Free services sleep and take up to a
   minute to wake; App Review will reject an app that hangs on first load.
3. **Request limits for review.** The reviewer will run searches. Make sure the RentCast plan and
   `RENTCAST_MONTHLY_LIMIT` / `RENTCAST_USER_DAILY_LIMIT` leave room (e.g. a daily limit of 30+),
   or the reviewer may hit “limit reached”.
4. **RentCast terms.** Confirm your RentCast plan allows showing its data in a distributed app.

## Accounts

- **Apple Developer Program** ($99/year), enrolled as the organization (Multifamily Methods). Needs
  a D-U-N-S number for the business (free; can take 1–2 weeks).
- **App Store Connect → Apps → New App**: platform iOS, name “Dealwise”, bundle ID
  `com.multifamilymethods.dealwise`, SKU e.g. `dealwise-ios`.

## Building

Capacitor 9’s command-line tool needs **Node 24**.

### Option A: Codemagic (no Mac needed)

1. Sign up at codemagic.io with GitHub and add this repository.
2. App Store Connect → Users and Access → Integrations → App Store Connect API: create a key
   with the App Manager role. In Codemagic: Team settings → Integrations → Developer Portal,
   add the key and name it `Dealwise ASC`.
3. `VITE_API_BASE` in `codemagic.yaml` is already set to the Render URL.
4. Push a tag such as `ios-1.0.0` (or start the build from Codemagic). The build is uploaded to
   TestFlight automatically.

### Option B: a Mac with Xcode

```bash
npm ci
npm run app:build      # builds the pages with the server URL and copies them into ios/
npm run app:open       # opens Xcode
```

In Xcode: select the App target → Signing & Capabilities → choose your team. Then
Product → Archive → Distribute App → App Store Connect.

Every change to the app’s pages needs `npm run app:build` and a new build number before uploading.

## Testing

Install **TestFlight** on an iPhone and add testers in App Store Connect → TestFlight (internal
testers need no review; external testers get a short review). TestFlight builds expire after 90 days.

## Distribution: unlisted (recommended for students)

Dealwise will be **unlisted**: reviewed like any other app, but it doesn’t appear in App Store search,
charts or categories. Only people with the direct link can install it.

1. In App Store Connect, on the version’s page under **App Store Version Release**, choose
   **Manually release this version**, so an approved build never goes public by itself.
2. Submit the build for App Review.
3. Request unlisted distribution: https://developer.apple.com/support/unlisted-app-distribution/
   (needs the app’s Apple ID, the number shown under App Information in App Store Connect).
4. When Apple confirms the app is unlisted, release the version and share the App Store link with students.

## Store listing

- **Name:** Dealwise
- **Subtitle:** Find and analyze rental deals
- **Category:** Business (secondary: Finance)
- **Privacy Policy URL:** `https://<your server>/privacy.html`
- **Support URL:** `https://<your server>/support.html`
- **Age rating:** answer “None” to all content questions (4+).
- **Screenshots:** 6.9-inch iPhone (1320 × 2868), 3–10 images. Ask Claude to generate them from
  the live app once the server URL is set.

**Description (draft):**

> Dealwise is the acquisition toolkit for Multifamily Methods students.
>
> FIND: Search single-family homes, small multifamily (2–4 units) and multifamily (5–50 units) by
> ZIP code, city or radius. Properties are ranked by prospecting indicators such as long ownership,
> absentee and out-of-state owners and past listings, with the reasons shown for each.
>
> ANALYZE: Get a maximum allowable offer, rent, expenses, NOI, cash flow, cash-on-cash return and
> DSCR, or run any address through the full deal analyzer with ARV and the 75% check. Every number
> shows where it came from.
>
> TRACK: Save deals to your pipeline, move them through stages from Identified to Acquired, keep
> notes, contacts and offers, and get a reminder on each follow-up date.
>
> Results are educational screening estimates, not appraisals or loan approvals.

**App Privacy (“nutrition label”):** our reading of Apple’s definitions:
- Data collected: **Identifiers → Device ID** (the app’s random install ID, used for usage limits).
  Purpose: App Functionality. Not linked to the user’s identity. Not used for tracking.
- Everything else: not collected (saved deals, notes and contacts stay on the device; searches are
  processed to return results and aren’t stored with the ID).

**Notes for the reviewer (draft):**

> No account is needed. To try the app: tap Find, enter ZIP code 63118, keep all property types
> checked and tap Find properties. Tap Analyze deal on a result, then Calculate max offer. Save a
> deal and open the Pipeline tab to set a stage and a follow-up date (this schedules a local
> reminder). The Analyze tab takes any U.S. address and an all-in cost.
