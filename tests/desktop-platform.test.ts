/** Platform window chrome + packaging policy, without launching Electron. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { describe, it } from "node:test";

const require = createRequire(import.meta.url);
const mainFile = fileURLToPath(new URL("../electron/main.cjs", import.meta.url));
const mainSource = readFileSync(mainFile, "utf8");
const mainRequire = createRequire(mainFile);

/** Decline the single-instance lock so normal boot never spawns a server.
 * Then call the REAL createWindow with a stub Electron API and inspect its
 * constructor options. No rewritten copy of the production logic. */
function windowOptions(platform: string, env: Record<string, string> = {}, reported?: { mode: string; background?: string }) {
	class FakeWindow {
		constructor(readonly options: unknown) {}
		webContents = { on() {}, setWindowOpenHandler() {} };
		loadURL() {}
		once() {}
	}
	const electron = {
		app: { setName() {}, getPath: () => "/fixture/LearnHarness", setPath() {}, requestSingleInstanceLock: () => false, quit() {} },
		BrowserWindow: FakeWindow,
		nativeTheme: { shouldUseDarkColors: true, themeSource: "system", on() {} },
		session: { defaultSession: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {} } },
	};
	const context = {
		require: (id: string) => id === "electron" ? electron : mainRequire(id),
		process: { platform, argv: [], env, on() {} },
		__dirname: dirname(mainFile),
	};
	runInNewContext(mainSource, context, { filename: mainFile });
	// What the renderer reports over lh:appearance (the active theme).
	if (reported) runInNewContext(`appearance = normalizeAppearance(${JSON.stringify(reported)})`, context);
	const win = runInNewContext('createWindow("http://127.0.0.1:9000")', context) as FakeWindow;
	// The options originate in a VM realm; normalize prototypes for assertions.
	return JSON.parse(JSON.stringify(win.options));
}

describe("desktop development startup", () => {
	it("does not open the window until the development server responds", async () => {
		const devUrl = "http://localhost:3000";
		const loaded: string[] = [];
		let respond: (() => void) | undefined;
		class FakeWindow {
			static getAllWindows() { return []; }
			webContents = { on() {}, setWindowOpenHandler() {} };
			loadURL(url: string) { loaded.push(url); }
			once() {}
		}
		const electron = {
			app: {
				setName() {}, getPath: () => "/fixture/LearnHarness", setPath() {},
				requestSingleInstanceLock: () => false, quit() {}, on() {}, once() {}, removeListener() {}, whenReady: async () => {},
			},
			BrowserWindow: FakeWindow,
			nativeTheme: { themeSource: "system" },
			Menu: { buildFromTemplate() {}, setApplicationMenu() {} },
			ipcMain: { handle() {}, on() {} },
			session: { defaultSession: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {} } },
		};
		const context = {
			require: (id: string) => {
				if (id === "electron") return electron;
				if (id === "node:fs") return { mkdirSync() {}, appendFileSync() {} };
				if (id === "./dev-server-readiness.cjs") return { waitForDevServer: (url: string, options: { signal: AbortSignal }) => {
					assert.equal(url, devUrl);
					assert.equal(options.signal.aborted, false);
					return new Promise<void>(resolve => { respond = resolve; });
				} };
				return mainRequire(id);
			},
			process: { platform: "linux", argv: [], env: { LH_DEV_URL: devUrl }, on() {} },
			AbortController,
			__dirname: dirname(mainFile),
		};
		runInNewContext(mainSource, context, { filename: mainFile });
		const boot = runInNewContext("main()", context) as Promise<void>;
		await new Promise<void>(resolve => setImmediate(resolve));
		assert.deepEqual(loaded, [], "a slow server must not leave a failed navigation in the window");
		assert.ok(respond, "startup probes the configured development server");
		respond();
		await boot;
		assert.deepEqual(loaded, [devUrl], "the window navigates once the server responds");
	});
});

