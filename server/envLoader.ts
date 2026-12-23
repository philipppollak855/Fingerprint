import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import dotenv from 'dotenv';

export interface EnvLoadResult {
  loadedFiles: string[];
  recommendedPersistentPath: string;
}

/**
 * Loads environment variables in priority order without overwriting already-set values:
 * 1. Existing process.env (e.g. shell / AI Studio secrets)
 * 2. Local project `.env` (if present)
 * 3. Parent directory `.abdruckatelier.env` (survives re-extracting a fresh ZIP folder)
 * 4. User home directory `~/.abdruckatelier.env` (survives moving/replacing the project folder anywhere)
 *
 * Also checks `~/.abdruckatelier/.env` for users who prefer a dedicated config folder.
 */
export function loadPersistentEnv(options?: {
  projectDir?: string;
  homeDir?: string;
  targetEnv?: Record<string, string | undefined>;
}): EnvLoadResult {
  const projectDir = path.resolve(options?.projectDir ?? process.cwd());
  const homeDir = options?.homeDir ?? os.homedir();
  const targetEnv = options?.targetEnv ?? process.env;

  const candidates = [
    path.join(projectDir, '.env'),
    path.resolve(projectDir, '..', '.abdruckatelier.env'),
    path.join(homeDir, '.abdruckatelier.env'),
    path.join(homeDir, '.abdruckatelier', '.env'),
  ];

  const loadedFiles: string[] = [];

  for (const filePath of candidates) {
    if (!fs.existsSync(filePath)) continue;
    try {
      const raw = fs.readFileSync(filePath, 'utf8');
      const parsed = dotenv.parse(raw);
      let appliedAny = false;
      for (const [key, value] of Object.entries(parsed)) {
        const existing = targetEnv[key];
        const isPlaceholder =
          existing === undefined ||
          existing.trim() === '' ||
          existing.trim() === 'MY_GEMINI_API_KEY' ||
          existing.trim() === 'MY_APP_URL';
        if (isPlaceholder && value.trim() !== '') {
          targetEnv[key] = value;
          appliedAny = true;
        }
      }
      if (appliedAny || Object.keys(parsed).length > 0) {
        loadedFiles.push(filePath);
      }
    } catch {
      // Ignore unreadable candidate file and continue to next fallback
    }
  }

  return {
    loadedFiles,
    recommendedPersistentPath: path.join(homeDir, '.abdruckatelier.env'),
  };
}
