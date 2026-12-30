import { expect, test } from "@playwright/test";
import { installDesktopBridge, installDesktopBridgeOverrides } from "./bridge";
import { openHud } from "./hud";

for (const actions of [["Escape"], ["Hide HUD"], ["Escape", "Escape"], ["Hide HUD", "Escape"]]) {
	const title = `${actions.join(" then ")} cancels pending capture before hiding the launcher`;
	test(title, async ({ page }) => {
		await installDesktopBridge(page);
		await installDesktopBridgeOverrides(page, () => {
			const api = window.electronAPI;
			const reserve = api.reserveRecordingSession;
			api.reserveRecordingSession = async () => {
				document.documentElement.dataset.reserving = "true";
				await new Promise<void>((resolve) =>
					window.addEventListener("finish-reservation", () => resolve(), { once: true }),
				);
				return reserve();
			};
			api.releaseRecordingStartup = () => {
				document.documentElement.dataset.released = "true";
			};
			api.hudOverlayHide = () => {
				const { dataset } = document.documentElement;
				dataset.hiddenAfterRelease = String(dataset.released === "true");
				dataset.hides = String(Number(dataset.hides ?? 0) + 1);
			};
		});
		await openHud(page);
		const html = page.locator("html");
		await page.getByRole("button", { name: "Record", exact: true }).click();
		await expect(html).toHaveAttribute("data-reserving", "true");
		for (const action of actions) {
			if (action === "Escape") await page.keyboard.press("Escape");
			else await page.getByRole("button", { name: "Hide HUD" }).click();
			await expect(html).not.toHaveAttribute("data-hides");
		}
		await page.evaluate(() => dispatchEvent(new Event("finish-reservation")));
		await expect(html).toHaveAttribute("data-hidden-after-release", "true");
		await expect(html).toHaveAttribute("data-hides", "1");
	});
}

test("Hide HUD retries a failed startup discard before leaving the launcher", async ({ page }) => {
	await installDesktopBridge(page);
	await installDesktopBridgeOverrides(page, () => {
		const data = () => document.documentElement.dataset;
		const api = window.electronAPI;
		api.getCountdownDelay = async () => ({ success: true, delay: 0 });
		api.startNativeScreenRecording = async () => {
			data().warmingUp = "true";
			await new Promise<void>((resolve) =>
				window.addEventListener("release-native-start", () => resolve(), { once: true }),
			);
			return { success: true };
		};
		api.cancelCountdown = async () => {
			window.dispatchEvent(new Event("release-native-start"));
			return { success: true };
		};
		api.stopNativeScreenRecording = async () => {
			if (!data().allowStop) return { success: false, error: "Capture is busy" };
			data().stopped = "true";
			return { success: true, path: "/pending.mp4" };
		};
		api.deleteRecordingFile = async (path) => {
			if (!data().allowDelete) return { success: false, error: "File is locked" };
			data().deleted = path;
			return { success: true };
		};
		api.releaseRecordingStartup = () => {
			data().releases = String(Number(data().releases ?? 0) + 1);
		};
		api.hudOverlayHide = () => {
			data().hiddenAfterDelete = data().deleted ?? "too soon";
		};
	});
	await openHud(page);
	const html = page.locator("html");
	const hide = page.getByRole("button", { name: "Hide HUD" });
	const record = page.getByRole("button", { name: "Record", exact: true });
	await record.click();
	await expect(html).toHaveAttribute("data-warming-up", "true");
	await hide.click();
	await expect(html).toHaveAttribute("data-releases", "1");
	await expect(html).not.toHaveAttribute("data-hidden-after-delete");
	await page.keyboard.press("Escape");
	await html.evaluate((el) => {
		el.dataset.allowStop = "true";
	});
	await hide.click();
	await expect(html).toHaveAttribute("data-stopped", "true");
	await expect(html).not.toHaveAttribute("data-hidden-after-delete");
	// A failed new start advances the generation while the same file remains locked.
	const failedStart = page.waitForEvent("dialog").then(async (dialog) => {
		await dialog.dismiss();
		return dialog.message();
	});
	await record.click();
	expect(await failedStart).toContain("File is locked");
	await expect(html).toHaveAttribute("data-releases", "2");
	await html.evaluate((el) => {
		el.dataset.allowDelete = "true";
	});
	await hide.click();
	await expect(html).toHaveAttribute("data-hidden-after-delete", "/pending.mp4");
});