describe("desktop appearance boot and IPC", () => {
	it("constructs light native chrome before renderer reporting and accepts appearance only from its exact main-frame origin", async () => {
		const origin = "http://127.0.0.1:9000";
		const serverData = resolve("fixture", "server-data");
		const handlers = new Map<string, (event: unknown, value: unknown) => void>();
		const windows: FakeWindow[] = [];
		class FakeWindow {
			static getAllWindows() { return windows; }
			static fromWebContents(sender: unknown) { return windows.find(win => win.webContents === sender); }
			webContents = { on() {}, setWindowOpenHandler() {}, mainFrame: { url: origin } };
			background: string | undefined;
			overlay: unknown;
			constructor(readonly options: { backgroundColor: string; titleBarOverlay: unknown }) { windows.push(this); }
			loadURL() {} once() {} isDestroyed() { return false; }
			setBackgroundColor(color: string) { this.background = color; }
			setTitleBarOverlay(colors: unknown) { this.overlay = colors; }
		}
		const nativeTheme = { themeSource: "system" };
		const chrome = mainRequire("./appearance-chrome.cjs");
		let bootDirectory: string | undefined;
		const context = {
			require: (id: string) => {
				if (id === "electron") return {
					app: { setName() {}, getPath: () => "C:\\fixture\\shell", setPath() {}, requestSingleInstanceLock: () => false,
						quit() {}, on() {}, once() {}, removeListener() {}, whenReady: async () => {} },
					BrowserWindow: FakeWindow, nativeTheme,
					Menu: { buildFromTemplate() {}, setApplicationMenu() {} },
					ipcMain: { handle() {}, on: (name: string, fn: (event: unknown, value: unknown) => void) => handlers.set(name, fn) },
					session: { defaultSession: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {} } },
				};
				if (id === "node:path") return win32;
				if (id === "node:fs") return { mkdirSync() {}, appendFileSync() {} };
				if (id === "./appearance-chrome.cjs") return { ...chrome, readAppearance: (directory: string) => {
					bootDirectory = directory; return { mode: "light", background: "#faf9f5" };
				} };
				if (id === "./dev-server-readiness.cjs") return { waitForDevServer: async () => {} };
				return mainRequire(id);
			},
			process: { platform: "win32", argv: [], env: { LH_DEV_URL: origin, LH_DATA_DIR: serverData }, on() {} },
			AbortController, URL, __dirname: dirname(mainFile),
		};
		runInNewContext(mainSource, context, { filename: mainFile });
		await runInNewContext("main()", context);
		assert.equal(bootDirectory, serverData);
		assert.equal(nativeTheme.themeSource, "light");
		const win = windows[0]!;
		assert.equal(win.options.backgroundColor, "#faf9f5");
		assert.deepEqual(JSON.parse(JSON.stringify(win.options.titleBarOverlay)), { color: "#faf9f5", symbolColor: "#1a1a1a" });
		const report = handlers.get("lh:appearance")!;
		const next = { mode: "dark", background: "#101010" };
		report({ sender: win.webContents, senderFrame: { url: origin } }, next);
		assert.equal(win.background, undefined, "subframes cannot repaint the window");
		win.webContents.mainFrame.url = "https://untrusted.example";
		report({ sender: win.webContents, senderFrame: win.webContents.mainFrame }, next);
		assert.equal(win.background, undefined, "a navigated trusted window is not enough");
		win.webContents.mainFrame.url = origin;
		report({ sender: win.webContents, senderFrame: win.webContents.mainFrame }, next);
		assert.equal(win.background, "#101010");
		assert.equal(nativeTheme.themeSource, "system");
		assert.deepEqual(win.overlay, { color: "#101010", symbolColor: "#e5e5e5" });
	});
});

