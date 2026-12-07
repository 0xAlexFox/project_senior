# IT-0034. Исправление находки npm audit

Дата: 7 декабря 2026 г. Режим Б: продолжение `feature/database-reviewer` от `main` в основной рабочей папке, цель — `main`. Исходные дерево и индекс были чистыми. Основание — переданный владельцем вывод `npm audit`: GHSA-3924-r96c-gp9w, одна Low-находка в `minimatch@11.0.9`.

## Изменение

`minimatch` используется через ESLint, `glob` и инструменты frontend; проектный override закреплял уязвимую версию. Override и lockfile обновлены до `11.0.10` без изменения других пакетов. Версия сверена с [GitHub Advisory](https://github.com/advisories/GHSA-3924-r96c-gp9w). Изменение касается цепочки инструментов, а не рабочего backend API.

## Фактическая проверка

- `npm ci --ignore-scripts --no-audit --no-fund` по новому lockfile — PASS.
- Онлайн `npm audit` — 0 уязвимостей, PASS.
- `npm run check` и `npm run test:backend:unit` (6/6) — PASS.
- Ручной diff: в lockfile изменилась только запись `node_modules/minimatch`; прямые зависимости и остальные транзитивные пакеты не изменились.

Памятка нового проекта: дополнен раздел 4.2 о проверке закреплённых overrides при advisory и повторной установке по lockfile.