test("Hide HUD retries a failed stop after the countdown window cancels", async ({ page }) => {
	await installDesktopBridge(page);
	await installDesktopBridgeOverrides(page, () => {
		const api = window.electronAPI;
		const data = () => document.documentElement.dataset;
		api.getCountdownDelay = async () => ({ success: true, delay: 3 });
		api.startNativeScreenRecording = async () => ({ success: true });
		api.pauseNativeScreenRecording = async () => ({ success: true });
		// The countdown window cancels independently of the launcher's Hide action.
		api.startCountdown = async () => ({ success: false, cancelled: true });
		api.stopNativeScreenRecording = async () => {
			if (!data().released) {
				data().stopFailed = "true";
				return { success: false, error: "Capture is busy" };
			}
			return { success: true, path: "/cancelled.mp4" };
		};
		api.releaseRecordingStartup = () => {
			data().released = "true";
		};
		api.deleteRecordingFile = async (path) => {
			data().deleted = path;
			return { success: true };
		};
		api.hudOverlayHide = () => {
			data().hiddenAfterDelete = data().deleted ?? "too soon";
		};
	});
	await openHud(page);
	const html = page.locator("html");
	await page.getByRole("button", { name: "Record", exact: true }).click();
	await expect(html).toHaveAttribute("data-stop-failed", "true");
	await expect(html).toHaveAttribute("data-released", "true");
	await page.getByRole("button", { name: "Hide HUD" }).click();
	await expect(html).toHaveAttribute("data-hidden-after-delete", "/cancelled.mp4");
});

for (const resource of ["microphone", "cursor"] as const) {
	test(`changing source during startup releases the ${resource} before picking`, async ({
		page,
	}) => {
		await installDesktopBridge(page);
		function configureCapture(resource: "microphone" | "cursor") {
			let releaseCapture!: () => void;
			const capturePending = new Promise<void>((resolve) => {
				releaseCapture = resolve;
			});
			const track = {
				kind: resource === "microphone" ? "audio" : "video",
				stop: () => {
					document.documentElement.dataset.trackStopped = "true";
				},
				getSettings: () => ({ width: 1920, height: 1080, frameRate: 30 }),
				applyConstraints: async () => undefined,
			};
			const mediaStream = {
				getTracks: () => [track],
				getAudioTracks: () => (resource === "microphone" ? [track] : []),
				getVideoTracks: () => (resource === "cursor" ? [track] : []),
			};
			Object.defineProperties(navigator.mediaDevices, {
				getUserMedia: {
					value: async () => {
						document.documentElement.dataset.acquiringCapture = "true";
						await capturePending;
						return mediaStream;
					},
				},
				enumerateDevices: { value: async () => [] },
			});
			class MockRecorder {
				state = "inactive";
				mimeType = "audio/webm;codecs=opus";
				constructor(public stream: unknown) {}
				static isTypeSupported() {
					return true;
				}
				start() {
					this.state = "recording";
					document.documentElement.dataset.recorderStarted = "true";
				}
				stop() {
					this.state = "inactive";
				}
			}
			Object.assign(window, { MediaRecorder: MockRecorder });
			Object.assign(window.electronAPI, {
				getPlatform: async () => (resource === "microphone" ? "darwin" : "win32"),
				getSelectedSource: async () =>
					resource === "cursor"
						? { id: "screen:1:0", name: "Built-in Display", display_id: "1" }
						: { id: "window:101:0", name: "Notes" },
				getCountdownDelay: async () => ({ success: true, delay: 0 }),
				getRecordingPreferences: async () => ({
					success: true,
					microphoneEnabled: resource === "microphone",
					systemAudioEnabled: false,
					webcamEnabled: false,
				}),
				startNativeScreenRecording: async () => ({
					success: true,
					microphoneFallbackRequired: true,
				}),
				stopNativeScreenRecording: async () => ({ success: true, path: "/pending.mp4" }),
				deleteRecordingFile: async () => ({ success: true }),
				isNativeWindowsCaptureAvailable: async () => ({ available: false }),
				hideOsCursor: async () => {
					document.documentElement.dataset.cursorHidden = "true";
					return { success: true };
				},
				setRecordingState: async (active: boolean) => {
					if (!active) document.documentElement.dataset.cursorHidden = "false";
				},
				cancelCountdown: async () => {
					releaseCapture();
					return { success: true };
				},
				pickCaptureTarget: async () => {
					const html = document.documentElement;
					html.dataset.resourceReleasedBeforePick = String(
						resource === "microphone"
							? html.dataset.trackStopped === "true"
							: html.dataset.cursorHidden === "false",
					);
					return { success: false, canceled: true };
				},
			});
		}
		await installDesktopBridgeOverrides(page, configureCapture, resource);
		await openHud(page);
		const source = page.getByRole("button", { name: "Choose recording source" });
		await expect(source).toBeEnabled({ timeout: 15000 });
		await page.getByRole("button", { name: "Record", exact: true }).click();
		await expect(page.locator("html")).toHaveAttribute("data-acquiring-capture", "true");
		await source.click();
		await expect(page.locator("html")).toHaveAttribute(
			"data-resource-released-before-pick",
			"true",
		);
		await expect(page.locator("html")).toHaveAttribute("data-track-stopped", "true");
		await expect(page.locator("html")).not.toHaveAttribute("data-recorder-started");
		await expect(page.getByRole("button", { name: "Record", exact: true })).toBeEnabled();
	});
}
