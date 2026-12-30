import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

// From the checkout with desktop dependencies installed:
// RECORDLY_NATIVE_DEMO_TEST=1 node --test services/recordly-mcp/demo.native.test.mjs
// Only launch Electron on explicit opt-in. No site traffic, credentials or TCC grants.
test(
	"Electron records a hidden interactive page without focusing or crashing",
	{
		skip: process.env.RECORDLY_NATIVE_DEMO_TEST !== "1",
		timeout: 50000,
	},
	async (t) => {
		const require = createRequire(import.meta.url);
		const electron = require("electron"),
			ffmpeg = require("ffmpeg-static");
		assert.ok(electron && ffmpeg, "Install desktop dependencies including the FFmpeg binary");
		const { build } = await import("esbuild");
		const dir = await mkdtemp(join(tmpdir(), "recordly-browser-smoke-"));
		t.after(() => rm(dir, { recursive: true, force: true }));
		await mkdir(join(dir, "profile"));
		const outfile = join(dir, "main.cjs");
		// Bundle only the demo implementation. Swap the main app's runtime binary discovery
		// for this checkout's FFmpeg so the harness never initializes app state.
		await build({
			platform: "node",
			bundle: true,
			format: "cjs",
			external: ["electron"],
			outfile,
			plugins: [
				{
					name: "fixture-ffmpeg",
					setup(ctx) {
						ctx.onLoad({ filter: /[/\\]ipc[/\\]ffmpeg[/\\]binary\.ts$/ }, () => ({
							contents: `export const getFfmpegBinaryPath=async()=>${JSON.stringify(ffmpeg)};`,
						}));
					},
				},
			],
			stdin: {
				resolveDir: resolve(import.meta.dirname, "../.."),
				contents: `
 const { app } = require("electron");
 const { join } = require("node:path");
 const { writeFileSync } = require("node:fs");
 const { recordDemo, isDemoSession } = require("./electron/agentDemo.ts");
 app.setPath("userData",join(__dirname,"profile"));
 app.dock?.hide();
 app.on("window-all-closed",()=>{});
 let focused=false,isolated=false;
 app.on("browser-window-focus",()=>{focused=true});
 const keys=[];
 app.on("web-contents-created",(_,wc)=>{
   isolated=isDemoSession(wc.session);
   wc.on("dom-ready",()=>wc.executeJavaScript('addEventListener("keydown", e => console.log("demo-key:" + e.key))'));
   wc.on("console-message",event=>{
     if(event.message.startsWith("demo-key:")) keys.push(event.message.slice(9));
   });
 });
 setTimeout(()=>app.exit(2),35000);
 app.whenReady().then(async()=>{
 const controller=new AbortController();
 const output=await recordDemo({url:"recordly:demo",steps:[
 {action:"type",target:"#search",text:"Projects"},
 {action:"press",key:"Tab"},
 {action:"press",key:"Escape"},
 {action:"scroll",deltaY:-240},
 {action:"select",target:"#sort",value:"name"},
 {action:"click",target:"#options"},
 {action:"drag",target:"#slider",to:{cx:.64,cy:.75},durationMs:820}
 ]},__dirname,controller.signal);
 writeFileSync(join(__dirname,"result.json"),JSON.stringify({focused,isolated,output,keys}));
 app.exit(0);
 }).catch(error=>{console.error(error);app.exit(1)});
 `,
			},
		});
		const env = { ...process.env };
		delete env.ELECTRON_RUN_AS_NODE;
		execFileSync(electron, ["--user-data-dir=" + join(dir, "profile"), outfile], {
			env,
			stdio: "pipe",
			timeout: 40000,
		});
		const { focused, isolated, output, keys } = JSON.parse(
			await readFile(join(dir, "result.json"), "utf8"),
		);
		assert.equal(output.error, undefined);
		assert.equal(focused, false);
		assert.equal(isolated, true);
		assert.deepEqual(keys, ["Tab", "Escape"]);
		const path = join(dir, output.file);
		const samples = JSON.parse(await readFile(path + ".cursor.json", "utf8"));
		const drag = output.actions.find((a) => a.action === "drag");
		assert.ok(drag.releaseMs - drag.pressMs >= 820 && drag.releaseMs < output.durationMs);
		const held = samples.filter((s) => s.timeMs >= drag.pressMs && s.timeMs <= drag.releaseMs);
		assert.ok(held.some((s) => s.interactionType === "click"));
		assert.equal(held.at(-1).interactionType, "mouseup");
		assert.ok(new Set(held.map((s) => s.cx)).size >= 8);
		// The options button reveals the blue range control on release. Decode
		// the actual track pixels at 30 fps, separately from the input log.
		const click = output.actions.find((a) => a.action === "click");
		const y = Math.round(held[0].cy * 720);
		const x = Math.round(held[0].cx * 1280);
		const width = 256;
		const strip = execFileSync(
			ffmpeg,
			[
				"-loglevel",
				"error",
				"-i",
				path,
				"-vf",
				`crop=${width}:8:${x - 32}:${y - 4}`,
				"-pix_fmt",
				"rgb24",
				"-f",
				"rawvideo",
				"pipe:1",
			],
			{ maxBuffer: 8 * 1024 * 1024 },
		);
		const stride = width * 8 * 3;
		const ends = [];
		for (let i = 0; i < strip.length; i += stride) {
			let right = -1;
			for (let j = 0; j < stride; j += 3) {
				if (strip[i + j + 2] - strip[i + j] > 70) right = Math.max(right, (j / 3) % width);
			}
			ends.push(right);
		}
		const firstAt = (min) => (ends.findIndex((v) => v >= min) * 1000) / 30;
		const reveal = firstAt(20);
		t.diagnostic(
			`Options release to visible slider: ${Math.round(reveal - click.releaseMs)}ms`,
		);
		assert.ok(
			reveal >= click.releaseMs - 34 && reveal <= click.releaseMs + 200,
			`Range control appeared ${reveal - click.releaseMs}ms after release`,
		);
		// Check several points along the slider instead of just its final value.
		for (const distance of [35, 85, 135]) {
			const crossing = held.find((s) => s.cx * 1280 >= x + distance);
			assert.ok(crossing);
			const delta = firstAt(32 + distance + 7) - crossing.timeMs;
			t.diagnostic(`Drag at ${distance}px: ${Math.round(delta)}ms`);
			assert.ok(delta >= -70 && delta <= 200, `Drag drift at ${distance}px: ${delta}ms`);
		}
		// Check the actual recording changed, independently of input telemetry.
		const frames = execFileSync(ffmpeg, [
			"-loglevel",
			"error",
			"-i",
			path,
			"-vf",
			"fps=2,scale=80:45",
			"-pix_fmt",
			"gray",
			"-f",
			"rawvideo",
			"pipe:1",
		]);
		const first = frames.subarray(0, 80 * 45),
			last = frames.subarray(-80 * 45);
		assert.ok(last.filter((v, i) => Math.abs(v - first[i]) > 10).length > 25);
	},
);
