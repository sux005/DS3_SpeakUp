import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import PrivacyPage from "@/app/privacy/page";
import TermsPage from "@/app/terms/page";
import { SiteFooter } from "@/components/Scenery";
import { policyIsDraft } from "@/lib/site-policy";

afterEach(cleanup);

it("marks the policies as drafts until the owner details are decided", () => {
  expect(policyIsDraft()).toBe(true);
  expect(policyIsDraft({ operatorName: "Team", contactEmail: "a@b.example", minimumAge: 13, effectiveDate: "2027-01-01" })).toBe(false);
  render(<PrivacyPage />);
  expect(screen.getByRole("note").textContent).toContain("Draft");
  // No invented contact address.
  expect(document.querySelector('a[href^="mailto:"]')).toBeNull();
});

it("describes the processors, browser speech recognition, retention and deletion that the app uses", () => {
  render(<PrivacyPage />);
  const text = document.body.textContent ?? "";
  for (const fact of ["Amazon Transcribe", "Amazon Bedrock", "Amazon Cognito", "Vercel", "Google", "30 days", "7 days", "14 days", "Trash"]) {
    expect(text).toContain(fact);
  }
  // Claims the app cannot make are absent.
  expect(text).not.toMatch(/stays? on (your )?device|never leaves your device|deleted immediately|GDPR compliant|COPPA compliant/i);
});

it("explains the limits of scores and AI coaching and asks for permission to use recordings", () => {
  render(<TermsPage />);
  const text = document.body.textContent ?? "";
  expect(text).toContain("AI language model");
  expect(text).toContain("not a grade");
  expect(text).toContain("right to use");
});

it("links both policies from the footer on every page", () => {
  render(<SiteFooter />);
  expect(screen.getByRole("link", { name: "Privacy" }).getAttribute("href")).toBe("/privacy");
  expect(screen.getByRole("link", { name: "Terms" }).getAttribute("href")).toBe("/terms");
});
