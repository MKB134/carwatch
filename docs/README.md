# Документация carwatch

Индекс всей документации проекта. Если открываешь проект впервые — начни с
[overview.md](overview.md), затем [architecture.md](architecture.md).

## Основное

| Страница | О чём |
|---|---|
| [overview.md](overview.md) | Что это, под какую задачу, стек, команды запуска |
| [architecture.md](architecture.md) | Компоненты, поток данных, границы модулей |
| [worklog.md](worklog.md) | Что и когда сделано, чем проверено |
| [AGENTS.md](AGENTS.md) | Правила работы над проектом для агентов |

## Сущности

| Страница | О чём |
|---|---|
| [entities/README.md](entities/README.md) | Индекс раздела |
| [entities/listing.md](entities/listing.md) | Объявление: ключ, поля, нормализация, жизненный цикл |
| [entities/run.md](entities/run.md) | Проход скана: что фиксируется и зачем |
| [entities/config.md](entities/config.md) | Все ключи `config.json` и их влияние |
| [entities/secrets.md](entities/secrets.md) | `secrets.json`: токены, права, правила |
| [entities/database.md](entities/database.md) | Схема SQLite, миграции, инварианты |

## Бизнес-логика

| Страница | О чём |
|---|---|
| [business-logic/README.md](business-logic/README.md) | Индекс раздела |
| [business-logic/sources.md](business-logic/sources.md) | Источники: Дром, Авто.ру, почему нет Авито |
| [business-logic/scan-flow.md](business-logic/scan-flow.md) | Жизненный цикл прохода и блокировка |
| [business-logic/filtering.md](business-logic/filtering.md) | Бюджет, цвет, скрытие, поиск в панели |
| [business-logic/notifications.md](business-logic/notifications.md) | Подборки, ротация, дедуп, Telegram |
| [business-logic/schedule.md](business-logic/schedule.md) | Окно 8–21, слоты, интервалы |

## Структура проекта

| Страница | О чём |
|---|---|
| [structure/README.md](structure/README.md) | Индекс раздела |
| [structure/project-tree.md](structure/project-tree.md) | Файлы и их роли |
| [structure/cli.md](structure/cli.md) | Команды и флаги |
| [structure/web-api.md](structure/web-api.md) | HTTP-эндпоинты и панель |

## Эксплуатация

| Страница | О чём |
|---|---|
| [operations/README.md](operations/README.md) | Индекс раздела |
| [operations/runbook.md](operations/runbook.md) | Запуск, автозапуск, восстановление |
| [operations/troubleshooting.md](operations/troubleshooting.md) | Симптом → причина → действие |
| [operations/limits.md](operations/limits.md) | Ограничения, риски, этика |

## Решения

| Страница | О чём |
|---|---|
| [decisions/0001-drom-json.md](decisions/0001-drom-json.md) | Почему Дром разбирается из встроенного JSON |
| [decisions/0002-autoru-cdp.md](decisions/0002-autoru-cdp.md) | Почему Авто.ру только через Chrome |
| [decisions/0003-telegram-ip-fallback.md](decisions/0003-telegram-ip-fallback.md) | Почему Telegram ходит через список IP |
| [decisions/0004-digest-rotation.md](decisions/0004-digest-rotation.md) | Почему подборки, а не одиночные уведомления |
| [decisions/0005-avito-blocked.md](decisions/0005-avito-blocked.md) | Почему Авито не подключён |
