# Messaging controlled live test (procedure only; not run)

Design: `docs/plans/2026-12-17-phase-4b-design.md` section 12.8 (level 3) and 12.12. Nothing in Phase 4b runs this. It is the last gate before any production messaging activation, and needs the user's explicit go-ahead for the date, environment and recipients.

## Preconditions

- Environment: **staging first**. Production only after a clean staging run and written approval.
- Real Twilio credentials entered through the settings screen (write-only, stored in SSM under `/bms/twilio/*`) and validated by the authenticated account fetch and the webhook-signature self-test, with no message sent.
- Messaging is **paused**: the global kill switch is on (the shipped default) and every country is off. Nothing sends until step 4 below.
- Tester list: **authorized test numbers only**. Each recipient is a named person who agreed in writing to receive test messages, using a number they own, recorded with date and consent in the test log. No beneficiary, no family number, no imported number. Maximum 5 recipients.
- A country budget and hourly cap set very low for the test (for example 10 messages and 5 per hour), and the daily spend alarm confirmed to notify the tester running this.
- Someone other than the tester is on call to flip the kill switch.

## Run

1. Record start time, environment, Twilio sender and Content SID, recipient list and who is on call.
2. Create the test persons/households with the authorized numbers only, with consent recorded through the normal flow.
3. Lift the global kill switch and enable messaging for the test country only.
4. Send one message to one recipient. Wait for the status callbacks. Then the rest, one at a time, never a batch.
5. Cover: a message delivered; a reply `STOP` then `START` (consent restored only for what that STOP withdrew); an outside-quiet-hours check; a message to an invalid number (expected failure and correct state, no automatic resend); a manual resend (distinct idempotency key).

## What to check after each send

- The outbox row: one Twilio SID, status moves queued, sent, delivered; the SID came from the create response or the `?o=<outbox id>` status callback.
- No row is `awaiting_investigation` unless a failure was deliberately induced.
- Logs and error output contain **no** phone number, message body variables, auth token or webhook payload (search them for the test numbers).
- Webhook calls verified (a forged signature gets 403 and an alert line, not a state change).
- Spend and counters match what Twilio's console shows; the `MessagingSpendDaily` and `MessagingFailureRate` metrics moved as expected.
- STOP/START changed consent exactly as designed and a suppressed message was not sent.

## Stop conditions (stop sending and go to Kill switch)

- any message to a number not on the authorized list, or any beneficiary data in a message;
- a secret, phone number or payload visible in logs, errors or screens;
- an outbox row stuck without an explainable outcome, a duplicate send, or an automatic resend/fallback while the first outcome was unknown;
- spend above the test budget, or the hourly cap behaving differently than set;
- webhook signature failures from genuine Twilio calls;
- any recipient says to stop, or a Twilio account warning.

## Kill switch order

1. Set the global messaging kill switch (`messaging_config`): the worker stops claiming outbox rows.
2. Disable messaging for the country, and set its budget/hourly cap to 0.
3. Rotate or delete the Twilio Auth Token in the Twilio console (the API then rejects both webhooks and sends); remove the SSM parameters under `/bms/twilio/*` if the credentials may be exposed.
4. Pause or remove the Twilio sender/messaging service in the Twilio console if messages are still leaving.

After any stop: record what happened, review `awaiting_investigation` rows by hand, and do not resume without the user's decision.

## Finish

Remove the test persons and their consent data per the retention process, set the kill switch back on, record the result (date, recipients, outcome, any finding) and give it to the user. Production activation is a separate, explicit decision.

## Opening production to every family (a separate decision, after a clean test)

Besides the settings above, the worker sends live messages only to allowed test numbers, or to everyone when the parameter
`/bms/messaging-all-recipients` is exactly `yes`. `render-env.sh` accepts it in production only. Without either, live mode does not start.
To open: owner's written decision, create the parameter, release.
**To close: press the global pause in the app first; it works at once.** Then delete the parameter and release: the same commit is enough, `deploy.sh`
applies the changed settings to the running containers. Until that release has ended green, only the pause holds messages back.

## Turnstile keys (the public application form)

The public form checks every submit with Cloudflare Turnstile and **fails closed**: outside `NODE_ENV=test|development` the live check always runs (`TURNSTILE_MODE` is ignored), and if no secret is active the form answers "Applications cannot be sent right now" and accepts nothing. The site key goes in Admin settings, Messaging (`messaging_config.turnstile_site_key`); the secret is saved there too (SSM `/bms/turnstile/secret`, by version).

- **Staging:** use Cloudflare's published test pair, through the same live path. Site key `1x00000000000000000000AA` (always passes; the widget returns the dummy token `XXXX.DUMMY.TOKEN.XXXX`) with secret `1x0000000000000000000000000000000AA`. For a failure drill use site key `2x00000000000000000000AB` with secret `2x0000000000000000000000000000000AA` (always fails).
- **Production:** create a real Turnstile widget for the app domain in the Cloudflare dashboard (managed mode) and save its real site key and secret. Never leave the test pair in production: it lets any bot pass.
- Alarm: `PublicRefusals` with reason `human_check_unavailable` means no secret or Cloudflare unreachable; `human_check_failed` bursts mean bots.
