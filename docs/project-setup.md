# Окружение и запуск проекта

Актуализация: 10 декабря 2026 г. Основа без исходников подготовлена в IT-0014 по [архитектуре](application-architecture.md) и [технологиям](technology-decisions.md). В IT-0017 добавлены начальный frontend, его запуск, сборка и браузерные проверки. В IT-0030 отдельно проверен пробный Linux runner и транзакция очереди на искусственных данных; в IT-0031 добавлены каркас API/worker и миграции приложения. Маршруты пользователя TASK-02, конвертация TASK-03 и кабинет/внешний API TASK-04 проверены на отдельной PostgreSQL/Podman; публичный сервис ещё не развёрнут. Инструменты Python и контракт OpenAPI сохранены.

## Структура

Шесть приватных npm workspaces с ES modules и общей версией 0.0.0: `apps/web`, `apps/api`, `apps/worker`, `packages/contracts`, `packages/backend`, `packages/conversion`. Backend имеет именованные exports, API/worker — команды запуска; frontend использует учебные ответы по умолчанию и отдельный реальный режим TASK-02/03. Межпакетные зависимости закреплены на локальную версию 0.0.0 и связываются npm workspaces.

Каталоги web разделены на app/pages/features/shared/public; API — plugins и routes auth/app/v1/integrations; worker — jobs/runner/maintenance. Backend содержит modules identity/account/conversions/files, db/queue/storage/integrations/config; conversion — engines/validation. Подготовлены db/migrations, infra/api/web/runner/systemd, tests/integration/e2e/fixtures. Пустые каталоги сохраняются маркерами `.gitkeep`. В IT-0017 добавлены исходники Vue/JS/HTML/CSS web, конфигурации Vite/Playwright и `tests/e2e/frontend.spec.js`; В IT-0031 добавлены миграция, исходники каркаса API/worker и storage; Dockerfile рабочего приложения отсутствует. Искусственные fixtures и отдельный `Containerfile` пробного runner добавлены в IT-0030.

## Корневые настройки

| Файл | Назначение |
| --- | --- |
| [package.json](../package.json) | Приватный монорепозиторий, workspaces, проверяющие команды, точные версии и overrides |
| [package-lock.json](../package-lock.json) | Единое дерево зависимостей с integrity; установка через npm ci |
| [.npmrc](../.npmrc) | Официальный registry, exact-save, engine-strict, запрет install scripts; TLS и peer-проверки не отключаются |
| [.nvmrc](../.nvmrc) | Node.js 24.19.0; npm 12.0.2 закреплён в packageManager |
| [.editorconfig](../.editorconfig), [.gitattributes](../.gitattributes) | UTF-8, LF и правила текстовых/бинарных файлов |
| [.vscode/settings.json](../.vscode/settings.json) | Python-терминал VS Code использует локальный .env; в Git хранится только переключатель, без значений переменных |
| [.prettierrc.json](../.prettierrc.json), [.prettierignore](../.prettierignore) | Формат декларативных настроек и исключение локальных данных |
| [eslint.config.js](../eslint.config.js), [stylelint.config.js](../stylelint.config.js) | Правила JavaScript/Vue, границы браузерных импортов и проверка CSS |
| [ruff.toml](../ruff.toml), [requirements-dev.txt](../requirements-dev.txt) | Минимальные Python-проверки и точная версия Ruff в отдельном dev-окружении |
| [jsconfig.json](../jsconfig.json) | Настройки редактора для будущих JavaScript ES modules; это не сборщик и не обещание пройденного typecheck |
| [compose.yaml](../compose.yaml) | Только локальная PostgreSQL для разработки, без приложения/runner |
| [.dockerignore](../.dockerignore), [.gitignore](../.gitignore) | Исключение секретов, зависимостей, сборок и локальных журналов |

