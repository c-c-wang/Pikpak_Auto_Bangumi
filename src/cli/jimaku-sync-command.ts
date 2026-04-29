import { createLogger } from "../core/logger.ts";
import { syncJimakuSubjects, type JimakuSyncSummary } from "../core/jimaku/sync.ts";

const logger = createLogger("cli-jimaku-sync");

interface JimakuSyncCommandDependencies {
  syncJimakuSubjects?: typeof syncJimakuSubjects;
  writeLine?: (line: string) => void;
}

function readFlagValue(args: string[], index: number, flag: string): string {
  const value = args[index + 1];
  if (!value || value.startsWith("--")) {
    throw new Error(`Missing value for ${flag}`);
  }

  return value;
}

function parsePositiveInteger(value: string, flag: string): number {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`Invalid value for ${flag}: ${value}`);
  }

  return parsed;
}

function parseRate(value: string, flag: string): number {
  const parsed = Number.parseFloat(value);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
    throw new Error(`Invalid value for ${flag}: ${value}`);
  }

  return parsed;
}

function createManualConfirmPrompt(writeLine: (line: string) => void) {
  return (result: { subjectId: number; selectedSubtitleName?: string; reason?: string }) => {
    const subtitleName = result.selectedSubtitleName ?? "(unknown subtitle)";
    const reason = result.reason ?? "ambiguous mapping";
    const promptFn = globalThis.prompt;
    if (typeof promptFn !== "function") {
      writeLine(`Ambiguous mapping for subject ${result.subjectId} requires manual confirmation, but prompt is unavailable.`);
      return false;
    }

    const answer = promptFn(
      `Approve ambiguous subtitle delivery? subject=${result.subjectId}; subtitle=${subtitleName}; reason=${reason}; type yes/no`,
    );
    return (answer ?? "").trim().toLowerCase() === "yes";
  };
}

function parseArgs(args: string[]) {
  const options = {
    dbPath: undefined as string | undefined,
    mode: "read-only" as const,
    maxSubjects: 10,
    subjectCadenceMs: 30_000,
    subjectTimeoutMs: 30_000,
    stagingDir: undefined as string | undefined,
    statusOnly: false,
    manualConfirmAmbiguous: false,
    rollbackFailureRateThreshold: 0.3,
  };

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    switch (arg) {
      case "--db-path":
        options.dbPath = readFlagValue(args, index, arg);
        index += 1;
        break;
      case "--mode": {
        const value = readFlagValue(args, index, arg);
        if (value !== "read-only" && value !== "download" && value !== "delivery") {
          throw new Error(`Invalid value for --mode: ${value}`);
        }
        options.mode = value;
        index += 1;
        break;
      }
      case "--max-subjects":
        options.maxSubjects = parsePositiveInteger(readFlagValue(args, index, arg), arg);
        index += 1;
        break;
      case "--subject-interval-seconds":
        options.subjectCadenceMs = parsePositiveInteger(readFlagValue(args, index, arg), arg) * 1000;
        index += 1;
        break;
      case "--subject-timeout-seconds":
        options.subjectTimeoutMs = parsePositiveInteger(readFlagValue(args, index, arg), arg) * 1000;
        index += 1;
        break;
      case "--staging-dir":
        options.stagingDir = readFlagValue(args, index, arg);
        index += 1;
        break;
      case "--status-only":
        options.statusOnly = true;
        break;
      case "--manual-confirm-ambiguous":
        options.manualConfirmAmbiguous = true;
        break;
      case "--rollback-threshold":
        options.rollbackFailureRateThreshold = parseRate(readFlagValue(args, index, arg), arg);
        index += 1;
        break;
      default:
        throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return options;
}

function formatSummary(summary: JimakuSyncSummary): string {
  return JSON.stringify(summary, null, 2);
}

export async function runJimakuSyncCommand(
  args: string[],
  dependencies: JimakuSyncCommandDependencies = {},
): Promise<JimakuSyncSummary> {
  const options = parseArgs(args);
  const syncImpl = dependencies.syncJimakuSubjects ?? syncJimakuSubjects;
  const writeLine = dependencies.writeLine ?? console.log;

  logger.info("Running Jimaku sync command", {
    dbPath: options.dbPath,
    mode: options.mode,
    maxSubjects: options.maxSubjects,
    statusOnly: options.statusOnly,
  });

  const summary = await syncImpl({
    ...options,
    manualConfirm: options.manualConfirmAmbiguous ? createManualConfirmPrompt(writeLine) : undefined,
  });
  writeLine(formatSummary(summary));
  return summary;
}