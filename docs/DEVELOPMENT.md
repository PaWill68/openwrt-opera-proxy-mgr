# Разработка и сборка

Справка для тех, кто собирает пакеты, выпускает релизы или дорабатывает репозиторий. Установка и использование описаны в [README](../README.md).

## Как это устроено

    .github/workflows/build.yml      сборка и релиз
    .github/workflows/watch-upstream.yml  проверка новых версий upstream по расписанию
    docs/                            DEVELOPMENT.md (этот файл), screenshots/ (скриншоты страниц LuCI-приложения)
    luci-app-opera-proxy/            LuCI-приложение в раскладке luci.mk: htdocs/ (JS: main, common, service, watchdog, logs), root/ (меню, ACL), po/ (перевод)
    opera-proxy/                     пакет: Makefile + files/ (init, служба watchdog, config); бинарник кладёт CI в bin/
    scripts/                         install.sh, lint.sh, collect-packages.sh, release-notes.sh, conn-life.sh
    tools/i18n.py                    извлечение строк, слияние с .po, проверка, локальная сборка .lmo

Конвейер `build.yml`:

1. **lint** - `scripts/lint.sh` (синтаксис shell/JSON/JS, прогон JS через настоящий `jsmin`, проверка перевода).
2. **prepare** - версия upstream и номер ревизии пакета.
3. **binary** - бинарник собирается из исходников Alexey71/opera-proxy (`CGO_ENABLED=0`, `-trimpath`, `-s -w`,
   `-X main.version=<тег>`) под каждую архитектуру; для `x86_64` проверяется, что `-version` совпадает с тегом;
   UPX по умолчанию **выключен** (можно включить при ручном запуске, см. ниже).
