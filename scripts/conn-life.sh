#!/bin/sh
# Замер времени жизни соединения opera-proxy с сервером (режим HTTP).
#
# Как работает: сначала замеряется "тёплое" время запроса через прокси (запросы идут
# подряд). Затем для каждой паузы из списка: два прогревающих запроса, ожидание
# заданное число секунд без трафика, один измеряемый запрос. Если время запроса после
# паузы заметно больше тёплого, соединение за это время закрылось и запрос открыл новое.
#
# ВАЖНО: на время замера через проверяемый инстанс не должно идти другого трафика, иначе
# соединение будет постоянно "тёплым" и результат окажется завышенным. Закройте страницу
# Opera Proxy в LuCI (или всю вкладку), отключите клиентов этого порта.
#
# Использование (всё необязательно):
#   PROXY=127.0.0.1:18085 sh /tmp/conn-life.sh
# Переменные:
#   PROXY   адрес HTTP-прокси инстанса                (127.0.0.1:18080)
#   PROXY_AUTH  "пользователь:пароль", если у инстанса задана аутентификация
#   URL     адрес для запроса, ответ 2xx/3xx          (http://connectivitycheck.gstatic.com/generate_204)
#   GAPS    паузы простоя, секунды, по возрастанию    (5 10 15 20 ...)
#   REPEAT  сколько раз повторить каждую паузу        (2)
#   FULL    1 - не останавливаться на первой "холодной" паузе (0)
#   MAXTIME таймаут одного запроса, секунды           (10)

PROXY="${PROXY:-127.0.0.1:18080}"
PROXY_AUTH="${PROXY_AUTH:-}"
URL="${URL:-http://connectivitycheck.gstatic.com/generate_204}"
GAPS="${GAPS:-5 10 15 20 25 30 35 40 45 50 55 60 90 120 180}"
REPEAT="${REPEAT:-2}"
FULL="${FULL:-0}"
MAXTIME="${MAXTIME:-10}"

# Один запрос через прокси: печатает время в миллисекундах или ERR.
req() {
    out=$(curl -sS -o /dev/null -w '%{http_code} %{time_total}' --max-time "$MAXTIME" \
        ${PROXY_AUTH:+--proxy-user "$PROXY_AUTH"} --proxy "http://$PROXY" "$URL" 2>/dev/null) || { echo ERR; return; }

    case "$out" in
        2* | 3*) ;;
        *) echo ERR; return ;;
    esac

    echo "$out" | awk '{ printf "%d\n", $2 * 1000 + 0.5 }'
}

# Холодным считаем запрос, который больше тёплого вдвое и дольше его более чем на 40 мс.
is_cold() {
    awk -v t="$1" -v b="$2" 'BEGIN { exit !(t > b * 2 && t - b > 40) }'
}

command -v curl >/dev/null 2>&1 || { echo "Нужен curl"; exit 1; }

echo "Прокси: http://$PROXY"
echo "Адрес:  $URL"

# Тёплое время: первый запрос отбрасываем, из следующих пяти берём минимум.
req >/dev/null
base=""
i=1
while [ "$i" -le 5 ]; do
    t=$(req)

    if [ "$t" = "ERR" ]; then
        echo "Запрос через прокси не удался. Проверьте адрес ($PROXY), что инстанс работает в режиме HTTP и порт открыт."
        exit 1
    fi

    if [ -z "$base" ] || [ "$t" -lt "$base" ]; then
        base="$t"
    fi

    i=$((i + 1))
done
echo "Тёплое время запроса: $base мс"
echo

prev=0
found=""

for gap in $GAPS; do
    cold=0
    ok=0
    results=""
    n=1

    while [ "$n" -le "$REPEAT" ]; do
        req >/dev/null
        req >/dev/null
        sleep "$gap"
        t=$(req)

        if [ "$t" = "ERR" ]; then
            results="$results ERR"
        else
            ok=$((ok + 1))

            if is_cold "$t" "$base"; then
                cold=$((cold + 1))
                results="$results ${t}мс(холодный)"
            else
                results="$results ${t}мс"
            fi
        fi

        n=$((n + 1))
    done

    echo "Простой $gap с:$results"

    # Пауза считается "закрывающей" соединение, если холодных замеров не меньше половины.
    if [ "$ok" -gt 0 ] && [ $((cold * 2)) -ge "$ok" ]; then
        if [ -z "$found" ]; then
            found="$gap"
            foundprev="$prev"
        fi

        [ "$FULL" = "1" ] || break
    fi

    prev="$gap"
done

echo

if [ -n "$found" ]; then
    echo "Соединение закрывается где-то между $foundprev и $found секундами простоя."

    # PING_COLD_MS в service.js: после какой паузы замер снова делают двойным запросом.
    # Берём около 70% от последней паузы, при которой соединение ещё было живо.
    if [ "$foundprev" -gt 0 ]; then
        echo "Для PING_COLD_MS подойдёт около $((foundprev * 700)) мс (сейчас в коде 30000)."
    else
        echo "Уже при паузе $found с соединение закрыто: уменьшите PING_COLD_MS до нескольких секунд или всегда делайте двойной запрос."
    fi
else
    echo "Соединение оставалось живым при всех проверенных паузах (до $prev с)."
    echo "Увеличьте список GAPS (например, GAPS=\"120 180 300 600\"), чтобы найти предел."
fi
