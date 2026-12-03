import { readFileSync } from "node:fs";

/**
 * Package names that provide Rust, clang and the PipeWire/GStreamer pkg-config
 * files recordly-portal-cursor builds against, per distribution family.
 */
export const PORTAL_CURSOR_INSTALL_COMMANDS = {
	debian: "sudo apt-get install -y pkg-config libpipewire-0.3-dev libspa-0.2-dev libclang-dev libgstreamer1.0-dev libgstreamer-plugins-base1.0-dev",
	arch: "sudo pacman -S --needed clang pkgconf pipewire gstreamer gst-plugins-base-libs",
	fedora: "sudo dnf install -y clang-devel pkgconf-pkg-config pipewire-devel gstreamer1-devel gstreamer1-plugins-base-devel",
	suse: "sudo zypper install -y clang-devel pkgconf pipewire-devel gstreamer-devel gstreamer-plugins-base-devel",
};

/**
 * Distribution packages for Rust, offered as an alternative to rustup. Debian
 * and Ubuntu are left out: their rustc often lags the crate's minimum version.
 */
export const RUST_PACKAGE_COMMANDS = {
	arch: "sudo pacman -S --needed rust",
	fedora: "sudo dnf install -y rust cargo",
	suse: "sudo zypper install -y rust cargo",
};

const RUSTUP_COMMAND = "curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh";

const FAMILY_IDS = {
	debian: ["debian", "ubuntu", "linuxmint", "pop", "elementary", "zorin", "neon", "raspbian"],
	arch: ["arch", "manjaro", "endeavouros", "garuda", "cachyos", "artix"],
	fedora: ["fedora", "rhel", "centos", "rocky", "almalinux", "nobara", "ultramarine"],
	suse: ["opensuse", "opensuse-tumbleweed", "opensuse-leap", "suse", "sles"],
};

function parseOsReleaseValues(osReleaseText, key) {
	for (const line of String(osReleaseText ?? "").split(/\r?\n/)) {
		const match = /^([A-Z_]+)=(.*)$/.exec(line.trim());
		if (!match || match[1] !== key) continue;
		const value = match[2].trim().replace(/^["']|["']$/g, "");
		return value.toLowerCase().split(/\s+/).filter(Boolean);
	}
	return [];
}

/** Parses /etc/os-release text into its ID and ID_LIKE values, kept apart. */
export function parseOsReleaseIds(osReleaseText) {
	return {
		id: parseOsReleaseValues(osReleaseText, "ID"),
		idLike: parseOsReleaseValues(osReleaseText, "ID_LIKE"),
	};
}

function familyForId(id) {
	for (const [family, members] of Object.entries(FAMILY_IDS)) {
		if (members.includes(id)) return family;
	}
	return null;
}

/**
 * Maps os-release to a known distribution family, or null. ID always wins over
 * ID_LIKE, whatever order the lines appear in, so an Arch-based distribution
 * that also lists debian in ID_LIKE still gets pacman.
 */
export function detectDistroFamily(osReleaseText) {
	const { id, idLike } = parseOsReleaseIds(osReleaseText);
	for (const value of [...id, ...idLike]) {
		const family = familyForId(value);
		if (family) return family;
	}
	return null;
}

function readOsRelease() {
	for (const file of ["/etc/os-release", "/usr/lib/os-release"]) {
		try {
			return readFileSync(file, "utf8");
		} catch {
			// Try the next location.
		}
	}
	return "";
}

/**
 * Builds the message shown when the helper cannot be built. It names what is
 * missing, gives the install command for the host distribution (or every known
 * one when the distribution is unrecognised), and says what Recordly loses
 * without the helper, since the fallback is otherwise easy to miss in a long
 * npm install log.
 */
export function buildPortalCursorInstallInstructions({
	cargoAvailable,
	pkgConfigAvailable = true,
	missingPkgConfigModules = [],
	osReleaseText = readOsRelease(),
} = {}) {
	const missing = [];
	if (!cargoAvailable) missing.push("Rust toolchain (cargo)");
	if (!pkgConfigAvailable) missing.push("pkg-config");
	if (missingPkgConfigModules.length > 0) {
		missing.push(`pkg-config modules: ${missingPkgConfigModules.join(", ")}`);
	}

	const family = detectDistroFamily(osReleaseText);
	const commands = family
		? [`  ${PORTAL_CURSOR_INSTALL_COMMANDS[family]}`]
		: Object.entries(PORTAL_CURSOR_INSTALL_COMMANDS).map(
				([name, command]) => `  ${name}: ${command}`,
			);

	// Rust gets its own step with exactly one way to install it: the distro
	// package where it is recent enough, or rustup. The native library
	// commands never include Rust, so nothing is installed twice.
	const rustPackage = family ? RUST_PACKAGE_COMMANDS[family] : undefined;
	const rustStep = cargoAvailable
		? []
		: rustPackage
			? [
					"Install Rust (cargo) with either:",
					`  ${rustPackage}`,
					`  or rustup: ${RUSTUP_COMMAND}`,
				]
			: ["Install Rust (cargo) from https://rustup.rs:", `  ${RUSTUP_COMMAND}`];

	return [
		"Missing build dependencies for recordly-portal-cursor.",
		missing.length > 0 ? `Not found: ${missing.join("; ")}.` : null,
		...rustStep,
		family
			? "Install the native libraries with:"
			: "Install the native libraries with the command for your distribution:",
		...commands,
		"Then run `npm run build:portal-cursor` (or point PKG_CONFIG_PATH at a local sysroot).",
		"Without this helper, Wayland recordings fall back to browser capture: the global cursor position is usually unavailable (samples can record as 0,0), so auto-zoom, cursor smoothing and click highlights do not work.",
	]
		.filter(Boolean)
		.join("\n");
}

/**
 * Builds the error for a cargo build that failed after the up-front dependency
 * checks passed. Those checks cannot see everything (libclang, for one), so it
 * makes no claim about the cause and repeats cargo's own error instead.
 */
export function formatCargoBuildFailure({
	binaryName,
	status,
	spawnError,
	stdout = "",
	stderrTail = "",
}) {
	const rendered = [];
	for (const line of String(stdout).split(/\r?\n/)) {
		if (!line.startsWith("{")) continue;
		try {
			const message = JSON.parse(line);
			const text = message?.message?.rendered;
			if (message?.reason === "compiler-message" && typeof text === "string") {
				rendered.push(text.trimEnd());
			}
		} catch {
			// Ignore non-JSON lines.
		}
	}

	if (spawnError) {
		return `Failed to start cargo to build ${binaryName}: ${spawnError.message}`;
	}

	const diagnostics = rendered.length > 0 ? rendered.join("\n") : String(stderrTail).trimEnd();
	return [
		`The dependency checks passed, but cargo build failed for ${binaryName} (exit code ${status ?? "unknown"}).`,
		diagnostics
			? `Compiler output:\n${diagnostics}`
			: "See cargo's output above for the error.",
	].join("\n");
}
