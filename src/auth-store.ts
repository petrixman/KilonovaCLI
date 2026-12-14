import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface StoredCredentials {
  baseUrl?: string;
  sessionId?: string;
  bearerToken?: string;
  username?: string;
  savedAt?: string;
}

export function getCredentialsPath(): string {
  if (process.env.KILONOVA_CONFIG_PATH) {
    return process.env.KILONOVA_CONFIG_PATH;
  }
  const xdgConfig = process.env.XDG_CONFIG_HOME;
  const baseDir = xdgConfig
    ? path.join(xdgConfig, "kilonova-cli")
    : path.join(os.homedir(), ".config", "kilonova-cli");
  return path.join(baseDir, "credentials.json");
}

export function loadStoredCredentials(): StoredCredentials | null {
  const filePath = getCredentialsPath();
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw) as StoredCredentials;
    if (parsed && typeof parsed === "object") {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

export function saveStoredCredentials(creds: StoredCredentials): string {
  const filePath = getCredentialsPath();
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const payload: StoredCredentials = {
    ...creds,
    savedAt: new Date().toISOString(),
  };
  fs.writeFileSync(filePath, JSON.stringify(payload, null, 2) + "\n", {
    mode: 0o600,
  });
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // Ignore on platforms where chmod is unsupported
  }
  return filePath;
}

export function clearStoredCredentials(): boolean {
  const filePath = getCredentialsPath();
  try {
    fs.unlinkSync(filePath);
    return true;
  } catch {
    return false;
  }
}

export function resolveEnvCredentials(): StoredCredentials {
  const sessionId =
    process.env.KILONOVA_SESSION ||
    process.env.KILONOVA_SESSION_ID ||
    process.env.KILONOVA_API_KEY;
  const bearerToken =
    process.env.KILONOVA_TOKEN || process.env.KILONOVA_BEARER_TOKEN;
  const baseUrl = process.env.KILONOVA_BASE_URL;

  return {
    ...(baseUrl ? { baseUrl } : {}),
    ...(sessionId ? { sessionId } : {}),
    ...(bearerToken ? { bearerToken } : {}),
  };
}