describe("desktop window chrome", () => {
	it("macOS keeps the proven traffic lights and does not enable WCO", () => {
		const options = windowOptions("darwin");
		assert.equal(options.titleBarStyle, "hiddenInset");
		assert.deepEqual(options.trafficLightPosition, { x: 16, y: 22.5 });
		assert.equal(options.titleBarOverlay, undefined);
		assert.equal(options.autoHideMenuBar, undefined);
	});

	for (const platform of ["win32", "linux"]) {
		it(`${platform} uses native-height right-side controls with an Alt-accessible menu`, () => {
			const options = windowOptions(platform);
			assert.equal(options.titleBarStyle, "hidden");
			assert.deepEqual(options.titleBarOverlay, { color: "#141414", symbolColor: "#e5e5e5" });
			assert.equal(Object.hasOwn(options.titleBarOverlay, "height"), false, "omit height so the OS selects its native default");
			assert.equal(options.trafficLightPosition, undefined);
			assert.equal(options.autoHideMenuBar, true);
			assert.equal(options.webPreferences.contextIsolation, true);
			assert.equal(options.webPreferences.sandbox, true);
			assert.equal(options.webPreferences.nodeIntegration, false);
		});
	}

	it("the native chrome paints the active theme: Default dark until the renderer reports, then its mode and background", () => {
		const dark = windowOptions("win32");
		assert.equal(dark.backgroundColor, "#141414");
		const light = windowOptions("win32", {}, { mode: "light", background: "#faf4ed" });
		assert.deepEqual(light.titleBarOverlay, { color: "#faf4ed", symbolColor: "#1a1a1a" });
		assert.equal(light.backgroundColor, "#faf4ed");
		assert.equal(windowOptions("darwin", {}, { mode: "light" }).backgroundColor, "#f5f5f3");
	});

	it("only the external dev shell receives the web subscription transport marker", () => {
		assert.equal(windowOptions("darwin").webPreferences.additionalArguments, undefined);
		assert.deepEqual(windowOptions("darwin", { LH_DEV_URL: "http://localhost:3000" }).webPreferences.additionalArguments, ["--lh-web-subscriptions"]);
	});

	it("dev preload routes opaque sign-in actions through its narrow external-browser channel", async () => {
		let bridge!: { subscriptionTransport: string; openSubscriptionBrowser(action: string): Promise<void> };
		const invoked: unknown[][] = [];
		runInNewContext(readFileSync(new URL("../electron/preload.cjs", import.meta.url), "utf8"), {
			process: { platform: "darwin", argv: ["--lh-web-subscriptions"] },
			require: () => ({ contextBridge: { exposeInMainWorld: (_: string, value: typeof bridge) => { bridge = value; } }, ipcRenderer: { on() {}, invoke: async (...args: unknown[]) => { invoked.push(args); } } }),
		});
		assert.equal(bridge.subscriptionTransport, "web");
		const action = "/api/subscriptions/browser?id=00000000-0000-4000-8000-000000000001";
		await bridge.openSubscriptionBrowser(action);
		assert.deepEqual(invoked, [["lh:subscriptions:web-browser", action]]);
	});

	it("preload exposes OS identity without exposing Node/Electron to the renderer", () => {
		let bridge: Record<string, unknown> = {};
		const sent: unknown[][] = [];
		const context = {
			process: { platform: "win32" },
			require: () => ({
				contextBridge: {
					exposeInMainWorld(name: string, api: Record<string, unknown>) {
						assert.equal(name, "lh");
						bridge = api;
					},
				},
				ipcRenderer: { on() {}, send: (...args: unknown[]) => sent.push(args) },
			}),
		};
		runInNewContext(readFileSync(new URL("../electron/preload.cjs", import.meta.url), "utf8"), context);
		assert.equal(bridge.platform, "win32");
		assert.deepEqual(Object.keys(bridge).sort(), [
			"chatgpt", "checkForUpdates", "chooseAttachmentFolder", "dismissStartupMessage", "expandWindow", "getPathForFile", "getUpdateState", "getZoom", "installUpdate", "onOpenSettings", "onUpdateStatus", "onZoom", "platform", "setAppearance", "subscriptions", "takeStartupMessage",
		]);
		const appearance = { mode: "light", background: "#eeeeee" };
		(bridge.setAppearance as (a: unknown) => void)(appearance);
		assert.deepEqual(sent, [["lh:appearance", appearance]]);
		assert.deepEqual(Object.keys(bridge.subscriptions as object).sort(), ["cancel", "consent", "disconnect", "login", "onChange", "open", "respond", "retry", "status"]);
	});
});

