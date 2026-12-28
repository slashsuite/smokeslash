import { greet } from "@slashsuite/smokeslash-greetings";
import { version } from "../package.json" with { type: "json" };
import { executeVerify, type VerifyFormat } from "./verify/command.ts";
import {
  createExampleVerifyRunner,
  EXAMPLE_CHECK_IDS,
  isExampleCheckId,
  type ExampleCheckId,
} from "./verify/example.ts";
import type { VerifyRunner } from "./verify/runner.ts";

const USAGE = `usage:
  smokeslash verify [--json]                                  verify workspace isolation
  smokeslash verify --example [--broken <check-id>] [--json]  run synthetic isolation example
  smokeslash greet <name>                                     greet someone
  smokeslash --version                                        print the version
  smokeslash --help                                           print this help
`;

const VERIFY_USAGE = `usage:
  smokeslash verify [--json]                                  verify workspace isolation
  smokeslash verify --example [--broken <check-id>] [--json]  run synthetic isolation example
  smokeslash verify --help                                    print this help

example check ids:
${EXAMPLE_CHECK_IDS.map((id) => `  ${id}`).join("\n")}
`;

type Streams = { out: (text: string) => void; err: (text: string) => void };

export interface CliOptions {
  readonly verifyRunner?: VerifyRunner;
}

const processStreams: Streams = {
  out: (text) => void process.stdout.write(text),
  err: (text) => void process.stderr.write(text),
};

const FLAGS: Record<string, (io: Streams) => void> = {
  "--version": (io) => io.out(`smokeslash ${version}\n`),
  "-v": (io) => io.out(`smokeslash ${version}\n`),
  "--help": (io) => io.out(USAGE),
  "-h": (io) => io.out(USAGE),
};

type ParsedVerifyArgs =
  | { kind: "help" }
  | { kind: "error"; message?: string }
  | { kind: "run"; format: VerifyFormat; example: false }
  | { kind: "run"; format: VerifyFormat; example: true; broken?: ExampleCheckId };

interface VerifyArgState {
  format: VerifyFormat | null;
  example: boolean;
  sawBroken: boolean;
  broken: ExampleCheckId | undefined;
}

function parseBrokenArg(
  arg: string,
  args: readonly string[],
  index: number,
): { ok: true; id: ExampleCheckId; nextIndex: number } | { ok: false; message: string } {
  const isInline = arg.startsWith("--broken=");
  const value = isInline ? arg.slice("--broken=".length) : args[index + 1];
  const nextIndex = isInline ? index : index + 1;
  if (value === undefined || value.length === 0) {
    return { ok: false, message: "error: --broken requires a check id" };
  }
  if (!isExampleCheckId(value)) {
    return { ok: false, message: "error: unknown check id for --broken" };
  }
  return { ok: true, id: value, nextIndex };
}

function consumeVerifyArg(
  arg: string,
  args: readonly string[],
  index: number,
  state: VerifyArgState,
): { ok: true; nextIndex: number } | { ok: false; message?: string } {
  if (arg === "--json") {
    if (state.format !== null) return { ok: false };
    state.format = "json";
    return { ok: true, nextIndex: index };
  }
  if (arg === "--example") {
    if (state.example) return { ok: false };
    state.example = true;
    return { ok: true, nextIndex: index };
  }
  if (arg === "--broken" || arg.startsWith("--broken=")) {
    if (state.sawBroken) return { ok: false };
    state.sawBroken = true;
    const parsed = parseBrokenArg(arg, args, index);
    if (!parsed.ok) return parsed;
    state.broken = parsed.id;
    return { ok: true, nextIndex: parsed.nextIndex };
  }
  return { ok: false };
}

function finalizeVerifyArgs(state: VerifyArgState): ParsedVerifyArgs {
  if (state.sawBroken && !state.example) {
    return { kind: "error", message: "error: --broken requires --example" };
  }
  const format: VerifyFormat = state.format ?? "human";
  if (!state.example) {
    return { kind: "run", format, example: false };
  }
  return state.broken !== undefined
    ? { kind: "run", format, example: true, broken: state.broken }
    : { kind: "run", format, example: true };
}

function parseVerifyArgs(args: readonly string[]): ParsedVerifyArgs {
  if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) {
    return { kind: "help" };
  }
  const state: VerifyArgState = {
    format: null,
    example: false,
    sawBroken: false,
    broken: undefined,
  };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === undefined) return { kind: "error" };
    const step = consumeVerifyArg(arg, args, i, state);
    if (!step.ok) {
      return step.message !== undefined
        ? { kind: "error", message: step.message }
        : { kind: "error" };
    }
    i = step.nextIndex;
  }
  return finalizeVerifyArgs(state);
}

async function runVerifyCommand(
  args: readonly string[],
  io: Streams,
  options: CliOptions,
): Promise<number> {
  const parsed = parseVerifyArgs(args);
  if (parsed.kind === "help") {
    io.out(VERIFY_USAGE);
    return 0;
  }
  if (parsed.kind === "error") {
    if (parsed.message !== undefined) {
      io.err(`${parsed.message}\n`);
    }
    io.err(VERIFY_USAGE);
    return 2;
  }
  if (parsed.example) {
    const runner = createExampleVerifyRunner(parsed.broken);
    const result = await executeVerify(runner, parsed.format, {
      syntheticExample: true,
      brokenCheckId: parsed.broken,
    });
    io.out(result.output);
    return result.exitCode;
  }
  const result = await executeVerify(options.verifyRunner, parsed.format);
  io.out(result.output);
  return result.exitCode;
}

/** Runs one command line and returns its exit code: 0 ok, 1 failed/incomplete, 2 usage error. */
export async function run(
  argv: string[],
  io: Streams = processStreams,
  options: CliOptions = {},
): Promise<number> {
  const [first = "", ...rest] = argv;
  const flag = FLAGS[first];
  if (flag && rest.length === 0) {
    flag(io);
    return 0;
  }
  if (first === "verify") {
    return runVerifyCommand(rest, io, options);
  }
  const [name] = rest;
  if (first === "greet" && name !== undefined && rest.length === 1) {
    io.out(`${greet(name)}\n`);
    return 0;
  }
  io.err(USAGE);
  return 2;
}
