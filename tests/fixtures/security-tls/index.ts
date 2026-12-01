import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export function createLocalTlsFixture(hostname: string): { cert: Buffer; key: Buffer } {
	const directory = mkdtempSync(join(tmpdir(), "learnharness-tls-"));
	const certPath = join(directory, "cert.pem");
	const keyPath = join(directory, "key.pem");
	try {
		const args = [
			"req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-sha256",
			"-subj", `/CN=${hostname}`, "-addext", `subjectAltName=DNS:${hostname}`,
			"-out", certPath, "-keyout", keyPath,
		];
		const options = { stdio: "ignore", windowsHide: true } as const;
		let result = spawnSync("openssl", args, options);
		if (process.platform === "win32" && (result.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
			// Git for Windows provides OpenSSL even when only git.exe is on PATH.
			const gitExecPath = execFileSync("git", ["--exec-path"], { encoding: "utf8", windowsHide: true }).trim();
			const openssl = resolve(gitExecPath, "..", "..", "..", "usr", "bin", "openssl.exe");
			result = spawnSync(openssl, args, options);
		}
		if (result.error) throw result.error;
		if (result.status !== 0) throw new Error(`OpenSSL could not generate a test certificate (exit ${result.status})`);
		return { cert: readFileSync(certPath), key: readFileSync(keyPath) };
	} finally {
		rmSync(certPath, { force: true });
		rmSync(keyPath, { force: true });
		rmdirSync(directory);
	}
}
