#!/usr/bin/env node
// carwatch — личный мониторинг объявлений с Drom.
//
//   node src/cli.mjs scan            один проход: собрать, сохранить, уведомить о новых
//   node src/cli.mjs scan --no-notify  собрать и показать, ничего не отправлять
//   node src/cli.mjs scan --all        показать все подходящие, а не только новые
//   node src/cli.mjs watch             крутиться и проверять каждые N минут
//   node src/cli.mjs export            выгрузить базу в CSV
//
// Флаги: --pages N, --red-only, --notify-first, --quiet

import { writeFileSync, mkdirSync, existsSync, readFileSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadConfig, ROOT, saveSecrets } from './config.mjs';
import { fetchListings, fetchRedIds, sleep } from './drom.mjs';
import { openDb, upsertListing, markNotified, search, redBatch, logRun, toCsv } from './db.mjs';
import { makeNotifier } from './telegram.mjs';
import { tgCall } from './tg.mjs';
import { inWindow, nextRunAt } from './schedule.mjs';
import { openBrowser, buildUrl as autoruUrl, parsePage } from './autoru.mjs';

const cfg = loadConfig();
const DB_FILE = process.env.CARWATCH_DB || join(ROOT, 'data', 'carwatch.db');

const argv = process.argv.slice(2);
const cmd = argv[0] || 'scan';
const has = (f) => argv.includes(f);
const opt = (f, def) => {
  const i = argv.indexOf(f);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : def;
};

const PAGES = Number(opt('--pages', cfg.pages ?? 2));
const NOTIFY = !has('--no-notify');
const RED_ONLY = has('--red-only');
const QUIET = has('--quiet');

const LOCK = join(ROOT, 'data', 'scan.lock');

function acquireLock() {
  try {
    if (existsSync(LOCK)) {
      const info = JSON.parse(readFileSync(LOCK, 'utf8') || '{}');
      let alive = false;
      try {
        process.kill(info.pid, 0);
        alive = true;
      } catch {}
      const stale = Date.now() - new Date(info.at || 0).getTime() > 30 * 60_000;
      if (alive && !stale) return false;
    }
    writeFileSync(LOCK, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
    process.on('exit', () => {
      try {
        unlinkSync(LOCK);
      } catch {}
    });
    return true;
  } catch {
    return true;
  }
}

const money = (n) => (n == null ? '—' : n.toLocaleString('ru-RU') + ' ₽');
const km = (n) => (n == null ? '—' : n.toLocaleString('ru-RU') + ' км');

function table(rows) {
  if (rows.length === 0) return '  (пусто)';
  const w = (s, n) => String(s).padEnd(n).slice(0, n);
  const head =
    '  ' + w('Цена', 11) + w('Авто', 24) + w('Пробег', 11) + w('Город', 18) + 'Продавец';
  const lines = [head, '  ' + '─'.repeat(head.length - 2)];
  for (const l of rows) {
    lines.push(
      '  ' +
        w(money(l.price), 11) +
        w((l.is_red ? '🔴 ' : '  ') + (l.title || ''), 24) +
        w(km(l.mileage), 11) +
        w(l.city || '—', 18) +
        (l.is_dealer ? 'дилер' : 'частник'),
    );
  }
  return lines.join('\n');
}

function digest(rows, path) {
  const sorted = [...rows].sort(
    (a, b) => b.is_red - a.is_red || (a.price ?? 1e12) - (b.price ?? 1e12),
  );
  const md = [
    `# Скан ${new Date().toLocaleString('ru-RU')}`,
    '',
    `Модели: ${cfg.models.map((m) => m.label).join(', ')}`,
    `Бюджет: ${money(cfg.price.min)} – ${money(cfg.price.max)}`,
    `Регионы: ${cfg.regions.map((r) => r.name).join(', ')}`,
    '',
    '| Цена | Авто | Год | Пробег | Город | 🔴 | Ссылка |',
    '|---|---|---|---|---|---|---|',
    ...sorted.map(
      (l) =>
        `| ${money(l.price)} | ${l.title} | ${l.year ?? ''} | ${km(l.mileage)} | ${l.city ?? ''} | ${
          l.is_red ? 'да' : ''
        } | [открыть](${l.url}) |`,
    ),
    '',
  ].join('\n');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, md, 'utf8');
  return path;
}

