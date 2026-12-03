import { describe, expect, it } from "vitest";

import {
	buildPortalCursorInstallInstructions,
	detectDistroFamily,
	formatCargoBuildFailure,
	PORTAL_CURSOR_INSTALL_COMMANDS,
	RUST_PACKAGE_COMMANDS,
} from "../scripts/portal-cursor-deps.mjs";

describe("detectDistroFamily", () => {
	it("recognises Arch and its derivatives", () => {
		expect(detectDistroFamily('NAME="Arch Linux"\nID=arch\n')).toBe("arch");
		expect(detectDistroFamily("ID=endeavouros\nID_LIKE=arch\n")).toBe("arch");
	});

	it("prefers ID over ID_LIKE regardless of line order", () => {
		expect(detectDistroFamily("ID_LIKE=debian\nID=arch\n")).toBe("arch");
		expect(detectDistroFamily("ID=arch\nID_LIKE=debian\n")).toBe("arch");
		expect(detectDistroFamily('ID_LIKE="fedora"\nID=ubuntu\n')).toBe("debian");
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

	it("adds a separate Rust step on Debian when cargo is missing", () => {
		const message = buildPortalCursorInstallInstructions({
			cargoAvailable: false,
			osReleaseText: "ID=ubuntu\nID_LIKE=debian\n",
		});

		expect(message).toContain(PORTAL_CURSOR_INSTALL_COMMANDS.debian);
		expect(message).toContain("https://sh.rustup.rs");
		expect(message.indexOf("rustup")).toBeLessThan(message.indexOf("apt-get"));
	});

	it("offers pacman or rustup as alternatives on Arch, and installs Rust once", () => {
		const message = buildPortalCursorInstallInstructions({
			cargoAvailable: false,
			osReleaseText: "ID=arch\n",
		});

		expect(message).toContain("Install Rust (cargo) with either:");
		expect(message).toContain(RUST_PACKAGE_COMMANDS.arch);
		expect(message).toContain("or rustup:");
		expect(message.match(/pacman -S --needed rust\b/g)).toHaveLength(1);
		expect(PORTAL_CURSOR_INSTALL_COMMANDS.arch).not.toMatch(/\brust\b/);
	});

	it("never puts Rust in the native library commands", () => {
		for (const command of Object.values(PORTAL_CURSOR_INSTALL_COMMANDS)) {
			expect(command).not.toMatch(/\b(rust|cargo)\b/);
		}
	});

	it("leaves out the Rust step when cargo is installed", () => {
		const message = buildPortalCursorInstallInstructions({
			cargoAvailable: true,
			missingPkgConfigModules: ["gstreamer-1.0"],
			osReleaseText: "ID=ubuntu\n",
		});

		expect(message).not.toContain("rustup");
	});
});

describe("formatCargoBuildFailure", () => {
	const compilerMessage = JSON.stringify({
		reason: "compiler-message",
		message: {
			rendered:
				"error[E0425]: cannot find value `frame` in this scope\n --> src/main.rs:42:9",
		},
	});

	it("repeats the compiler diagnostic instead of package hints", () => {
		const message = formatCargoBuildFailure({
			binaryName: "recordly-portal-cursor",
			status: 101,
			stdout: `${compilerMessage}\n{"reason":"build-finished","success":false}\n`,
		});

		expect(message).toContain("exit code 101");
		expect(message).toContain("error[E0425]: cannot find value `frame`");
		expect(message).toContain("dependency checks passed");
		expect(message).not.toMatch(
			/not a missing package|Missing build dependencies|apt-get|pacman/,
		);
	});

	it("falls back to the stderr tail when cargo emitted no JSON diagnostics", () => {
		const message = formatCargoBuildFailure({
			binaryName: "recordly-portal-cursor",
			status: 101,
			stderrTail: "error: failed to run custom build command for `pipewire-sys`\n",
		});

		expect(message).toContain("failed to run custom build command for `pipewire-sys`");
	});

	it("reports when cargo could not be started", () => {
		const message = formatCargoBuildFailure({
			binaryName: "recordly-portal-cursor",
			status: null,
			spawnError: new Error("spawn cargo ENOENT"),
		});

		expect(message).toContain("spawn cargo ENOENT");
	});
});
