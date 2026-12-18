import { describe, expect, it } from "vitest";
import { assertSendableBody, renderTemplateBody, sanitizeFirstName } from "@/lib/campaigns/render";
import { estimateSegments } from "@/lib/twilio/segmentation";

const vars = { businessName: "Demo Detailing", bookingUrl: "https://example.com/book" };

describe("campaign templates", () => {
  it("renders the recent-clients copy with business and booking variables", () => {
    const body = renderTemplateBody("recent_clients", "Sarah", vars);
    expect(body).toBe(
      [
        "Hey Sarah, it's Demo Detailing! Thanks for being a customer. We'd love to help you again soon.",
        "",
        "Book: https://example.com/book",
        "Reply STOP to unsubscribe.",
      ].join("\n"),
    );
    expect(body).not.toContain("{first_name}");
    expect(body).not.toContain("{business_name}");
    expect(body).not.toContain("{booking_url}");
  });

  it("renders the past-clients copy", () => {
    const body = renderTemplateBody("past_clients", "Mike", vars);
    expect(body.startsWith("Hey Mike, it's Demo Detailing! It's been a minute.")).toBe(true);
    expect(body).toContain("Book: https://example.com/book");
    expect(body).toContain("Reply STOP to unsubscribe.");
  });

  it("uses the non-personalized fallback when no usable name exists", () => {
    const recent = renderTemplateBody("recent_clients", null, vars);
    const winback = renderTemplateBody("past_clients", null, vars);
    expect(recent.startsWith("Hey, it's Demo Detailing! Thanks for being a customer.")).toBe(true);
    expect(winback.startsWith("Hey, it's Demo Detailing! It's been a minute.")).toBe(true);
    expect(recent).not.toContain("{first_name}");
    expect(winback).not.toContain("{first_name}");
  });

  it("omits the booking line when no booking URL is set", () => {
    const body = renderTemplateBody("recent_clients", "Sarah", { businessName: "Demo Detailing" });
    expect(body).not.toContain("Book:");
    expect(body).not.toContain("{booking_url}");
  });

  it("defaults the business name when unset", () => {
    const body = renderTemplateBody("recent_clients", "Sarah");
    expect(body.startsWith("Hey Sarah, it's our team!")).toBe(true);
  });

  it("sanitizes names without ever guessing", () => {
    expect(sanitizeFirstName("Sarah").firstName).toBe("Sarah");
    expect(sanitizeFirstName("  Mary-Jane ").firstName).toBe("Mary-Jane");
    expect(sanitizeFirstName("O'Brien").firstName).toBe("O'Brien");
    expect(sanitizeFirstName("McDonald").firstName).toBe("McDonald");
    for (const junk of ["NULL", "undefined", "N/A", "Customer", "", "   ", "a@b.com", "9025550101", "=1+1", "Bob <b>", "X".repeat(41)]) {
      expect(sanitizeFirstName(junk).firstName, junk).toBeNull();
    }
  });

  it("refuses to render unresolved template variables", () => {
    expect(() => renderTemplateBody("nope", "Sarah")).toThrow();
    expect(() => assertSendableBody("Hey {first_name}, hi")).toThrow();
    expect(() => assertSendableBody("Brace {oops}")).toThrow();
    expect(() => assertSendableBody("   ")).toThrow();
  });

  it("stays within the SMS segment budget on GSM-7", () => {
    for (const key of ["recent_clients", "past_clients"] as const) {
      for (const name of ["Sarah", "Alexandrina", null]) {
        const estimate = estimateSegments(renderTemplateBody(key, name, vars), { smartEncode: true });
        expect(estimate.encoding).toBe("GSM-7");
        expect(estimate.segments).toBeLessThanOrEqual(4);
      }
    }
  });
});
