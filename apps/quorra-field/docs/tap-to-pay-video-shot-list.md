# Tap to Pay on iPhone video shot lists

Record on a development-signed iPhone build from Codemagic workflow `ios-dev-tap-to-pay` (`VITE_IOS_TAP_TO_PAY=1`, Debug entitlements). Do not use an App Store / TestFlight build.

Apple says the Checkout video must be filmed with another device, because the Tap to Pay screens do not appear in screen recordings. Film all three videos with a second device if you can.

## Accounts

Do **not** use or modify:

- Demo HVAC Co / `appreview@` (App Review account)
- C&C Plumbing Pros (real customer account)

Use throwaway merchant accounts that Brayden creates for this review.

| Video | Account |
| --- | --- |
| New User | A brand-new business that has never signed up. Website signup, then Stripe KYC, then first iPhone login. |
| Existing User | An already onboarded owner whose Stripe account is connected, whose business address is street, city, state, ZIP, and whose Apple ID has **not** accepted Tap to Pay on iPhone terms. If that Apple ID already accepted, unlink it first (Apple says this can take up to 15 minutes). |
| Checkout | The same existing merchant **after** terms, education, and configuration are complete. Need a contactless test card or a wallet, and a second phone to film. |

The iPhone needs iOS 18 or later, a passcode, Location on, and an Apple ID signed in.

## Video 1 — New User / onboarding

Apple wants: account creation and KYC, then how Tap to Pay is introduced after the merchant is approved. Native iOS currently blocks in-app business signup, so film the website path, then the iPhone app.

1. On the iPhone, open Safari to the Quorra Dispatch signup page (`/start`). Show the empty form.
2. Create the throwaway business: name, email, password, agree to terms, pay or start the trial.
3. Confirm the email if asked, then sign in on the **iPhone app**.
4. Open More → Integrations → Stripe → Connect Stripe.
5. Complete Stripe KYC in the Stripe-hosted flow (identity, business, bank). Stay on the iPhone.
6. Return to the app. Wait until Stripe shows Connected.
7. Show the full-screen **Tap to Pay on iPhone** splash that appears after approval.
8. Tap **Enable Tap to Pay on iPhone**.
9. Show the location pre-alert, then Allow location.
10. Tap **Accept Apple's Tap to Pay on iPhone terms**. Film Apple's native terms screen and accept with the merchant Apple ID.
11. If configuration is still running, show the progress bar and the “not ready” copy.
12. After terms, show merchant education: Apple's How to Tap guide (ProximityReaderDiscovery).
13. Continue to **Try Tap to Pay on iPhone**.
14. Open More → Tap to Pay on iPhone and show that education can be opened later.

If Apple asks for a recording of external onboarding, this video is that recording.

## Video 2 — Existing User enablement and education

Apple wants: awareness, terms, every acceptance path, education after terms, later education, and a progress indicator if education finishes before configuration.

Start signed out. Use the existing-user throwaway owner. Terms must not already be accepted.

1. Sign in as the owner.
2. Show the full-screen splash: Tap to Pay on iPhone is available. This is the awareness moment.
3. Tap **Not now**.
4. Open an unpaid invoice → Take payment. Show **Tap to Pay on iPhone** at the top, before terms are accepted.
5. Tap that button. Show that it opens enablement / Apple terms rather than hiding the button.
6. Cancel back out.
7. Open More → Settings → Tap to Pay on iPhone. This is enablement outside checkout.
8. Tap Enable, allow location, accept Apple's terms.
9. If the reader is still configuring, skip or finish education and show the progress indicator.
10. Show merchant education after terms (Apple How to Tap).
11. Finish the Try screen.
12. Leave and reopen More → Tap to Pay on iPhone → How to use Tap to Pay on iPhone. This is later education.
13. Optional second path: More → Integrations → Stripe → Set up Tap to Pay on iPhone.

If recording a staff login, show the “Ask an owner or manager…” message. Do not accept terms as a technician.

## Video 3 — Checkout

Configuration must already be complete. **Film with another device.** Apple's Tap to Pay sheet does not show up in an in-app screen recording.

1. Open a sent invoice with a balance. Show the line items and amount due.
2. Tap **Take payment**. Show the amount in the sheet title.
3. Show payment options with **Tap to Pay on iPhone** at the top, then Card / QR, then Cash.
4. Tap **Tap to Pay on iPhone**.
5. If the reader takes more than a moment, show the initializing screen and progress.
6. When Apple's tap screen appears, have the customer tap a contactless card.
7. If a PIN is requested, film PIN entry (US).
8. Show processing, then **Payment approved**.
9. Tap **Send receipt** and show text, email, or the share sheet.
10. Fallback: start another small invoice, tap Tap to Pay, cancel or use a card that cannot be read, then **Use the QR code**.

US does not require a fallback-region PIN-fail demo, but the QR fallback is in the app and is worth showing.

## Blockers before recording

- The development iPhone build has to be produced and installed. This task did not run Codemagic.
- Throwaway accounts have to be created. The two named accounts above stay unused.
- Apple terms need an Apple ID that has not already accepted for this Stripe merchant.
- Checkout cannot be proven with a same-device screen recording.
- The Marketing Toolkit Hero banner is not in the repo, so the splash is text-only.
- Native iOS still cannot create a business account inside the app.
