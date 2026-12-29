import { webcamSegmentationAssetsPlugin } from "./webcamSegmentationAssets";
import type { ChildProcess } from "node:child_process";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import path from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv, type Plugin } from "vite";
import { treeKillSync } from "vite-plugin-electron";
import electron from "vite-plugin-electron/simple";
import { version } from "./package.json";
import "./scripts/generate-wallpaper-thumbnails.mjs";
import {
	createElectronDevLifecycle,
	type ElectronDevQueue,
} from "./scripts/electronDevProcessLifecycle";
import { getElectronDevArgs, prepareElectronDevRuntime } from "./scripts/electronDevRuntime";

function rendererContentSecurityPolicy(mode: string): Plugin {
	const env = loadEnv(mode, __dirname, "VITE_");
	const origins = [env.VITE_SUPABASE_URL, env.VITE_CLOUD_SHARE_ENDPOINT].flatMap((value) => {
		try {
			const url = new URL(value);
			return url.protocol === "https:" && !url.username && !url.password ? [url.origin] : [];
		} catch {
			return [];
		}
	});
	const loopback = "http://127.0.0.1:* http://localhost:*";
	const cloud = Array.from(new Set(["https://videos.recordly.dev", ...origins])).join(" ");
	return {
		name: "recordly-renderer-content-security-policy",
		apply: "build",
		transformIndexHtml: {
			order: "post",
			handler(html) {
				// Approve the checked-in boot script without allowing arbitrary inline scripts.
				const hashes = Array.from(
					html.matchAll(/<script>([\s\S]*?)<\/script>/gi),
					([, script]) =>
						`'sha256-${createHash("sha256").update(script.replace(/\r\n?/g, "\n")).digest("base64")}'`,
				);
				const content = [
					"default-src 'self'",
					["script-src 'self' 'wasm-unsafe-eval'", ...hashes].join(" "),
					"object-src 'none'",
					"base-uri 'none'",
					"form-action 'none'",
					"worker-src 'self' blob:",
					`connect-src 'self' blob: data: ${loopback} ${cloud} https://fonts.googleapis.com https://fonts.gstatic.com https://images.unsplash.com`,
					`frame-src 'self' ${loopback} ${cloud}`,
					`img-src 'self' blob: data: file: https: ${loopback}`,
					`media-src 'self' blob: data: file: ${loopback} ${cloud}`,
					"style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
					"font-src 'self' blob: data: https://fonts.gstatic.com",
				].join("; ");
				return [
					{
						tag: "meta",
						attrs: { "http-equiv": "Content-Security-Policy", content },
						injectTo: "head-prepend",
					},
				];
			},
		},
	};
}

function electronMainCjsOutputPlugin(): Plugin {
	return {
		name: "recordly-electron-main-cjs-output",
		enforce: "post",
		config(config) {
			// Vite mergeConfig concatenates lib.formats with the plugin's ESM default.
			config.build ??= {};
			const build = config.build;
			const lib = build.lib;
			if (lib && typeof lib === "object") {
				lib.formats = ["cjs"];
				lib.fileName = (_format, entryName) => `${entryName}.cjs`;
			}

			build.rollupOptions ??= {};
			const rollupOptions = build.rollupOptions;
			const cjsOutput = {
				format: "cjs" as const,
				inlineDynamicImports: true,
				entryFileNames: "[name].cjs",
				chunkFileNames: "[name]-[hash].cjs",
			};

			rollupOptions.output = Array.isArray(rollupOptions.output)
				? rollupOptions.output.map((output) => ({ ...output, ...cjsOutput }))
				: { ...(rollupOptions.output ?? {}), ...cjsOutput };
		},
	};
}

function electronMainCjsGuardPlugin(): Plugin {
	return {
		name: "recordly-electron-main-cjs-guard",
		closeBundle() {
			const scriptPath = path.resolve(__dirname, "scripts/smoke-electron-main-cjs.mjs");
			const result = spawnSync(process.execPath, [scriptPath], {
				cwd: __dirname,
				encoding: "utf8",
			});

			if (result.status !== 0) {
				const details = [result.stdout, result.stderr].filter(Boolean).join("\n");
				throw new Error(
					`Electron main CJS smoke failed after Vite build.${details ? `\n${details}` : ""}`,
				);
			}
		},
	};
}

// https://vitejs.dev/config/
const electronHost = process as NodeJS.Process & {
	electronApp?: ChildProcess;
	recordlyElectronDevQueue?: ElectronDevQueue;
};
electronHost.recordlyElectronDevQueue ??= { pending: Promise.resolve() };
const lifecycle = createElectronDevLifecycle(
	{
		getProcess: () => electronHost.electronApp,
		clearProcess: (child) => {
			if (electronHost.electronApp === child) electronHost.electronApp = undefined;
		},
		stopProcessTree: treeKillSync,
	},
	electronHost.recordlyElectronDevQueue,
);

