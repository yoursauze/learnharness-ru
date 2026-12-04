import { spawnSync } from "node:child_process";

const result = spawnSync(process.execPath, [
	"--import", "tsx", "--test",
	...process.argv.slice(2),
	"tests/*.test.ts", "tests/*.test.tsx",
], {
	stdio: "inherit",
	env: { ...process.env, NODE_ENV: "test" },
});

if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
