import { readFileSync } from "node:fs";

/**
 * Package names that provide Rust, clang and the PipeWire/GStreamer pkg-config
 * files recordly-portal-cursor builds against, per distribution family.
 */
export const PORTAL_CURSOR_INSTALL_COMMANDS = {
	debian: "sudo apt-get install -y pkg-config libpipewire-0.3-dev libspa-0.2-dev libclang-dev libgstreamer1.0-dev libgstreamer-plugins-base1.0-dev",
	arch: "sudo pacman -S --needed rust clang pkgconf pipewire gstreamer gst-plugins-base-libs",
	fedora: "sudo dnf install -y rust cargo clang-devel pkgconf-pkg-config pipewire-devel gstreamer1-devel gstreamer1-plugins-base-devel",
	suse: "sudo zypper install -y rust cargo clang-devel pkgconf pipewire-devel gstreamer-devel gstreamer-plugins-base-devel",
};

const FAMILY_IDS = {
	debian: ["debian", "ubuntu", "linuxmint", "pop", "elementary", "zorin", "neon", "raspbian"],
	arch: ["arch", "manjaro", "endeavouros", "garuda", "cachyos", "artix"],
	fedora: ["fedora", "rhel", "centos", "rocky", "almalinux", "nobara", "ultramarine"],
	suse: ["opensuse", "opensuse-tumbleweed", "opensuse-leap", "suse", "sles"],
};

/** Parses /etc/os-release text into its ID and ID_LIKE values. */
export function parseOsReleaseIds(osReleaseText) {
	const ids = [];
	for (const line of String(osReleaseText ?? "").split(/\r?\n/)) {
		const match = /^(ID|ID_LIKE)=(.*)$/.exec(line.trim());
		if (!match) continue;
		const value = match[2].trim().replace(/^["']|["']$/g, "");
		ids.push(...value.toLowerCase().split(/\s+/).filter(Boolean));
	}
	return ids;
}

/** Maps os-release IDs to a known distribution family, or null. */
export function detectDistroFamily(osReleaseText) {
	const ids = parseOsReleaseIds(osReleaseText);
	for (const id of ids) {
		for (const [family, members] of Object.entries(FAMILY_IDS)) {
			if (members.includes(id)) return family;
		}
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

	return [
		"Missing build dependencies for recordly-portal-cursor.",
		missing.length > 0 ? `Not found: ${missing.join("; ")}.` : null,
		family
			? "Install them with:"
			: "Install them with the command for your distribution (or install Rust from https://rustup.rs):",
		...commands,
		"Then run `npm run build:portal-cursor` (or point PKG_CONFIG_PATH at a local sysroot).",
		"Without this helper, Wayland recordings fall back to browser capture: the global cursor position is usually unavailable (samples can record as 0,0), so auto-zoom, cursor smoothing and click highlights do not work.",
	]
		.filter(Boolean)
		.join("\n");
}