export default defineConfig(({ command, mode }) => {
	const wallpaperEnv = loadEnv(mode, __dirname, [
		"RECORDLY_WALLPAPER_SEARCH_URL",
		"RECORDLY_UNSPLASH_ACCESS_KEY",
	]);
	const wallpaperService =
		wallpaperEnv.RECORDLY_WALLPAPER_SEARCH_URL?.trim() ??
		(command === "serve" ? "https://wallpapers.recordly.dev" : "");
	return {
		define: {
			"import.meta.env.VITE_DESKTOP_PRICE_PREVIEW": JSON.stringify(
				mode === "production" && version.includes("-beta.") ? "true" : "false",
			),
		},
		// Renderer-only UI tests must not invalidate a running Electron dev server.
		cacheDir: process.env.RECORDLY_VITE_CACHE_DIR
			? path.resolve(__dirname, process.env.RECORDLY_VITE_CACHE_DIR)
			: path.join(
					__dirname,
					"node_modules",
					mode === "ui" || process.env.RECORDLY_RENDERER_ONLY === "1"
						? ".vite-ui"
						: ".vite",
				),
		server: {
			// A normal Electron launch must share one loopback address and port with other dev launches.
			...(mode !== "ui" && process.env.RECORDLY_RENDERER_ONLY !== "1"
				? { host: "127.0.0.1", strictPort: true }
				: {}),
			// Agent builds and landing page output must not reload an active editor capture.
			watch: {
				ignored: ["**/.codex/**", "**/services/recordly-mcp/**", "**/landing/dist/**"],
			},
			// Keep browser scenarios stable while other workers edit the shared checkout.
			...(process.env.RECORDLY_UI_TEST_RUN === "1" ? { hmr: false, watch: null } : {}),
		},
		plugins: [
			react(),
			webcamSegmentationAssetsPlugin(),
			rendererContentSecurityPolicy(mode),
			...(mode === "ui" || process.env.RECORDLY_RENDERER_ONLY === "1"
				? []
				: [
						electron({
							main: {
								onstart({ startup }) {
									void lifecycle
										.mainBuilt(async () => {
											await startup(
												getElectronDevArgs(),
												undefined,
												prepareElectronDevRuntime(__dirname),
											);
										})
										.catch((error) =>
											console.error(
												"[Recordly dev] Electron restart failed:",
												error,
											),
										);
								},
								// Shortcut of `build.lib.entry`.
								entry: "electron/main.ts",
								vite: {
									define: {
										// Only explicit direct-mode development needs a bundled key.
										__RECORDLY_WALLPAPER_SEARCH_URL__:
											JSON.stringify(wallpaperService),
										__RECORDLY_UNSPLASH_ACCESS_KEY__: JSON.stringify(
											command === "serve" && !wallpaperService
												? (wallpaperEnv.RECORDLY_UNSPLASH_ACCESS_KEY?.trim() ??
														"")
												: "",
										),
									},
									build: {
										lib: {
											entry: "electron/main.ts",
											formats: ["cjs"],
											fileName: (_format, entryName) => `${entryName}.cjs`,
										},
										rollupOptions: {
											external: [
												// Node 22 omits this Electron runtime module from builtinModules.
												"node:sqlite",
												"ffmpeg-static",
												"uiohook-napi",
												"sherpa-onnx-node",
											],
											output: {
												format: "cjs",
												inlineDynamicImports: true,
												entryFileNames: "[name].cjs",
												chunkFileNames: "[name]-[hash].cjs",
											},
										},
									},
									plugins: [
										electronMainCjsOutputPlugin(),
										electronMainCjsGuardPlugin(),
									],
								},
							},
							preload: {
								onstart({ startup, reload }) {
									void lifecycle
										.preloadBuilt(async () => {
											await startup(
												getElectronDevArgs(),
												undefined,
												prepareElectronDevRuntime(__dirname),
											);
										})
										.then(reload)
										.catch((error) =>
											console.error(
												"[Recordly dev] Electron preload reload failed:",
												error,
											),
										);
								},
								// Shortcut of `build.rollupOptions.input`.
								// Preload scripts may contain Web assets, so use the `build.rollupOptions.input` instead `build.lib.entry`.
								input: path.join(__dirname, "electron/preload.ts"),
								vite: {
									build: {
										rollupOptions: {
											// Sandboxed Electron loads this CommonJS preload as .js;
											// .mjs is treated as an unsupported ES module preload.
											output: {
												entryFileNames: "[name].js",
												chunkFileNames: "[name].js",
											},
										},
									},
								},
							},
							// Polyfill the Electron and Node.js API for the renderer process.
							// If you want to use Node.js in the renderer process, enable `nodeIntegration` in the main process.
							// See https://github.com/electron-vite/vite-plugin-electron-renderer
							renderer:
								process.env.NODE_ENV === "test"
									? // https://github.com/electron-vite/vite-plugin-electron-renderer/issues/78#issuecomment-2053600808
										undefined
									: {},
						}),
					]),
		],
		resolve: {
			alias: {
				"@": path.resolve(__dirname, "src"),
			},
		},
		optimizeDeps: {
			entries: ["index.html"],
			// Prebundle the lazy timeline before React mounts. Discovering it later can
			// replace shared React chunks while an editor is already using the old ones.
			include: ["use-sync-external-store/shim", "dnd-timeline"],
			exclude: [
				"react-icons/bs",
				"react-icons/fa",
				"react-icons/fa6",
				"react-icons/fi",
				"react-icons/md",
				"react-icons/rx",
			],
		},
		build: {
			target: "esnext",
			minify: "terser",
			terserOptions: {
				compress: {
					// Keep warnings/errors available to the user-triggered support log collector.
					drop_console: ["log", "debug", "info"],
					drop_debugger: true,
					pure_funcs: ["console.log", "console.debug"],
				},
			},
			rollupOptions: {
				output: {
					manualChunks: {
						"react-vendor": ["react", "react-dom"],
						"video-processing": ["mediabunny", "mp4box", "@fix-webm-duration/fix"],
					},
				},
			},
			chunkSizeWarningLimit: 1000,
		},
	};
});
