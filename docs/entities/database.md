# База данных

SQLite, файл `data/carwatch.db` (переопределяется `CARWATCH_DB`). Драйвер —
встроенный `node:sqlite` (`DatabaseSync`), без ORM и миграционного фреймворка.

## Настройки соединения

```sql
PRAGMA journal_mode = WAL;     -- параллельное чтение при записи
PRAGMA busy_timeout = 5000;    -- ждать блокировку до 5 секунд
```

WAL нужен, потому что панель читает базу, пока скан пишет. `busy_timeout`
сглаживает редкие пересечения записи.

## Таблица `listings`

| Колонка | Тип | Примечание |
|---|---|---|
| `key` | TEXT PRIMARY KEY | `source:externalId` |
| `source` | TEXT NOT NULL | `drom` / `autoru` |
| `external_id` | TEXT NOT NULL | id на площадке |
| `url` | TEXT NOT NULL | ссылка |
| `title` | TEXT | без года |
| `year` | INTEGER | |
| `price` | INTEGER | текущая цена |
| `last_price` | INTEGER | предыдущая цена |
| `subtitle` | TEXT | комплектация (Дром) |
| `engine` | REAL | литры |
| `power` | INTEGER | л.с. |
| `fuel` | TEXT | |
| `transmission` | TEXT | |
| `drive` | TEXT | |
| `mileage` | INTEGER | км |
| `city` | TEXT | |
| `seller` | TEXT | |
| `is_dealer` | INTEGER | 0/1 |
| `is_red` | INTEGER | 0/1 |
| `sold` | INTEGER | 0/1 |
| `image` | TEXT | URL фото |
| `published_hint` | TEXT | «11 часов назад» |
| `first_seen` | TEXT NOT NULL | ISO |
| `last_seen` | TEXT NOT NULL | ISO |
| `notified` | INTEGER | 0/1 |
| `model` | TEXT | метка из конфига |
| `region` | TEXT | имя региона |
| `starred` | INTEGER | 0/1, избранное |
| `hidden` | INTEGER | 0/1, скрыто |
| `last_notified_at` | TEXT | ISO |

Индекс: `idx_listings_last_seen (last_seen DESC)`.

## Таблица `runs`

| Колонка | Тип |
|---|---|
| `id` | INTEGER PRIMARY KEY AUTOINCREMENT |
| `started_at` | TEXT NOT NULL |
| `found` | INTEGER |
| `fresh` | INTEGER |
| `note` | TEXT |

## Миграции

Отдельных файлов нет. При открытии базы `openDb()` создаёт таблицы
(`CREATE TABLE IF NOT EXISTS`) и добавляет недостающие колонки:

```js
['model', 'TEXT'], ['region', 'TEXT'],
['starred', 'INTEGER DEFAULT 0'], ['hidden', 'INTEGER DEFAULT 0'],
['last_notified_at', 'TEXT']
```

Колонка добавляется через `ALTER TABLE ... ADD COLUMN`, если её нет в
`PRAGMA table_info(listings)`. Это позволяет обновлять код, не теряя данные.
При добавлении новой колонки её нужно внести в этот список.

## Семантика upsert

`upsertListing()` вставляет запись или обновляет существующую по `key`:

- `price` — новое значение, `last_price` — прежнее (даже если цена выросла);
- `is_red = MAX(старое, новое)` — флаг не сбрасывается;
- `title`, `year`, `mileage`, `city`, `seller`, `is_dealer`, `sold`, `image`,
  `url`, `model`, `region` — перезаписываются;
- `last_seen` — текущее время;
- `first_seen`, `notified`, `starred`, `hidden` — не трогаются.

Функция возвращает `{ isNew, priceDropped, oldPrice }`; этим пользуется скан,
чтобы отделить новые объявления от подешевевших.

## Полезные запросы

```sql
-- размер базы по источникам
SELECT source, COUNT(*) FROM listings WHERE sold = 0 GROUP BY source;

-- красные, которые ещё не отправляли
SELECT title, price, city FROM listings
WHERE notified = 0 AND sold = 0 AND is_red = 1 ORDER BY first_seen DESC;

-- история проходов
SELECT started_at, found, fresh, note FROM runs ORDER BY id DESC LIMIT 10;

-- что подешевело
SELECT title, last_price, price FROM listings
WHERE last_price > price ORDER BY (last_price - price) DESC LIMIT 20;
```

## Обслуживание

- **Резервная копия:** остановить процессы и скопировать `data/carwatch.db`
  (в WAL-режиме рядом лежат `-wal` и `-shm`; копировать лучше все три или
  предварительно выполнить `PRAGMA wal_checkpoint(TRUNCATE)`).
- **Пересборка:** удалить `data/carwatch.db*` и запустить `scan` — база создастся
  заново, но история `runs` и отметки `starred`/`hidden` пропадут.
- **Экспорт:** `node src/cli.mjs export` → `data/listings.csv` и `data/listings.md`.
