#!/bin/sh

# Watchdog для инстансов opera-proxy. Запускается службой
# /etc/init.d/opera-proxy-watchdog (procd), устанавливается как
# /usr/libexec/opera-proxy-watchdog.

CFG="opera-proxy"
SERVICE="opera-proxy"
INIT="/etc/init.d/opera-proxy"
TAG="opera-proxy-watchdog"
STATE_DIR="/tmp/opera-proxy-watchdog"

DEFAULT_BIND="0.0.0.0:18080"
DEFAULT_URL="https://connectivitycheck.gstatic.com/generate_204"

RESPAWN_GAP=7

_sp=""
LIST=""
ENABLED_LIST=""
now=0
P_CODE=""
P_RC=0

log() {
    logger -t "$TAG" -p "daemon.$1" "$2"
}

is_true() {
    case "$1" in
        1|on|true|yes) return 0 ;;
    esac
    return 1
}

nap() {
    sleep "$1" &
    _sp=$!
    wait "$_sp"
    _sp=""
}

trap 'kill $_sp 2>/dev/null; exit 0' TERM INT

_num() {
    local v="$1"

    case "$v" in
        ""|*[!0-9]*) echo "$2"; return ;;
    esac

    v="${v#"${v%%[!0]*}"}"
    [ -n "$v" ] || v=0

    if [ "${#v}" -gt 7 ] || [ "$v" -lt "$3" ] || [ "$v" -gt "$4" ]; then
        echo "$2"
        return
    fi
    echo "$v"
}

_dur() {
    local v="$1" rest total=0 u unit mult part

    case "$v" in
        "") echo "$2"; return ;;
        0) ;;
        *)
            rest="$v"
            for u in h:3600 m:60 s:1; do
                unit="${u%%:*}"
                mult="${u##*:}"
                case "$rest" in
                    *"$unit"*)
                        part="${rest%%"$unit"*}"
                        rest="${rest#*"$unit"}"
                        case "$part" in
                            ""|*[!0-9]*) echo "$2"; return ;;
                        esac
                        part="${part#"${part%%[!0]*}"}"
                        [ -n "$part" ] || part=0
                        [ "${#part}" -le 7 ] || { echo "$2"; return; }
                        total=$((total + part * mult))
                        ;;
                esac
            done
            [ -z "$rest" ] || { echo "$2"; return; }
            ;;
    esac

    if [ "$total" -lt "$3" ] || [ "$total" -gt "$4" ]; then
        echo "$2"
        return
    fi
    echo "$total"
}

_wd() {
    uci -q get "$CFG.@watchdog[0].$1" 2>/dev/null
}

load_config() {
    local v

    W_ENABLED=0
    is_true "$(_wd enabled)" && W_ENABLED=1

    W_INTERVAL="$(_dur "$(_wd interval)" 60 5 86400)"
    W_TIMEOUT="$(_dur "$(_wd timeout)" 15 1 300)"
    W_FAILURES="$(_num "$(_wd failures)" 3 1 20)"
    W_RETRY="$(_dur "$(_wd retry_delay)" 5 1 300)"
    W_STARTUP="$(_dur "$(_wd startup_timeout)" 300 10 3600)"
    W_COOLDOWN="$(_dur "$(_wd restart_cooldown)" 300 0 86400)"
    W_MAX="$(_num "$(_wd max_restarts)" 3 1 100)"
    W_WINDOW="$(_dur "$(_wd restart_window)" 1800 60 86400)"

    v="$(_wd check_url)"
    case "$v" in
        http://*|https://*) W_URL="$v" ;;
        *) W_URL="$DEFAULT_URL" ;;
    esac

    v="$(_wd direct_url)"
    case "$v" in
        http://*|https://*) W_DIRECT="$v" ;;
        *) W_DIRECT="" ;;
    esac
}

instances() {
    uci -q show "$CFG" 2>/dev/null | sed -n "s/^$CFG\.\([A-Za-z0-9_]*\)=service\$/\1/p"
}

refresh_list() {
    LIST="$(ubus call service list "{\"name\":\"$SERVICE\"}" 2>/dev/null)"
}

inst_field() {
    jsonfilter -s "$LIST" -e "@['$SERVICE'].instances['$1'].$2" 2>/dev/null
}

state_load() {
    S_PID=0
    S_SINCE=0
    S_HEALTHY=0
    S_RESTARTS=""
    S_LASTRESTART=0
    S_LIMITED=0
    S_NETDOWN=0
    S_LAST=0
    S_RESULT=""

    [ -f "$STATE_DIR/$1" ] && . "$STATE_DIR/$1"
    return 0
}

