'use strict';

var DURATION_RE = /^(0|(?:(?:\d+(?:\.\d*)?|\.\d+)(?:ns|us|\u00b5s|\u03bcs|ms|s|m|h))+)$/;

var WHOLE_DURATION_RE = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/;

function wholeSeconds(value) {
    var m;

    if (value === '0')
        return 0;

    m = WHOLE_DURATION_RE.exec(String(value));
    if (!m || m[0] === '')
        return null;

    return (parseInt(m[1] || '0', 10) * 3600) + (parseInt(m[2] || '0', 10) * 60) + parseInt(m[3] || '0', 10);
}

function formatSeconds(n) {
    if (n === 0)
        return '0';
    if (n % 3600 === 0)
        return (n / 3600) + 'h';
    if (n % 60 === 0)
        return (n / 60) + 'm';
    return n + 's';
}

var HTTP_URL_RE = /^https?:\/\/[^\s\/?#]+(?:[\/?#]\S*)?$/;

function isValidHost(host) {
    var p;

    if (host.charAt(0) === '[')
        return (/^\[[0-9A-Fa-f:.]+\]$/).test(host);

    if (/^[0-9.]+$/.test(host)) {
        p = host.split('.');
        return p.length === 4 && p.every(function(x) {
            return (/^\d{1,3}$/).test(x) && +x <= 255;
        });
    }

    return host.length <= 253 &&
        /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/.test(host);
}

function isValidPort(port) {
    return (/^\d{1,5}$/).test(port) && +port >= 1 && +port <= 65535;
}

function isValidProxyUrl(v) {
    var m = /^(?:https?|socks5h?):\/\/([^\/?#\s]+)(?:[\/?#]\S*)?$/.exec(v);
    var authority, at, hostport, host, port = null, end, rest, parts;

    if (!m)
        return false;

    authority = m[1];
    at = authority.lastIndexOf('@');
    hostport = at >= 0 ? authority.slice(at + 1) : authority;

    if (hostport.charAt(0) === '[') {
        end = hostport.indexOf(']');
        if (end < 0)
            return false;

        host = hostport.slice(0, end + 1);
        rest = hostport.slice(end + 1);
        if (rest !== '') {
            if (rest.charAt(0) !== ':')
                return false;
            port = rest.slice(1);
        }
    } else {
        parts = hostport.split(':');
        if (parts.length > 2)
            return false;

        host = parts[0];
        if (parts.length === 2)
            port = parts[1];
    }

    return isValidHost(host) && (port === null || isValidPort(port));
}

function eachItem(value, check) {
    var items = Array.isArray(value) ? value : [ value ];
    var i, v;

    for (i = 0; i < items.length; i++) {
        v = items[i];
        if (v === '' || v == null)
            continue;
        if (!check(String(v)))
            return false;
    }
    return true;
}

return L.Class.extend({

    validateIntRange: function(min, max) {
        return function(section_id, value) {
            var n;

            if (value === '' || value == null)
                return true;

            n = (/^\d+$/).test(value) ? parseInt(value, 10) : -1;
            if (n >= min && n <= max)
                return true;

            return _('Expecting an integer from %d to %d').format(min, max);
        };
    },

    validatePositiveInt: function(section_id, value) {
        if (value === '' || value == null || /^[1-9]\d*$/.test(value))
            return true;
        return _('Expecting an integer greater than 0');
    },

    validateDuration: function(section_id, value) {
        if (value === '' || value == null || DURATION_RE.test(value))
            return true;
        return _('Expecting a duration with a unit, e.g. 30s, 1m30s or 4h');
    },

    validateWholeDuration: function(min, max) {
        return function(section_id, value) {
            var n;

            if (value === '' || value == null)
                return true;

            n = wholeSeconds(value);
            if (n === null)
                return _('Expecting a duration of whole seconds with a unit, e.g. 30s, 1m30s or 4h');

            if (n < min || n > max)
                return _('Expecting a duration from %s to %s').format(formatSeconds(min), formatSeconds(max));

            return true;
        };
    },

    wholeSeconds: wholeSeconds,
    formatSeconds: formatSeconds,

    validateHttpUrl: function(section_id, value) {
        if (value === '' || value == null || HTTP_URL_RE.test(value))
            return true;
        return _('Expecting a URL starting with http:// or https://');
    },

    validateProxyUrl: function(section_id, value) {
        if (value === '' || value == null || isValidProxyUrl(value))
            return true;
        return _('Expecting scheme://[login:password@]host[:port], where scheme is http, https, socks5 or socks5h');
    },

    validateDomainName: function(section_id, value) {
        var ok;

        if (value === '' || value == null)
            return true;

        ok = value.length <= 253 &&
            /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+(?:[A-Za-z]{2,63}|xn--[A-Za-z0-9-]{1,59})$/.test(value);

        return ok ? true : _('Expecting a domain name, e.g. example.com');
    },

    isValidProxyUrl: isValidProxyUrl,
    isValidHost: isValidHost,
    isValidPort: isValidPort,

    eachItem: eachItem
});