describe("update preload bridge", () => {
	it("buffers the menu request, unsubscribes safely, and uses the matching snapshot/check channels", async () => {
		let bridge!: {
			onOpenSettings: (cb: (section: string) => void) => () => void;
			getUpdateState: () => Promise<unknown>;
			checkForUpdates: () => Promise<void>;
		};
		const handlers = new Map<string, (event: unknown, value: string) => void>();
		const invoked: string[] = [];
		runInNewContext(readFileSync(new URL("../electron/preload.cjs", import.meta.url), "utf8"), {
			process: { platform: "darwin" },
			require: () => ({
				contextBridge: { exposeInMainWorld: (_: string, value: typeof bridge) => { bridge = value; } },
				ipcRenderer: {
					on: (channel: string, listener: (event: unknown, value: string) => void) => handlers.set(channel, listener),
					invoke: async (channel: string) => { invoked.push(channel); },
				},
			}),
		});
		const send = () => handlers.get("lh:open-settings")!({}, "general");
		const seen: string[] = [];
		send(); const off = bridge.onOpenSettings(section => seen.push(section));
		assert.deepEqual(seen, ["general"], "pre-subscription request is delivered once");
		send(); assert.deepEqual(seen, ["general", "general"]);
		off(); send(); assert.equal(seen.length, 2);
		const next: string[] = []; const offNext = bridge.onOpenSettings(section => next.push(section));
		assert.deepEqual(next, ["general"]);
		off(); send(); assert.equal(next.length, 2, "old cleanup cannot remove a newer subscriber");
		offNext();
		await bridge.getUpdateState(); await bridge.checkForUpdates();
		assert.deepEqual(invoked, ["lh:update:get", "lh:update:check"]);
	});
});

describe("desktop packaging policy", () => {
	const yaml = require("js-yaml") as { load(source: string): Record<string, any> };
	const config = yaml.load(readFileSync(new URL("../electron-builder.yml", import.meta.url), "utf8"));

	it("configuration is accepted by the INSTALLED electron-builder schema", async () => {
		const { validateConfiguration } = require("app-builder-lib/out/util/config/config.js");
		await validateConfiguration(config, { isEnabled: false });
	});

	it("keeps the desktop targets and builds an unsigned Windows RU installer without an update feed", () => {
		assert.deepEqual(config.mac.target, [
			{ target: "dmg", arch: ["arm64"] }, { target: "zip", arch: ["arm64"] },
		]);
		assert.deepEqual(config.win.target, [{ target: "nsis", arch: ["x64"] }]);
		assert.equal(config.win.signExecutable, false);
		assert.equal(config.win.verifyUpdateCodeSignature, false);
		assert.equal(config.productName, "LearnHarness RU");
		assert.equal(config.win.artifactName, "LearnHarness-RU-${version}-${arch}-setup.${ext}");
		assert.deepEqual(config.linux.target, [
			{ target: "AppImage", arch: ["x64"] }, { target: "deb", arch: ["x64"] },
		]);
		assert.equal(config.linux.syncDesktopName, true);
		assert.equal(config.publish, null);
	});

	it("keeps the Russian macOS locale and requires notarization for the release configuration", () => {
		assert.ok(config.mac.electronLanguages.includes("ru"));
		assert.match(config.mac.extendInfo.NSMicrophoneUsageDescription, /микрофон/i);
		assert.equal(config.mac.hardenedRuntime, true);
		assert.equal(config.mac.notarize, true);
	});

	it("deb has public maintainer metadata and a separate RU desktop identity", () => {
		const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
		assert.equal(pkg.author.name, "Amos Blomqvist");
		assert.equal(pkg.author.email, "255718537+amosblomqvist@users.noreply.github.com");
		assert.equal(pkg.homepage, "https://github.com/amosblomqvist/learnharness");
		assert.equal(config.linux.executableName, "learnharness-ru");
		assert.equal(config.deb.packageName, "learnharness-ru");
		assert.equal(pkg.desktopName, "learnharness-ru.desktop");
	});
});

