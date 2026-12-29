import type { CheckSmokeOwner, SmokeRun } from "./deploy.ts";
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";

const execute = promisify(execFile);

export function isLocalOrigin(origin: string) {
  const url = new URL(origin);
  return (
    url.origin === origin &&
    url.protocol === "http:" &&
    url.hostname === "127.0.0.1" &&
    url.port !== ""
  );
}

/** Trusted, credential-free inputs. The service enforces the guard on every request. */
export function createBombadilAdapter(executable: string, specification: string) {
  return async (run: SmokeRun, guard: CheckSmokeOwner): Promise<boolean> => {
    const { origin } = run;
    if (!isAbsolute(executable) || !isAbsolute(specification) || !isLocalOrigin(origin))
      return false;
    const cwd = await mkdtemp(join(tmpdir(), "bombadil-"));
    try {
      const options = {
        cwd,
        env: { PATH: process.env.PATH, HOME: cwd, TMPDIR: cwd },
        timeout: 30000,
        killSignal: "SIGKILL" as const,
      };
      const version = await execute(executable, ["--version"], options);
      if (version.stdout.trim() !== "bombadil 0.8.1") return false;
      await guard(run, "bombadil");
      await execute(
        executable,
        [
          "browser",
          "test",
          origin,
          specification,
          "--headless",
          "--exit-on-violation",
          "--time-limit",
          "10s",
          "--output-path",
          join(cwd, "trace.bin"),
        ],
        options,
      );
      await guard(run, "bombadil");
      return true;
    } catch {
      return false;
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  };
}
