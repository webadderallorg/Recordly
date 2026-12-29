import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

test(
	"Chromium display crop excludes pixels outside the selected region before encoding",
	{
		skip: process.env.RECORDLY_NATIVE_DEMO_TEST !== "1",
		timeout: 30000,
	},
	async (t) => {
		const dir = await mkdtemp(join(tmpdir(), "recordly-region-"));
		t.after(() => rm(dir, { recursive: true, force: true }));
		const { build } = await import("esbuild");
		const { outputFiles } = await build({
			bundle: true,
			write: false,
			platform: "browser",
			stdin: {
				resolveDir: resolve(import.meta.dirname, "../.."),
				contents: `
 import {cropDisplayTrack} from "./src/hooks/agentRegion.ts";
 window.run=async()=>{
 const source=document.createElement("canvas");source.width=320;source.height=240;
 const ctx=source.getContext("2d");
 function paint(){
 ctx.fillStyle="#ff0000";ctx.fillRect(0,0,320,240);
 ctx.fillStyle="#00ff00";ctx.fillRect(80,60,160,120);
 }
 paint();const sourceTrack=source.captureStream(30).getVideoTracks()[0];
 const timer=setInterval(paint,35);
 const track=await cropDisplayTrack(sourceTrack,{x:0.25,y:0.25,width:0.5,height:0.5},false);
 const out=document.createElement("video");out.muted=true;out.srcObject=new MediaStream([track]);
 await out.play();
 await new Promise(resolve=>out.requestVideoFrameCallback(resolve));
 const canvas=document.createElement("canvas");canvas.width=out.videoWidth;canvas.height=out.videoHeight;
 const view=canvas.getContext("2d");view.drawImage(out,0,0);
 const pixels=view.getImageData(0,0,canvas.width,canvas.height).data;
 clearInterval(timer);track.stop();sourceTrack.stop();
 return {width:canvas.width,height:canvas.height,green:pixels.every((v,i)=>i%4===1?v>200:i%4===0?v<50:true)};
 };
 `,
			},
		});
		const entry = join(dir, "main.cjs");
		await writeFile(
			entry,
			`
 const {app,BrowserWindow}=require("electron");
 const {join}=require("node:path");
 const {writeFileSync}=require("node:fs");
 app.setPath("userData",__dirname);
 app.dock?.hide();
 setTimeout(()=>app.exit(2),18000);
 app.whenReady().then(async()=>{
 const w=new BrowserWindow({show:false,webPreferences:{backgroundThrottling:false}});
 await w.loadURL("data:text/html,<body></body>");
 const result=await w.webContents.executeJavaScript(${JSON.stringify(outputFiles[0].text + "\nwindow.run()")});
 writeFileSync(join(__dirname,"result.json"),JSON.stringify(result));
 app.exit(0);
 }).catch(e=>{console.error(e);app.exit(1)});
 `,
		);
		const env = { ...process.env };
		delete env.ELECTRON_RUN_AS_NODE;
		execFileSync(
			createRequire(import.meta.url)("electron"),
			["--user-data-dir=" + dir, entry],
			{ env, timeout: 23000, stdio: "pipe" },
		);
		assert.deepEqual(JSON.parse(await readFile(join(dir, "result.json"), "utf8")), {
			width: 160,
			height: 120,
			green: true,
		});
	},
);
