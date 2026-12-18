# Test calls and messages safely

Use a separate Twilio account or test subaccount and a dedicated number you control. Keep production numbers and credentials separate. Test only with your own phones or volunteers who have agreed to participate. Never use customer lists.

Calls, messages and numbers can cost money even during tests. Check fees, set alerts and limit destinations. Do not assume a balance or alert will stop charges. Meet carrier registration requirements before sending.

Follow the [Twilio guide](TWILIO.md) to set keys on the test server and connect the test number. Configure Twilio to send incoming messages and calls only to that server. Do not replace existing routes. Enable live texting only when you are ready for a billable test. Leave campaigns disabled.

## Controlled test sequence

1. Send a text from the app to your own phone. Confirm exactly one
   copy arrives and the conversation shows sent, then delivered.
2. Reply from your phone. Confirm exactly one inbound message appears.
3. Send an MMS photo from the app. Confirm it arrives and opens.
4. Make an outbound browser call to your phone. Confirm the test
   number shows as caller ID, then hang up and check the call log.
5. Call the test number from your phone with the app open. Confirm
   the incoming call alert appears and can be answered or declined.
6. Call the test number with the app closed. Confirm it follows the
   configured fallback (forwarding or voicemail), per the routing
   selected during setup.
7. Send the same inbound text twice from your phone within seconds
   using two different messages. Confirm each is recorded once.
   (Duplicate webhook replay is covered by automated tests; do not
   re-send real texts to simulate it.)

## After testing

Disable live sending. Remove test routes, release unused numbers and review charges. Keep test records free of customer information and secrets.