state_save() {
    mkdir -p "$STATE_DIR"
    {
        echo "S_PID='$S_PID'"
        echo "S_SINCE='$S_SINCE'"
        echo "S_HEALTHY='$S_HEALTHY'"
        echo "S_RESTARTS='$S_RESTARTS'"
        echo "S_LASTRESTART='$S_LASTRESTART'"
        echo "S_LIMITED='$S_LIMITED'"
        echo "S_NETDOWN='$S_NETDOWN'"
        echo "S_LAST='$S_LAST'"
        echo "S_RESULT='$S_RESULT'"
    } > "$STATE_DIR/$1.tmp" && mv "$STATE_DIR/$1.tmp" "$STATE_DIR/$1"
}

cleanup_state() {
    local f n all

    all=" $ENABLED_LIST "
    for f in "$STATE_DIR"/*; do
        [ -f "$f" ] || continue
        n="${f##*/}"
        case "$n" in
            *.tmp) rm -f "$f"; continue ;;
        esac
        case "$all" in
            *" $n "*) ;;
            *) rm -f "$f" ;;
        esac
    done
}

prune_restarts() {
    local t age out=""

    for t in $S_RESTARTS; do
        age=$((now - t))
        if [ "$age" -ge 0 ] && [ "$age" -lt "$W_WINDOW" ]; then
            out="$out $t"
        fi
    done
    S_RESTARTS="${out# }"
}

limit_ok() {
    local n=0 t

    prune_restarts
    for t in $S_RESTARTS; do
        n=$((n + 1))
    done
    [ "$n" -lt "$W_MAX" ]
}

record_restart() {
    S_RESTARTS="${S_RESTARTS:+$S_RESTARTS }$now"
    S_LASTRESTART="$now"
}

cooldown_ok() {
    local age=$((now - S_LASTRESTART))

    [ "$age" -lt 0 ] || [ "$age" -ge "$W_COOLDOWN" ]
}

report_limit() {
    if [ "$S_LIMITED" != 1 ]; then
        log err "instance '$1': restart limit reached ($W_MAX per $W_WINDOW s), no more restarts until the window frees up"
        S_LIMITED=1
    fi
    S_RESULT="limited"
}

proxy_url() {
    local bind host port scheme=http tls_cert tls_key

    bind="$(uci -q get "$CFG.$1.bind_address" 2>/dev/null)"
    case "$bind" in
        *:*) ;;
        *) bind="$DEFAULT_BIND" ;;
    esac

    host="${bind%:*}"
    port="${bind##*:}"
    case "$host" in
        ""|0.0.0.0|"*") host="127.0.0.1" ;;
        "[::]") host="[::1]" ;;
    esac

    tls_cert="$(uci -q get "$CFG.$1.tls_cert" 2>/dev/null)"
    tls_key="$(uci -q get "$CFG.$1.tls_key" 2>/dev/null)"
    if is_true "$(uci -q get "$CFG.$1.socks_mode" 2>/dev/null)"; then
        scheme=socks5h
    elif [ -n "$tls_cert" ] && [ -n "$tls_key" ]; then
        scheme=https
    fi

    echo "$scheme://$host:$port"
}

check_request() {
    local tls_arg=""
    if [ -n "$1" ]; then
        case "$1" in
            https://*) tls_arg="--proxy-insecure" ;;
        esac
        P_CODE="$(curl -s -o /dev/null -w '%{http_code}' --max-time "$W_TIMEOUT" \
            --connect-timeout "$W_TIMEOUT" ${tls_arg:+$tls_arg} ${3:+--proxy-user "$3"} --proxy "$1" "$2" 2>/dev/null)"
    else
        P_CODE="$(curl -s -o /dev/null -w '%{http_code}' --max-time "$W_TIMEOUT" \
            --connect-timeout "$W_TIMEOUT" --noproxy '*' "$2" 2>/dev/null)"
    fi
    P_RC=$?

    [ "$P_RC" -eq 0 ] || return 1
    case "$P_CODE" in
        2??|3??) return 0 ;;
    esac
    return 1
}

proc_age() {
    local st up

    st="$(sed 's/^.*) //' "/proc/$1/stat" 2>/dev/null | cut -d' ' -f20)"
    up="$(cut -d' ' -f1 /proc/uptime 2>/dev/null | cut -d. -f1)"

    case "$st$up" in
        ""|*[!0-9]*) return 1 ;;
    esac
    [ -n "$st" ] && [ -n "$up" ] || return 1

    st=$((up - st / 100))
    [ "$st" -ge 0 ] || st=0
    echo "$st"
}

act_restart() {
    local n failed=""

    refresh_list
    for n in $ENABLED_LIST; do
        [ "$n" = "$1" ] && continue
        [ "$(inst_field "$n" running)" = "false" ] && failed="$failed $n"
    done

    log warn "instance '$1': $2, restarting"
    "$INIT" restart "$1" >/dev/null 2>&1

    refresh_list
    for n in $failed; do
        if [ -z "$(inst_field "$n" running)" ]; then
            log notice "instance '$n': restored after restart of '$1'"
            "$INIT" start "$n" >/dev/null 2>&1
        fi
    done
}