describe("workflow action versions", () => {
	type Step = { uses?: string; with?: Record<string, unknown> };
	type Workflow = { jobs: Record<string, { steps?: Step[] }> };
	const yaml = require("js-yaml") as { load(source: string): Workflow };

	for (const filename of ["ci.yml", "release-ru-windows.yml"]) {
		it(`${filename} uses supported Action runtimes without changing the app's Node 26`, () => {
			const workflow = yaml.load(readFileSync(new URL(`../.github/workflows/${filename}`, import.meta.url), "utf8"));
			const expected = ["actions/checkout@v7", "actions/setup-node@v7"];
			if (filename === "release-ru-windows.yml") {
				expected.push("actions/upload-artifact@v7", "actions/download-artifact@v8");
			}
			const observed = new Set<string>();
			for (const job of Object.values(workflow.jobs)) {
				for (const step of job.steps ?? []) {
					if (!step.uses) continue;
					assert.ok(expected.includes(step.uses), `unexpected Action reference: ${step.uses}`);
					observed.add(step.uses);
					if (step.uses === "actions/setup-node@v7") {
						assert.equal(step.with?.["node-version"], "26");
						assert.equal(step.with?.cache, "npm");
					}
					if (step.uses === "actions/upload-artifact@v7") {
						assert.equal(step.with?.archive ?? true, true, "multi-file installers remain zipped artifacts");
					}
				}
			}
			assert.deepEqual([...observed].sort(), expected.sort());
		});
	}
});

