// Хранилище на встроенном в Node 22+ модуле node:sqlite — без зависимостей.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export function openDb(file) {
  mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS listings (
      key          TEXT PRIMARY KEY,
      source       TEXT NOT NULL,
      external_id  TEXT NOT NULL,
      url          TEXT NOT NULL,
      title        TEXT,
      year         INTEGER,
      price        INTEGER,
      last_price   INTEGER,
      subtitle     TEXT,
      engine       REAL,
      power        INTEGER,
      fuel         TEXT,
      transmission TEXT,
      drive        TEXT,
      mileage      INTEGER,
      city         TEXT,
      seller       TEXT,
      is_dealer    INTEGER DEFAULT 0,
      is_red       INTEGER DEFAULT 0,
      sold         INTEGER DEFAULT 0,
      image        TEXT,
      published_hint TEXT,
      first_seen   TEXT NOT NULL,
      last_seen    TEXT NOT NULL,
      notified     INTEGER DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_listings_last_seen ON listings(last_seen DESC);
    CREATE TABLE IF NOT EXISTS runs (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      started_at TEXT NOT NULL,
      found      INTEGER,
      fresh      INTEGER,
      note       TEXT
    );
  `);
  // Мягкие миграции: колонки, которых могло не быть в старой базе
  for (const [name, def] of [
    ['model', 'TEXT'],
    ['region', 'TEXT'],
    ['starred', 'INTEGER DEFAULT 0'],
    ['hidden', 'INTEGER DEFAULT 0'],
    ['last_notified_at', 'TEXT'],
  ]) {
    const cols = db.prepare('PRAGMA table_info(listings)').all().map((c) => c.name);
    if (!cols.includes(name)) db.exec(`ALTER TABLE listings ADD COLUMN ${name} ${def}`);
  }
  return db;
}

export function getKnown(db, key) {
  return db.prepare('SELECT key, price, notified FROM listings WHERE key = ?').get(key);
}

export function upsertListing(db, l, nowIso) {
  const existing = getKnown(db, l.key);
  const isNew = !existing;
  db.prepare(
    `INSERT INTO listings (key, source, external_id, url, title, year, price, last_price,
       subtitle, engine, power, fuel, transmission, drive, mileage, city, seller,
       is_dealer, is_red, sold, image, published_hint, model, region, first_seen, last_seen, notified)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0)
     ON CONFLICT(key) DO UPDATE SET
       price = excluded.price,
       last_price = listings.price,
       title = excluded.title,
       year = excluded.year,
       mileage = excluded.mileage,
       city = excluded.city,
       seller = excluded.seller,
       is_dealer = excluded.is_dealer,
       is_red = MAX(listings.is_red, excluded.is_red),
       sold = excluded.sold,
       image = excluded.image,
       url = excluded.url,
       model = excluded.model,
       region = excluded.region,
       last_seen = excluded.last_seen`,
  ).run(
    l.key, l.source, l.externalId, l.url, l.title, l.year, l.price, l.price,
    l.subtitle, l.engine, l.power, l.fuel, l.transmission, l.drive, l.mileage,
    l.city, l.seller, l.isDealer ? 1 : 0, l.isRed ? 1 : 0, l.sold ? 1 : 0,
    l.image, l.publishedHint, l.model ?? null, l.region ?? null, nowIso, nowIso,
  );
  return {
    isNew,
    priceDropped: existing && existing.price != null && l.price != null && l.price < existing.price,
    oldPrice: existing?.price ?? null,
  };
}

export function markNotified(db, key, at = new Date().toISOString()) {
  db.prepare('UPDATE listings SET notified = 1, last_notified_at = ? WHERE key = ?').run(at, key);
}

/**
 * Красные машины для подборки: сначала те, что ещё не отправляли,
 * потом те, что отправляли раньше всех (ротация по кругу).
 */
export function redBatch(db, limit = 5) {
  return db
    .prepare(
      `SELECT * FROM listings
       WHERE sold = 0 AND hidden = 0 AND is_red = 1
       ORDER BY (last_notified_at IS NOT NULL), (image IS NULL), last_notified_at ASC, price ASC
       LIMIT ?`,
    )
    .all(limit);
}

export function setFlag(db, key, flag, value) {
  if (!['starred', 'hidden'].includes(flag)) throw new Error('bad flag');
  db.prepare(`UPDATE listings SET ${flag} = ? WHERE key = ?`).run(value ? 1 : 0, key);
}

/** Фильтруемая выборка для веб-морды. */
export function search(db, f = {}) {
  const where = ['sold = 0'];
  const params = [];

  if (f.hidden !== true) where.push('hidden = 0');
  if (f.starred) where.push('starred = 1');
  if (f.red) where.push('is_red = 1');
  if (f.private) where.push('is_dealer = 0');
  if (f.model) {
    where.push('model = ?');
    params.push(f.model);
  }
  if (f.region) {
    where.push('region = ?');
    params.push(f.region);
  }
  if (f.min != null && f.min !== '') {
    where.push('price >= ?');
    params.push(Number(f.min));
  }
  if (f.max != null && f.max !== '') {
    where.push('price <= ?');
    params.push(Number(f.max));
  }
  if (f.mileageMax != null && f.mileageMax !== '') {
    where.push('(mileage IS NULL OR mileage <= ?)');
    params.push(Number(f.mileageMax));
  }
  if (f.yearFrom) {
    where.push('year >= ?');
    params.push(Number(f.yearFrom));
  }
  if (f.q) {
    where.push('(title LIKE ? OR city LIKE ? OR seller LIKE ?)');
    const q = `%${f.q}%`;
    params.push(q, q, q);
  }

  const order = {
    new: 'first_seen DESC',
    price_asc: 'price ASC',
    price_desc: 'price DESC',
    mileage_asc: 'mileage ASC',
    year_desc: 'year DESC',
  }[f.sort || 'new'] || 'first_seen DESC';

  const limit = Math.min(Number(f.limit) || 60, 200);
  const offset = Number(f.offset) || 0;
  const whereSql = where.join(' AND ');

  const total = db.prepare(`SELECT COUNT(*) c FROM listings WHERE ${whereSql}`).get(...params).c;
  const items = db
    .prepare(`SELECT * FROM listings WHERE ${whereSql} ORDER BY ${order} LIMIT ? OFFSET ?`)
    .all(...params, limit, offset);
  return { items, total };
}

export function stats(db) {
  const one = (sql) => db.prepare(sql).get().c;
  const lastRun = db.prepare('SELECT started_at FROM runs ORDER BY id DESC LIMIT 1').get();
  return {
    total: one('SELECT COUNT(*) c FROM listings WHERE sold = 0 AND hidden = 0'),
    red: one('SELECT COUNT(*) c FROM listings WHERE sold = 0 AND hidden = 0 AND is_red = 1'),
    private: one('SELECT COUNT(*) c FROM listings WHERE sold = 0 AND hidden = 0 AND is_dealer = 0'),
    starred: one('SELECT COUNT(*) c FROM listings WHERE sold = 0 AND starred = 1'),
    fresh: one(
      "SELECT COUNT(*) c FROM listings WHERE sold = 0 AND hidden = 0 AND first_seen >= datetime('now','-1 day')",
    ),
    lastRun: lastRun?.started_at ?? null,
  };
}

export function meta(db) {
  return {
    models: db.prepare('SELECT DISTINCT model FROM listings WHERE model IS NOT NULL ORDER BY model').all().map((r) => r.model),
    regions: db.prepare('SELECT DISTINCT region FROM listings WHERE region IS NOT NULL ORDER BY region').all().map((r) => r.region),
  };
}

export function logRun(db, startedAt, found, fresh, note) {
  db.prepare('INSERT INTO runs (started_at, found, fresh, note) VALUES (?,?,?,?)').run(
    startedAt, found, fresh, note ?? null,
  );
}

export function toCsv(rows) {
  const cols = ['key', 'title', 'year', 'price', 'mileage', 'engine', 'transmission', 'fuel',
    'drive', 'city', 'seller', 'is_red', 'url', 'first_seen'];
  const esc = (v) => (v == null ? '' : `"${String(v).replace(/"/g, '""')}"`);
  return [cols.join(','), ...rows.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\n');
}
