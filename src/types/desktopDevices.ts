export interface DesktopPurchase {
	id: string;
	devices: number;
	remaining: number;
	created: number;
}
export interface DesktopDevices {
	total: number;
	installations: { device: string; platform: string | null }[];
	orders: (Omit<DesktopPurchase, "remaining"> & { links: string[] })[];
}
export type DeviceRequest =
	| { action: "devices" }
	| { action: "purchase"; order: string }
	| { action: "allocate"; order: string; remaining: number; keep: number };

export function isOrder(value: unknown): value is string {
	return typeof value === "string" && /^[a-f0-9]{32}$/.test(value);
}
export function validDeviceRequest(input: Record<string, unknown>) {
	if (input.action === "devices") return true;
	if (!isOrder(input.order)) return false;
	if (input.action === "purchase") return true;
	const { keep, remaining } = input;
	return (
		input.action === "allocate" &&
		typeof keep === "number" &&
		typeof remaining === "number" &&
		Number.isInteger(keep) &&
		Number.isInteger(remaining) &&
		remaining > 0 &&
		remaining <= 9 &&
		keep >= 0 &&
		keep <= remaining
	);
}

function orderInfo(value: unknown) {
	const { id, created, devices } = value as DesktopPurchase;
	if (
		!isOrder(id) ||
		!Number.isSafeInteger(created) ||
		created <= 0 ||
		!Number.isInteger(devices) ||
		devices < 1 ||
		devices > 10
	)
		throw Error();
	return { id, created, devices };
}
export function parsePurchase(value: unknown, order: unknown): DesktopPurchase | null {
	if (value === null) return null;
	const info = orderInfo(value);
	const { remaining } = value as DesktopPurchase;
	if (
		info.id !== order ||
		!Number.isInteger(remaining) ||
		remaining < 0 ||
		remaining >= info.devices
	)
		throw Error();
	return { ...info, remaining };
}
export function parseDevices(value: unknown): DesktopDevices {
	const { total, installations, orders } = value as DesktopDevices;
	if (
		!Number.isSafeInteger(total) ||
		total < 0 ||
		!Array.isArray(installations) ||
		installations.length > total ||
		!Array.isArray(orders)
	)
		throw Error();
	return {
		total,
		installations: installations.map(({ device, platform }) => {
			if (
				typeof device !== "string" ||
				!/^[a-f0-9]{8}$/.test(device) ||
				![null, "macOS", "Windows", "Linux"].includes(platform)
			)
				throw Error();
			return { device, platform };
		}),
		orders: orders.map((row) => {
			const info = orderInfo(row);
			if (
				!Array.isArray(row.links) ||
				!row.links.length ||
				row.links.length >= info.devices ||
				row.links.some(
					(link) =>
						typeof link !== "string" ||
						!/^https:\/\/(videos\.)?recordly\.dev\/library\?desktop=1#gift=[a-f0-9]{64}$/.test(
							link,
						),
				)
			)
				throw Error();
			return { ...info, links: row.links };
		}),
	};
}