async function scan({ notifyFirst = false } = {}) {
  if (!acquireLock()) {
    console.log('Скан уже идёт в другом процессе — пропускаю проход.');
    return { found: 0, fresh: 0 };
  }
  const db = openDb(DB_FILE);
  const startedAt = new Date().toISOString();
  const notifier = makeNotifier(cfg.notify);
  const fresh = [];
  const stats = [];
  let found = 0;
  let errors = 0;

  let photoBudget = Number(cfg.autoru?.photoFetchLimit ?? 80);
  const sources = cfg.sources ?? ['drom'];
  if (sources.includes('drom')) {
  for (const region of cfg.regions) {
    for (const m of cfg.models) {
      const opts = { regionId: region.id, brand: m.brand, model: m.model, price: cfg.price };
      try {
        const { items, total } = await fetchListings(opts, { delayMs: cfg.delayMs, pages: PAGES });
        await sleep(cfg.delayMs);
        let redIds = new Set();
        try {
          redIds = await fetchRedIds(opts, { delayMs: cfg.delayMs });
        } catch (e) {
          if (!QUIET) console.error(`  ~ цвет не проверить (${m.label}/${region.name}): ${e.message}`);
        }
        await sleep(cfg.delayMs);

        let newHere = 0;
        for (const l of items) {
          l.isRed = redIds.has(l.externalId);
          l.model = m.label;
          l.region = region.name;
          const { isNew, priceDropped, oldPrice } = upsertListing(db, l, new Date().toISOString());
          if (isNew) {
            newHere++;
            fresh.push({ ...l, _change: 'new' });
          } else if (priceDropped) {
            fresh.push({ ...l, _change: 'drop', oldPrice });
          }
        }
        found += items.length;
        stats.push({ label: `${m.label} · ${region.name}`, total, got: items.length, new: newHere });
        if (!QUIET) {
          console.log(
            `  ${m.label.padEnd(14)} ${region.name.padEnd(20)} на площадке: ${String(total).padStart(3)}` +
              `  новых: ${newHere}`,
          );
        }
      } catch (e) {
        errors++;
        console.error(`  ✗ ${m.label} / ${region.name}: ${e.message}`);
      }
      await sleep(cfg.delayMs + Math.random() * 500);
    }
  }
  }

  // ── Авто.ру: только через настоящий Chrome, иначе антибот не пускает ──
  if (sources.includes('autoru')) {
    let browser = null;
    try {
      if (!QUIET) console.log('  Авто.ру: запускаю Chrome…');
      browser = await openBrowser();
      for (const region of cfg.regions) {
        for (const m of cfg.models) {
          if (!m.autoruMark || !region.autoru) continue;
          try {
            const url = autoruUrl({
              regionSlug: region.autoru,
              mark: m.autoruMark,
              model: m.autoruModel,
              price: cfg.price,
            });
            const items = parsePage(await browser.get(url), region.name);

            // У части карточек Авто.ру фото не подгружается в списке — добираем
            // og:image со страницы объявления (изнутри того же браузера, без антибота)
            for (const l of items) {
              if (l.image || photoBudget <= 0) continue;
              try {
                const html = await browser.fetchText(l.url);
                const m = html && html.match(/<meta property="og:image" content="([^"]+)"/i);
                if (m) {
                  l.image = m[1];
                  photoBudget--;
                }
              } catch {
                /* без фото — не критично */
              }
              await sleep(120);
            }

            let newHere = 0;
            for (const l of items) {
              if (l.price != null && (l.price < cfg.price.min || l.price > cfg.price.max)) continue;
              l.model = m.label;
              l.region = region.name;
              const { isNew } = upsertListing(db, l, new Date().toISOString());
              if (isNew) {
                newHere++;
                fresh.push({ ...l, _change: 'new' });
              }
            }
            found += items.length;
            const reds = items.filter((x) => x.isRed).length;
            if (!QUIET) {
              console.log(
                `  Авто.ру ${m.label.padEnd(12)} ${region.name.padEnd(20)} карточек: ${String(items.length).padStart(3)}` +
                  ` (красных ${reds})  новых: ${newHere}`,
              );
            }
            await sleep(1200);
          } catch (e) {
            errors++;
            console.error(`  ✗ Авто.ру ${m.label} / ${region.name}: ${e.message}`);
          }
        }
      }
    } catch (e) {
      errors++;
      console.error('  ✗ Авто.ру:', e.message);
    } finally {
      if (browser) await browser.close();
    }
  }

  const changed = fresh.filter((l) => l._change === 'new');
  const toShow = has('--all')
    ? search(db, { red: RED_ONLY, limit: 200 }).items
    : changed.map((l) => ({ ...l, is_red: l.isRed ? 1 : 0, is_dealer: l.isDealer ? 1 : 0 }));

  console.log(
    `\nВсего собрано: ${found} · новых: ${changed.length} · изменений цены: ${
      fresh.length - changed.length
    } · ошибок: ${errors}`,
  );
  console.log(table(toShow.slice(0, 60)));

  // если новых нет — кладём в отчёт всю текущую выдачу, чтобы файл не был пустым
  const reportRows = toShow.length ? toShow : search(db, { red: RED_ONLY, limit: 200 }).items;
  const digestPath = digest(reportRows, join(ROOT, 'data', 'last-scan.md'));
  console.log(`\nОтчёт: ${digestPath}`);

  if (NOTIFY && notifier.enabled) {
    const batchSize = Number(cfg.notify?.batchSize ?? 0);
    if (batchSize > 0) {
      // Режим подборки: каждые N часов бот присылает по batchSize красных машин,
      // ротация по кругу — что давно не отправляли, уходит первым.
      // Защита от дублей: если подборка уходила только что (перезапуск, ручной скан),
      // второй раз не шлём.
      const gapMin = Number(cfg.notify?.minGapMinutes ?? 60);
      const lastAt = db.prepare('SELECT MAX(last_notified_at) m FROM listings').get()?.m;
      const sinceMin = lastAt ? (Date.now() - new Date(lastAt).getTime()) / 60_000 : Infinity;
      if (sinceMin < gapMin) {
        console.log(`Подборка уходила ${Math.round(sinceMin)} мин назад — пропускаю (порог ${gapMin} мин).`);
      } else {
        const sent = await sendRedBatch(db, notifier, batchSize);
        if (sent === 0) console.log('Красных машин в базе нет — подборку не отправляю.');
      }
    } else {
      const cap = Number(cfg.notify?.maxPerRun ?? 10);
      const onlyRed = cfg.notify?.onlyRed === true;
      let queue = notifyFirst ? toShow : changed;
      if (onlyRed) queue = queue.filter((l) => l.isRed ?? l.is_red);
      const send = queue.slice(0, cap);
      const skipped = queue.length - send.length;

      let sent = 0;
      for (const l of send) {
        const ok = await notifier.send({
          ...l,
          isRed: Boolean(l.isRed ?? l.is_red),
          isDealer: Boolean(l.isDealer ?? l.is_dealer),
        });
        if (ok) {
          sent++;
          markNotified(db, l.key);
        }
        await sleep(1200);
      }
      console.log(`Отправлено в Telegram: ${sent}${skipped > 0 ? ` (пропущено по лимиту: ${skipped})` : ''}`);
    }
  } else if (NOTIFY && !notifier.enabled) {
    console.log('Telegram не настроен (token/chatId) — уведомления пропущены, отчёт сохранён.');
  }

  logRun(db, startedAt, found, changed.length, errors ? `errors=${errors}` : null);
  db.close();
  return { found, fresh: changed.length };
}