4. **package** - [openwrt/gh-action-sdk](https://github.com/openwrt/gh-action-sdk) упаковывает всё в `.ipk` (SDK 24.10) и
   `.apk` (SDK 25.12). Перевод `luci-i18n-opera-proxy-ru` `luci.mk` делает сам из `po/ru/opera-proxy.po`.
5. **release** - файлы и `SHA256SUMS` публикуются в GitHub Release.

## Выпуск релиза

Тег `vX.Y.Z` (X.Y.Z - версия upstream) или `vX.Y.Z-N` (N - ревизия пакета, если меняли только наш код):

    git tag v1.35.0
    git push origin v1.35.0

Либо вручную: **Actions → Build packages → Run workflow** (можно указать версию upstream, ревизию, режим UPX и
нужно ли публиковать релиз; без публикации пакеты остаются артефактами запуска).

## Разработка

Минимальная версия opera-proxy - 1.35.0: в ней появились `-tls-cert` и `-tls-key`. В 1.34.0 добавлены `-auth-user` и
`-auth-password`, а `-bind-address` по умолчанию стал `0.0.0.0:18080`. Это значение повторено в `DEFAULT_BIND` (init,
watchdog, `service.js`), при смене в upstream меняйте все три.

    bash scripts/lint.sh                  # все проверки (нужны bash, python3, node; для jsmin - cc и интернет)
    python3 tools/i18n.py all             # обновить .pot/.po, проверить, собрать dist/i18n/*.lmo

Правила для строк и перевода: все видимые пользователю строки - `_('...')`, подстановки через `.format()`, без пробелов
по краям строки. `lint.sh` проверяет, что `.pot`/`.po` синхронны с кодом: после правки строк выполните
`python3 tools/i18n.py update` и закоммитьте изменения в `luci-app-opera-proxy/po/`.

**Регулярки в JS.** При сборке `luci.mk` прогоняет JS через `jsmin`. Он не распознаёт литерал регулярки после `return`
(и `typeof`, `case`): если внутри есть кавычка, код портится. Поэтому пишите `return (/.../).test(x)` - `lint.sh` это проверяет.

### Сжатие UPX (не рекомендуется)

По умолчанию UPX **выключен** (в том числе для сборок по тегу и ежедневной проверки upstream). Включить можно при ручном
запуске (Actions → Build packages → Run workflow): `upx_mode=auto` сжимает только mips/arm (см. `upx:` в матрице `binary`),
`always` - все архитектуры. Параметры по умолчанию `--best --lzma`; изменить без правки workflow можно переменной репозитория
`UPX_ARGS` (Settings → Secrets and variables → Actions → Variables) либо полем `upx_args`. Максимальное сжатие -
`--ultra-brute` (намного медленнее). Размеры до/после выводятся в лог и в Summary запуска. Сжатый бинарник (≈10 МБ → ≈2,5 МБ
на mips/arm) дольше распаковывается при запуске.

### Добавить архитектуру

Добавьте строку в матрицу `binary` (`arch`, `goarch`, `gomips`/`goarm`, `upx`) и то же значение `arch` в матрицу `package`.
`arch` должен совпадать с архитектурой пакетов OpenWrt. Для Go: `mipsel_24kc` → `GOARCH=mipsle GOMIPS=softfloat`,
`aarch64_*` → `arm64`, `arm_cortex-a7/a9/a15…` → `arm` + `GOARM=7`, `x86_64` → `amd64`.

### Добавить язык

Создайте `luci-app-opera-proxy/po/<код>/opera-proxy.po` с заголовком (`Language:`, `Plural-Forms:` - как в `po/ru/`) и выполните
`python3 tools/i18n.py all`. `luci.mk` сам соберёт пакет `luci-i18n-opera-proxy-<код>`.

## Общие проверки ввода (common.js)

`view/opera-proxy/common.js` не привязан к приложению: проверки чисел, времени, адресов и списков для форм LuCI. Подключается
директивой `'require view.opera-proxy.common as common';` (после `'use strict'`) в `service.js` и `watchdog.js`; в другой проект
файл копируется как есть (подробная инструкция и описание каждой функции в комментарии в начале файла). Новые сообщения
`_()` из него попадают в `.pot` обычным `python3 tools/i18n.py update`.

## Проверка watchdog на роутере

Файлы: `opera-proxy/files/opera-proxy-watchdog.init` (служба procd `opera-proxy-watchdog`, отдельная от `opera-proxy`, чтобы
watchdog не попадал в список инстансов) и `opera-proxy/files/opera-proxy-watchdog.sh` (устанавливается как
`/usr/libexec/opera-proxy-watchdog`). Настройки - секция `config watchdog` (во вкладке "Контроль"), состояние - файлы
`/tmp/opera-proxy-watchdog/<имя>`, события - `logread -e opera-proxy-watchdog`. Чек-лист:

1. **Установка и обновление.** После установки пакета `/etc/init.d/opera-proxy-watchdog enabled && echo yes` (автозапуск
   должна включить установка пакета; если нет, команда `enable`), `ubus call service list '{"name":"opera-proxy-watchdog"}'` показывает службу (с триггером), пока
   watchdog выключен, инстансов у неё нет. Старый `/etc/config/opera-proxy` без секции `watchdog` работает как раньше.
2. **Включение.** Во вкладке "Контроль" поставить флажок и нажать "Применить": в списке службы `opera-proxy-watchdog`
   появился работающий инстанс, `ubus call service list '{"name":"opera-proxy"}'` не содержит лишних инстансов. Снять
   флажок и применить: инстанс исчез. Сохранение со вкладки Service без правок во вкладке "Контроль" лишь добавляет
   в конфиг пустую секцию с `enabled '0'`.
3. **Падение.** Включить `americas`, затем шесть раз подряд `kill -9 <pid>` (интервал 7 секунд): после пятого перезапуска
   инстанс остаётся в `ubus call service list` с `running: false`. Через 10 секунд после этого в логе
   `instance 'americas': stopped and not restarted by procd, starting`, инстанс работает. Если инстанс не может
   подключиться и падает снова, следующий запуск не раньше чем через `restart_cooldown` (300 с), а не сразу.
4. **Зависание.** `kill -STOP <pid>` у работающего инстанса: через `startup_timeout` или после первой успешной проверки
   (инстанс уже отвечал) в течение примерно 70 секунд запись `no response through the proxy ... restarting`, новый pid.
5. **Остановка вручную.** `/etc/init.d/opera-proxy stop <имя>`: инстанс остаётся остановленным, watchdog его не оживляет,
   в логе ничего нет. Инстанс с `enabled '0'` и выключенный в LuCI тоже не оживает.
6. **Лимит.** Для скорости задать `restart_cooldown 0`, затем три раза подряд повторить пункт 4: после `max_restarts` (3) одна запись `restart limit reached`, перезапусков
   больше нет; после успешной проверки или освобождения окна watchdog снова работает.
7. **Интернет.** Задать `direct_url`, отключить WAN (`ifdown wan`): перезапусков нет, одна запись `the Internet seems to be
   unavailable`. После `ifup wan` и восстановления прокси watchdog снова работает.
8. **Перезапуск другого инстанса.** Остановить процесс `americas` до `running: false` и одновременно подвесить `main`
   (`kill -STOP`): после `restart main` `americas` возвращается в procd (запись `restored after restart`).
9. **Старт службы.** Сразу после загрузки роутера инстансы получают `startup_timeout` и не перезапускаются, пока поднимаются.
10. **10 инстансов.** Включить watchdog при 10 включённых инстансах: длительность раунда укладывается в `interval`
    (`logread -e opera-proxy-watchdog` без пропусков, нагрузка и память в норме).
11. **LuCI.** Вкладка "Контроль": пустые поля показывают значения по умолчанию в подсказке, неверные значения
    (например, `interval` 3 или `check_url` без `http://`) отклоняются с сообщением, после "Применить" и F5 значения на месте.
    В `/etc/config/opera-proxy` после первого сохранения ровно одна секция `config watchdog` (формы Service и Watchdog
    сохраняются по очереди), флажок включает и выключает службу, повторные сохранения новых секций не добавляют.
    Время принимается в виде `30s`, `1m`, `1m30s`, `4h`; `60`, `1.5s` и `4s` для `interval` отклоняются (предел 5s ... 24h).
12. **Адрес сервера.** Во второй строке столбца "Состояние" адрес из `netstat` (инстанс без внешнего прокси) совпадает с
    ответом `curl -s -x http://127.0.0.1:<порт> https://ipv4.icanhazip.com` (для инстанса с паролем добавьте `--proxy-user <имя>:<пароль>`). У инстанса с опцией `proxy` (например,
    `socks5://127.0.0.1:1080`) в `netstat` по PID видно только соединение с этим прокси, адрес берётся из ответа. Если запрос
    не проходит или ответ не является IPv4, остаётся "IP неизвестен". Просмотр `netstat` по PID во время проверки:
    `PID=$(ubus call service list '{"name":"opera-proxy"}' | jsonfilter -e '@["opera-proxy"].instances.<имя>.pid')`, затем
    `netstat -tanpW | awk -v p="$PID" '$7 ~ "^"p"/"'`.
13. **Журнал.** Над журналом радиокнопки "оба / opera / watchdog": при `opera` в журнале нет строк `opera-proxy-watchdog`, при
    `watchdog` только они, при `оба` все. Выбор переживает перезагрузку страницы (localStorage).

## Если первая сборка упала

| Симптом | Причина и что делать |
|---|---|
| `package`: образ `openwrt/sdk:<arch>-openwrt-25.12` не найден | в матрице `package` замените `sdk: "openwrt-25.12"` на точную версию (например `"25.12.0"`) |
| `binary`: "версия бинарника … не содержит …" | переменная версии в upstream называется не `main.version` - поправьте `-ldflags` в шаге "Сборка" |
| `binary`: ошибка `go.mod requires go >= …` | обновите `actions/setup-go` или укажите нужную версию в `go-version` |
| `package`: нет `luci.mk` / `po2lmo` | проверьте, что в SDK подключён фид `luci` (по умолчанию да) |
| `package`: "пакет … не собран" | смотрите лог шага "OpenWrt SDK" (`V=s`): обычно ошибка в Makefile |
| `.apk` не ставится | нужен `apk add --allow-untrusted …` |