describe("desktop release workflow", () => {
	type Step = {
		if?: string; run?: string; uses?: string; env?: Record<string, string>; with?: Record<string, unknown>;
	};
	type Workflow = {
		on: Record<string, unknown>;
		permissions: Record<string, string>;
		concurrency: { group: string; "cancel-in-progress": boolean };
		jobs: Record<string, {
			if?: string; needs?: string | string[]; uses?: string; steps: Step[];
			"runs-on"?: string; permissions?: Record<string, string>;
			strategy?: { matrix: { os?: string[]; include?: { os: string; platform: string; target?: string }[] } };
		}>;
	};
	const yaml = require("js-yaml") as { load(source: string): Workflow };
	const workflow = yaml.load(readFileSync(new URL("../.github/workflows/release-ru-windows.yml", import.meta.url), "utf8"));
	const ci = yaml.load(readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8"));
	const draft = workflow.jobs["prepare-draft"];
	const packaging = workflow.jobs.package;
	const unixPackaging = workflow.jobs["package-unix"];
	const source = workflow.jobs.source;
	const standalone = ci.jobs.standalone;
	const quality = ci.jobs.quality;
	assert.ok(draft && packaging && unixPackaging && source && standalone && quality, "the release, standalone and quality jobs are present");

	it("verifies the source tag before any release packaging and only writes to create a draft", () => {
		assert.deepEqual(Object.keys(workflow.on), ["workflow_dispatch"]);
		assert.deepEqual(workflow.permissions, { contents: "read" });
		assert.equal(packaging.needs, "source");
		assert.equal(unixPackaging.needs, "source");
		assert.equal(packaging["runs-on"], "windows-2025");
		assert.deepEqual(draft.needs, ["ci", "package", "package-unix"]);
		assert.equal(draft.if, "inputs.release_tag != ''");
		assert.deepEqual(draft.permissions, { contents: "write" });
		assert.equal(workflow.concurrency.group, "release-ru-desktop-${{ github.ref }}");
		assert.equal(workflow.concurrency["cancel-in-progress"], false);
		const tagCheck = source.steps.find(step => step.run?.includes("git rev-parse --verify"));
		assert.equal(tagCheck?.if, "inputs.release_tag != ''");
		assert.match(tagCheck?.run ?? "", /test "\$RELEASE_TAG" = "v\$version"[\s\S]*test "\$tag_commit" = "\$GITHUB_SHA"/);
		assert.ok(packaging.steps.some(step => step.run === "npx.cmd --no-install electron-builder --win --x64 --publish never"));
		assert.ok(Object.hasOwn(ci.on, "workflow_call"));
		assert.equal(workflow.jobs.ci?.uses, "./.github/workflows/ci.yml");
	});

	it("retains native coverage on all CI platforms and checks the Windows release bundle", () => {
		assert.deepEqual(quality.strategy?.matrix.os, ["ubuntu-24.04", "windows-2025", "macos-15"]);
		for (const command of ["npm run typecheck", "npm test", "npm run lint"]) {
			assert.ok(quality.steps.some(step => step.run === command), `${command} runs on every desktop platform`);
		}
		assert.deepEqual(standalone.strategy?.matrix.include, [
			{ os: "macos-15", platform: "mac-arm64" },
			{ os: "windows-2025", platform: "windows-x64" },
			{ os: "ubuntu-24.04", platform: "linux-x64" },
		]);
		for (const job of [standalone, packaging]) {
			const native = job.steps.find(step => step.run?.includes("pdf-native-render.test.ts"));
			assert.match(native?.run ?? "", /^npx(?:\.cmd --no-install)? electron --import tsx --test /);
			assert.equal(native?.env?.ELECTRON_RUN_AS_NODE, "1");
			assert.ok(job.steps.some(step => /^node scripts\/smoke-server\.mjs --electron(?: --isolated)?$/.test(step.run ?? "")));
		}
		assert.ok(packaging.steps.some(step => step.run?.includes("scripts/smoke-ru-desktop.mjs")));
	});

	it("packages the two Unix targets and confines macOS signing credentials to tagged runs", () => {
		assert.deepEqual(unixPackaging.strategy?.matrix.include, [
			{ os: "ubuntu-24.04", platform: "linux-x64", target: "linux" },
			{ os: "macos-26", platform: "mac-arm64", target: "mac" },
		]);
		const linux = unixPackaging.steps.find(step => step.run?.includes("electron-builder --linux"));
		const preview = unixPackaging.steps.find(step => step.run?.includes("mac.notarize=false"));
		const signed = unixPackaging.steps.find(step => step.run?.includes("forceCodeSigning=true"));
		const smoke = unixPackaging.steps.find(step => step.run?.includes("scripts/smoke-ru-package.sh"));
		assert.equal(linux?.if, "matrix.target == 'linux'");
		assert.match(linux?.run ?? "", /--linux --x64 --publish never/);
		assert.equal(preview?.if, "matrix.target == 'mac' && inputs.release_tag == ''");
		assert.match(preview?.run ?? "", /--mac --arm64 --publish never/);
		assert.equal(signed?.if, "matrix.target == 'mac' && inputs.release_tag != ''");
		assert.match(signed?.run ?? "", /-c\.dmg\.sign=true[\s\S]*notarytool submit[\s\S]*stapler staple/);
		assert.deepEqual(Object.keys(signed?.env ?? {}).sort(), [
			"APPLE_APP_SPECIFIC_PASSWORD", "APPLE_ID", "APPLE_TEAM_ID", "CSC_KEY_PASSWORD", "CSC_LINK",
		]);
		assert.equal(smoke?.env?.LH_MAC_SIGNED, "${{ inputs.release_tag != '' && '1' || '0' }}");
		assert.match(smoke?.run ?? "", /"\$PACKAGE_TARGET"/);
	});

	it("verifies the checksums and tag before creating a draft with all release files", () => {
		const upload = packaging.steps.find(step => step.uses === "actions/upload-artifact@v7");
		const uploadUnix = unixPackaging.steps.find(step => step.uses === "actions/upload-artifact@v7");
		assert.equal(upload?.with?.name, "learnharness-ru-windows-x64");
		assert.deepEqual(String(upload?.with?.path).trim().split(/\r?\n/), [
			"dist/release/LearnHarness-RU-x64-setup.exe",
			"dist/release/SHA256SUMS.txt",
		]);
		assert.equal(uploadUnix?.with?.name, "learnharness-ru-${{ matrix.platform }}");
		assert.equal(uploadUnix?.with?.["if-no-files-found"], "error");
		assert.ok(draft.steps.some(step => step.uses === "actions/download-artifact@v8"));
		const command = draft.steps.find(step => step.run?.includes("gh release create"))?.run ?? "";
		const files = command.match(/^files=\(\n([\s\S]+?)^\)/m)?.[1]?.trim().split(/\s+/);
		assert.deepEqual(files, [
			"LearnHarness-RU-x64-setup.exe",
			"LearnHarness-RU-linux-x64.AppImage",
			"LearnHarness-RU-linux-x64.deb",
			"LearnHarness-RU-mac-arm64.dmg",
		]);
		assert.match(command, /sha256sum "\$\{files\[@\]\}" > SHA256SUMS\.txt[\s\S]*sha256sum --check SHA256SUMS\.txt[\s\S]*test "\$tag_commit" = "\$GITHUB_SHA"[\s\S]*gh release create/);
		assert.match(command, /gh release create "\$RELEASE_TAG" "\$\{files\[@\]\}" SHA256SUMS\.txt/);
		assert.match(command, /--verify-tag --draft/);
	});
});