const sleepUntil = async (at) => {
  const ms = at.getTime() - Date.now();
  if (ms > 0) await sleep(ms);
};

async function watch() {
  const interval = Number(opt('--interval', cfg.intervalMinutes ?? 180));
  const fromHour = Number(opt('--from', cfg.schedule?.fromHour ?? 8));
  const toHour = Number(opt('--to', cfg.schedule?.toHour ?? 21));
  console.log(
    `Слежение: каждые ${interval} мин, окно ${fromHour}:00–${toHour}:00. Ctrl+C — выход.`,
  );
  for (;;) {
    const now = new Date();
    if (inWindow(now, fromHour, toHour)) {
      try {
        console.log(`\n──── ${now.toLocaleString('ru-RU')} ────`);
        await scan();
      } catch (e) {
        console.error('Ошибка прохода:', e.message);
      }
    } else {
      console.log(`\n${now.toLocaleTimeString('ru-RU')} — вне окна, не беспокоим.`);
    }
    const next = nextRunAt(new Date(), interval, fromHour, toHour);
    console.log(`Следующий запуск: ${next.toLocaleString('ru-RU')}`);
    await sleepUntil(next);
  }
}

async function sendRedBatch(db, notifier, size) {
  const raw = redBatch(db, size * 3);
  const seen = new Set();
  const batch = [];
  for (const l of raw) {
    // одна и та же машина на Дроме и Авто.ру: совпадают цена и пробег
    const sig = `${Math.round((l.price || 0) / 1000)}|${Math.round((l.mileage || 0) / 1000)}`;
    if (seen.has(sig)) continue;
    seen.add(sig);
    batch.push(l);
    if (batch.length >= size) break;
  }
  if (batch.length === 0) return 0;
  const ok = await notifier.sendDigest(batch, cfg.price);
  if (!ok) return 0;
  const at = new Date().toISOString();
  for (const l of batch) markNotified(db, l.key, at);
  console.log(
    `Подборка отправлена (${batch.length}): ` +
      batch.map((l) => `${l.title} — ${money(l.price)}`).join(' · '),
  );
  return batch.length;
}

