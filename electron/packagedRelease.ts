import fs from "node:fs";
import path from "node:path";

export function readPackagedRelease(resourcesPath: string) {
	const hasUpdateFeed = fs.existsSync(path.join(resourcesPath, "app-update.yml"));
	try {
		const manifest = JSON.parse(
			fs.readFileSync(path.join(resourcesPath, "licenses", "manifest.json"), "utf8"),
		);
		return { official: manifest.releaseProfile === "official", hasUpdateFeed };
	} catch {
		return { official: false, hasUpdateFeed: false };
	}
}
