import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import puppeteer from "puppeteer-core";
import { probeEnv } from "./smoke-demo-runtime.mjs";

const binary = path.resolve(process.argv[2] ?? "dist/win-unpacked/LearnHarness-RU.exe");
const evidence = process.argv[3] ? path.resolve(process.argv[3]) : undefined;
const profile = await mkdtemp(path.join(tmpdir(), "lh-ru-desktop-"));
const env = { ...probeEnv(process.env, profile), LH_PROFILE_DIR: profile };
delete env.LH_UPDATE_FEED;
const child = spawn(binary, ["--remote-debugging-port=0", `--user-data-dir=${profile}`], {
	cwd: path.dirname(binary), env, windowsHide: true, stdio: "ignore",
});
let launchError;
child.once("error", error => { launchError = error; });
let browser;
let page;

async function connect() {
	const portFile = path.join(profile, "DevToolsActivePort");
	for (let seconds = 0; seconds < 50; seconds++) {
		if (launchError) throw launchError;
		if (child.exitCode !== null) throw new Error(`Desktop exited with ${child.exitCode}`);
		const debug = await readFile(portFile, "utf8").catch(() => null);
		const port = Number(debug?.split("\n")[0]);
		if (port > 0) return puppeteer.connect({
			browserURL: `http://127.0.0.1:${port}`,
			defaultViewport: { width: 1280, height: 840 },
		});
		await delay(1000);
	}
	throw new Error("Desktop debugging port did not start");
}

try {
	browser = await connect();
	const target = await browser.waitForTarget(item => item.type() === "page" && item.url().startsWith("http://127.0.0.1:"), { timeout: 45_000 });
	page = await target.page();
	assert.ok(page);
	page.setDefaultTimeout(20_000);
	await page.waitForSelector('[data-testid="settings-entry"]', { visible: true });
	assert.equal(await page.$eval("html", element => element.lang), "ru");
	assert.match(await page.$eval("body", element => element.innerText), /[А-Яа-яЁё]{4}/);
	if (evidence) {
		await mkdir(evidence, { recursive: true });
		await page.screenshot({ path: path.join(evidence, "first-launch.png") });
	}
	const setup = '[data-testid="setup-cta-keys"], [data-testid="setup-cta"]';
	await page.locator(setup).click();
	await page.waitForSelector('[data-testid="setup-stage-keys"]', { visible: true });
	assert.match(await page.$eval('[data-testid="setup-dialog"]', element => element.innerText), /Настроить модели/);
	assert.match(await page.$eval('[data-testid="setup-key-provider"]', element => element.textContent), /Выберите провайдера/);
	await page.locator('[data-testid="setup-close"]').click();
	await page.waitForSelector('[data-testid="setup-dialog"]', { hidden: true });
	await page.keyboard.down("Control");
	await page.keyboard.press(",");
	await page.keyboard.up("Control");
	const providers = '[data-testid="settings-nav-keys"]';
	await page.waitForSelector(providers, { visible: true });
	assert.equal((await page.$eval(providers, element => element.textContent)).trim(), "Провайдеры");
	await page.locator(providers).click();
	const dictation = '[data-testid="dictation-language"]';
	await page.waitForFunction(selector => document.querySelector(`${selector} > span:first-child`)?.textContent?.trim() === "Русский", {}, dictation);
	if (evidence) await page.screenshot({ path: path.join(evidence, "dictation-language.png") });
	await page.locator(dictation).click();
	const russian = '[data-testid="dictation-language-ru"]';
	await page.waitForSelector(russian, { visible: true });
	assert.equal((await page.$eval(russian, element => element.textContent)).trim(), "Русский");
	const settings = await page.evaluate(async () => (await (await fetch("/api/settings")).json()).settings);
	assert.equal(settings?.dictation?.language, undefined, "Clean profile already had a stored dictation language");
	console.log("[smoke-ru-desktop] first launch and provider setup in Russian; default dictation: Русский on an empty profile");
} catch (error) {
	if (page && evidence) await page.screenshot({ path: path.join(evidence, "failure.png") }).catch(() => {});
	const log = await readFile(path.join(profile, "logs", "main.log"), "utf8").catch(() => "");
	if (log) console.error(log.split(/\r?\n/).slice(-12).join("\n"));
	throw error;
} finally {
	await browser?.close().catch(() => {});
	if (child.exitCode === null) child.kill();
}