async function digestNow() {
  const db = openDb(DB_FILE);
  const notifier = makeNotifier(cfg.notify);
  if (!notifier.enabled) {
    console.error('Telegram не настроен: нет token/chatId');
    process.exit(1);
  }
  const size = Number(opt('--size', cfg.notify?.batchSize ?? 5));

  // --new: только те, что ещё ни разу не отправляли
  if (has('--new')) {
    const rows = db
      .prepare(
        `SELECT * FROM listings WHERE notified = 0 AND sold = 0 AND is_red = 1
         ORDER BY first_seen DESC, price ASC LIMIT ?`,
      )
      .all(size);
    if (rows.length === 0) {
      console.log('Новых красных объявлений нет.');
      db.close();
      return;
    }
    const ok = await notifier.sendDigest(rows, cfg.price);
    if (ok) {
      const at = new Date().toISOString();
      for (const l of rows) markNotified(db, l.key, at);
    }
    console.log(`Отправлено новых: ${ok ? rows.length : 0}`);
    db.close();
    return;
  }

  const sent = await sendRedBatch(db, notifier, size);
  if (!sent) console.log('Нечего отправлять: красных машин в базе нет.');
  db.close();
}

function exportCsv() {
  const db = openDb(DB_FILE);
  const rows = db.prepare('SELECT * FROM listings WHERE sold = 0 ORDER BY price ASC').all();
  const file = join(ROOT, 'data', 'listings.csv');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, '\ufeff' + toCsv(rows), 'utf8');
  const md = digest(rows, join(ROOT, 'data', 'listings.md'));
  console.log(`Выгружено ${rows.length} объявлений → ${file} и ${md}`);
  db.close();
}

