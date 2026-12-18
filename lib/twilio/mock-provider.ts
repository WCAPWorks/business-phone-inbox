import type { ProviderListedMessage, ProviderSendInput, ProviderSendResult, SmsProvider } from "@/lib/twilio/provider";

export class MockSmsProvider implements SmsProvider {
  readonly id = "mock" as const;
  sends: Array<ProviderSendInput & { sid: string }> = [];
  listed: ProviderListedMessage[] = [];
  nextResult: ProviderSendResult | null = null;
  sendImpl: ((input: ProviderSendInput) => Promise<ProviderSendResult>) | null = null;

  reset() {
    this.sends = [];
    this.listed = [];
    this.nextResult = null;
    this.sendImpl = null;
  }

  async send(input: ProviderSendInput): Promise<ProviderSendResult> {
    if (this.sendImpl) return this.sendImpl(input);
    if (this.nextResult) {
      const result = this.nextResult;
      this.nextResult = null;
      if (result.kind === "accepted") {
        this.sends.push({ ...input, sid: result.sid });
      }
      return result;
    }
    const sid = `SM_mock_${this.sends.length + 1}_${crypto.randomUUID().slice(0, 8)}`;
    this.sends.push({ ...input, sid });
    return { kind: "accepted", sid, status: "queued", numSegments: 1, dateCreated: new Date() };
  }

  async findRecentMessages(input: { to: string; from: string; since: Date; until: Date }) {
    return this.listed.filter(
      (item) =>
        item.to === input.to &&
        item.from === input.from &&
        (!item.dateCreated || (item.dateCreated >= input.since && item.dateCreated <= input.until)),
    );
  }

  async fetchMessage(sid: string) {
    return this.listed.find((item) => item.sid === sid) ?? null;
  }
}

export const mockSmsProvider = new MockSmsProvider();
