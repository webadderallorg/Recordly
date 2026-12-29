import { describe, expect, it } from "vitest";
import { isKnownFreePlan } from "./upgradePrompts";

describe("isKnownFreePlan", () => {
	it("treats signed-out users as free once billing has settled", () => {
		expect(isKnownFreePlan({ loading: false, signedIn: false, plan: undefined })).toBe(true);
	});

	it("waits while billing is still loading", () => {
		expect(isKnownFreePlan({ loading: true, signedIn: false, plan: undefined })).toBe(false);
		expect(isKnownFreePlan({ loading: true, signedIn: true, plan: "free" })).toBe(false);
	});

	it("prompts signed-in users only when their plan is known and not Pro", () => {
		expect(isKnownFreePlan({ loading: false, signedIn: true, plan: "free" })).toBe(true);
		expect(isKnownFreePlan({ loading: false, signedIn: true, plan: "pro" })).toBe(false);
	});

	it("never prompts a signed-in user whose plan could not be loaded", () => {
		expect(isKnownFreePlan({ loading: false, signedIn: true, plan: undefined })).toBe(false);
		expect(isKnownFreePlan({ loading: false, signedIn: true, plan: null })).toBe(false);
	});
});