Локальный корневой `.env` содержит только реальные настройки dev-БД; создан отдельный случайный пароль, файл имеет права 0600 и исключён из Git/контекста Docker. Значения секретов не выводятся и не копируются в документацию. В клоне `.env` нужно создать отдельно с собственными локальными значениями POSTGRES_DB, POSTGRES_USER, POSTGRES_PASSWORD и POSTGRES_PORT. `.env.example` по запросу владельца не создавался. Настройки приложения/Telegram будут определены вместе с реализацией и проверкой конфигурации; фиктивных ключей нет.

## Зависимости npm

Прямые версии сверены с официальным npm registry, метаданными engines/peer dependencies и документацией npm/Fastify/pg-boss. Полный состав и точные транзитивные версии задаёт lock-файл, а не этот обзор. Node.js 24 остаётся выбранной веткой LTS проекта; на новую major без причины не переходим.

| Workspace | Пакет | Версия | Тип |
| --- | --- | --- | --- |
| корень | `@eslint/js` | 10.0.1 | dev |
| корень | `@playwright/test` | 1.65.1 | dev |
| корень | `concurrently` | 10.0.7 | dev |
| корень | `eslint` | 10.15.0 | dev |
| корень | `eslint-config-prettier` | 10.1.8 | dev |
| корень | `eslint-plugin-vue` | 10.12.1 | dev |
| корень | `globals` | 17.14.0 | dev |
| корень | `node-pg-migrate` | 9.0.0 | dev |
| корень | `prettier` | 3.10.1 | dev |
| корень | `stylelint` | 18.1.0 | dev |
| корень | `stylelint-config-recommended` | 19.1.0 | dev |
| корень | `vue-eslint-parser` | 10.4.2 | dev |
| apps/web | `vue` | 3.5.46 | runtime |
| apps/web | `vue-router` | 4.6.5 | runtime |
| apps/web | `@vitejs/plugin-vue` | 6.0.11 | dev |
| apps/web | `@vitest/coverage-v8` | 5.1.1 | dev |
| apps/web | `@vue/test-utils` | 2.6.0 | dev |
| apps/web | `jsdom` | 31.0.1 | dev |
| apps/web | `vite` | 8.3.8 | dev |
| apps/web | `vitest` | 5.1.1 | dev |
| apps/api | `@fastify/cookie` | 11.1.5 | runtime |
| apps/api | `@fastify/csrf-protection` | 8.0.2 | runtime |
| apps/api | `@fastify/helmet` | 13.2.0 | runtime |
| apps/api | `@fastify/multipart` | 10.1.9 | runtime |
| apps/api | `@fastify/rate-limit` | 11.2.2 | runtime |
| apps/api | `fastify` | 5.12.8 | runtime |
| apps/api | `fastify-plugin` | 6.0.1 | runtime |
| packages/backend | `@opentelemetry/api` | 1.10.0 | runtime |
| packages/backend | `argon2` | 0.45.2 | runtime |
| packages/backend | `env-schema` | 8.0.2 | runtime |
| packages/backend | `pg` | 8.23.1 | runtime |
| packages/backend | `pg-boss` | 12.38.2 | runtime |
| packages/conversion | `sharp` | 0.35.5 | runtime |

Нативные Sharp/Argon2 относятся к серверным пакетам; импорт backend/conversion во frontend запрещён архитектурой. Fetch, XMLHttpRequest, CSS variables, Node test runner и серверный Telegram Bot API используют платформенные возможности, отдельные axios/dotenv/Redis/UI-kit не добавлены. JSON Schema и логирование Fastify предоставляются выбранным серверным стеком. Зависимости установлены без install scripts; работоспособность нативных библиотек проверяется отдельно, а Linux-сборка не подменяется macOS-проверкой.

### Адресные исправления аудита

