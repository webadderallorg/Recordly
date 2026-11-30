import { describe, expect, it } from "vitest";
import { diskFullErrorCode, recordingWriteFailureMessage } from "./recordingError";

describe("disk-full recording errors", () => {
	it.each([
		["Error: ENOSPC: no space left on device, write", "ENOSPC"],
		["EDQUOT: disk quota exceeded, write", "EDQUOT"],
		["There is not enough space on the disk.", "ENOSPC"],
	])("recognizes %s", (message, code) => {
		expect(diskFullErrorCode(message)).toBe(code);
	});

	it("leaves other write failures unchanged", () => {
		expect(diskFullErrorCode("EACCES: permission denied, open")).toBeUndefined();
		expect(recordingWriteFailureMessage("EACCES: permission denied")).toBe(
			"EACCES: permission denied",
		);
	});

	it("still recognizes its own explained message", () => {
		const message = recordingWriteFailureMessage("ENOSPC: no space left on device");
		expect(diskFullErrorCode(message)).toBe("ENOSPC");
	});
});