check_down() {
    local name="$1" i=1 waited=0

    cooldown_ok || return 0

    while [ "$i" -lt "$W_FAILURES" ] || [ "$waited" -lt "$RESPAWN_GAP" ]; do
        nap "$W_RETRY"
        waited=$((waited + W_RETRY))
        i=$((i + 1))
        refresh_list
        [ "$(inst_field "$name" running)" = "false" ] || return 0
    done

    now="$(date +%s)"
    S_PID=0
    S_HEALTHY=0

    if limit_ok; then
        log warn "instance '$name': stopped and not restarted by procd, starting"
        "$INIT" start "$name" >/dev/null 2>&1
        record_restart
        S_LIMITED=0
        S_RESULT="started"
    else
        report_limit "$name"
    fi
    S_LAST="$now"
    state_save "$name"
}

check_running() {
    local name="$1" pid age url auth i=1 reason user pass

    pid="$(inst_field "$name" pid)"
    [ -n "$pid" ] || return 0

    if [ "$pid" != "$S_PID" ]; then
        S_PID="$pid"
        S_SINCE="$now"
        S_HEALTHY=0
    fi

    age="$(proc_age "$pid")" || age=$((now - S_SINCE))

    url="$(proxy_url "$name")"
    user="$(uci -q get "$CFG.$name.auth_user" 2>/dev/null)"
    pass="$(uci -q get "$CFG.$name.auth_password" 2>/dev/null)"
    auth=""
    [ -n "$user" ] && [ -n "$pass" ] && auth="$user:$pass"

    if check_request "$url" "$W_URL" "$auth"; then
        S_HEALTHY=1
        S_LIMITED=0
        S_NETDOWN=0
        S_RESULT="ok"
        S_LAST="$now"
        state_save "$name"
        return 0
    fi

    if [ "$S_HEALTHY" != 1 ] && [ "$age" -lt "$W_STARTUP" ]; then
        S_RESULT="starting"
        S_LAST="$now"
        state_save "$name"
        return 0
    fi

    while [ "$i" -lt "$W_FAILURES" ]; do
        nap "$W_RETRY"
        i=$((i + 1))
        if check_request "$url" "$W_URL" "$auth"; then
            now="$(date +%s)"
            S_HEALTHY=1
            S_RESULT="ok"
            S_LAST="$now"
            state_save "$name"
            return 0
        fi
    done

    refresh_list
    [ "$(inst_field "$name" pid)" = "$pid" ] || return 0

    now="$(date +%s)"
    reason="no response through the proxy (curl exit $P_RC, http $P_CODE)"

    if [ -n "$W_DIRECT" ] && ! check_request "" "$W_DIRECT"; then
        if [ "$S_NETDOWN" != 1 ]; then
            log warn "direct check of $W_DIRECT failed, the Internet seems to be unavailable: restarts are paused"
        fi
        S_NETDOWN=1
        S_RESULT="network down"
        S_LAST="$now"
        state_save "$name"
        return 0
    fi
    S_NETDOWN=0

    if ! cooldown_ok; then
        S_RESULT="cooldown"
    elif limit_ok; then
        act_restart "$name" "$reason"
        record_restart
        S_LIMITED=0
        S_PID=0
        S_HEALTHY=0
        S_RESULT="restarted"
    else
        report_limit "$name"
    fi
    S_LAST="$now"
    state_save "$name"
}

check_instance() {
    local name="$1" running

    now="$(date +%s)"
    running="$(inst_field "$name" running)"
    state_load "$name"

    case "$running" in
        true)  check_running "$name" ;;
        false) check_down "$name" ;;
    esac
    return 0
}

round() {
    local n

    refresh_list
    [ -n "$LIST" ] || return 0

    ENABLED_LIST=""
    for n in $(instances); do
        is_true "$(uci -q get "$CFG.$n.enabled" 2>/dev/null)" && ENABLED_LIST="$ENABLED_LIST $n"
    done

    cleanup_state

    for n in $ENABLED_LIST; do
        check_instance "$n"
    done
}

main() {
    local start left

    if ! command -v curl >/dev/null 2>&1; then
        log err "curl is not installed, the watchdog does nothing"
        while :; do
            nap 3600
        done
    fi

    mkdir -p "$STATE_DIR"

    while :; do
        load_config

        left=10
        if [ "$W_ENABLED" = 1 ]; then
            start="$(date +%s)"
            round
            left=$((W_INTERVAL - ($(date +%s) - start)))
            [ "$left" -ge 1 ] || left=1
        fi
        nap "$left"
    done
}

main
