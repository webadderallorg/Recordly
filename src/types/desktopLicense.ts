export type LicenseAction = "read" | "sync" | "transfer";
export interface LicenseInput {
	action: LicenseAction;
	account: string;
	token?: string;
	transferId?: string;
}
export type LicenseStatus =
	| { state: "unconfigured" | "inactive" }
	| {
			state: "elsewhere";
			transfers: {
				id: string;
				device: string;
				platform?: string | null;
				updatesBefore: number;
			}[];
	  }
	| { state: "active" | "uncovered"; updatesBefore: number; installation: string };
export type LicenseResult = LicenseStatus & {
	transfers?: Extract<LicenseStatus, { state: "elsewhere" }>["transfers"];
	checkoutReady?: boolean;
	error?: "invalid" | "unavailable" | "storage" | "stale";
};
