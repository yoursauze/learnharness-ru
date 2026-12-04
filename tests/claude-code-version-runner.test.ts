/** Real execFile boundary, authored fixture executables only. Never the installed CLI. */
import assert from "node:assert/strict";
import { execFileSync, type spawn } from "node:child_process";
import { accessSync, constants, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { resolveClaudeBinary } from "../src/agent/claude-code/binary.ts";
import { readClaudeVersion } from "../src/agent/claude-code/installation.ts";
import { createClaudeLauncher } from "../src/agent/claude-code/launch.ts";

type FixtureMode = "normal" | "oversize" | "hang" | "env-check";

function makeWindowsFixture(binary: string, pidFile: string, mode: FixtureMode): void {
	const source = binary + ".cs";
	const run = mode === "hang" ? `
		File.WriteAllText(${JSON.stringify(pidFile)}, Process.GetCurrentProcess().Id.ToString());
		Thread.Sleep(Timeout.Infinite);
	` : mode === "oversize" ? "Console.Write(new String('x', 100000));" : `
		${mode === "env-check" ? `
		if (Environment.GetEnvironmentVariable("LH_DESKTOP_API_SECRET") != null ||
			Environment.GetEnvironmentVariable("LH_DESKTOP_SERVER") != null) return 3;
		if (Environment.GetEnvironmentVariable("ANTHROPIC_AUTH_TOKEN") != "synthetic-version-token") return 4;
		` : ""}
		Console.Write("2.1.310 (Claude Code)\\n");
	`;
	writeFileSync(source, `
using System;
using System.Diagnostics;
using System.IO;
using System.Threading;

public static class ClaudeVersionFixture {
	public static int Main(string[] args) {
		if (args.Length != 1 || args[0] != "--version") return 2;
		${run}
		return 0;
	}
}
`);
	// Windows PowerShell 5.1 can compile a console executable with .NET Framework.
	const powershell = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
	execFileSync(powershell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command",
		"$ErrorActionPreference = 'Stop'; Add-Type -LiteralPath $env:LH_FIXTURE_SOURCE -OutputAssembly $env:LH_FIXTURE_BINARY -OutputType ConsoleApplication"], {
		env: { ...process.env, LH_FIXTURE_SOURCE: source, LH_FIXTURE_BINARY: binary },
		windowsHide: true,
		timeout: 15_000,
	});
}

function makePosixFixture(binary: string, pidFile: string, mode: FixtureMode): void {
	const body = mode === "hang" ? `
import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
process.on("SIGTERM", () => {});
setInterval(() => {}, 1000);
` : mode === "oversize" ? 'process.stdout.write("x".repeat(100000));' : `
if (JSON.stringify(process.argv.slice(2)) !== '["--version"]') process.exit(2);
${mode === "env-check" ? `
if (process.env.LH_DESKTOP_API_SECRET !== undefined || process.env.LH_DESKTOP_SERVER !== undefined) process.exit(3);
if (process.env.ANTHROPIC_AUTH_TOKEN !== "synthetic-version-token") process.exit(4);
` : ""}
process.stdout.write("2.1.310 (Claude Code)\\n");
`;
	const shellQuote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
	const script = binary + ".mjs";
	writeFileSync(script, body);
	writeFileSync(binary, `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(script)} "$@"\n`, { mode: 0o755 });
}

function fixture(t: TestContext, mode: FixtureMode, name = "claude") {
	const dir = mkdtempSync(join(tmpdir(), "lh-version-runner-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const bin = join(dir, "bin");
	mkdirSync(bin);
	const binary = join(bin, process.platform === "win32" ? `${name}.exe` : name);
	const pidFile = binary + ".pid";
	if (process.platform === "win32") makeWindowsFixture(binary, pidFile, mode);
	else makePosixFixture(binary, pidFile, mode);
	return { dir, binary, pidFile };
}

test("production version runner directly executes a spaced/metacharacter filename with only --version", async (t) => {
	const { binary } = fixture(t, "normal", "claude ; fixture");
	assert.equal(await readClaudeVersion(binary), "2.1.310 (Claude Code)\n");
});

test("production version probe excludes desktop authority but retains native CLI auth", async (t) => {
	const names = ["LH_DESKTOP_API_SECRET", "LH_DESKTOP_SERVER", "ANTHROPIC_AUTH_TOKEN"] as const;
	const saved = names.map((name) => [name, process.env[name]] as const);
	t.after(() => {
		for (const [name, value] of saved) {
			if (value === undefined) delete process.env[name]; else process.env[name] = value;
		}
	});
	process.env.LH_DESKTOP_API_SECRET = "v".repeat(64);
	process.env.LH_DESKTOP_SERVER = "1";
	process.env.ANTHROPIC_AUTH_TOKEN = "synthetic-version-token";
	const { binary } = fixture(t, "env-check");
	assert.equal(await readClaudeVersion(binary), "2.1.310 (Claude Code)\n");
	assert.equal(process.env.LH_DESKTOP_API_SECRET, "v".repeat(64));
	assert.equal(process.env.LH_DESKTOP_SERVER, "1", "the probe cannot change the parent mode");
});

test("production version runner bounds stdout", async (t) => {
	const { binary } = fixture(t, "oversize");
	await assert.rejects(readClaudeVersion(binary), (error: NodeJS.ErrnoException) => error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER");
});

test("production version runner times out and SIGKILLs an uncooperative fixture", { timeout: 25_000 }, async (t) => {
	const { binary, pidFile } = fixture(t, "hang");
	const start = Date.now();
	await assert.rejects(readClaudeVersion(binary), (error: Error & { signal?: string }) => error.signal === "SIGKILL");
	assert(Date.now() - start < 8500, "bounded five-second timeout");
	const pid = Number(readFileSync(pidFile, "utf8"));
	assert.throws(() => process.kill(pid, 0), /ESRCH/, "fixture no longer exists");
});

test("relative PATH is resolved at server cwd and stays the same for probe and model launch", async (t) => {
	const { dir, binary } = fixture(t, "normal");
	const found = resolveClaudeBinary({ env: { PATH: "./bin" }, homeDir: dir, platform: process.platform, cwd: dir,
		isExecutable: (path) => { try { accessSync(path, constants.X_OK); return statSync(path).isFile(); } catch { return false; } },
	});
	assert.equal(found, binary);
	assert.equal(await readClaudeVersion(found!), "2.1.310 (Claude Code)\n", "probe changes cwd to tmpdir but executes the discovered file");
	let spawned = false;
	const launch = createClaudeLauncher({ findBinary: () => found,
		spawnProcess: ((path: string) => { assert.equal(path, binary); spawned = true; return null; }) as unknown as typeof spawn,
	});
	await launch(["-p"], { cwd: tmpdir(), env: { NODE_ENV: "test" } });
	assert(spawned, "same verified absolute identity passed to the model launcher");
});
