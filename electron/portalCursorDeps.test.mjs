import { describe, expect, it } from "vitest";

import {
	buildPortalCursorInstallInstructions,
	detectDistroFamily,
	PORTAL_CURSOR_INSTALL_COMMANDS,
} from "../scripts/portal-cursor-deps.mjs";

describe("detectDistroFamily", () => {
	it("recognises Arch and its derivatives", () => {
		expect(detectDistroFamily('NAME="Arch Linux"\nID=arch\n')).toBe("arch");
		expect(detectDistroFamily("ID=endeavouros\nID_LIKE=arch\n")).toBe("arch");
	});

	it("falls back to ID_LIKE for derivatives it does not list", () => {
		expect(detectDistroFamily('ID=someubuntuspin\nID_LIKE="ubuntu debian"\n')).toBe("debian");
		expect(detectDistroFamily('ID=someotherrhel\nID_LIKE="rhel centos fedora"\n')).toBe(
			"fedora",
		);
		expect(detectDistroFamily('ID="opensuse-tumbleweed"\nID_LIKE="opensuse suse"\n')).toBe(
			"suse",
		);
	});

	it("returns null when the distribution is unknown or os-release is missing", () => {
		expect(detectDistroFamily("ID=nixos\n")).toBeNull();
		expect(detectDistroFamily("")).toBeNull();
	});
});

describe("buildPortalCursorInstallInstructions", () => {
	it("gives only the pacman command on Arch and names what is missing", () => {
		const message = buildPortalCursorInstallInstructions({
			cargoAvailable: true,
			missingPkgConfigModules: ["libpipewire-0.3", "gstreamer-app-1.0"],
			osReleaseText: "ID=arch\n",
		});

		expect(message).toContain(PORTAL_CURSOR_INSTALL_COMMANDS.arch);
		expect(message).not.toContain("apt-get");
		expect(message).toContain("pkg-config modules: libpipewire-0.3, gstreamer-app-1.0");
		expect(message).not.toContain("cargo)");
	});

	it("lists every known command when the distribution is unknown", () => {
		const message = buildPortalCursorInstallInstructions({
			cargoAvailable: false,
			pkgConfigAvailable: false,
			osReleaseText: "ID=nixos\n",
		});

		for (const command of Object.values(PORTAL_CURSOR_INSTALL_COMMANDS)) {
			expect(message).toContain(command);
		}
		expect(message).toContain("Rust toolchain (cargo)");
		expect(message).toContain("pkg-config");
		expect(message).toContain("rustup.rs");
	});

	it("explains what Wayland recordings lose without the helper", () => {
		const message = buildPortalCursorInstallInstructions({
			cargoAvailable: false,
			osReleaseText: "ID=ubuntu\n",
		});

		expect(message).toMatch(/Wayland/);
		expect(message).toMatch(/0,0/);
	});
});
