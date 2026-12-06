// Локальная веб-панель: http://127.0.0.1:7788
// Только localhost, без внешних зависимостей: node:http + статика из ./public.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, search, stats, meta, setFlag } from './db.mjs';
import { loadConfig } from './config.mjs';
import { makeNotifier } from './telegram.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const DB_FILE = process.env.CARWATCH_DB || join(ROOT, 'data', 'carwatch.db');
const PORT = Number(process.env.PORT || 7788);
const HOST = process.env.HOST || '127.0.0.1';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const db = openDb(DB_FILE);
const cfg = loadConfig();
const notifier = makeNotifier(cfg.notify);

// Состояние фонового скана (один за раз)
const scanState = { running: false, startedAt: null, finishedAt: null, error: null, log: [] };

function startScan(extra = []) {
  if (scanState.running) return false;
  scanState.running = true;
  scanState.startedAt = new Date().toISOString();
  scanState.finishedAt = null;
  scanState.error = null;
  scanState.log = [];

  const child = spawn(process.execPath, [join(ROOT, 'src', 'cli.mjs'), 'scan', ...extra], {
    cwd: ROOT,
  });
  const push = (chunk) => {
    const text = chunk.toString();
    scanState.log.push(text);
    if (scanState.log.length > 40) scanState.log.shift();
  };
  child.stdout.on('data', push);
  child.stderr.on('data', push);
  child.on('error', (e) => {
    scanState.error = e.message;
    scanState.running = false;
  });
  child.on('close', (code) => {
    scanState.running = false;
    scanState.finishedAt = new Date().toISOString();
    if (code !== 0) scanState.error = `скан завершился с кодом ${code}`;
  });
  return true;
}

const json = (res, code, data) => {
  const body = JSON.stringify(data);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
};

async function serveStatic(res, urlPath) {
  const rel = urlPath === '/' ? '/index.html' : urlPath;
  const file = join(ROOT, 'public', rel.replace(/\.\./g, ''));
  try {
    const data = await readFile(file);
    res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream' });
    res.end(data);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('not found');
  }
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const p = url.pathname;

  try {
    if (p === '/api/listings') {
      const q = url.searchParams;
      const num = (k) => (q.get(k) == null || q.get(k) === '' ? null : Number(q.get(k)));
      const { items, total } = search(db, {
        model: q.get('model') || null,
        region: q.get('region') || null,
        min: num('min'),
        max: num('max'),
        mileageMax: num('mileageMax'),
        yearFrom: num('yearFrom'),
        red: q.get('red') === '1',
        private: q.get('private') === '1',
        starred: q.get('starred') === '1',
        q: q.get('q') || null,
        sort: q.get('sort') || 'new',
        limit: num('limit') || 60,
        offset: num('offset') || 0,
      });
      return json(res, 200, { items, total });
    }

    if (p === '/api/stats') return json(res, 200, stats(db));

    if (p === '/api/meta') return json(res, 200, meta(db));

    if (p === '/api/scan' && req.method === 'POST') {
      const started = startScan();
      return json(res, started ? 200 : 409, { started, state: scanState });
    }

    if (p === '/api/scan/status') return json(res, 200, scanState);

    if (p === '/api/send' && req.method === 'POST') {
      let body = '';
      for await (const chunk of req) body += chunk;
      const { key } = JSON.parse(body || '{}');
      const row = db.prepare('SELECT * FROM listings WHERE key = ?').get(key);
      if (!row) return json(res, 404, { ok: false, error: 'объявление не найдено' });
      if (!notifier.enabled) return json(res, 400, { ok: false, error: 'Telegram не настроен' });
      const ok = await notifier.send({
        ...row,
        isRed: Boolean(row.is_red),
        isDealer: Boolean(row.is_dealer),
      });
      return json(res, ok ? 200 : 500, { ok, title: row.title });
    }

    if (p === '/api/flag' && req.method === 'POST') {
      let body = '';
      for await (const chunk of req) body += chunk;
      const { key, flag, value } = JSON.parse(body || '{}');
      setFlag(db, key, flag, value);
      return json(res, 200, { ok: true });
    }

    if (p.startsWith('/api/')) return json(res, 404, { error: 'no such endpoint' });

    return await serveStatic(res, p);
  } catch (e) {
    console.error(e);
    return json(res, 500, { error: e.message });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`carwatch web: http://${HOST}:${PORT}`);
});
