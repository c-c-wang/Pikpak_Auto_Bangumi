import { createLogger } from "../logger.ts";

const logger = createLogger("subtitle-probe");

export type ProbeTool = "ffprobe" | "mediainfo";

export interface SubtitleProbeTrack {
  index: number;
  languageTag: string | null;
  title: string | null;
  codec: string | null;
  dispositionDefault: boolean;
}

export interface SubtitleProbeResult {
  tool: ProbeTool;
  success: boolean;
  tracks: SubtitleProbeTrack[];
  rawOutput: string;
  error?: string;
}

export interface SubtitleProbeExecution {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface SubtitleProbeAdapterDependencies {
  runCommand?: (command: string, args: string[]) => SubtitleProbeExecution;
}

export interface ProbeAvailability {
  ffprobe: boolean;
  mediainfo: boolean;
}

function defaultRunCommand(command: string, args: string[]): SubtitleProbeExecution {
  const proc = Bun.spawnSync([command, ...args], {
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    exitCode: proc.exitCode,
    stdout: Buffer.from(proc.stdout).toString("utf-8"),
    stderr: Buffer.from(proc.stderr).toString("utf-8"),
  };
}

function parseFfprobeOutput(stdout: string): SubtitleProbeTrack[] {
  const parsed = JSON.parse(stdout) as {
    streams?: Array<{
      index?: number;
      codec_name?: string;
      tags?: { language?: string; title?: string };
      disposition?: { default?: number };
    }>;
  };

  return (parsed.streams ?? []).map((stream) => ({
    index: stream.index ?? -1,
    languageTag: stream.tags?.language?.trim() ?? null,
    title: stream.tags?.title?.trim() ?? null,
    codec: stream.codec_name?.trim() ?? null,
    dispositionDefault: (stream.disposition?.default ?? 0) === 1,
  }));
}

function parseMediainfoOutput(stdout: string): SubtitleProbeTrack[] {
  const parsed = JSON.parse(stdout) as {
    media?: {
      track?: Array<{
        "@type"?: string;
        ID?: string;
        Language?: string;
        Title?: string;
        CodecID?: string;
        Default?: string;
      }>;
    };
  };

  return (parsed.media?.track ?? [])
    .filter((track) => (track["@type"] ?? "").toLowerCase() === "text")
    .map((track) => ({
      index: Number.parseInt(track.ID ?? "-1", 10),
      languageTag: track.Language?.trim() ?? null,
      title: track.Title?.trim() ?? null,
      codec: track.CodecID?.trim() ?? null,
      dispositionDefault: (track.Default ?? "").toLowerCase() === "yes",
    }));
}

function runFfprobe(filePath: string, runCommand: (command: string, args: string[]) => SubtitleProbeExecution): SubtitleProbeResult {
  const execution = runCommand("ffprobe", [
    "-v",
    "error",
    "-select_streams",
    "s",
    "-show_entries",
    "stream=index,codec_name:stream_tags=language,title:stream_disposition=default",
    "-of",
    "json",
    filePath,
  ]);

  if (execution.exitCode !== 0) {
    return {
      tool: "ffprobe",
      success: false,
      tracks: [],
      rawOutput: execution.stdout,
      error: execution.stderr || `ffprobe exited with code ${execution.exitCode}`,
    };
  }

  try {
    return {
      tool: "ffprobe",
      success: true,
      tracks: parseFfprobeOutput(execution.stdout),
      rawOutput: execution.stdout,
    };
  } catch (error) {
    return {
      tool: "ffprobe",
      success: false,
      tracks: [],
      rawOutput: execution.stdout,
      error: `ffprobe output parse failed: ${String(error)}`,
    };
  }
}

function runMediainfo(filePath: string, runCommand: (command: string, args: string[]) => SubtitleProbeExecution): SubtitleProbeResult {
  const execution = runCommand("mediainfo", ["--Output=JSON", filePath]);

  if (execution.exitCode !== 0) {
    return {
      tool: "mediainfo",
      success: false,
      tracks: [],
      rawOutput: execution.stdout,
      error: execution.stderr || `mediainfo exited with code ${execution.exitCode}`,
    };
  }

  try {
    return {
      tool: "mediainfo",
      success: true,
      tracks: parseMediainfoOutput(execution.stdout),
      rawOutput: execution.stdout,
    };
  } catch (error) {
    return {
      tool: "mediainfo",
      success: false,
      tracks: [],
      rawOutput: execution.stdout,
      error: `mediainfo output parse failed: ${String(error)}`,
    };
  }
}

export function checkProbeAvailability(
  dependencies: SubtitleProbeAdapterDependencies = {},
): ProbeAvailability {
  const runCommand = dependencies.runCommand ?? defaultRunCommand;
  const ffprobe = runCommand("ffprobe", ["-version"]).exitCode === 0;
  const mediainfo = runCommand("mediainfo", ["--Version"]).exitCode === 0;
  return { ffprobe, mediainfo };
}

export function probeSubtitleTracks(
  filePath: string,
  dependencies: SubtitleProbeAdapterDependencies = {},
): SubtitleProbeResult {
  const runCommand = dependencies.runCommand ?? defaultRunCommand;
  const primary = runFfprobe(filePath, runCommand);
  if (primary.success && primary.tracks.length > 0) {
    return primary;
  }

  const fallback = runMediainfo(filePath, runCommand);
  if (fallback.success) {
    logger.warn("Primary subtitle probe incomplete, using mediainfo fallback", {
      filePath,
      ffprobeTrackCount: primary.tracks.length,
      mediainfoTrackCount: fallback.tracks.length,
    });
    return fallback;
  }

  return {
    tool: "ffprobe",
    success: false,
    tracks: [],
    rawOutput: `${primary.rawOutput}\n${fallback.rawOutput}`,
    error: [primary.error, fallback.error].filter(Boolean).join("; "),
  };
}
