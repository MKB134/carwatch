# Runbook

## Первый запуск с нуля

```bash
cd carwatch
node -v                      # нужно ≥ 22.5 (из-за node:sqlite)
node src/cli.mjs scan --no-notify   # собрать базу, проверить, что парсинг живой
node src/server.mjs                 # панель
```

Открыть <http://127.0.0.1:7788> и убедиться, что карточки на месте.

## Подключение Telegram

1. Токен от `@BotFather` записать в `secrets.json` (см.
   [entities/secrets.md](../entities/secrets.md)), файл — права `600`.
2. Открыть бота в Telegram и нажать «Запустить» — с каждого аккаунта, который
   должен получать уведомления.
3. `node src/cli.mjs telegram` — найдёт чаты, сохранит их, отправит тест.
4. Проверить `data/telegram.log`: должна появиться строка с типом `text`.

## Штатная работа

```bash
node src/cli.mjs watch        # проходы 8:00, 11:00, 14:00, 17:00, 20:00
node src/server.mjs           # панель
```

Оба процесса живут независимо. Панель можно не держать — на сбор это не влияет.

## Автозапуск

**Вариант 1 — cron** (без постоянного процесса):

```cron
0 8,11,14,17,20 * * * cd /path/to/carwatch && /usr/bin/node src/cli.mjs scan --quiet >> data/cron.log 2>&1
@reboot cd /path/to/carwatch && /usr/bin/node src/server.mjs >> data/web.log 2>&1
```

**Вариант 2 — systemd** (два юнита: watch и web).

```ini
[Unit]
Description=carwatch watcher
After=network-online.target

[Service]
WorkingDirectory=/path/to/carwatch
ExecStart=/usr/bin/node src/cli.mjs watch
Restart=always
RestartSec=30

[Install]
WantedBy=default.target
```

Для панели — аналогично, `ExecStart=/usr/bin/node src/server.mjs`.
После создания: `systemctl --user daemon-reload && systemctl --user enable --now carwatch-watch`.

## Логи и отчёты

| Что | Где |
|---|---|
| Вывод прохода | stdout процесса (или `data/cron.log` при cron) |
| Отчёт последнего прохода | `data/last-scan.md` |
| Отправки в Telegram | `data/telegram.log` (TSV: время, тип, чат, id, заметка) |
| История проходов | таблица `runs` |

Быстрая проверка отправок:

```bash
tail -20 data/telegram.log
```

## Резервная копия

```bash
# остановить пишущие процессы, затем
sqlite3 data/carwatch.db "PRAGMA wal_checkpoint(TRUNCATE);"
cp data/carwatch.db data/carwatch.db.bak
```

Без `sqlite3` достаточно скопировать `carwatch.db`, `carwatch.db-wal` и
`carwatch.db-shm` вместе, предварительно остановив процессы.

## Восстановление после сбоя

1. **Завис замок.** Если в `data/scan.lock` остался pid мёртвого процесса,
   проход не начнётся. Удалить файл: `rm data/scan.lock`.
2. **Битые данные.** Удалить `data/carwatch.db*` и запустить `scan` — база
   пересоздастся. Пропадут `runs`, избранное и скрытия.
3. **Не идут уведомления.** Проверить `data/telegram.log`, затем
   `node src/cli.mjs telegram`. Если Telegram недоступен — см.
   [troubleshooting.md](troubleshooting.md).

## Обновление кода

1. Остановить `watch` и `server`.
2. Обновить файлы.
3. `node src/cli.mjs scan --no-notify --pages 1` — проверить, что парсинг жив.
4. Запустить процессы обратно.

Схема базы обновляется сама: `openDb()` добавляет недостающие колонки.

## Полезные проверки

```bash
# сколько объявлений и сколько красных
sqlite3 data/carwatch.db "SELECT source, COUNT(*) FROM listings WHERE sold=0 GROUP BY source;"

# последние проходы
sqlite3 data/carwatch.db "SELECT started_at, found, fresh, note FROM runs ORDER BY id DESC LIMIT 5;"

# что уйдёт в следующую подборку
node -e "const{DatabaseSync}=require('node:sqlite');const db=new DatabaseSync('data/carwatch.db');console.log(db.prepare('SELECT title,price FROM listings WHERE sold=0 AND hidden=0 AND is_red=1 ORDER BY (last_notified_at IS NOT NULL),(image IS NULL),last_notified_at LIMIT 5').all())"
```
