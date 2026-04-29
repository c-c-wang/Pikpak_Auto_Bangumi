import { describe, expect, mock, test } from "bun:test";
import { runJimakuSyncCommand } from "../../src/cli/jimaku-sync-command.ts";

describe("Jimaku sync CLI command", () => {
  test("parses rollout flags and delegates to sync service", async () => {
    const syncJimakuSubjects = mock(async () => ({
      counts: {
        downloaded: 1,
        delivered: 0,
        failed: 0,
        harvested: 0,
        manualConfirmation: 0,
        skipped: 0,
        timedOut: 0,
      },
      metrics: {
        parseStabilityRate: 1,
        deliveryFailureRate: 0,
        rollbackSuggested: false,
        rollbackReason: null,
      },
      items: [],
      mode: "download",
      maxSubjects: 3,
      dbPath: "data/backups/sample.db",
    }));
    const lines: string[] = [];

    await runJimakuSyncCommand([
      "--db-path",
      "data/backups/sample.db",
      "--mode",
      "download",
      "--max-subjects",
      "3",
      "--subject-interval-seconds",
      "5",
      "--subject-timeout-seconds",
      "45",
      "--status-only",
    ], {
      syncJimakuSubjects,
      writeLine: (line) => {
        lines.push(line);
      },
    });

    expect(syncJimakuSubjects).toHaveBeenCalledTimes(1);
    expect(syncJimakuSubjects.mock.calls[0]?.[0]).toMatchObject({
      dbPath: "data/backups/sample.db",
      mode: "download",
      maxSubjects: 3,
      subjectCadenceMs: 5000,
      subjectTimeoutMs: 45000,
      statusOnly: true,
    });
    expect(lines.join("\n")).toContain('"mode": "download"');
  });

  test("defaults to read-only and wires manual confirmation + rollback threshold", async () => {
    const syncJimakuSubjects = mock(async () => ({
      counts: {
        downloaded: 0,
        delivered: 0,
        failed: 0,
        harvested: 1,
        manualConfirmation: 0,
        skipped: 0,
        timedOut: 0,
      },
      metrics: {
        parseStabilityRate: 1,
        deliveryFailureRate: null,
        rollbackSuggested: false,
        rollbackReason: null,
      },
      items: [],
      mode: "read-only",
      maxSubjects: 10,
      dbPath: undefined,
    }));

    await runJimakuSyncCommand([
      "--manual-confirm-ambiguous",
      "--rollback-threshold",
      "0.25",
    ], {
      syncJimakuSubjects,
      writeLine: () => {},
    });

    expect(syncJimakuSubjects).toHaveBeenCalledTimes(1);
    expect(syncJimakuSubjects.mock.calls[0]?.[0]).toMatchObject({
      mode: "read-only",
      rollbackFailureRateThreshold: 0.25,
    });
    expect(typeof syncJimakuSubjects.mock.calls[0]?.[0]?.manualConfirm).toBe("function");
  });
});