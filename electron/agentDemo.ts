import { randomUUID } from "node:crypto";
import { unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { BrowserWindow, type Session, session, type WebContents } from "electron";
import { startDemoEncoder } from "./agentDemoEncoder";
import { restrictDemo } from "./agentDemoNetwork";
import {
	type BrowserDriver,
	DemoError,
	height,
	play,
	type Script,
	validate,
	width,
} from "./agentDemoScript";
import { getFfmpegBinaryPath } from "./ipc/ffmpeg/binary";

const isolated = new WeakSet<Session>();
export function isDemoSession(s: Session) {
	return isolated.has(s);
}
let recording = false;

// This deterministic sample is also usable on offline installations.
const sample = `<!doctype html><meta charset="utf-8"><title>Recordly demo</title>
<style>
body{background:#f1f5fd;color:#17375a;font:22px system-ui;margin:85px auto;width:780px}
main{border:1px solid #d1d8e4;background:white;box-shadow:0 16px 54px #2540600c;padding:40px 60px;border-radius:24px}
h1{font-size:36px;letter-spacing:-1.5px;margin:0 0 26px}
label,select,summary,input{display:block;font:inherit}select,summary,input{margin:14px 0;padding:12px;border-radius:12px;border:1px solid #cad2e8}
summary{cursor:pointer;color:#fff;background:#3656cb}input{width:95%;accent-color:#3656cb}details{background:#f1f5fd;border-radius:12px}details label{padding:10px 24px}
</style><main><h1>Project library</h1>
<label>Find a project<input id="search" placeholder="Search"></label>
<label>Sort by<select id="sort"><option value="recent">Recently updated</option><option value="name">Project name</option></select></label>
<details><summary id="options">Display options</summary><label>Thumbnail size<input type="range" id="slider"></label></details></main>`;

function browserDriver(wc: WebContents, script: Script, signal: AbortSignal): BrowserDriver {
	// Selectors and values are JSON data. The agent never supplies JavaScript.
	async function inspect(selector: string, value?: string) {
		const code = `(({selector,value})=>{
 if(!selector){const a=document.activeElement;return (a instanceof HTMLInputElement&&["text","search"].includes(a.type)&&!a.matches("[autocomplete*=password]"))||a instanceof HTMLTextAreaElement;}
 const el=document.querySelector(selector);
 if(!el||el.matches(":disabled,[inert]")||!el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))return null;
 const r=el.getBoundingClientRect();
 const x=Math.round(r.x+r.width/2),y=Math.round(r.y+r.height/2);
 if(x<0||x>=innerWidth||y<0||y>=innerHeight||!el.contains(document.elementFromPoint(x,y)))return null;
 if(value!==undefined){
 if(!(el instanceof HTMLSelectElement))return null;
 el.focus({preventScroll:true});
 const option=Array.from(el.options).find(option=>option.value===value&&!option.matches(":disabled"));
 if(!option)return null;
 el.selectedIndex=option.index;
 el.dispatchEvent(new Event("input",{bubbles:true}));
 el.dispatchEvent(new Event("change",{bubbles:true}));
 if(el.options[el.selectedIndex]!==option||el.value!==value||option.matches(":disabled"))return null;
 }
 return {x,y};
 })(${JSON.stringify({ selector, value })})`;
		return wc.executeJavaScriptInIsolatedWorld(1001, [{ code }]);
	}
	return {
		async locate(selector) {
			const until = performance.now() + 5000;
			while (performance.now() < until) {
				const point = await inspect(selector).catch(() => null);
				if (point) return point;
				await sleep(100, undefined, { signal });
			}
			throw new DemoError("Target unavailable. Check the selector or add a scroll step.");
		},
		async dispatch(input) {
			await wc.debugger.sendCommand("Input.dispatchMouseEvent", input);
		},
		async select(selector, value) {
			if (!(await inspect(selector, value)))
				throw new DemoError("Use a native select and an existing option value.");
		},
		async type(text) {
			if (!(await inspect("")))
				throw new DemoError("Only text, search and textarea controls accept demo text.");
			await wc.debugger.sendCommand("Input.insertText", { text });
		},
		async press(key) {
			const event = { key, code: key, windowsVirtualKeyCode: key === "Tab" ? 9 : 27 };
			for (const type of ["rawKeyDown", "keyUp"]) {
				await wc.debugger.sendCommand("Input.dispatchKeyEvent", { type, ...event });
			}
		},
		async navigate(path) {
			await wc.loadURL(new URL(path, script.url).href);
		},
	};
}

export async function recordDemo(script: Script, media: string, signal: AbortSignal) {
	if (recording) return { error: "A browser demo is already running." };
	recording = true;
	const file = "demo-" + randomUUID() + ".mp4";
	const video = join(media, file);
	const cursor = video + ".cursor.json";
	const controller = new AbortController();
	const abort = () => controller.abort(new DemoError("Demo disconnected."));
	signal.addEventListener("abort", abort, { once: true });
	const timeout = setTimeout(
		() => controller.abort(new DemoError("Demo exceeded 3 minutes.")),
		180000,
	);
	let window: BrowserWindow | undefined;
	let encoder: ReturnType<typeof startDemoEncoder> | undefined;
	let scoped: Session | undefined;
	let saved = false;
	const destroy = () => {
		if (window && !window.isDestroyed()) window.destroy();
	};
	controller.signal.addEventListener("abort", destroy, { once: true });
	try {
		signal.throwIfAborted();
		validate(script);
		const binary = await getFfmpegBinaryPath();
		controller.signal.throwIfAborted();
		scoped = session.fromPartition("recordly-demo-" + randomUUID(), { cache: false });
		isolated.add(scoped);
		const allowed = restrictDemo(scoped, script.url, controller.signal);
		window = new BrowserWindow({
			width,
			height,
			useContentSize: true,
			show: false,
			focusable: false,
			frame: false,
			webPreferences: {
				session: scoped,
				offscreen: true,
				backgroundThrottling: false,
				nodeIntegration: false,
				contextIsolation: true,
				sandbox: true,
				disableDialogs: true,
				webSecurity: true,
				webviewTag: false,
				disableHtmlFullscreenWindowResize: true,
			},
		});
		const wc = window.webContents;
		wc.setWindowOpenHandler(() => ({ action: "deny" }));
		wc.on("will-navigate", (event) => {
			if (!allowed(event.url)) event.preventDefault();
		});
		wc.on("will-redirect", (event) => {
			if (!allowed(event.url)) event.preventDefault();
		});
		wc.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
		wc.setAudioMuted(true);
		wc.setFrameRate(30);
		await wc.loadURL(
			script.url === "recordly:demo"
				? "data:text/html;charset=utf-8," + encodeURIComponent(sample)
				: script.url,
		);
		if (!allowed(wc.getURL())) throw new DemoError("Unsupported browser destination.");
		// Electron needs an initialized renderer target before attaching DevTools.
		wc.debugger.attach();
		await wc.debugger.sendCommand("Emulation.setDeviceMetricsOverride", {
			width,
			height,
			deviceScaleFactor: 1,
			mobile: false,
		});
		await wc.debugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true });
		await sleep(350, undefined, { signal: controller.signal });
		const first = await wc.capturePage(undefined, { stayHidden: true });
		if (first.isEmpty()) throw new DemoError("No frames received.");
		controller.signal.throwIfAborted();
		encoder = startDemoEncoder(binary, video, first, controller);
		wc.on("paint", (_event, _rect, image) => encoder?.paint(image));
		const { samples, actions } = await play(
			script,
			browserDriver(wc, script, controller.signal),
			encoder.clock,
			controller.signal,
		);
		const durationMs = await encoder.finish();
		controller.signal.throwIfAborted();
		await writeFile(cursor, JSON.stringify(samples), {
			flag: "wx",
			mode: 0o600,
			signal: controller.signal,
		});
		controller.signal.throwIfAborted();
		saved = true;
		return { file, durationMs, actions };
	} catch (e) {
		const cause = controller.signal.aborted ? controller.signal.reason : e;
		return {
			error:
				cause instanceof DemoError
					? cause.message
					: "Browser demo failed. Verify the public HTTPS page, actions and FFmpeg.",
		};
	} finally {
		clearTimeout(timeout);
		signal.removeEventListener("abort", abort);
		destroy();
		controller.abort();
		await encoder?.close();
		if (scoped) {
			if (scoped.protocol.isProtocolHandled("https")) scoped.protocol.unhandle("https");
			await Promise.allSettled([scoped.clearData(), scoped.closeAllConnections()]);
		}
		if (!saved && encoder) await Promise.allSettled([unlink(video), unlink(cursor)]);
		recording = false;
	}
}
