const { readFileSync } = require("node:fs");
const path = require("node:path");
const JSON5 = require("json5");

module.exports = function releaseConfiguration() {
	const base = JSON5.parse(readFileSync(path.join(__dirname, "electron-builder.json5"), "utf8"));
	const profile = process.env.RECORDLY_RELEASE_PROFILE || "agpl";
	if (profile !== "agpl" && profile !== "official") {
		throw new Error(`Unknown Recordly release profile: ${profile}`);
	}
	const config = {
		...base,
		publish: [
			{
				provider: "github",
				owner: "webadderallorg",
				repo: "Recordly",
				tagNamePrefix: "v",
				publishAutoUpdate: true,
			},
		],
	};
	if (profile === "official") {
		const license = "build/recordly-official-license.txt";
		config.dmg = { ...base.dmg, license };
		config.nsis = { ...base.nsis, license };
	}
	return config;
};