Начальное дерево содержало шесть Moderate-уведомлений, связанных с двумя транзитивными пакетами. В корневых overrides закреплены glob 14.0.6 и minimatch 11.0.10 только для уязвимого диапазона minimatch >=7.0.0 <11.0.1; совместимые старые ветки не заменяются без причины. Основания: [glob advisory](https://github.com/advisories/GHSA-3g3m-2fjr-6pw4) и [minimatch advisory](https://github.com/advisories/GHSA-g3hv-75wg-m249).

Override glob меняет major транзитивного пакета: проверяются реальные потребители node-pg-migrate и js-beautify, API glob/globSync и editorconfig. Миграции с БД проверены в IT-0031. При обновлении родительских пакетов повторить аудит и совместимость; снять overrides, когда upstream явно использует исправленные версии. `audit fix --force` не применялся.

## Серверный каркас TASK-01

Установить зависимости: `npm ci --ignore-scripts`. Для проверки миграций нужна отдельная PostgreSQL 18 БД и `DATABASE_URL` в окружении серверного процесса; заполненный `.env` не импортируется браузерным приложением и не читается автоматически командами Node. Пример без настоящих секретов находится в корневом `.env.example`. TASK-03 добавляет приватный `STORAGE_ROOT`, отдельный `RUNNER_WORK_ROOT` и закреплённый `RUNNER_IMAGE`; оба каталога доступны только серверному непривилегированному пользователю.

Порядок первого запуска: `npm run db:migrate`, затем `npm run db:migrate:queue`, затем `npm run dev:api` и в другом терминале `npm run dev:worker`. Для TASK-03 перед worker требуется собрать `scripts/conversion-runner/Containerfile` под тегом `RUNNER_IMAGE` в rootless Podman; queue migration создаёт очередь `conversion`. Миграции выполняются только явными командами; старты API/worker проверяют схему. Локальная macOS не имеет Docker/Compose: фактический запуск с отдельной БД проверялся через временный SSH-туннель к VPS для TASK-01/02, см. [IT-0031](history/IT-0031-task-01-foundation.md) и [IT-0035](history/IT-0035-task-02-auth.md). Полная конвертация трёх направлений, очередь, отказ и очистка проверены на отдельном Linux-стенде: [IT-0037](history/IT-0037-task-03-conversion.md).

Пользовательские маршруты TASK-02 прошли интеграционные проверки на отдельной PostgreSQL. Для запуска API нужны `PUBLIC_ORIGIN` и случайный `AUTH_SECRET` длиной от 32 символов; только для локального HTTP на localhost/127.0.0.1 допустим `ALLOW_INSECURE_LOCALHOST=1`. Web использует реальные маршруты при `VITE_REAL_API=1 npm run dev:web` и проксирует `/api` на `API_PROXY_TARGET` (по умолчанию `http://127.0.0.1:3000`); `PUBLIC_ORIGIN` должен совпадать с адресом браузера. Переменные Telegram задаются вместе: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME`, `TELEGRAM_WEBHOOK_SECRET`; для реальных сообщений webhook бота направляют на `/api/integrations/telegram/webhook` через HTTPS. Fake Telegram используется только в тестах. При `VITE_REAL_API=1` форма, библиотека и страница ключа работают с реальным API; публичное развёртывание относится к TASK-06.

После переустановки учебный VPS восстановлен из версии TASK-02. Серверный запуск, учебные базы и результаты проверок описаны в [IT-0036](history/IT-0036-vps-restore.md).

## Доступные команды

Пробный TASK-00 воспроизводится из `scripts/task00-runner/` на подготовленном Linux-стенде с rootless Podman и отдельной БД. Генераторы `scripts/task00-image-probe.mjs` и `scripts/task00-docx-fixture.py` создают искусственные входы; `run-fixtures.sh`, `run-negative.sh`, `scripts/task00-runner-probe.sh` и `scripts/task00-transaction-probe.sh` проверяют движки, изоляцию и транзакцию. Фактические версии, команды и ограничения записаны в [IT-0030](history/IT-0030-task-00-experiment.md). Эти скрипты не запускают web/API/worker приложения и не входят в `npm test`.

`npm ci` устанавливает зафиксированный граф; `.npmrc` запрещает lifecycle scripts. `npm run check` выполняет проверку документации, `npm ls --all`, формат настроек/исходников и `npm run lint`. `npm run format:check` проверяет формат, `npm run format` исправляет только перечисленные настройки; `npm run audit:dependencies` проверяет полный граф, включая dev-зависимости.

`npm run db:config` проверяет Compose через установленный Docker; `npm run db:up` запускает и ожидает готовности локальной БД; `npm run db:stop` останавливает её без удаления volume. Эти команды требуют Docker Engine с Compose v2 и корректного локального `.env`. Ни одна из них не выполняется как часть npm install/check. Сервисы автоматически не запускаются, удаления данных в scripts нет.

В IT-0017 добавлены `npm run dev:web`, `npm run build:web`, `npm run preview:web`, `npm run format:web:check`, `npm run format:web` и `npm run test:e2e`. Vite запускает только web на 127.0.0.1:5173, preview сборки — на 127.0.0.1:4173. Корневой `.env` не читается web-конфигурацией (`envDir: false`). Браузерные тесты запускаются последовательно с одним worker в установленном Google Chrome (`channel: chrome`); приложение открывается по локальному URL, при необходимости тестовый runner запускает Vite сам. Отдельный браузер Playwright не требуется для текущей конфигурации.

В `npm run check` включена проверка формата исходников web, всех четырёх наборов тестов и Playwright-конфигурации. В IT-0021 настроены ESLint, Stylelint и Ruff; в IT-0022 настроен Vitest. В IT-0029 тесты сокращены до ключевых сценариев: `tests/unit` (Node), `tests/integration` (Node), `tests/component` (jsdom, Vue Test Utils), `tests/e2e` (Chrome, один worker). `npm test` запускает все наборы последовательно; `npm run test:unit:web`, `npm run test:integration:web`, `npm run test:component:web` и `npm run test:e2e` запускают каждый отдельно. Vitest использует один worker и последовательные файлы. Настройки Vite/Vitest не загружают корневой .env. Команды миграций и старта API/worker добавлены в IT-0031; release-команды ещё нет.

После чистой установки аудит обнаружил `cross-spawn@7.0.6` (Critical, Windows batch-file command injection) в дереве ESLint/cross-env. В IT-0029 закреплён точечный override `cross-spawn@7.1.2`; обновлён lock-файл, повторены `npm ci --ignore-scripts` и сетевой `npm run audit:dependencies` с разрешения владельца. Текущий аудит: 0 уязвимостей. Это проверка опубликованных advisories, не аудит исходников зависимостей.

Для проверок Codex действует [порядок завершения рабочего сеанса](git-flow.md#завершение-рабочего-сеанса): временные процессы не оставляются после работы без явного поручения владельца. Ручные пользовательские сеансы запуска этим правилом не останавливаются.

Для разработки общих UI-состояний добавлен `/preview/components`: маршрут существует только в dev-режиме и не входит в production-навигацию. После сокращения набора в IT-0029 отдельный автоматический сценарий этого маршрута удалён; при изменении его компонентов нужна целевая ручная браузерная проверка.

## GitHub Actions CI

[Workflow CI](../.github/workflows/ci.yml) настроен на push в любую ветку, включая ветки с `/` в имени. На GitHub-hosted Ubuntu он проверяет документацию, зависимости, форматирование и линтинг, собирает web и запускает frontend unit, integration, component и Chrome E2E в обоих режимах клиента, backend unit/integration и Python unit-тесты. E2E в режиме реального клиента используют перехваченные HTTP-ответы. Настоящие PostgreSQL, очередь и Podman-конвертер проверяют backend-интеграции.

PostgreSQL запускается как временный сервис CI. Каждый набор, требующий своего префикса имени БД, получает отдельную базу с миграциями приложения и очереди. Образ конвертера собирается в rootless Podman из репозитория. Workflow использует только тестовые данные, не требует секретов выпуска и не разворачивает приложение.

## Учебные ответы frontend — IT-0022

Кнопка «Открыть учебный кабинет» включает отдельный demo-client и явный баннер. В панели «Учебные ответы и состояния» выбираются ответы/ошибки, доступность связи и следующий статус синтетической задачи. Это локальная модель UI, без настоящего входа/конвертации/Telegram/API. Все предварительные страницы реализованы; состав, проверки и ограничения — в [отчёте frontend](frontend-verification.md). Панель содержит только учебные сценарии, включая задержку/пустой каталог.

Перезагрузка восстанавливает только флаги учебного режима и синтетический job из собственного ключа sessionStorage; File, пользовательские имена, credentials, коды и полный ключ не сохраняются. Настройки и вымышленные списки начинаются с fixtures. Учебные флаги не являются правом доступа; при подключении backend этот адаптер заменяется реальным транспортом и серверной авторизацией.

Образцы для скачивания находятся в apps/web/public/demo и помечены DEMO; генератор `node scripts/create_demo_fixtures.mjs` использует установленный Chrome и не читает входные файлы. Это самостоятельные PNG/JPEG/PDF, а не результат обработки выбранного File. `formatDate` выводит даты в выбранном часовом поясе (по умолчанию МСК), сохраняет точность источника, а неправильные значения показывает как «Дата неизвестна».

## Линтеры — IT-0021

Подготовка на macOS/Linux: после `npm ci --ignore-scripts` выполнить `npm run setup:python`. Нужен Python 3.10+ с модулем venv. Команда создаёт `.local/lint-venv` и устанавливает только wheel Ruff 0.17.6 из `requirements-dev.txt`, без глобальной установки. Каталог нужен для последующих проверок и не входит в Git. После обновления версии Ruff повторить setup; `required-version` в ruff.toml должен совпадать. При недоступном окружении Python общая проверка завершается ошибкой, а не пропускает Ruff.

| Команда | Охват |
| --- | --- |
| `npm run lint` | Все три линтера последовательно; входит в `npm run check` |
| `npm run lint:js` | ESLint: JS/MJS/CJS и Vue, включая конфигурации и тесты |
| `npm run lint:css` | Stylelint: отдельные CSS-файлы в `apps/web/src` |
| `npm run lint:python` | Ruff: Python-файлы `scripts` и `tools` |
| `npm run lint:fix` | Явные автоисправления ESLint, Stylelint и Ruff; результат нужно просмотреть и перепроверить |

ESLint использует JS recommended и Vue essential: ошибки шаблонов/реактивности, неиспользуемые имена, строгие сравнения, const вместо var, запрет eval/Function и v-html. Имена с `_` разрешены только как намеренно неиспользуемые. Console запрещён в исходниках приложения/пакетов; тестовые сценарии и конфигурации имеют отдельные окружения. Playwright-файлы допускают Node и browser globals из-за page.evaluate; это не проверка правильности разделения контекстов выполнения.

Во frontend запрещены статические импорты серверных workspaces по имени и пути, а также Node built-ins с префиксом node: и без него. Contracts разрешены. Динамические загрузки, транзитивные зависимости и безопасность содержимого пакетов требуют отдельного ревью: no-restricted-imports не является изоляцией runtime или проверкой секретов.

Stylelint использует error-oriented `stylelint-config-recommended`, не вводит ограничения специфичности, размеров или !important. При появлении style-блоков Vue добавить соответствующий парсер и расширить охват. Ruff использует только E4/E7/E9/F, без автоформатирования или unsafe-fixes. Prettier сохраняет ответственность за форматирование; eslint-config-prettier отключает конфликтующие правила. ESLint/Stylelint запускаются с нулевым допустимым числом предупреждений. Локальные данные, зависимости, сборки и отчёты исключены из обхода.

Правила не заменяют тесты Unicode/паролей, серверные проверки файлов, прав доступа и отдельное security review. Зависимости Stylelint сверены с официальным npm registry и требованиями Node; Ruff закреплён отдельно как dev-инструмент. Документация: [Vue ESLint](https://eslint.vuejs.org/user-guide/), [Stylelint](https://stylelint.io/user-guide/configure/), [Ruff](https://docs.astral.sh/ruff/configuration/).

## Системные зависимости и границы проверки

| Компонент | Подготовлено / состояние |
| --- | --- |
| Node.js / npm | Локально доступны 24.19.0 / 12.0.2; требования закреплены в manifests |
| PostgreSQL | Compose закрепляет официальный 18.7-bookworm по multi-platform digest; пароль обязателен, доступ только 127.0.0.1, volume соответствует PostgreSQL 18 |
| Docker / Compose / Linux VM | В текущей командной среде отсутствуют; конфигурация проверяется по официальной схеме, контейнеры не запущены |
| LibreOffice | На локальной macOS отсутствует; на отдельном VPS в TASK-00 проверена 26.2.7.3 внутри пробного runner |
| Runner и шрифты | В TASK-00 проверены rootless Podman 5.7.0, отдельные mount, сеть `none`, лимиты и встроенный DejaVu Serif; это прототип, не worker приложения |
| Браузерные проверки frontend | В IT-0017 использован установленный Google Chrome через Playwright; отдельные браузеры Playwright и Linux OS libraries не устанавливались |

Образ PostgreSQL для локального Compose: [официальные теги](https://hub.docker.com/_/postgres), [multi-platform manifest 18.7-bookworm](https://github.com/docker-library/repo-info/blob/master/repos/postgres/remote/18.7-bookworm.md). Volume монтируется в `/var/lib/postgresql`, как требует официальный образ PostgreSQL 18. Начальная учётная запись БД — локальный администратор для подготовки; для приложения нужна отдельная ограниченная роль, не bootstrap-администратор. Локальная Compose-БД не запускалась. На отдельном VPS в IT-0030 создана выделенная `task00_probe` с ограниченной ролью; она не является БД приложения.

TASK-00 завершена в объёме искусственного эксперимента [IT-0030](history/IT-0030-task-00-experiment.md). TASK-01 выполнила каркас и миграции в [IT-0031](history/IT-0031-task-01-foundation.md); маршруты TASK-02 и рабочая конвертация TASK-03 проверены на отдельном Linux-стенде. Запуск и сборка начального frontend проверены в IT-0017; подготовка структуры сохранена в [истории IT-0014](history/IT-0014-project-foundation.md).

## Начальная реализация frontend — IT-0017

Исторический состав ниже дополнен IT-0022: все предварительные страницы/состояния, общий demo-client, unit/E2E и [итоговая проверка](frontend-verification.md). У обычного входа без учебного режима сохраняется безопасная заглушка.

Исторический раздел «Подготовленная структура» выше описывает IT-0014. Сейчас в `apps/web/src` добавлены app/router/layouts, страницы главной и входа, features auth/conversion, общие UI-компоненты и CSS-токены. Vite собирает SPA в `apps/web/dist`. Регистрация, восстановление и кабинет используют учебные ответы по умолчанию и отдельный реальный режим TASK-02; конвертация подключена к реальному API; кабинет файлов и ключ API относятся к TASK-04. Неизвестный маршрут показывает 404.

Inter с кириллицей хранится локально в `apps/web/public/fonts/Inter-Variable.ttf` вместе с OFL-лицензией; источник — официальный каталог Google Fonts (`ofl/inter`). Значки перенесены из фактического макета Pixso, их геометрия сохранена. В IT-0024 переключатель с солнцем и луной размещён в шапке слева от действий; стрелка открывает возврат «Следовать системе»: собственный ключ localStorage хранит только явный выбор, внешний theme-init.js применяет его до запуска Vue. Системный режим следует ОС.

Конфигурация форматов временно берётся из `src/shared/api/preview-formats.js` по ТЗ и API; при подключении backend заменить её на `GET /api/app/formats`. Идентификаторы направлений совпадают с API. Проверка расширения/MIME/размера в браузере — только UX, не проверка фактического содержимого. Выбранный File находится только в памяти вкладки и сохраняется между SPA-переходами; reload его сбрасывает. Форма входа валидирует поля, показывает/скрывает пароль, но не отправляет и не сохраняет credentials, не создаёт сессии. После нажатия показывает сообщение заглушки и очищает пароль.
