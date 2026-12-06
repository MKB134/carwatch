// Загрузка конфига: config.json + secrets.json (токены, не для git).
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
export const SECRETS = join(ROOT, 'secrets.json');

export function loadConfig() {
  const cfg = JSON.parse(readFileSync(join(ROOT, 'config.json'), 'utf8'));
  if (existsSync(SECRETS)) {
    const secrets = JSON.parse(readFileSync(SECRETS, 'utf8'));
    cfg.notify = cfg.notify || {};
    cfg.notify.telegram = { ...(cfg.notify.telegram || {}), ...(secrets.telegram || {}) };
  }
  return cfg;
}

export function saveSecrets(patch) {
  let cur = {};
  if (existsSync(SECRETS)) {
    try {
      cur = JSON.parse(readFileSync(SECRETS, 'utf8'));
    } catch {
      cur = {};
    }
  }
  cur.telegram = { ...(cur.telegram || {}), ...(patch.telegram || {}) };
  writeFileSync(SECRETS, JSON.stringify(cur, null, 2) + '\n', { mode: 0o600 });
}
