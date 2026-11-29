import { describe, expect, it } from "vitest";

import { companyStatement, consentVerification, verificationChange, verificationSuffix } from "./company.ts";

const AT = "2026-10-15T12:00:00.000Z";
const DNS = { name: "Acme Robotics Ltd", verification: { status: "verified", method: "dns", domain: "acme-robotics.com", verifiedAt: AT } };
const MANUAL = { name: "Acme Robotics Ltd", verification: { status: "verified", method: "manual", domain: null, verifiedAt: AT } };
const MANUAL_DOMAIN = { name: "Acme Robotics Ltd", verification: { status: "verified", method: "manual", domain: "acme-robotics.com", verifiedAt: AT } };
const UNVERIFIED = { name: "Acme Robotics Ltd", verification: { status: "unverified" } };
const OLD = { name: "Acme Robotics Ltd" };

describe("what the rooms service says about the company", () => {
  it("reads every statement, and a recorded descriptor without one as not stated", () => {
    expect(companyStatement(DNS)).toEqual({ kind: "dns", domain: "acme-robotics.com", verifiedAt: AT });
    expect(companyStatement(MANUAL)).toEqual({ kind: "manual", domain: null, verifiedAt: AT });
    expect(companyStatement(UNVERIFIED)).toEqual({ kind: "unverified" });
    expect(companyStatement(OLD)).toEqual({ kind: "not-stated" });
    expect(companyStatement(null)).toEqual({ kind: "not-stated" });
    // Something a log could hold but no service may send is not dressed up as a verification.
    expect(companyStatement({ name: "x", verification: { status: "verified", method: "dns", domain: null, verifiedAt: AT } })).toEqual({ kind: "not-stated" });
  });

  it("names the service in the log's words, and keeps not stated apart from not verified", () => {
    expect(verificationSuffix(companyStatement(DNS), "Fledge Rooms")).toBe("(domain acme-robotics.com verified by Fledge Rooms)");
    expect(verificationSuffix(companyStatement(MANUAL), "Fledge Rooms")).toBe("(verified by hand by Fledge Rooms)");
    expect(verificationSuffix(companyStatement(MANUAL_DOMAIN), "Fledge Rooms")).toBe("(verified by hand by Fledge Rooms, domain acme-robotics.com)");
    expect(verificationSuffix(companyStatement(UNVERIFIED), "Fledge Rooms")).toBe("(not verified)");
    expect(verificationSuffix(companyStatement(OLD), "Fledge Rooms")).toBe("(no verification recorded)");
  });

  it("puts the domain first for DNS, says the name is the company's own wording, and ties it to a known service", () => {
    const shown = consentVerification(companyStatement(DNS), { company: "Acme Robotics Ltd", service: "Fledge Rooms", known: true });
    expect(shown).toMatchObject({ label: "Domain checked", highlight: "acme-robotics.com" });
    const words = shown.lines.join(" ");
    expect(words).toContain("Fledge Rooms checked that this company controls acme-robotics.com, on 15 Oct 2026.");
    expect(words).toContain('"Acme Robotics Ltd" is the company\'s own wording');
    expect(words).not.toMatch(/Fledge (checked|vouches|verified)/);
  });

  it("makes a service this copy of Fledge does not know the one making the claim, never Fledge", () => {
    for (const company of [DNS, MANUAL, UNVERIFIED]) {
      const words = consentVerification(companyStatement(company), { company: "Acme Robotics Ltd", service: "Acme Rooms (local)", known: false }).lines.join(" ");
      expect(words).toContain("Acme Rooms (local), a rooms service this copy of Fledge does not know");
      expect(words).not.toMatch(/^Fledge |Fledge checked|Fledge has checked/);
    }
    const dns = consentVerification(companyStatement(DNS), { company: "Acme Robotics Ltd", service: "Acme Rooms (local)", known: false }).lines.join(" ");
    expect(dns).toContain("says it checked that this company controls acme-robotics.com");
    expect(dns).toContain("This is that service's claim; Fledge has not checked it.");
  });

  it("says who says so when checked by hand", () => {
    const shown = consentVerification(companyStatement(MANUAL_DOMAIN), { company: "Acme Robotics Ltd", service: "Fledge Rooms", known: true });
    expect(shown).toMatchObject({ label: "Checked by hand", highlight: "Fledge Rooms" });
    expect(shown.lines.join(" ")).toContain("Fledge Rooms says its staff checked this company by hand on 15 Oct 2026, including the domain acme-robotics.com. Fledge cannot see how they checked.");
  });

  it("says plainly that nobody checked an unverified company, without alarm", () => {
    const shown = consentVerification(companyStatement(UNVERIFIED), { company: "Acme Robotics Ltd", service: "Fledge Rooms", known: true });
    expect(shown).toMatchObject({ label: "Not verified", highlight: null });
    const words = shown.lines.join(" ");
    expect(words).toContain("Nobody has checked who this company is. The name is what they typed when they signed up with Fledge Rooms.");
    expect(words).toContain("common for a small company");
    expect(words).not.toMatch(/danger|scam|warning|fraud/i);
  });

  it("describes a change of verification between two requests", () => {
    expect(verificationChange(DNS as never, UNVERIFIED as never)).toBe("The company's verification changed: it was domain acme-robotics.com checked; now it is not verified.");
    expect(verificationChange(DNS as never, DNS as never)).toBeNull();
  });
});
