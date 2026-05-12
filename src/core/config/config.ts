import { readFileSync, writeFileSync, existsSync, mkdirSync } from "fs";
import { dirname, isAbsolute, resolve } from "path";
import { AppConfigSchema, type AppConfig } from "./schema.ts";
import { createLogger } from "../logger.ts";

const logger = createLogger("config");
const MASKED_VALUE = "***";

const DEFAULT_CONFIG_PATH = resolve(import.meta.dir, "../../..", "config.json");

export function getDefaultConfigPath(): string {
  return DEFAULT_CONFIG_PATH;
}

export function resolveConfigPath(targetPath: string): string {
  if (!targetPath || targetPath === ":memory:" || isAbsolute(targetPath)) {
    return targetPath;
  }

  return resolve(dirname(_configPath), targetPath);
}

function expandEnvVars(value: unknown): unknown {
  if (typeof value === "string") {
    return value.replace(/\$\{([^}]+)}/g, (_, envKey: string) => {
      return process.env[envKey] ?? "";
    });
  }
  if (Array.isArray(value)) {
    return value.map(expandEnvVars);
  }
  if (value !== null && typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      result[k] = expandEnvVars(v);
    }
    return result;
  }
  return value;
}

let _config: AppConfig | null = null;
let _configPath = DEFAULT_CONFIG_PATH;

function preserveMaskedSensitiveFields(current: AppConfig, partial: Partial<AppConfig>): Partial<AppConfig> {
  const normalized = structuredClone(partial) as Partial<AppConfig>;

  if (normalized.pikpak?.password === MASKED_VALUE) {
    normalized.pikpak.password = current.pikpak.password;
  }
  if (normalized.pikpak?.refreshToken === MASKED_VALUE) {
    normalized.pikpak.refreshToken = current.pikpak.refreshToken;
  }
  if (normalized.general?.jwtSecret === MASKED_VALUE) {
    normalized.general.jwtSecret = current.general.jwtSecret;
  }
  if (normalized.dandanplay?.appSecret === MASKED_VALUE) {
    normalized.dandanplay.appSecret = current.dandanplay.appSecret;
  }
  if (normalized.tmdb?.apiKey === MASKED_VALUE) {
    normalized.tmdb.apiKey = current.tmdb.apiKey;
  }
  if (normalized.bangumi?.token === MASKED_VALUE) {
    normalized.bangumi.token = current.bangumi.token;
  }

  return normalized;
}

export function loadConfig(configPath?: string): AppConfig {
  _configPath = configPath ? resolve(configPath) : DEFAULT_CONFIG_PATH;

  if (!existsSync(_configPath)) {
    logger.info("Config file not found, generating defaults", { path: _configPath });
    const defaults = AppConfigSchema.parse({});
    saveConfig(defaults);
    _config = defaults;
    return _config;
  }

  const raw = readFileSync(_configPath, "utf-8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    logger.error("Failed to parse config JSON", { path: _configPath, error: String(e) });
    throw new Error(`Invalid JSON in ${_configPath}`);
  }

  const expanded = expandEnvVars(parsed);
  const result = AppConfigSchema.safeParse(expanded);

  if (!result.success) {
    logger.error("Config validation failed", { errors: result.error.issues });
    throw new Error(`Config validation failed: ${result.error.message}`);
  }

  _config = result.data;
  logger.info("Config loaded", { path: _configPath });
  return _config;
}

export function saveConfig(config: AppConfig, configPath?: string): void {
  const targetPath = configPath ? resolve(configPath) : _configPath;
  const dir = dirname(targetPath);
  if (dir && dir !== ".") {
    mkdirSync(dir, { recursive: true });
  }
  writeFileSync(targetPath, JSON.stringify(config, null, 2), "utf-8");
  _config = config;
  logger.info("Config saved", { path: targetPath });
}

export function getConfig(): AppConfig {
  if (!_config) {
    return loadConfig();
  }
  return _config;
}

export function updateConfig(partial: Partial<AppConfig>): AppConfig {
  const current = getConfig();
  const normalized = preserveMaskedSensitiveFields(current, partial);
  const merged = {
    ...current,
    ...normalized,
    general: { ...current.general, ...(normalized.general ?? {}) },
    pikpak: { ...current.pikpak, ...(normalized.pikpak ?? {}) },
    rss: { ...current.rss, ...(normalized.rss ?? {}) },
    rename: { ...current.rename, ...(normalized.rename ?? {}) },
    subtitleValidation: { ...current.subtitleValidation, ...(normalized.subtitleValidation ?? {}) },
    dandanplay: { ...current.dandanplay, ...(normalized.dandanplay ?? {}) },
    jimaku: { ...current.jimaku, ...(normalized.jimaku ?? {}) },
    tmdb: { ...current.tmdb, ...(normalized.tmdb ?? {}) },
    bangumi: { ...current.bangumi, ...(normalized.bangumi ?? {}) },
  };

  const result = AppConfigSchema.safeParse(merged);
  if (!result.success) {
    logger.error("Config update validation failed", { errors: result.error.issues });
    throw new Error(`Config validation failed: ${result.error.message}`);
  }

  saveConfig(result.data);
  return result.data;
}

export { expandEnvVars };
