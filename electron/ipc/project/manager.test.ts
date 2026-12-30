import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe("local media path policy", () => {
	let tempRoot: string;
	let appDataPath: string;
	let userDataPath: string;
	let tempPath: string;
	let appPath: string;

	beforeEach(async () => {
		tempRoot = await fs.realpath(
			await fs.mkdtemp(path.join(os.tmpdir(), "recordly-media-policy-")),
		);
		appDataPath = path.join(tempRoot, "AppData");
		userDataPath = path.join(tempRoot, "UserData");
		tempPath = path.join(tempRoot, "Temp");
		appPath = path.join(tempRoot, "App");

		await Promise.all(
			[appDataPath, userDataPath, tempPath, appPath].map((dirPath) =>
				fs.mkdir(dirPath, { recursive: true }),
			),
		);

		vi.resetModules();
		vi.doMock("electron", () => ({
			app: {
				isPackaged: false,
				getAppPath: () => appPath,
				getPath: (name: string) => {
					if (name === "appData") return appDataPath;

					if (name === "userData") return userDataPath;
					if (name === "temp") return tempPath;
					return tempRoot;
				},
				setPath: () => undefined,
			},
		}));
	});

	it("accepts descendants of a filesystem root but not sibling directories", async () => {
		const { isPathInsideDirectory } = await import("./manager");
		expect(isPathInsideDirectory(tempRoot, path.parse(tempRoot).root)).toBe(true);
		expect(isPathInsideDirectory(userDataPath + "2", userDataPath)).toBe(false);
		expect(isPathInsideDirectory(path.join(userDataPath, "..", "outside"), userDataPath)).toBe(
			false,
		);
	});

	it.each([
		".",
		"instance-sessions/slot-2",
	])("denies generic reads of live and revoked proxies in session %s", async (session) => {
		const dir = path.join(userDataPath, session, "preview-proxies");
		await fs.mkdir(dir, { recursive: true });
		const outside = path.join(userDataPath, "Videos", "preview-proxies");
		await fs.mkdir(outside, { recursive: true });
		const ordinary = path.join(outside, "a".repeat(64) + "-1700000000000.mp4");
		await fs.writeFile(ordinary, "media");
		const { proxyKey } = await import("../preview-proxy/cache");
		const proxy = path.join(dir, (await proxyKey(ordinary)) + "-1700000000000.mp4");
		await fs.writeFile(proxy, "media");
		const { resolveApprovedLocalMediaPath, replaceApprovedSessionLocalReadPaths } =
			await import("./manager");
		const { approveProxy } = await import("../preview-proxy/approval");
		expect(await resolveApprovedLocalMediaPath(ordinary)).toBe(ordinary);
		approveProxy(proxy, ordinary, "1440p");
		expect(await resolveApprovedLocalMediaPath(proxy)).toBeNull();
		await replaceApprovedSessionLocalReadPaths([]);
		expect(await resolveApprovedLocalMediaPath(proxy)).toBeNull();
		await replaceApprovedSessionLocalReadPaths([proxy]);
		expect(await resolveApprovedLocalMediaPath(proxy)).toBeNull();
	});
	afterEach(async () => {
		vi.resetModules();
		vi.doUnmock("electron");
		vi.doUnmock("../../mediaServer");
		vi.doUnmock("./firstFrameThumbnail");
		if (tempRoot) {
			await fs.rm(tempRoot, { recursive: true, force: true });
		}
	});

	it("keeps audio and camera selections when the recordings directory changes", async () => {
		const { RECORDINGS_SETTINGS_FILE } = await import("../constants");
		const { recordingPreferencesStore } = await import("../settings/recordingPreferencesStore");
		const { persistRecordingsDirectorySetting } = await import("./manager");
		const selections = {
			microphoneEnabled: true,
			microphoneDeviceId: "selected-mic",
			systemAudioEnabled: true,
			webcamEnabled: true,
			webcamDeviceId: "selected-camera",
			floatingWebcamPreviewVisible: false,
		};
		await fs.writeFile(RECORDINGS_SETTINGS_FILE, JSON.stringify(selections));
		const target = path.join(tempRoot, "New recordings");
		await Promise.all([
			persistRecordingsDirectorySetting(target),
			recordingPreferencesStore.update({ microphoneDeviceId: "new-microphone" }),
		]);

		const actual = JSON.parse(await fs.readFile(RECORDINGS_SETTINGS_FILE, "utf8"));
		expect(actual).toEqual({
			...selections,
			microphoneDeviceId: "new-microphone",
			recordingsDir: target,
		});
		vi.resetModules();
		const { getRecordingsDir } = await import("../utils");
		await expect(getRecordingsDir()).resolves.toBe(target);
	});

	it("keeps an external copy discoverable until recent history can be written again", async () => {
		const manager = await import("./manager");
		const { RECENT_PROJECTS_FILE } = await import("../constants");
		const { duplicateLibraryProject } = await import("./duplicateLibraryProject");
		const state = await import("../state");
		await manager.getProjectsDir();
		const source = path.join(tempRoot, "External.recordly");
		await fs.writeFile(
			source,
			JSON.stringify({ version: 1, videoPath: "video.mp4", editor: {} }),
		);
		await manager.rememberRecentProject(source);
		state.setCurrentProjectPath(source);
		const copy = await duplicateLibraryProject(await manager.requireLibraryProject(source));
		const write = vi.spyOn(fs, "writeFile").mockRejectedValue(new Error("disk full"));
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		try {
			expect(await manager.rememberProjectCopy(copy)).toContain("disk full");
			const library = await manager.listProjectLibraryEntries();
			expect(library.warning).toContain("disk full");
			expect(library.entries.map((entry) => entry.path)).toContain(copy);
			await expect(manager.requireLibraryProject(copy)).resolves.toBe(copy);
			expect(state.currentProjectPath).toBe(source);
			const removed = await duplicateLibraryProject(source);
			await manager.rememberProjectCopy(removed);
			await fs.unlink(removed);
			manager.forgetPendingProjectCopy(removed);
			expect(await manager.loadRecentProjectPaths()).not.toContain(removed);
		} finally {
			write.mockRestore();
			warn.mockRestore();
		}
		// A concurrent refresh started before duplication and saved a stale list.
		await manager.saveRecentProjectPaths([source]);
		expect((await manager.listProjectLibraryEntries()).warning).toBeUndefined();
		expect(JSON.parse(await fs.readFile(RECENT_PROJECTS_FILE, "utf8")).paths).toContain(copy);
		await manager.saveRecentProjectPaths([source]);
		expect(await manager.loadRecentProjectPaths()).toEqual([source]);
	});

	it("publishes external copies before history I/O and transfers them during a rename", async () => {
		const manager = await import("./manager");
		const { duplicateLibraryProject } = await import("./duplicateLibraryProject");
		const { renameLibraryProject } = await import("./renameLibraryProject");
		const { withStableProjectNames } = await import("./projectAccess");
		const state = await import("../state");
		const source = path.join(tempRoot, "External.recordly");
		await fs.writeFile(
			source,
			JSON.stringify({ version: 1, videoPath: "shared.mp4", editor: {} }),
		);
		await manager.rememberRecentProject(source);
		state.setCurrentProjectPath(source);
		const copy = await duplicateLibraryProject(source);
		// This is the first instant a source-deletion scan may acquire its reservation.
		await withStableProjectNames(async () => {
			expect(await manager.requireLibraryProject(copy)).toBe(copy);
		});
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		const write = vi.spyOn(fs, "writeFile").mockRejectedValue(new Error("disk full"));
		try {
			expect(await manager.rememberProjectCopy(copy)).toContain("disk full");
			const renamed = await renameLibraryProject(copy, "Renamed", [copy], () => []);
			expect(await manager.rememberProjectCopy(renamed)).toContain("disk full");
			const candidates = await manager.loadRecentProjectPaths();
			expect(candidates).toContain(renamed);
			expect(candidates).not.toContain(copy);
			const { entries } = await manager.listProjectLibraryEntries();
			expect(entries.map((entry) => entry.path)).toContain(renamed);
			expect(state.currentProjectPath).toBe(source);
		} finally {
			write.mockRestore();
			warn.mockRestore();
		}
	});

	it("does not let an older library scan overwrite a newer external registration", async () => {
		const manager = await import("./manager");
		const { duplicateLibraryProject } = await import("./duplicateLibraryProject");
		const { RECENT_PROJECTS_FILE } = await import("../constants");
		await manager.getProjectsDir();
		const source = path.join(tempRoot, "External.recordly");
		await fs.writeFile(
			source,
			JSON.stringify({ version: 1, videoPath: "video.mp4", editor: {} }),
		);
		await manager.rememberRecentProject(source);
		const revision = await fs.stat(source);
		const paused = Promise.withResolvers<void>();
		const resume = Promise.withResolvers<void>();
		const stat = vi.spyOn(fs, "stat").mockImplementationOnce(async () => {
			paused.resolve();
			await resume.promise;
			return revision;
		});
		try {
			const older = manager.listProjectLibraryEntries();
			await paused.promise;
			const copy = await duplicateLibraryProject(source);
			// The external stat is still paused. Registration and another scan must finish first.
			expect(await manager.rememberProjectCopy(copy)).toBeUndefined();
			const newer = await manager.listProjectLibraryEntries();
			expect(newer.entries.map((entry) => entry.path)).toContain(copy);
			resume.resolve();
			expect((await older).warning).toBeUndefined();
			expect(JSON.parse(await fs.readFile(RECENT_PROJECTS_FILE, "utf8")).paths).toContain(
				copy,
			);
		} finally {
			resume.resolve();
			stat.mockRestore();
		}
	});

	it("releases history after a stalled rename lookup and discards its late result", async () => {
		const manager = await import("./manager");
		const external = path.join(tempRoot, "External.recordly");
		const local = path.join(tempRoot, "Local.recordly");
		await manager.rememberRecentProject(external);
		const started = Promise.withResolvers<void>();
		const lookup = Promise.withResolvers<string[]>();
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		try {
			const rename = manager.updateRecentProjectPaths(() => {
				started.resolve();
				return lookup.promise;
			});
			const timeout = expect(rename).rejects.toThrow("timed out");
			await started.promise;
			const registration = manager.rememberRecentProject(local);
			await vi.advanceTimersByTimeAsync(5000);
			await timeout;
			await registration;
			expect(await manager.loadRecentProjectPaths()).toEqual([local, external]);

			const writes = vi.spyOn(fs, "writeFile");
			try {
				lookup.resolve([]);
				expect(await manager.loadRecentProjectPaths()).toEqual([local, external]);
				expect(writes).not.toHaveBeenCalled();
			} finally {
				writes.mockRestore();
			}
		} finally {
			vi.useRealTimers();
		}
	});

	it("returns healthy projects without pruning history when a remembered volume stops responding", async () => {
		const manager = await import("./manager");
		const projects = await manager.getProjectsDir();
		const local = path.join(projects, "Local.recordly");
		const external = path.join(tempRoot, "External.recordly");
		await fs.writeFile(local, "{}");
		await manager.saveRecentProjectPaths([external]);
		const paused = Promise.withResolvers<void>();
		const resume = Promise.withResolvers<void>();
		const realStat = fs.stat;
		const stat = vi.spyOn(fs, "stat").mockImplementation(async (file, options) => {
			if (file === external) {
				paused.resolve();
				await resume.promise;
			}
			return realStat(file, options);
		});
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		try {
			const scan = manager.listProjectLibraryEntries();
			await paused.promise;
			// Give local thumbnail I/O time to complete before expiring only the stalled read.
			await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1), { interval: 5 });
			await vi.advanceTimersByTimeAsync(5000);
			const { entries, warning } = await scan;
			expect(warning).toContain("timed out");
			expect(entries.map((entry) => entry.path)).toEqual([local]);
			expect(await manager.loadRecentProjectPaths()).toEqual([external]);
		} finally {
			resume.resolve();
			stat.mockRestore();
			vi.useRealTimers();
		}
	});

	it("preserves remembered projects when the filesystem itself reports a timeout", async () => {
		const manager = await import("./manager");
		await manager.getProjectsDir();
		const external = path.join(tempRoot, "Network.recordly");
		await manager.saveRecentProjectPaths([external]);
		const stat = vi
			.spyOn(fs, "stat")
			.mockRejectedValueOnce(
				Object.assign(new Error("volume timeout"), { code: "ETIMEDOUT" }),
			);
		try {
			expect((await manager.listProjectLibraryEntries()).warning).toContain("volume timeout");
			expect(await manager.loadRecentProjectPaths()).toEqual([external]);
		} finally {
			stat.mockRestore();
		}
	});

	it("keeps recent projects available when the recordings directory cannot be opened", async () => {
		const manager = await import("./manager");
		const unavailable = path.join(tempRoot, "unavailable");
		await fs.writeFile(unavailable, "not a directory");
		await manager.persistRecordingsDirectorySetting(path.join(unavailable, "recordings"));
		const recent = path.join(tempRoot, "Recent.recordly");
		const offline = path.join(unavailable, "Offline.recordly");
		await fs.writeFile(
			recent,
			JSON.stringify({ version: 1, videoPath: "video.mp4", editor: {} }),
		);
		await manager.saveRecentProjectPaths([recent, offline]);

		const { entries, warning } = await manager.listProjectLibraryEntries();
		expect(entries.map((entry) => entry.path)).toEqual([recent]);
		// Windows can report ENOENT when an ancestor is a file.
		expect(warning).toMatch(/\b(?:ENOTDIR|ENOENT)\b/);
		await expect(manager.requireLibraryProject(recent)).resolves.toBe(recent);
		await expect(manager.loadRecentProjectPaths()).resolves.toEqual([recent, offline]);
	});

	it("distinguishes an empty project library from a dangling project directory", async () => {
		const manager = await import("./manager");
		const projects = await manager.getProjectsDirPath();
		await fs.mkdir(path.dirname(projects), { recursive: true });
		expect((await manager.listProjectLibraryEntries()).warning).toBeUndefined();
		await fs.symlink(path.join(tempRoot, "offline-projects"), projects, "junction");
		expect((await manager.listProjectLibraryEntries()).warning).toContain("ENOENT");
	});

	it("treats a missing default recordings folder as an empty Library without dropping recents", async () => {
		const manager = await import("./manager");
		const recent = path.join(tempRoot, "Recent.recordly");
		const projects = await manager.getProjectsDirPath();
		await fs.writeFile(
			recent,
			JSON.stringify({ version: 1, videoPath: "video.mp4", editor: {} }),
		);
		const missing = path.join(projects, "Missing.recordly");
		await manager.saveRecentProjectPaths([recent, missing]);

		const { entries, warning } = await manager.listProjectLibraryEntries();
		expect(warning).toBeUndefined();
		expect(entries.map((entry) => entry.path)).toEqual([recent]);
		expect(await manager.loadRecentProjectPaths()).toEqual([recent, missing]);
		await expect(fs.stat(path.dirname(projects))).rejects.toMatchObject({ code: "ENOENT" });
	});

	it("preserves a missing custom recordings folder and refreshes when it returns", async () => {
		const manager = await import("./manager");
		const target = path.join(tempRoot, "External", "Recordings");
		await manager.persistRecordingsDirectorySetting(target);

		const { projectsDir, warning } = await manager.listProjectLibraryEntries();
		expect(warning).toContain("Reconnect the drive");
		await expect(fs.stat(target)).rejects.toMatchObject({ code: "ENOENT" });

		const project = path.join(projectsDir, "Returned.recordly");
		await fs.mkdir(projectsDir, { recursive: true });
		await fs.writeFile(
			project,
			JSON.stringify({ version: 1, videoPath: "video.mp4", editor: {} }),
		);
		const refreshed = await manager.listProjectLibraryEntries();
		expect(refreshed.warning).toBeUndefined();
		expect(refreshed.entries.map((entry) => entry.path)).toEqual([project]);
	});

	it("reports an incomplete library when an enumerated project cannot be inspected", async () => {
		const manager = await import("./manager");
		const project = path.join(await manager.getProjectsDir(), "Unavailable.recordly");
		await fs.writeFile(project, "{}");
		await manager.saveRecentProjectPaths([project]);
		const stat = vi
			.spyOn(fs, "stat")
			.mockRejectedValueOnce(new Error("Could not stat project"));
		try {
			const { entries, warning } = await manager.listProjectLibraryEntries();
			expect(entries).toEqual([]);
			expect(warning).toBe("Some projects in the library could not be checked.");
			expect(await manager.loadRecentProjectPaths()).toEqual([project]);
		} finally {
			stat.mockRestore();
		}
	});

	it("restores uploaded webcam media and its edge style from disk after a restart", async () => {
		const manager = await import("./manager");
		const { writeProjectFileAtomically } = await import("./atomicSave");
		const sourcePath = path.join(tempRoot, "recording.mp4");
		const webcamPath = path.join(tempRoot, "uploaded-webcam.mp4");
		await fs.copyFile(
			new URL("../../../tests/ui/fixtures/filmstrip.mp4", import.meta.url),
			sourcePath,
		);
		await fs.copyFile(
			new URL("../../../tests/ui/fixtures/preview.mp4", import.meta.url),
			webcamPath,
		);
		const projectPath = path.join(await manager.getProjectsDir(), "Camera.recordly");
		const project = {
			version: 2,
			videoPath: sourcePath,
			editor: {
				webcam: {
					enabled: true,
					sourcePath: webcamPath,
					previewFrame: "soft-blur",
					timeOffsetMs: 0,
				},
			},
		};
		await writeProjectFileAtomically(projectPath, JSON.stringify(project));
		// Drop process-local project/session/media approvals before reopening the file.
		vi.resetModules();
		const restartedManager = await import("./manager");
		const state = await import("../state");
		expect(state.currentRecordingSession).toBeNull();
		const loaded = await restartedManager.loadProjectFromPath(projectPath);
		expect(loaded).toMatchObject({ success: true, project });
		expect(state.currentRecordingSession?.webcamPath).toBe(webcamPath);
		await expect(restartedManager.isAllowedLocalMediaPath(webcamPath)).resolves.toBe(true);
	});

	it("reads library previews without switching the active project and rejects unknown projects", async () => {
		vi.doMock("../../mediaServer", () => ({
			getMediaServerBaseUrl: () => "http://127.0.0.1:1234",
			buildMediaUrl: (base: string, file: string) =>
				`${base}/media?path=${encodeURIComponent(file)}`,
		}));
		const manager = await import("./manager");
		const state = await import("../state");
		const source = path.join(tempRoot, "video.mp4");
		await fs.writeFile(source, "video");
		const projectsDir = await manager.getProjectsDir();
		const projectPath = path.join(projectsDir, "preview.recordly");
		await fs.writeFile(
			projectPath,
			JSON.stringify({ version: 1, videoPath: source, editor: {} }),
		);
		state.setCurrentProjectPath("active.recordly");
		state.setCurrentVideoPath("active.mp4");
		const result = await manager.readProjectPreview(projectPath);
		expect(result.videoUrl).toContain(encodeURIComponent(source));
		expect(result.webcamUrl).toBeNull();
		expect(state.currentProjectPath).toBe("active.recordly");
		expect(state.currentVideoPath).toBe("active.mp4");
		await expect(
			manager.readProjectPreview(path.join(tempRoot, "unknown.recordly")),
		).rejects.toThrow("not in the library");
	});

	it("opens and previews a moved project with its recording and webcam beside it", async () => {
		const thumbnail = vi.fn(async () => Buffer.from("test thumbnail"));
		vi.doMock("./firstFrameThumbnail", () => ({ createProjectFirstFrameThumbnail: thumbnail }));
		vi.doMock("../../mediaServer", () => ({
			getMediaServerBaseUrl: () => "http://127.0.0.1:1234",
			buildMediaUrl: (base: string, file: string) =>
				`${base}/media?path=${encodeURIComponent(file)}`,
		}));
		const manager = await import("./manager");
		const state = await import("../state");
		const projectDir = path.join(tempRoot, "Moved project");
		const projectPath = path.join(projectDir, "Demo.recordly");
		const videoPath = path.join(projectDir, "Nagranie próbne.mp4");
		const webcamPath = path.join(projectDir, "Nagranie próbne-webcam.mp4");
		const contents = JSON.stringify({
			version: 1,
			videoPath: pathToFileURL(path.join(tempRoot, "Old folder", path.basename(videoPath)))
				.href,
			editor: {
				webcam: {
					enabled: true,
					sourcePath: path.join(tempRoot, "Old folder", path.basename(webcamPath)),
				},
			},
		});
		await fs.mkdir(projectDir);
		await fs.writeFile(projectPath, contents);
		await fs.writeFile(videoPath, "video");
		await fs.writeFile(webcamPath, "webcam");
		await manager.saveRecentProjectPaths([projectPath]);
		state.setCurrentProjectPath("active.recordly");

		const preview = await manager.readProjectPreview(projectPath);
		expect(preview.videoUrl).toContain(encodeURIComponent(videoPath));
		expect(preview.webcamUrl).toContain(encodeURIComponent(webcamPath));
		expect(preview.sourcePaths).toEqual([videoPath, webcamPath]);
		expect(state.currentProjectPath).toBe("active.recordly");
		await expect(
			manager.refreshProjectThumbnail(projectPath, await fs.stat(projectPath)),
		).resolves.toMatchObject({ path: projectPath });
		expect(thumbnail).toHaveBeenCalledWith(videoPath);

		const loaded = await manager.loadProjectFromPath(projectPath);
		expect(loaded).toMatchObject({
			success: true,
			project: { videoPath, editor: { webcam: { enabled: true, sourcePath: webcamPath } } },
		});
		expect(state.currentRecordingSession).toMatchObject({ videoPath, webcamPath });
		expect(await fs.readFile(projectPath, "utf-8")).toBe(contents);
	});

	it("leaves the project on the missing-recording path when its nearby match is a directory", async () => {
		const manager = await import("./manager");
		const missing = path.join(tempRoot, "Old folder", "recording.mp4");
		const projectPath = path.join(tempPath, "Demo.recordly");
		await fs.mkdir(path.join(tempPath, "recording.mp4"));
		await fs.writeFile(
			projectPath,
			JSON.stringify({ version: 1, videoPath: missing, editor: {} }),
		);
		await expect(manager.loadProjectFromPath(projectPath)).resolves.toMatchObject({
			success: false,
			missingRecordingPath: missing,
		});
	});

	it("keeps a working path and reports access failures when a same-named file is nearby", async () => {
		const { resolveProjectMediaSources } = await import("./manager");
		const videoPath = path.join(tempRoot, "Original recording.mp4");
		const projectPath = path.join(tempPath, "Demo.recordly");
		await fs.writeFile(videoPath, "original");
		await fs.writeFile(path.join(tempPath, path.basename(videoPath)), "other file");
		const project = { videoPath };

		await expect(resolveProjectMediaSources(project, projectPath)).resolves.toMatchObject({
			success: true,
			videoPath,
		});

		const access = vi.spyOn(fs, "access");
		try {
			access.mockRejectedValueOnce(
				Object.assign(new Error("Access denied"), { code: "EACCES" }),
			);
			await expect(resolveProjectMediaSources(project, projectPath)).resolves.toEqual({
				success: false,
				message: "Could not access project recording: Access denied",
			});
		} finally {
			access.mockRestore();
		}
	});

	it("rejects existing media files outside allowed directories until they are approved", async () => {
		const downloadsPath = path.join(tempRoot, "Downloads");
		const exportPath = path.join(downloadsPath, "export-test.mp4");
		await fs.mkdir(downloadsPath, { recursive: true });
		await fs.writeFile(exportPath, "test-video");

		const { isAllowedLocalMediaPath, rememberApprovedLocalReadPath } = await import(
			"./manager"
		);

		await expect(isAllowedLocalMediaPath(exportPath)).resolves.toBe(false);

		await rememberApprovedLocalReadPath(exportPath);

		await expect(isAllowedLocalMediaPath(exportPath)).resolves.toBe(true);
	});

	it("rejects missing media files outside the allowed directories", async () => {
		const missingPath = path.join(tempRoot, "Downloads", "missing.mp4");
		const { isAllowedLocalMediaPath } = await import("./manager");

		await expect(isAllowedLocalMediaPath(missingPath)).resolves.toBe(false);
	});

	it("allows approved media paths before the file exists", async () => {
		const pendingExportPath = path.join(tempRoot, "Downloads", "pending-export.mp4");
		const { isAllowedLocalMediaPath, rememberApprovedLocalReadPath } = await import(
			"./manager"
		);

		await rememberApprovedLocalReadPath(pendingExportPath);

		await expect(isAllowedLocalMediaPath(pendingExportPath)).resolves.toBe(true);
	});

	it("approves media-server access for approved external files resolved through the URL policy", async () => {
		const downloadsPath = path.join(tempRoot, "Downloads");
		const videoPath = path.join(downloadsPath, "external-video.mp4");
		await fs.mkdir(downloadsPath, { recursive: true });
		await fs.writeFile(videoPath, "test-video");
		const resolvedVideoPath = await fs.realpath(videoPath);

		const { resolveApprovedLocalMediaPath, rememberApprovedLocalReadPath } = await import(
			"./manager"
		);
		const { isAllowedMediaPath } = await import("../../mediaServer");

		// Unapproved external paths are rejected before they ever reach the media server.
		expect(isAllowedMediaPath(videoPath)).toBe(false);
		await expect(resolveApprovedLocalMediaPath(videoPath)).resolves.toBeNull();

		// Once the user opts in (via dialog/export/etc.) the path is approved.
		await rememberApprovedLocalReadPath(videoPath);

		await expect(resolveApprovedLocalMediaPath(videoPath)).resolves.toBe(resolvedVideoPath);
		expect(isAllowedMediaPath(videoPath)).toBe(true);
	});

	it("serves approved native M4A companions with the MP4 audio content type", async () => {
		const micPath = path.join(userDataPath, "recording.mic.m4a");
		await fs.writeFile(micPath, "audio");
		const { rememberApprovedLocalReadPath, resolveApprovedLocalMediaPath } = await import(
			"./manager"
		);
		const { getMediaContentType } = await import("../../mediaTypes");
		await rememberApprovedLocalReadPath(micPath);
		await expect(resolveApprovedLocalMediaPath(micPath)).resolves.toBe(
			await fs.realpath(micPath),
		);
		expect(getMediaContentType(micPath)).toBe("audio/mp4");
	});

	it("rejects existing non-media files when resolving local media URLs", async () => {
		const downloadsPath = path.join(tempRoot, "Downloads");
		const textPath = path.join(downloadsPath, "notes.txt");
		await fs.mkdir(downloadsPath, { recursive: true });
		await fs.writeFile(textPath, "not media");

		const { resolveApprovedLocalMediaPath } = await import("./manager");
		const { isAllowedMediaPath } = await import("../../mediaServer");

		await expect(resolveApprovedLocalMediaPath(textPath)).resolves.toBeNull();
		expect(isAllowedMediaPath(textPath)).toBe(false);
	});

	it("rejects symlinks under allowed prefixes that point outside the allowlist", async () => {
		const outsideTarget = path.join(tempRoot, "outside-secret.mp4");
		const symlinkInsideUserData = path.join(userDataPath, "shortcut-to-secret.mp4");
		await fs.writeFile(outsideTarget, "secret-bytes");

		try {
			await fs.symlink(outsideTarget, symlinkInsideUserData);
		} catch (error) {
			// Windows requires Developer Mode or admin to create file symlinks. If
			// we can't create one, the bypass we're guarding against also can't be
			// crafted on this machine, so skipping is safe.
			if ((error as NodeJS.ErrnoException).code === "EPERM") {
				return;
			}
			throw error;
		}

		const { isAllowedLocalMediaPath, resolveApprovedLocalMediaPath } = await import(
			"./manager"
		);

		await expect(isAllowedLocalMediaPath(symlinkInsideUserData)).resolves.toBe(false);
		await expect(resolveApprovedLocalMediaPath(symlinkInsideUserData)).resolves.toBeNull();
	});

	it("rejects cached source-only posters so the renderer can include saved padding", async () => {
		const png = Buffer.alloc(24);
		Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(png);
		png.writeUInt32BE(640, 16);
		png.writeUInt32BE(480, 20);
		const generate = vi.fn().mockResolvedValue(png);
		vi.doMock("./firstFrameThumbnail", () => ({ createProjectFirstFrameThumbnail: generate }));
		const manager = await import("./manager");
		const source = path.join(tempRoot, "source.mp4");
		const projectPath = path.join(tempRoot, "test.recordly");
		await fs.writeFile(source, "video");
		await fs.writeFile(
			projectPath,
			JSON.stringify({ version: 2, videoPath: source, editor: {} }),
		);
		const before = await fs.readFile(projectPath, "utf8");
		const entry = await manager.buildProjectLibraryEntry(projectPath, tempRoot);
		expect(entry?.thumbnailPath).toBeNull();
		await manager.refreshProjectThumbnail(projectPath, await fs.stat(projectPath));
		expect(
			(await manager.buildProjectLibraryEntry(projectPath, tempRoot))?.thumbnailPath,
		).toBeNull();
		expect(generate).toHaveBeenCalledWith(source);
		await manager.buildProjectLibraryEntry(projectPath, tempRoot);
		expect(generate).toHaveBeenCalledTimes(1);
		expect(await fs.readFile(projectPath, "utf8")).toBe(before);
	});

	it("persists composed previews across listing and rejects a stale revision or unknown project", async () => {
		vi.doMock("../../mediaServer", () => ({
			getMediaServerBaseUrl: () => "http://127.0.0.1:1234",
			buildMediaUrl: (_base: string, file: string) => file,
		}));
		const manager = await import("./manager");
		const source = path.join(tempRoot, "cached-video.mp4");
		const projectPath = path.join(await manager.getProjectsDir(), "cached.recordly");
		await fs.writeFile(source, "video");
		const content = JSON.stringify({ version: 2, videoPath: source, editor: {} });
		await fs.writeFile(projectPath, content);
		// Include an integer revision, which legacy source-only posters used too.
		await fs.utimes(projectPath, new Date(), Math.floor(Date.now() / 1000));
		let preview = await manager.readProjectPreview(projectPath);
		const header = Buffer.alloc(45);
		Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(header);
		header.write("IHDR", 12);
		header.writeUInt32BE(640, 16);
		header.writeUInt32BE(480, 20);
		const dataUrl = `data:image/png;base64,${header.toString("base64")}`;
		const target = await manager.cacheProjectThumbnail(projectPath, preview.revision!, dataUrl);
		expect(target).toBe(await manager.getProjectThumbnailPath(projectPath));
		expect((await manager.buildProjectLibraryEntry(projectPath, tempRoot))?.thumbnailPath).toBe(
			target,
		);
		expect(await fs.readFile(projectPath, "utf8")).toBe(content);
		// Keep the fractional revision in the past so an immediate edit is always newer.
		await fs.utimes(projectPath, new Date(), Math.floor(Date.now() / 1000) - 2 + 0.123456);
		preview = await manager.readProjectPreview(projectPath);
		// A cache volume may retain less timestamp precision than the project volume.
		const writeTimes = fs.utimes.bind(fs);
		const stamp = vi
			.spyOn(fs, "utimes")
			.mockImplementationOnce((file, accessed, modified) =>
				writeTimes(
					file,
					accessed,
					typeof modified === "number" ? Math.floor(modified * 1000) / 1000 : modified,
				),
			);
		try {
			await manager.cacheProjectThumbnail(projectPath, preview.revision!, dataUrl);
		} finally {
			stamp.mockRestore();
		}
		expect((await manager.buildProjectLibraryEntry(projectPath, tempRoot))?.thumbnailPath).toBe(
			target,
		);
		const before = await fs.readFile(target!);
		await fs.appendFile(projectPath, " ");
		await expect(
			manager.cacheProjectThumbnail(projectPath, preview.revision!, dataUrl),
		).resolves.toBeNull();
		expect(await fs.readFile(target!)).toEqual(before);
		expect(
			(await manager.buildProjectLibraryEntry(projectPath, tempRoot))?.thumbnailPath,
		).toBeNull();
		await expect(
			manager.cacheProjectThumbnail(
				path.join(tempRoot, "unknown.recordly"),
				preview.revision!,
				dataUrl,
			),
		).rejects.toThrow();
	});

	// Header-only fixtures: Chromium-encoded images are exercised in the UI suite.
	function pngThumbnail() {
		const png = Buffer.alloc(45);
		Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(png);
		png.write("IHDR", 12);
		png.writeUInt32BE(640, 16);
		png.writeUInt32BE(480, 20);
		return png;
	}

	function webpThumbnail() {
		const webp = Buffer.alloc(32);
		webp.write("RIFF", 0);
		webp.writeUInt32LE(webp.length - 8, 4);
		webp.write("WEBPVP8 ", 8);
		webp.writeUInt32LE(12, 16);
		webp.writeUIntLE(0x2a019d, 23, 3);
		webp.writeUInt16LE(640, 26);
		webp.writeUInt16LE(480, 28);
		return webp;
	}

	it("cleans a managed WebP after rollback trash without trusting the current library list", async () => {
		vi.doMock("../../mediaServer", () => ({
			getMediaServerBaseUrl: () => "http://127.0.0.1:1234",
			buildMediaUrl: (_base: string, file: string) => file,
		}));
		const manager = await import("./manager");
		const { trashLibraryProjects } = await import("./trashProjects");
		const project = path.join(await manager.getProjectsDir(), "Trash.recordly");
		const external = path.join(tempRoot, "External.recordly");
		const data = `data:image/webp;base64,${webpThumbnail().toString("base64")}`;
		const videoPath = path.join(tempRoot, "video.mp4");
		await fs.writeFile(videoPath, "video");
		await fs.writeFile(project, JSON.stringify({ version: 1, videoPath, editor: {} }));
		await fs.writeFile(external, "{}");
		const preview = await manager.readProjectPreview(project);
		const orphan = await manager.cacheProjectThumbnail(project, preview.revision!, data);
		const keep = await manager.saveProjectThumbnail(external, data);
		const sidecar = manager.getLegacyProjectThumbnailPath(external);
		await fs.writeFile(sidecar, "external PNG");
		// The old build knows only the PNG, so it reports success with the WebP still present.
		const deleted = await trashLibraryProjects([project], {
			list: async () => ({ entries: [{ path: project }] }),
			thumbnailPath: manager.getProjectThumbnailPath,
			trash: (file) => fs.unlink(file),
		});
		expect(deleted).toEqual({ deleted: [project], errors: [] });
		await expect(fs.readFile(orphan!)).resolves.toEqual(webpThumbnail());

		vi.resetModules();
		const reinstalled = await import("./manager");
		await reinstalled.pruneOrphanProjectThumbnails();
		await expect(fs.stat(orphan!)).rejects.toMatchObject({ code: "ENOENT" });
		await expect(fs.stat(`${orphan}.owner`)).rejects.toMatchObject({ code: "ENOENT" });
		await expect(fs.readFile(keep!)).resolves.toEqual(webpThumbnail());
		await expect(fs.readFile(sidecar, "utf8")).resolves.toBe("external PNG");
	});

	it("serializes publication and both prune unlinks under the same filesystem lock", async () => {
		const manager = await import("./manager");
		const project = path.join(tempRoot, "Republished.recordly");
		const data = `data:image/webp;base64,${webpThumbnail().toString("base64")}`;
		const [webp] = await manager.getProjectThumbnailPaths(project);
		const observed: string[] = [];
		const { rename, unlink } = fs;
		const checkKey = async (target: Parameters<typeof fs.unlink>[0]) => {
			if (target !== webp && target !== webp + ".owner") return;
			if ((await fs.lstat(webp + ".lock")).isDirectory()) observed.push(String(target));
		};
		const publish = vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
			await checkKey(to);
			return rename(from, to);
		});
		const prune = vi.spyOn(fs, "unlink").mockImplementation(async (file) => {
			await checkKey(file);
			return unlink(file);
		});
		try {
			await fs.writeFile(project, "{}");
			await manager.saveProjectThumbnail(project, data);
			await fs.unlink(project);
			await manager.pruneOrphanProjectThumbnails();
			expect(observed).toEqual([webp + ".owner", webp, webp, webp + ".owner"]);
			await expect(fs.stat(webp + ".lock")).rejects.toMatchObject({ code: "ENOENT" });
		} finally {
			publish.mockRestore();
			prune.mockRestore();
		}
	});

	it("rejects a previous project's WebP at a reused path and still uses the successor PNG", async () => {
		const manager = await import("./manager");
		const project = path.join(tempRoot, "Reused.recordly");
		const data = `data:image/webp;base64,${webpThumbnail().toString("base64")}`;
		await fs.writeFile(project, "first");
		await fs.utimes(project, 1700000000, 1700000000);
		const webp = await manager.saveProjectThumbnail(project, data);
		await fs.rename(project, project + ".old");
		await fs.writeFile(project, "other");
		await fs.utimes(project, 1700000000, 1700000000);
		await manager.pruneOrphanProjectThumbnails();
		await expect(fs.access(webp!)).resolves.toBeUndefined();
		expect(await manager.saveProjectThumbnail(project)).toBeNull();
		const png = await manager.saveProjectThumbnail(
			project,
			`data:image/png;base64,${pngThumbnail().toString("base64")}`,
		);
		expect((await manager.buildProjectLibraryEntry(project, tempRoot))?.thumbnailPath).toBe(
			png,
		);
	});

	it("does not relabel an old image when the final WebP rename fails", async () => {
		const manager = await import("./manager");
		const project = path.join(tempRoot, "Failed.recordly");
		const data = `data:image/webp;base64,${webpThumbnail().toString("base64")}`;
		await fs.writeFile(project, "first");
		const webp = await manager.saveProjectThumbnail(project, data);
		await fs.writeFile(project, "second");
		await fs.utimes(project, 1700000000, 1700000000);
		const rename = fs.rename;
		const fail = vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
			if (to === webp) throw new Error("locked image");
			return rename(from, to);
		});
		try {
			await expect(manager.saveProjectThumbnail(project, data)).rejects.toThrow(
				"locked image",
			);
		} finally {
			fail.mockRestore();
		}
		expect(await manager.saveProjectThumbnail(project)).toBeNull();
		await expect(manager.saveProjectThumbnail(project, data)).resolves.toBe(webp);
		expect(await manager.saveProjectThumbnail(project)).toBe(webp);
	});

	it("retains the owner if trashing the WebP fails, allowing the sweep to finish", async () => {
		const manager = await import("./manager");
		const { trashLibraryProjects } = await import("./trashProjects");
		const project = path.join(tempRoot, "Trash.recordly");
		await fs.writeFile(project, "{}");
		const webp = await manager.saveProjectThumbnail(
			project,
			`data:image/webp;base64,${webpThumbnail().toString("base64")}`,
		);
		const result = await trashLibraryProjects([project], {
			list: async () => ({ entries: [{ path: project }] }),
			thumbnailPath: manager.getProjectThumbnailPath,
			thumbnailPaths: manager.getProjectThumbnailPaths,
			trash: async (file) => {
				if (file === webp) throw Object.assign(new Error("locked"), { code: "EBUSY" });
				await fs.unlink(file);
			},
		});
		expect(result).toEqual({
			deleted: [project],
			errors: [`Could not trash project sidecar: ${webp}`],
		});
		await expect(fs.access(webp + ".owner")).resolves.toBeUndefined();
		await manager.pruneOrphanProjectThumbnails();
		await expect(fs.stat(webp!)).rejects.toMatchObject({ code: "ENOENT" });
		await expect(fs.stat(webp + ".owner")).rejects.toMatchObject({ code: "ENOENT" });
	});

	it("does not trash a replacement's preview at the same project path", async () => {
		const manager = await import("./manager");
		const { trashLibraryProjects } = await import("./trashProjects");
		const project = path.join(tempRoot, "Restored.recordly");
		const data = `data:image/webp;base64,${webpThumbnail().toString("base64")}`;
		await fs.writeFile(project, "first");
		const webp = await manager.saveProjectThumbnail(project, data);
		await trashLibraryProjects([project], {
			list: async () => ({ entries: [{ path: project }] }),
			thumbnailPath: manager.getProjectThumbnailPath,
			thumbnailPaths: manager.getProjectThumbnailPaths,
			trash: async (file) => {
				await fs.unlink(file);
				if (file !== project) return;
				await fs.writeFile(project, "replacement");
				await manager.saveProjectThumbnail(project, data);
			},
		});
		expect(await manager.saveProjectThumbnail(project)).toBe(webp);
	});

	it("keeps caches on offline or replaced volumes and ignores forged ownership", async () => {
		const manager = await import("./manager");
		const dir = path.join(tempRoot, "mounted");
		await fs.mkdir(dir);
		const project = path.join(dir, "Portable.recordly");
		await fs.writeFile(project, "{}");
		const data = `data:image/webp;base64,${webpThumbnail().toString("base64")}`;
		const keep = await manager.saveProjectThumbnail(project, data);
		const other = await manager.saveProjectThumbnail(
			path.join(tempRoot, "Missing.recordly"),
			data,
		);
		await fs.rename(dir, `${dir}-offline`);
		await manager.pruneOrphanProjectThumbnails();
		await expect(fs.readFile(keep!)).resolves.toEqual(webpThumbnail());
		await fs.mkdir(dir);
		await manager.pruneOrphanProjectThumbnails();
		await expect(fs.readFile(keep!)).resolves.toEqual(webpThumbnail());
		const forged = await manager.saveProjectThumbnail(
			path.join(tempRoot, "Other.recordly"),
			data,
		);
		await fs.copyFile(`${forged}.owner`, `${keep}.owner`);
		await manager.pruneOrphanProjectThumbnails();
		await expect(fs.readFile(keep!)).resolves.toEqual(webpThumbnail());
		await expect(fs.stat(other!)).rejects.toMatchObject({ code: "ENOENT" });
		await expect(fs.stat(forged!)).rejects.toMatchObject({ code: "ENOENT" });
	});

	it("skips a project restored during cleanup, and caches without an owner", async () => {
		const manager = await import("./manager");
		const project = path.join(tempRoot, "Restored.recordly");
		const data = `data:image/webp;base64,${webpThumbnail().toString("base64")}`;
		const webp = await manager.saveProjectThumbnail(project, data);
		const lstat = fs.lstat;
		const probe = vi.spyOn(fs, "lstat").mockImplementation(async (file, options) => {
			if (file === webp) await fs.writeFile(project, "{}");
			return lstat(file, options);
		});
		try {
			await manager.pruneOrphanProjectThumbnails();
		} finally {
			probe.mockRestore();
		}
		await expect(fs.readFile(project, "utf8")).resolves.toBe("{}");
		await expect(fs.readFile(webp!)).resolves.toEqual(webpThumbnail());
		await fs.unlink(project);
		await fs.unlink(`${webp}.owner`);
		await manager.pruneOrphanProjectThumbnails();
		await expect(fs.readFile(webp!)).resolves.toEqual(webpThumbnail());
	});

	it("does not follow a linked thumbnail or cache directory during cleanup", async () => {
		const manager = await import("./manager");
		const data = `data:image/webp;base64,${webpThumbnail().toString("base64")}`;
		const webp = await manager.saveProjectThumbnail(path.join(tempRoot, "Old.recordly"), data);
		const victim = path.join(tempRoot, "unrelated");
		await fs.rename(webp!, victim);
		try {
			await fs.symlink(victim, webp!);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "EPERM") return;
			throw error;
		}
		await manager.pruneOrphanProjectThumbnails();
		expect((await fs.lstat(webp!)).isSymbolicLink()).toBe(true);
		await fs.unlink(webp!);
		await fs.rename(victim, webp!);
		const dir = path.dirname(webp!);
		await fs.rename(dir, `${dir}-moved`);
		await fs.symlink(`${dir}-moved`, dir, "junction");
		await manager.pruneOrphanProjectThumbnails();
		await expect(fs.readFile(webp!)).resolves.toEqual(webpThumbnail());
	});

	it("prefers a valid WebP cache while retaining the legacy PNG fallback", async () => {
		vi.doMock("../../mediaServer", () => ({
			getMediaServerBaseUrl: () => "http://127.0.0.1:1234",
			buildMediaUrl: (_base: string, file: string) => file,
		}));
		const manager = await import("./manager");
		const projects = await manager.getProjectsDir();
		const source = path.join(tempRoot, "cached-video.mp4");
		await fs.writeFile(source, "video");
		const project = path.join(projects, "mixed.recordly");
		await fs.writeFile(project, JSON.stringify({ version: 1, videoPath: source, editor: {} }));

		const png = pngThumbnail();
		const legacy = await manager.saveProjectThumbnail(
			project,
			`data:image/png;base64,${png.toString("base64")}`,
		);
		const findThumbnail = async () =>
			(await manager.buildProjectLibraryEntry(project, projects))?.thumbnailPath;
		expect(await findThumbnail()).toBe(legacy);

		const webp = webpThumbnail();
		const preview = await manager.readProjectPreview(project);
		const webpUrl = `data:image/webp;base64,${webp.toString("base64")}`;
		const cached = await manager.cacheProjectThumbnail(project, preview.revision!, webpUrl);
		expect(cached).toMatch(/\.webp$/);
		expect(await findThumbnail()).toBe(cached);
		await expect(fs.readFile(cached!)).resolves.toEqual(webp);
		await expect(fs.access(legacy!)).resolves.toBeUndefined();

		webp.writeUInt16LE(320, 26);
		await expect(
			manager.saveProjectThumbnail(
				project,
				`data:image/webp;base64,${webp.toString("base64")}`,
			),
		).rejects.toThrow("Invalid WebP");
		await fs.writeFile(cached!, webp);
		expect(await findThumbnail()).toBe(legacy);
	});

	// Rename intentionally returns before WebP cleanup. Its lock retries can still
	// create a directory after the orphan sweep and race removal of the test root.
	async function trackThumbnailCleanup() {
		const cleanup = vi.spyOn(await import("./thumbnailOwnership"), "removeThumbnail");
		return async () => {
			const tasks = cleanup.mock.results.map((result) => result.value);
			cleanup.mockRestore();
			await Promise.allSettled(tasks);
		};
	}

	it.each([
		"managed PNG",
		"legacy PNG",
	])("keeps a %s preview readable after renaming a project", async (kind) => {
		const manager = await import("./manager");
		const { renameLibraryProject } = await import("./renameLibraryProject");
		const projects = await manager.getProjectsDir();
		const source = path.join(projects, "Original.recordly");
		const target = path.join(projects, "Renamed.recordly");
		await fs.writeFile(
			source,
			JSON.stringify({ version: 1, videoPath: "video.mp4", editor: {} }),
		);
		const managed = await manager.saveProjectThumbnail(
			source,
			`data:image/png;base64,${pngThumbnail().toString("base64")}`,
		);
		if (kind === "legacy PNG")
			await fs.rename(managed!, manager.getLegacyProjectThumbnailPath(source));
		// A leftover WebP for the new name must not shadow the relocated PNG.
		await manager.saveProjectThumbnail(
			target,
			`data:image/webp;base64,${webpThumbnail().toString("base64")}`,
		);

		const waitForCleanup = await trackThumbnailCleanup();
		try {
			await renameLibraryProject(
				source,
				"Renamed",
				[source],
				() => [],
				manager.getProjectThumbnailPaths,
			);
		} finally {
			await waitForCleanup();
		}
		expect((await manager.buildProjectLibraryEntry(target, projects))?.thumbnailPath).toBe(
			await manager.getProjectThumbnailPath(target),
		);
	});

	it("renames with both WebP keys locked and lets Home regenerate the target preview", async () => {
		vi.doMock("../../mediaServer", () => ({
			getMediaServerBaseUrl: () => "http://127.0.0.1:1234",
			buildMediaUrl: (_base: string, file: string) => file,
		}));
		const { lock } = await import("proper-lockfile");
		const manager = await import("./manager");
		const { renameLibraryProject } = await import("./renameLibraryProject");
		const projects = await manager.getProjectsDir();
		const source = path.join(projects, "Original.recordly");
		const target = path.join(projects, "Renamed.recordly");
		const videoPath = path.join(tempRoot, "video.mp4");
		const project = JSON.stringify({ version: 1, videoPath, editor: {} });
		await fs.writeFile(videoPath, "video");
		await fs.writeFile(source, project);
		const data = `data:image/webp;base64,${webpThumbnail().toString("base64")}`;
		const [sourceWebp] = await manager.getProjectThumbnailPaths(source);
		const [targetWebp] = await manager.getProjectThumbnailPaths(target);
		await manager.saveProjectThumbnail(source, data);
		const unlockSource = await lock(sourceWebp, { realpath: false });
		const unlockTarget = await lock(targetWebp, { realpath: false });
		const waitForCleanup = await trackThumbnailCleanup();
		try {
			await expect(
				renameLibraryProject(
					source,
					"Renamed",
					[source],
					() => [],
					manager.getProjectThumbnailPaths,
				),
			).resolves.toBe(target);
			await expect(fs.readFile(target, "utf8")).resolves.toBe(project);
			await expect(fs.stat(source)).rejects.toMatchObject({ code: "ENOENT" });
			await expect(fs.stat(targetWebp)).rejects.toMatchObject({ code: "ENOENT" });
			await expect(fs.stat(targetWebp + ".owner")).rejects.toMatchObject({ code: "ENOENT" });
			// Rename did not circumvent the lock to retire the previous WebP.
			await expect(fs.access(sourceWebp + ".owner")).resolves.toBeUndefined();
		} finally {
			await unlockTarget();
			await unlockSource();
			await waitForCleanup();
		}
		await manager.pruneOrphanProjectThumbnails();
		await expect(fs.stat(sourceWebp + ".owner")).rejects.toMatchObject({ code: "ENOENT" });
		const entry = await manager.buildProjectLibraryEntry(target, projects);
		expect(entry?.thumbnailPath).toBeNull();
		const preview = await manager.readProjectPreview(target);
		await expect(manager.cacheProjectThumbnail(target, preview.revision!, data)).resolves.toBe(
			targetWebp,
		);
		expect((await manager.buildProjectLibraryEntry(target, projects))?.thumbnailPath).toBe(
			targetWebp,
		);
	});

	it("preserves an existing project thumbnail when no replacement is provided", async () => {
		const projectPath = path.join(tempRoot, "Projects", "demo.recordly");
		const header = Buffer.alloc(45);
		Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(header);
		header.write("IHDR", 12);
		header.writeUInt32BE(640, 16);
		header.writeUInt32BE(480, 20);
		const thumbnailDataUrl = `data:image/png;base64,${header.toString("base64")}`;
		await fs.mkdir(path.dirname(projectPath), { recursive: true });

		const { getProjectThumbnailPath, saveProjectThumbnail } = await import("./manager");
		const thumbnailPath = await getProjectThumbnailPath(projectPath);

		await saveProjectThumbnail(projectPath, thumbnailDataUrl);
		const saved = await fs.readFile(thumbnailPath);
		await saveProjectThumbnail(projectPath, undefined);

		await expect(fs.readFile(thumbnailPath)).resolves.toEqual(saved);
		const { hasFreshProjectThumbnail } = await import("./thumbnailFreshness");
		await expect(hasFreshProjectThumbnail(thumbnailPath, 0)).resolves.toBe(true);
	});

	it("stores new previews outside an external project's folder and uses a fresh legacy preview without rewriting it", async () => {
		const manager = await import("./manager");
		const external = path.join(tempRoot, "ExternalProjects");
		await fs.mkdir(external);
		const projectPath = path.join(external, "only.recordly");
		await fs.writeFile(
			projectPath,
			JSON.stringify({ version: 1, videoPath: "video.mp4", editor: {} }),
		);
		const header = Buffer.alloc(45);
		Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(header);
		header.write("IHDR", 12);
		header.writeUInt32BE(640, 16);
		header.writeUInt32BE(480, 20);
		const dataUrl = `data:image/png;base64,${header.toString("base64")}`;
		const cached = await manager.saveProjectThumbnail(projectPath, dataUrl);
		expect(cached).toContain(path.join(userDataPath, "project-thumbnails"));
		expect(await fs.readdir(external)).toEqual(["only.recordly"]);
		expect((await manager.buildProjectLibraryEntry(projectPath, external))?.thumbnailPath).toBe(
			cached,
		);
		const legacy = manager.getLegacyProjectThumbnailPath(projectPath);
		await fs.rename(cached!, legacy);
		const before = await fs.stat(legacy);
		expect((await manager.buildProjectLibraryEntry(projectPath, external))?.thumbnailPath).toBe(
			legacy,
		);
		expect((await fs.stat(legacy)).mtimeMs).toBe(before.mtimeMs);
		await expect(
			fs.access(await manager.getProjectThumbnailPath(projectPath)),
		).rejects.toMatchObject({ code: "ENOENT" });
	});

	it("approves only a listed external project's current regular thumbnail for media transport", async () => {
		const manager = await import("./manager");
		const external = path.join(tempRoot, "ExternalProjects");
		await fs.mkdir(external);
		const projectPath = path.join(external, "cat.recordly");
		await fs.writeFile(
			projectPath,
			JSON.stringify({ version: 1, videoPath: "video.mp4", editor: {} }),
		);
		const header = Buffer.alloc(45);
		Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(header);
		header.write("IHDR", 12);
		header.writeUInt32BE(640, 16);
		header.writeUInt32BE(480, 20);
		const thumbnail = manager.getLegacyProjectThumbnailPath(projectPath);
		const { encodeComposedThumbnail } = await import("./composedThumbnail");
		await fs.writeFile(
			thumbnail,
			encodeComposedThumbnail(`data:image/png;base64,${header.toString("base64")}`),
		);
		const sibling = path.join(external, "private.png");
		await fs.writeFile(sibling, "private");
		await expect(manager.isAllowedLocalMediaPath(thumbnail)).resolves.toBe(false);
		await manager.saveRecentProjectPaths([projectPath]);
		const { entries } = await manager.listProjectLibraryEntries();
		expect(entries.find((entry) => entry.path === projectPath)?.thumbnailPath).toBe(thumbnail);
		await expect(manager.resolveApprovedLocalMediaPath(thumbnail)).resolves.toBe(
			await fs.realpath(thumbnail),
		);
		await expect(manager.isAllowedLocalMediaPath(sibling)).resolves.toBe(false);
		await expect(manager.isAllowedLocalMediaPath(external)).resolves.toBe(false);
	});

	it("does not approve linked or obsolete external thumbnail sidecars", async () => {
		const manager = await import("./manager");
		const external = path.join(tempRoot, "ExternalProjects");
		await fs.mkdir(external);
		const projectPath = path.join(external, "cat.recordly");
		await fs.writeFile(
			projectPath,
			JSON.stringify({ version: 1, videoPath: "video.mp4", editor: {} }),
		);
		const header = Buffer.alloc(45);
		Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(header);
		header.write("IHDR", 12);
		header.writeUInt32BE(640, 16);
		header.writeUInt32BE(480, 20);
		const thumbnail = manager.getLegacyProjectThumbnailPath(projectPath);
		await fs.writeFile(thumbnail, header);
		await manager.saveRecentProjectPaths([projectPath]);
		expect((await manager.listProjectLibraryEntries()).entries[0]?.thumbnailPath).toBeNull();
		await expect(manager.isAllowedLocalMediaPath(thumbnail)).resolves.toBe(false);
		const targetProject = path.join(external, "unlisted.recordly");
		await manager.saveProjectThumbnail(
			targetProject,
			`data:image/png;base64,${header.toString("base64")}`,
		);
		const target = manager.getLegacyProjectThumbnailPath(targetProject);
		await fs.copyFile(await manager.getProjectThumbnailPath(targetProject), target);
		await fs.rm(thumbnail);
		try {
			await fs.symlink(target, thumbnail);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "EPERM") return;
			throw error;
		}
		expect((await manager.listProjectLibraryEntries()).entries[0]?.thumbnailPath).toBeNull();
		await expect(manager.isAllowedLocalMediaPath(target)).resolves.toBe(false);
		await expect(manager.isAllowedLocalMediaPath(thumbnail)).resolves.toBe(false);
	});

	it("distinguishes missing recordings from denied or failed access without changing the active project", async () => {
		const { resolveProjectMediaSources } = await import("./manager");
		const state = await import("../state");
		state.setCurrentProjectPath("active.recordly");
		state.setCurrentVideoPath("active.mp4");
		const access = vi.spyOn(fs, "access");
		try {
			for (const code of ["ENOENT", "EACCES", "EPERM", "EIO"]) {
				access.mockRejectedValueOnce(
					Object.assign(new Error(`${code}: cannot access file`), { code }),
				);
				const result = await resolveProjectMediaSources({
					videoPath: path.join(tempRoot, "video.mp4"),
				});
				expect(result.success).toBe(false);
				if (!result.success) {
					expect(result.message).toContain(
						code === "ENOENT" ? "Project video file not found" : code,
					);
					if (code !== "ENOENT") expect(result.message).not.toContain("not found");
				}
			}
			expect(state.currentProjectPath).toBe("active.recordly");
			expect(state.currentVideoPath).toBe("active.mp4");
		} finally {
			access.mockRestore();
		}
	});

	it("loads project files that start with a UTF-8 byte order mark", async () => {
		const videoPath = path.join(tempPath, "recording.mp4");
		const projectPath = path.join(tempPath, "recording.recordly");
		await fs.writeFile(videoPath, "test-video");
		await fs.writeFile(
			projectPath,
			`\uFEFF${JSON.stringify({
				version: 1,
				videoPath,
				editor: {},
			})}`,
			"utf-8",
		);

		const { loadProjectFromPath } = await import("./manager");

		const result = await loadProjectFromPath(projectPath);
		expect(result.success).toBe(true);
		expect(result.path).toBe(projectPath);
		expect(result.project).toMatchObject({ videoPath });
	});

	it("rejects an MCP target swapped for a symlink after admission while allowing interactive links", async () => {
		const { getProjectsDir, loadProjectFromPath } = await import("./manager");
		const { checkAgentProject } = await import("../../agentProjectAccess");
		const { writeProjectFileAtomically } = await import("./atomicSave");
		const root = await getProjectsDir();
		const name = "Demo.recordly";
		const file = path.join(root, name);
		const outside = path.join(tempPath, "Outside.recordly");
		const videoPath = path.join(tempPath, "video.mp4");
		await fs.writeFile(videoPath, "video");
		const contents = JSON.stringify({ version: 1, videoPath, editor: {} });
		await fs.writeFile(outside, contents);
		await writeProjectFileAtomically(file, contents);
		await writeProjectFileAtomically(file, contents);
		expect((await loadProjectFromPath(outside, undefined, "agent")).success).toBe(false);
		for (const request of [
			{ kind: "open", name },
			{ kind: "edit", edit: { action: "open", name } },
		]) {
			expect(await checkAgentProject(root, request, null)).toBe(true);
		}
		await fs.unlink(file);
		try {
			await fs.symlink(outside, file);
		} catch (error) {
			if (process.platform === "win32" && (error as NodeJS.ErrnoException).code === "EPERM")
				return;
			throw error;
		}
		// Even a previously saved recovery generation cannot bypass this rejection.
		expect((await loadProjectFromPath(file, undefined, "agent")).success).toBe(false);
		expect((await loadProjectFromPath(file)).success).toBe(true);
	});

	it("rejects an agent open that would approve an external recording without user selection", async () => {
		const { getProjectsDir, loadProjectFromPath } = await import("./manager");
		const project = path.join(await getProjectsDir(), "outside.recordly");
		const videoPath = path.join(tempRoot, "outside.mp4");
		await fs.writeFile(videoPath, "video");
		await fs.writeFile(project, JSON.stringify({ version: 1, videoPath, editor: {} }));
		expect((await loadProjectFromPath(project, undefined, "agent")).success).toBe(false);
		expect((await loadProjectFromPath(project)).success).toBe(true);
	});
	it("skips missing optional audio but rejects local wallpaper paths outside the connected folders", async () => {
		const { getProjectsDir, loadProjectFromPath } = await import("./manager");
		const root = await getProjectsDir();
		const file = path.join(root, "test.recordly");
		const videoPath = path.join(root, "video.mp4");
		const wallpaper = path.join(tempPath, "private.jpg");
		await fs.writeFile(videoPath, "video");
		await fs.writeFile(wallpaper, "image");
		const editor = { audioRegions: [{ audioPath: path.join(tempPath, "missing.wav") }] };
		await fs.writeFile(file, JSON.stringify({ version: 1, videoPath, editor }));
		expect((await loadProjectFromPath(file, undefined, "agent")).success).toBe(true);
		await fs.writeFile(
			file,
			JSON.stringify({ version: 1, videoPath, editor: { ...editor, wallpaper } }),
		);
		expect((await loadProjectFromPath(file, undefined, "agent")).success).toBe(false);
	});
	it("loads a valid managed recovery generation without changing the damaged document", async () => {
		const { getProjectsDir, loadProjectFromPath } = await import("./manager");
		const { getProjectBackupPath, writeProjectFileAtomically } = await import("./atomicSave");
		const videoPath = path.join(await getProjectsDir(), "..", "recover-video.mp4");
		const projectPath = path.join(await getProjectsDir(), "recover.recordly");
		const contents = JSON.stringify({ version: 1, videoPath, editor: { wallpaper: "red" } });
		await fs.writeFile(videoPath, "video");
		await writeProjectFileAtomically(projectPath, contents);
		await writeProjectFileAtomically(projectPath, contents);
		expect(await getProjectBackupPath(projectPath)).toContain(
			path.join(userDataPath, "project-recovery"),
		);
		await fs.writeFile(projectPath, "damaged");
		await expect(loadProjectFromPath(projectPath, undefined, "agent")).resolves.toMatchObject({
			success: true,
			recovered: true,
		});
		const result = await loadProjectFromPath(projectPath);
		expect(result.success).toBe(true);
		expect(result.recovered).toBe(true);
		expect(result.project).toMatchObject({ editor: { wallpaper: "red" } });
		expect(await fs.readFile(projectPath, "utf-8")).toBe("damaged");

		const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
		vi.stubEnv("RECORDLY_SMOKE_EXPORT_PROJECT", projectPath);
		try {
			expect((await loadProjectFromPath(projectPath)).recovered).toBe(true);
			expect(warning).toHaveBeenCalledWith(
				expect.stringContaining("previous saved version"),
				projectPath,
			);
		} finally {
			vi.unstubAllEnvs();
			warning.mockRestore();
		}
	});

	it("rejects invalid project payloads before approving media paths", async () => {
		const downloadsPath = path.join(tempRoot, "Downloads");
		const videoPath = path.join(downloadsPath, "recording.mp4");
		const projectPath = path.join(tempPath, "invalid.recordly");
		await fs.mkdir(downloadsPath, { recursive: true });
		await fs.writeFile(videoPath, "test-video");
		await fs.writeFile(
			projectPath,
			JSON.stringify({
				videoPath,
				editor: {},
			}),
			"utf-8",
		);

		const { loadProjectFromPath, resolveApprovedLocalMediaPath } = await import("./manager");

		const result = await loadProjectFromPath(projectPath);
		expect(result.success).toBe(false);
		expect(result.message).toBe("Invalid project file format");
		await expect(resolveApprovedLocalMediaPath(videoPath)).resolves.toBeNull();
	});

	it.each([
		"editor",
		"history",
	])("approves %s audio paths when loading a project", async (location) => {
		const downloadsPath = path.join(tempRoot, "Downloads");
		const videoPath = path.join(tempPath, "recording.mp4");
		const audioPath = path.join(downloadsPath, "music.ogg");
		const projectPath = path.join(tempPath, "recording.recordly");
		await fs.mkdir(downloadsPath, { recursive: true });
		await fs.writeFile(videoPath, "test-video");
		await fs.writeFile(audioPath, "test-audio");
		await fs.writeFile(
			projectPath,
			JSON.stringify({
				version: 1,
				videoPath,
				editor: {
					audioRegions:
						location === "editor"
							? [{ id: "a1", startMs: 0, endMs: 1000, audioPath, volume: 1 }]
							: [],
				},
				...(location === "history"
					? { history: { version: 1, values: [null, {}, { audioPath }] } }
					: {}),
			}),
			"utf-8",
		);

		const { loadProjectFromPath, resolveApprovedLocalMediaPath } = await import("./manager");
		const resolvedAudioPath = await fs.realpath(audioPath);

		const result = await loadProjectFromPath(projectPath);
		expect(result.success).toBe(true);
		await expect(resolveApprovedLocalMediaPath(audioPath)).resolves.toBe(resolvedAudioPath);
	});
	it("leaves missing previews to the composed renderer without decoding a source-only frame", async () => {
		const generate = vi.fn();
		vi.doMock("./firstFrameThumbnail", () => ({ createProjectFirstFrameThumbnail: generate }));
		const manager = await import("./manager");
		const source = path.join(tempRoot, "source.mp4");
		const projectPath = path.join(tempRoot, "padded.recordly");
		await fs.writeFile(source, "video");
		await fs.writeFile(
			projectPath,
			JSON.stringify({ version: 2, videoPath: source, editor: {} }),
		);
		const ready = vi.fn();
		const entry = await manager.buildProjectLibraryEntry(projectPath, tempRoot, ready);
		expect(entry?.thumbnailPath).toBeNull();
		expect(generate).not.toHaveBeenCalled();
		expect(ready).not.toHaveBeenCalled();
	});

	it("replaces a thumbnail symlink without overwriting its target", async () => {
		vi.doMock("./firstFrameThumbnail", () => ({
			createProjectFirstFrameThumbnail: vi.fn().mockResolvedValue(Buffer.from("new poster")),
		}));
		const manager = await import("./manager");
		const source = path.join(tempRoot, "source.mp4");
		const projectPath = path.join(tempRoot, "linked.recordly");
		const target = path.join(tempRoot, "private.txt");
		await fs.writeFile(source, "video");
		await fs.writeFile(
			projectPath,
			JSON.stringify({ version: 2, videoPath: source, editor: {} }),
		);
		await fs.writeFile(target, "must remain intact");
		const thumbnail = await manager.getProjectThumbnailPath(projectPath);
		await fs.mkdir(path.dirname(thumbnail), { recursive: true });
		try {
			await fs.symlink(target, thumbnail);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "EPERM") return;
			throw error;
		}
		await manager.refreshProjectThumbnail(projectPath, await fs.stat(projectPath));
		expect(await fs.readFile(target, "utf8")).toBe("must remain intact");
		expect((await fs.lstat(thumbnail)).isSymbolicLink()).toBe(false);
		expect(await fs.readFile(thumbnail, "utf8")).toBe("new poster");
	});

	it("discards a thumbnail when the project changes during decoding", async () => {
		let release!: (data: Buffer) => void;
		const pending = new Promise<Buffer>((resolve) => {
			release = resolve;
		});
		const generate = vi.fn(() => pending);
		vi.doMock("./firstFrameThumbnail", () => ({ createProjectFirstFrameThumbnail: generate }));
		const manager = await import("./manager");
		const source = path.join(tempRoot, "source.mp4");
		const projectPath = path.join(tempRoot, "edited.recordly");
		await fs.writeFile(source, "video");
		await fs.writeFile(
			projectPath,
			JSON.stringify({ version: 2, videoPath: source, editor: {} }),
		);
		const task = manager.refreshProjectThumbnail(projectPath, await fs.stat(projectPath));
		await vi.waitFor(() => expect(generate).toHaveBeenCalled());
		await fs.appendFile(projectPath, " ");
		release(Buffer.from("obsolete poster"));
		expect(await task).toBeNull();
		await expect(
			fs.stat(await manager.getProjectThumbnailPath(projectPath)),
		).rejects.toMatchObject({
			code: "ENOENT",
		});
	});

	it("preserves a valid legacy generation when a direct save finds an invalid project object", async () => {
		await import("./manager");
		const { getProjectBackupPath, getLegacyProjectBackupPath, writeProjectFileAtomically } =
			await import("./atomicSave");
		const projectPath = path.join(tempRoot, "damaged.recordly");
		const previous = JSON.stringify({ version: 2, videoPath: "/previous.mp4", editor: {} });
		const next = JSON.stringify({ version: 2, videoPath: "/next.mp4", editor: {} });
		await fs.writeFile(projectPath, "{}");
		await fs.writeFile(getLegacyProjectBackupPath(projectPath), previous);
		await writeProjectFileAtomically(projectPath, next);
		expect(await fs.readFile(projectPath, "utf-8")).toBe(next);
		expect(await fs.readFile(await getProjectBackupPath(projectPath), "utf-8")).toBe(previous);
		await expect(fs.access(getLegacyProjectBackupPath(projectPath))).rejects.toMatchObject({
			code: "ENOENT",
		});
	});

	it("shares a managed thumbnail identity across parent aliases and retains old hashed caches", async () => {
		const manager = await import("./manager");
		const actualDirectory = path.join(tempRoot, "actual");
		const aliasDirectory = path.join(tempRoot, "alias");
		await fs.mkdir(actualDirectory);
		await fs.symlink(
			actualDirectory,
			aliasDirectory,
			process.platform === "win32" ? "junction" : "dir",
		);
		const actualProject = path.join(actualDirectory, "demo.recordly");
		const aliasProject = path.join(aliasDirectory, "demo.recordly");
		expect(await manager.getProjectThumbnailPath(aliasProject)).toBe(
			await manager.getProjectThumbnailPath(actualProject),
		);
		const { createHash } = await import("node:crypto");
		const oldKey = process.platform === "win32" ? actualProject.toLowerCase() : actualProject;
		const oldCache = path.join(
			userDataPath,
			"project-thumbnails",
			`${createHash("sha256").update(oldKey).digest("hex")}.png`,
		);
		expect(await manager.getProjectThumbnailPaths(actualProject)).toContain(oldCache);
	});

	it.skipIf(process.platform === "win32")(
		"does not approve a replacement symlink target after validating its previous target",
		async () => {
			const manager = await import("./manager");
			const { approvedLocalReadPaths } = await import("../state");
			const approvedTarget = path.join(tempRoot, "approved.mp4");
			const replacementTarget = path.join(tempRoot, "unapproved.mp4");
			const alias = path.join(tempPath, "changing.mp4");
			await fs.writeFile(approvedTarget, "approved recording");
			await fs.writeFile(replacementTarget, "private recording");
			await fs.symlink(approvedTarget, alias);
			await manager.rememberApprovedLocalReadPath(approvedTarget);
			const canonicalApproved = await fs.realpath(approvedTarget);
			const canonicalReplacement = await fs.realpath(replacementTarget);
			const originalRealpath = fs.realpath.bind(fs);
			const resolve = vi.spyOn(fs, "realpath").mockImplementationOnce(async (value) => {
				const previous = await originalRealpath(value);
				await fs.unlink(alias);
				await fs.symlink(replacementTarget, alias);
				return previous;
			});
			try {
				expect(await manager.resolveApprovedLocalMediaPath(alias)).toBe(canonicalApproved);
				expect(approvedLocalReadPaths.has(alias)).toBe(true);
				expect(approvedLocalReadPaths.has(approvedTarget)).toBe(true);
				expect(approvedLocalReadPaths.has(canonicalReplacement)).toBe(false);
				expect(manager.isAllowedLocalReadPath(alias)).toBe(false);
			} finally {
				resolve.mockRestore();
			}
		},
	);
});
