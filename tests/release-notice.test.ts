import { expect, it } from "vitest";
import { TwilioSmsProvider } from "@/lib/twilio/production-provider";
import { destinationRejection } from "@/lib/phone";

it("refuses disallowed existing recipients before any provider access", async () => {
  const result = await new TwilioSmsProvider().send({ to: "+442079460018", from: "+19025550177", body: "test", statusCallback: "", validityPeriod: 30, smartEncoded: false });
  expect(result).toMatchObject({kind: "rejected", errorCode: "DESTINATION_NOT_ALLOWED"});
  expect(destinationRejection("+19005550123")).toBeTruthy();
});