async function telegramSetup() {
  const token = process.env.TG_TOKEN || cfg.notify?.telegram?.token;
  if (!token) {
    console.error('Нет токена: впиши notify.telegram.token в config.json или secrets.json');
    process.exit(1);
  }
  const me = await tgCall(token, 'getMe');
  console.log(`Бот: @${me.username} — «${me.first_name}»`);

  // Собираем всех, кто писал боту: у бота не может быть чата с тем, кто его не запускал
  const updates = await tgCall(token, 'getUpdates', { limit: 100 });
  const found = new Map();
  for (const u of updates) {
    const c = u.message?.chat || u.my_chat_member?.chat || u.edited_message?.chat;
    if (c) found.set(String(c.id), c.title || [c.first_name, c.last_name].filter(Boolean).join(' ') || c.username || c.id);
  }

  const known = [
    ...new Set(
      [cfg.notify?.telegram?.chatId, ...(cfg.notify?.telegram?.chatIds || [])].filter(Boolean).map(String),
    ),
  ];
  for (const id of known) if (!found.has(id)) found.set(id, '(уже был подключён)');

  if (found.size === 0) {
    console.log('\nСообщений боту ещё не было.');
    console.log(`Открой https://t.me/${me.username} и нажми «Запустить»,`);
    console.log('потом повтори: node src/cli.mjs telegram');
    return;
  }

  const ids = [...found.keys()];
  console.log('Получатели:');
  for (const [id, name] of found) console.log(`  ${id} — ${name}`);

  saveSecrets({ telegram: { token, chatId: ids[0], chatIds: ids } });
  console.log('Сохранено в secrets.json');

  for (const id of ids) {
    try {
      const res = await tgCall(token, 'sendMessage', {
        chat_id: id,
        text: '✅ carwatch на связи. Сюда будут приходить красные машины с Дрома.',
      });
      console.log(`  → тест в ${id}: message_id ${res.message_id}`);
    } catch (e) {
      console.log(`  ✗ ${id}: ${e.message}`);
    }
  }
}


async function fetchPreview(url) {
  const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': UA, 'Accept-Language': 'ru-RU,ru;q=0.9' },
      signal: AbortSignal.timeout(20000),
    });
    const buf = Buffer.from(await res.arrayBuffer());
    const ct = res.headers.get('content-type') || '';
    const html = new TextDecoder(/windows-1251/i.test(ct) ? 'windows-1251' : 'utf-8').decode(buf);
    const og = (k) => (html.match(new RegExp(`<meta property="og:${k}" content="([^"]*)"`, 'i')) || [])[1];
    const title = (og('title') || (html.match(/<title>([^<]+)<\/title>/i) || [])[1] || 'Объявление').trim();
    const desc = og('description') || '';
    const price = Number((desc.match(/([\d\s]{6,})\s*₽/) || [])[1]?.replace(/\D/g, '')) || null;
    return {
      key: `manual:${url}`,
      url,
      title,
      price,
      image: og('image') || null,
      city: null,
      engine: null,
      transmission: null,
      drive: null,
      mileage: null,
      seller: null,
      isDealer: false,
    };
  } catch {
    return null;
  }
}

/** Отправить конкретное объявление: по ссылке, при желании — только в один чат. */
async function sendOne() {
  const url = argv.slice(1).find((a) => /^https?:\/\//.test(a));
  if (!url) {
    console.error('Использование: node src/cli.mjs send <ссылка> [--chat ID]');
    process.exit(1);
  }
  const chatArg = opt('--chat', '');
  const db = openDb(DB_FILE);

  let item = db.prepare('SELECT * FROM listings WHERE url = ?').get(url);
  if (!item) {
    const extId = (url.match(/(\d+)\.html/) || [])[1];
    if (extId) item = db.prepare('SELECT * FROM listings WHERE external_id = ?').get(extId);
  }
  const fromDb = Boolean(item);
  if (!item) item = await fetchPreview(url);
  if (!item) {
    console.error('Не удалось разобрать объявление');
    process.exit(1);
  }

  const notifier = makeNotifier(cfg.notify, chatArg ? [chatArg] : undefined);
  if (!notifier.enabled) {
    console.error('Telegram не настроен');
    process.exit(1);
  }
  const ok = await notifier.send({
    ...item,
    isRed: Boolean(item.is_red ?? item.isRed),
    isDealer: Boolean(item.is_dealer ?? item.isDealer),
  });
  console.log(
    ok
      ? `Отправлено${chatArg ? ` в чат ${chatArg}` : ''}: ${item.title} — ${money(item.price)}` +
          (fromDb ? '' : ' (данные с карточки, объявления не было в базе)')
      : 'Не отправлено',
  );
  db.close();
}

if (cmd === 'watch') await watch();
else if (cmd === 'export') exportCsv();
else if (cmd === 'telegram') await telegramSetup();
else if (cmd === 'digest') await digestNow();
else if (cmd === 'send') await sendOne();
else await scan({ notifyFirst: has('--notify-first') });
