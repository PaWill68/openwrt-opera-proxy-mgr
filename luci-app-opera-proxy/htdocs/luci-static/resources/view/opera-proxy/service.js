'use strict';
'require view.opera-proxy.common as common';

var CFG = 'opera-proxy';

var MAX_INSTANCES = 10;

var DEFAULT_BIND = '0.0.0.0:18080';

var _uci = null;
var _ui = null;

function isTrue(v) {
    return (/^(?:1|on|true|yes)$/).test(String(v == null ? '' : v));
}

function validateBootstrapDns(section_id, value) {
    var ok = common.eachItem(value, function(v) {
        return (/^(?:dns|https|tls|tcp):\/\/[^\s,"]+$/).test(v);
    });
    return ok ? true : _('Each entry must start with dns://, https://, tls:// or tcp:// and contain no spaces or commas');
}

function validateBypassPattern(section_id, value) {
    var ok = common.eachItem(value, function(v) {
        return (/^[^\s,"]+$/).test(v);
    });
    return ok ? true : _('Each pattern must not contain spaces, commas or quotes');
}

function splitBind(bind) {
    var b = bind || DEFAULT_BIND;
    var i = b.lastIndexOf(':');

    return (i < 0) ? { host: b, port: '' } : { host: b.slice(0, i), port: b.slice(i + 1) };
}

function isWildHost(h) {
    return h === '' || h === '0.0.0.0' || h === '[::]' || h === '*';
}

function bindsConflict(a, b) {
    var x = splitBind(a), y = splitBind(b);

    if (x.port !== y.port)
        return false;

    return x.host === y.host || isWildHost(x.host) || isWildHost(y.host);
}

function findBindConflict(section_id, bind) {
    var list = _uci.sections(CFG, 'service');

    for (var i = 0; i < list.length; i++) {
        var sec = list[i];

        if (sec['.name'] === section_id || !isTrue(sec.enabled))
            continue;

        if (bindsConflict(bind, sec.bind_address))
            return sec['.name'];
    }
    return null;
}

function validateBindUnique(section_id, value) {
    var owner = findBindConflict(section_id, value);

    if (owner == null)
        return true;

    return _('Bind address %s is already used by the enabled instance "%s"').format(value || DEFAULT_BIND, owner);
}

function findFormBindConflict(opt, section_id, bind) {
    var list = _uci.sections(CFG, 'service');

    for (var i = 0; i < list.length; i++) {
        var sec = list[i];
        var name = sec['.name'];

        if (name === section_id)
            continue;

        var on = opt.getUIElement(name) ? isTrue(opt.formvalue(name)) : isTrue(sec.enabled);

        if (on && bindsConflict(bind, sec.bind_address))
            return name;
    }
    return null;
}

function validateEnabledFlag(section_id, value) {
    if (!isTrue(this.formvalue(section_id)))
        return true;

    var bind = _uci.get(CFG, section_id, 'bind_address');
    var owner = findFormBindConflict(this, section_id, bind);

    if (owner == null)
        return true;

    return _('Cannot enable: bind address %s is already used by the enabled instance "%s"').format(bind || DEFAULT_BIND, owner);
}

function validateAuthValue(value, other) {
    if (!value)
        return true;

    if (!other)
        return _('User name and password must be set together');

    if (new TextEncoder().encode(value).length > 255)
        return _('The value must not be longer than 255 bytes');

    return true;
}

function validateTLSValue(value, other, socksMode) {
    if (!value && !other)
        return true;

    if (isTrue(socksMode))
        return _('TLS is only supported in HTTP proxy mode');

    if (!value || !other)
        return _('TLS certificate and key must be set together');

    return true;
}

function curlProxyArgs(inst) {
    var addr = testAddress(inst.bind);
    var tls = !!inst.tls;

    var args = inst.mode === 'SOCKS5' ? [ '--socks5-hostname', addr ] : [ '--proxy', (tls ? 'https://' : 'http://') + addr ];

    if (tls)
        args.push('--proxy-insecure');

    if (inst.user && inst.password)
        args.push('--proxy-user', inst.user + ':' + inst.password);

    return args;
}

var UCI_NAME_RE = /^[A-Za-z0-9_]+$/;

function addNameState(name) {
    if (_uci.sections(CFG, 'service').length >= MAX_INSTANCES)
        return { ok: false, mark: false, text: _('The number of instances is limited to %d').format(MAX_INSTANCES) };

    if (!name)
        return { ok: false, mark: false, text: '' };

    if (!UCI_NAME_RE.test(name))
        return { ok: false, mark: true, text: _('Only Latin letters, digits and underscore are allowed') };

    if (_uci.get(CFG, name) != null)
        return { ok: false, mark: true, text: _('Instance "%s" already exists').format(name) };

    return { ok: true, mark: false, text: '' };
}

var SERVICE_NAME = 'opera-proxy';
var INIT_SCRIPT = '/etc/init.d/opera-proxy';
var SERVER_PREFIXES = [ '77.111.' ];

var SERVER_SNAP_BURST_MS = 100;
var SERVER_SNAP_BURST_S = 3;
var SERVER_SNAP_MS = 500;
var SERVER_SNAP_SLOW_MS = 1000;
var SERVER_SNAP_FAST_S = 10;
var SERVER_CURL_MAX_S = 15;

var SERVER_PROBE_URL = 'https://ipv4.icanhazip.com';
var IPV4_RE = /^(?:\d{1,3}\.){3}\d{1,3}$/;
var SERVER_WATCH_MAX_S = SERVER_CURL_MAX_S + 5;

var PING_URL = 'http://connectivitycheck.gstatic.com/generate_204';
var PING_TIMEOUT_S = 6;
var PING_MIN_GAP_MS = 7000;
var PING_COLD_MS = 30000;

var PROC_FIELD_RE = {};

var AUTOSTART_TTL_MS = 60000;

var SERVER_STORE_KEY = 'opera-proxy-server';

var COLORS = {
    green:  '#16a34a',
    red:    '#dc2626',
    gray:   '#6b7280',
    orange: '#d97706'
};

function formatKBToMB(kb) {
    var n = parseInt(kb, 10);
    if (isNaN(n) || n < 0)
        return '';
    return (n / 1024).toFixed(1) + ' ' + _('MB');
}

function formatUptime(sec) {
    if (sec == null || isNaN(sec) || sec < 0)
        return '';
    sec = Math.round(sec);

    if (sec < 60)
        return _('%ds').format(sec);

    if (sec < 3600) {
        var m = Math.floor(sec / 60);
        var s = sec % 60;
        return _('%dm %ds').format(m, s);
    }

    if (sec < 86400) {
        var h = Math.floor(sec / 3600);
        var mm = Math.floor((sec % 3600) / 60);
        return _('%dh %dm').format(h, mm);
    }

    var d = Math.floor(sec / 86400);
    var hh = Math.floor((sec % 86400) / 3600);
    return _('%dd %dh').format(d, hh);
}

var ICONS = {
    restart: '<path d="M13 8a5 5 0 1 1-1.5-3.5M13 2v3h-3"/>',
    test:    '<path d="M2 8h3l2-5 3 10 2-5h2"/>'
};

function svgIcon(kind) {
    var box = E('span', { 'aria-hidden': 'true' });

    box.innerHTML = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" ' +
        'stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" style="display:block">' +
        ICONS[kind] + '</svg>';

    return box;
}

function setContent(node, content) {
    while (node.firstChild)
        node.removeChild(node.firstChild);

    node.appendChild((typeof content === 'string') ? document.createTextNode(content) : content);
}

function testAddress(bind) {
    var i = bind.lastIndexOf(':');
    var host = (i < 0) ? bind : bind.slice(0, i);
    var port = (i < 0) ? '' : bind.slice(i);

    if (host === '' || host === '0.0.0.0' || host === '*')
        host = '127.0.0.1';
    else if (host === '[::]')
        host = '[::1]';

    return host + port;
}

function parseNetstat(text) {
    var listen = {};
    var conns = [];

    String(text || '').split(/\r?\n/).forEach(function(line) {
        var f = line.trim().split(/\s+/);

        if (f.length < 7 || f[0].indexOf('tcp') !== 0)
            return;

        var pid = f[6].split('/')[0];
        if (!/^\d+$/.test(pid))
            return;

        if (f[5] === 'LISTEN')
            listen[pid] = true;
        else
            conns.push({ pid: pid, local: f[3], foreign: f[4], state: f[5], sendq: parseInt(f[2], 10) || 0 });
    });

    return { listen: listen, conns: conns };
}

function serverConns(ns, pid) {
    return ns.conns.filter(function(c) {
        return c.pid === String(pid) && SERVER_PREFIXES.some(function(p) {
            return c.foreign.indexOf(p) === 0;
        });
    });
}

function connKey(c) {
    return c.local + '>' + c.foreign;
}

function pickServer(conns) {
    function rank(c) {
        if (c.state === 'ESTABLISHED')
            return c.sendq === 0 ? 0 : 1;
        if (c.state === 'SYN_SENT')
            return 2;
        return 3;
    }

    var best = null;

    conns.forEach(function(c) {
        if (best === null || rank(c) < rank(best))
            best = c;
    });

    return best;
}

function instanceState(inst) {
    if (inst.pid)
        return 'running';
    return inst.enabled ? 'stopped' : 'disabled';
}

function summarizeChanges(changes) {
    var list = Array.isArray(changes) ? changes : [];
    var touched = {};
    var enabledChanged = {};

    list.forEach(function(c) {
        if (!Array.isArray(c) || c.length < 2)
            return;

        touched[c[1]] = true;
        if (c[2] === 'enabled')
            enabledChanged[c[1]] = true;
    });

    return { any: list.length > 0, touched: touched, enabledChanged: enabledChanged };
}

function futureState(inst, ch) {
    if (inst.pid && !inst.enabled)
        return 'disabled';

    if (!ch.any)
        return null;

    if (inst.enabled) {
        if (!inst.pid)
            return 'running';
        return ch.touched[inst.name] ? 'running' : null;
    }

    return ch.enabledChanged[inst.name] ? 'disabled' : null;
}

return L.Class.extend({
    _form: null,
    _fs: null,
    _poll: null,
    _rpc: null,
    _callInitAction: null,
    _callServiceList: null,
    _callUciGet: null,
    _callUciChanges: null,

    _root: null,
    _section: null,
    _actionNode: null,
    _mapNode: null,
    _errNode: null,
    _buttons: {},
    _last: null,
    _byName: {},
    _busy: false,
    _refreshPromise: null,
    _refreshAgain: false,
    _pingForce: false,
    _autoValue: false,
    _autoAt: 0,
    _pollRegistered: false,
    _fastTimer: null,
    _fastStart: 0,
    _servers: {},
    _tried: {},
    _discovering: {},
    _ping: {},
    _listening: {},
    _netstatMissing: false,
    _autostartEnabled: false,

    init: function(deps) {
        this._form = deps.form;
        _uci = deps.uci;
        _ui  = deps.ui;

        this._servers = {};
        this._tried = {};
        this._listening = {};
        this._discovering = {};
        this._ping = {};

        try {
            this._servers = JSON.parse(window.localStorage.getItem(SERVER_STORE_KEY) || '{}') || {};
        } catch (e) {
            this._servers = {};
        }

        this._fs   = deps.fs;
        this._poll = deps.poll;
        this._rpc  = deps.rpc;

        this._callInitAction = this._rpc.declare({
            object: 'rc',
            method: 'init',
            params: [ 'name', 'action' ]
        });

        this._callServiceList = this._rpc.declare({
            object: 'service',
            method: 'list',
            params: [ 'name' ],
            expect: { '': {} }
        });

        this._callUciChanges = this._rpc.declare({
            object: 'uci',
            method: 'changes',
            params: [ 'config' ],
            expect: { changes: [] }
        });

        this._callUciGet = this._rpc.declare({
            object: 'uci',
            method: 'get',
            params: [ 'config' ],
            expect: { values: {} }
        });
    },

    readProcValue: function(pid, fieldName) {
        if (!pid)
            return Promise.resolve(null);

        var re = PROC_FIELD_RE[fieldName] ||
            (PROC_FIELD_RE[fieldName] = new RegExp('^' + fieldName + ':\\s+([0-9]+)\\s+kB$', 'm'));

        return L.resolveDefault(this._fs.read_direct('/proc/' + pid + '/status'), '').then(function(txt) {
            var m = String(txt || '').match(re);
            return m ? m[1] : null;
        });
    },

    fetchFreeMemory: function() {
        return L.resolveDefault(this._fs.read_direct('/proc/meminfo'), '').then(function(txt) {
            var m = String(txt || '').match(/^MemAvailable:\s+(\d+)\s+kB$/m);
            return m ? m[1] : null;
        });
    },

    fetchSystemUptime: function() {
        return L.resolveDefault(this._fs.read_direct('/proc/uptime'), '').then(function(txt) {
            var uptime = parseFloat(String(txt || '').split(/\s+/)[0]);
            return isNaN(uptime) ? null : uptime;
        });
    },

    fetchProcUptime: function(pid, sysUptime) {
        if (!pid || sysUptime == null || isNaN(sysUptime))
            return Promise.resolve(null);

        return L.resolveDefault(this._fs.read_direct('/proc/' + pid + '/stat'), '').then(function(statTxt) {
            statTxt = String(statTxt || '');

            var idx = statTxt.lastIndexOf(')');
            if (idx < 0)
                return null;

            var parts = statTxt.substring(idx + 2).split(/\s+/);
            var startTicks = parseInt(parts[19], 10);

            if (isNaN(startTicks))
                return null;

            var startSec = startTicks / 100;
            var procUptime = sysUptime - startSec;

            return procUptime > 0 ? { uptime: procUptime, start: startTicks } : null;
        });
    },

    fetchAutostartEnabled: function(force) {
        var self = this;

        if (!force && this._autoAt && (Date.now() - this._autoAt) < AUTOSTART_TTL_MS)
            return Promise.resolve(this._autoValue);

        return this.readAutostart().then(function(value) {
            if (value === null)
                return self._autoValue;

            self._autoValue = value;
            self._autoAt = Date.now();
            return value;
        });
    },

    readAutostart: function() {
        return L.resolveDefault(this._fs.exec(INIT_SCRIPT, ['enabled']), null)
            .then(function(res) {
                return res ? (res.code === 0) : null;
            });
    },

    fetchInstanceConfigs: function() {
        return this._callUciGet(CFG).then(function(values) {
            var list = Object.keys(values || {})
                .map(function(k) { return values[k]; })
                .filter(function(sec) { return sec['.type'] === 'service'; });

            list.sort(function(a, b) {
                return (a['.index'] || 0) - (b['.index'] || 0);
            });

            return list.map(function(sec) {
                return {
                    name:    sec['.name'],
                    enabled: isTrue(sec.enabled),
                    bind:    sec.bind_address || DEFAULT_BIND,
                    mode:    isTrue(sec.socks_mode) ? 'SOCKS5' : 'HTTP',
                    country: sec.country || 'EU',
                    user:    sec.auth_user || '',
                    password: sec.auth_password || '',
                    tls:     !!(sec.tls_cert && sec.tls_key)
                };
            });
        });
    },

    fetchRuntime: function() {
        var self = this;

        return Promise.all([
            this.fetchInstanceConfigs(),
            L.resolveDefault(this._callServiceList(SERVICE_NAME), {}),
            this.fetchFreeMemory(),
            this.fetchAutostartEnabled(),
            L.resolveDefault(this._callUciChanges(CFG), []),
            this.fetchSystemUptime()
        ]).then(function(res) {
            var cfgs = res[0];
            var changes = summarizeChanges(res[4]);
            var svc = (res[1] && res[1][SERVICE_NAME]) || {};
            var procs = svc.instances || {};
            return Promise.all(cfgs.map(function(c) {
                var p = procs[c.name];
                var pid = (p && p.running !== false && p.pid) ? String(p.pid) : null;

                return Promise.all([
                    self.readProcValue(pid, 'VmRSS'),
                    self.fetchProcUptime(pid, res[5])
                ]).then(function(r) {
                    return {
                        name:    c.name,
                        enabled: c.enabled,
                        bind:    c.bind,
                        mode:    c.mode,
                        country: c.country,
                        user:    c.user,
                        password: c.password,
                        tls:     c.tls,
                        pid:     pid,
                        future:  futureState({ name: c.name, enabled: c.enabled, pid: pid }, changes),
                        vmrss:   r[0],
                        uptime:  r[1] ? r[1].uptime : null,
                        start:   r[1] ? r[1].start : null
                    };
                });
            })).then(function(instances) {
                return {
                    instances: instances,
                    freeMem:   res[2],
                    autostart: !!res[3]
                };
            });
        });
    },

    readNetstat: function() {
        var self = this;

        return L.resolveDefault(this._fs.exec_direct('/bin/netstat', [ '-tanpW' ], 'text'), '').then(function(txt) {
            if (!String(txt || '').trim())
                self._netstatMissing = true;

            return parseNetstat(txt);
        });
    },

    keyOf: function(inst) {
        return inst.pid + ':' + (inst.start != null ? inst.start : '');
    },

    serverFor: function(inst) {
        var rec = inst.pid ? this._servers[inst.name] : null;

        return (rec && rec.key === this.keyOf(inst)) ? rec.ip : null;
    },

    rememberServer: function(inst, ip) {
        this._servers[inst.name] = { key: this.keyOf(inst), ip: ip };

        try {
            window.localStorage.setItem(SERVER_STORE_KEY, JSON.stringify(this._servers));
        } catch (e) { }
    },

    discoverServer: function(inst) {
        var self = this;
        var args = ['--silent', '--max-time', String(SERVER_CURL_MAX_S)]
            .concat(curlProxyArgs(inst), [SERVER_PROBE_URL]);

        return this.readNetstat().then(function(ns0) {
            if (!ns0.listen[inst.pid])
                return;

            var before = {};
            serverConns(ns0, inst.pid).forEach(function(c) { before[connKey(c)] = true; });

            var curlDone = false;
            var reply = null;
            var started = Date.now();

            function snapDelay(elapsed) {
                if (elapsed < SERVER_SNAP_BURST_S)
                    return SERVER_SNAP_BURST_MS;
                return elapsed < SERVER_SNAP_FAST_S ? SERVER_SNAP_MS : SERVER_SNAP_SLOW_MS;
            }

            self._fs.exec('/usr/bin/curl', args).then(function(res) {
                var ip = String((res && res.stdout) || '').trim();

                reply = IPV4_RE.test(ip) ? ip : null;
                curlDone = true;
            }, function() {
                curlDone = true;
            });

            function snap() {
                var last = curlDone;

                return self.readNetstat().then(function(ns) {
                    var elapsed = (Date.now() - started) / 1000;

                    if (!ns.listen[inst.pid])
                        return;

                    var conns = serverConns(ns, inst.pid);
                    var fresh = conns.filter(function(c) { return !before[connKey(c)]; });

                    var pick = pickServer(fresh);
                    if (pick) {
                        self.rememberServer(inst, pick.foreign.replace(/:\d+$/, ''));
                        return self.refreshStatus();
                    }

                    if (last || elapsed > SERVER_WATCH_MAX_S) {
                        if (!reply)
                            return;

                        self.rememberServer(inst, reply);
                        return self.refreshStatus();
                    }

                    return self.delay(snapDelay(elapsed)).then(snap);
                });
            }

            return snap();
        }).catch(function() {});
    },

    pingInstance: function(inst, warm) {
        var args = ['--silent', '--output', '/dev/null', '--write-out', '%{http_code} %{time_total}\n', '--max-time', String(PING_TIMEOUT_S)]
            .concat(curlProxyArgs(inst), warm ? [PING_URL, PING_URL] : [PING_URL]);

        return this._fs.exec('/usr/bin/curl', args).then(function(res) {
            var lines = String((res && res.stdout) || '').trim().split('\n');
            var m = /^([0-9]{3}) ([0-9.]+)/.exec(lines[lines.length - 1].trim());

            if (!m)
                return { err: 'fail' };

            if (/^[23]/.test(m[1]))
                return { ms: Math.max(1, Math.round(parseFloat(m[2]) * 1000)) };

            if (m[1] === '000')
                return { err: (res && res.code === 28) ? 'timeout' : 'fail' };

            return { err: 'http', code: m[1] };
        }, function() {
            return { err: 'fail' };
        });
    },

    pingTick: function(force) {
        var self = this;

        if (!this._last || !this._root || this._busy || !this.isShown())
            return;

        var now = Date.now();
        var alive = {};

        this._last.instances.forEach(function(inst) {
            var key = inst.name + ':' + self.keyOf(inst);

            if (!inst.pid)
                return;

            alive[key] = true;

            if (!inst.listening || self._discovering[key])
                return;

            var p = self._ping[key] || (self._ping[key] = { res: null, at: 0, busy: false });

            if (p.busy || (!force && (now - p.at) < PING_MIN_GAP_MS))
                return;

            var warm = inst.mode === 'SOCKS5' || !p.res || p.res.ms == null || (now - p.at) > PING_COLD_MS;

            p.busy = true;
            p.at = now;

            self.pingInstance(inst, warm).then(function(res) {
                p.res = res;
                p.busy = false;
                self.applyData();
            });
        });

        Object.keys(this._ping).forEach(function(key) {
            if (!alive[key])
                delete self._ping[key];
        });
    },

    pingText: function(inst) {
        if (!inst.pid)
            return '';

        var p = this._ping[inst.name + ':' + this.keyOf(inst)];

        if (!p || !p.res)
            return inst.listening ? '...' : '';

        if (p.res.ms != null)
            return _('%d ms').format(p.res.ms);

        if (p.res.err === 'timeout')
            return _('Timeout');

        return (p.res.err === 'http') ? _('HTTP %d').format(p.res.code) : _('No reply');
    },

    applyCachedState: function(instances) {
        var self = this;

        instances.forEach(function(i) {
            i.server = self.serverFor(i);
            i.listening = !!i.pid && (self._netstatMissing || !!self._listening[i.name + ':' + self.keyOf(i)]);
        });
    },

    probeServers: function(instances) {
        var self = this;

        function discover() {
            instances.forEach(function(i) {
                var key = i.name + ':' + self.keyOf(i);

                if (!i.pid || !i.listening || i.server || self._tried[key])
                    return;

                self._tried[key] = true;
                self._discovering[key] = true;
                self.discoverServer(i).then(function() {
                    delete self._discovering[key];
                });
            });
        }

        var check = instances.filter(function(i) { return i.pid && !i.listening; });

        if (!check.length || this._netstatMissing) {
            discover();
            return Promise.resolve(false);
        }

        return this.readNetstat().then(function(ns) {
            var changed = false;

            check.forEach(function(i) {
                if (self._netstatMissing || ns.listen[i.pid]) {
                    self._listening[i.name + ':' + self.keyOf(i)] = !self._netstatMissing;
                    i.listening = true;
                    changed = true;
                }
            });

            discover();
            return changed;
        });
    },

    scheduleFastRefresh: function() {
        var self = this;
        var waiting = !this._netstatMissing && !!this._last && this._last.instances.some(function(i) {
            return i.pid && (!i.listening || (!i.server && !self._tried[i.name + ':' + self.keyOf(i)]));
        });

        if (!waiting) {
            this._fastStart = 0;
            return;
        }

        if (!this._fastStart)
            this._fastStart = Date.now();

        if (this._fastTimer || (Date.now() - this._fastStart) > 120000)
            return;

        this._fastTimer = window.setTimeout(function() {
            self._fastTimer = null;

            if (self.isShown())
                self.refreshStatus();
        }, 3000);
    },

    actionButton: function(label, action, inst, disabled, cls, icon) {
        var b = E('button', {
            'type': 'button',
            'class': 'btn cbi-button' + (cls ? ' ' + cls : ''),
            'data-opera-action': action,
            'data-opera-inst': inst,
            'aria-label': icon ? label : null,
            'title': icon ? label : null,
            'disabled': disabled ? 'disabled' : null
        });

        b.appendChild(icon ? icon : document.createTextNode(label));

        return b;
    },

    stateView: function(inst) {
        var state = instanceState(inst);
        var pending = !!inst.future;
        var shown = pending ? inst.future : state;
        var ip = inst.pid ? inst.server : null;
        var label = shown === 'running' ? _('Running') : (shown === 'stopped' ? _('Stopped') : _('Disabled'));
        var color = pending ? COLORS.orange :
            (shown === 'running' ? COLORS.green : (shown === 'stopped' ? COLORS.red : COLORS.gray));
        var sub = inst.pid ? (ip || _('IP unknown')) : _('No IP');
        var title = pending ?
            _('Changes are saved but not applied yet: the state will change after applying the settings') :
            (ip ? _('Running. Server assigned by SurfEasy: %s').format(ip) : null);

        return { label: label + (pending ? '*' : ''), color: color, sub: sub, title: title, pending: pending };
    },

    cellSpec: function(node) {
        var kind = node.getAttribute('data-opera-cell');
        var name = node.getAttribute('data-opera-inst');
        var inst = this._byName[name] || null;

        function plain(text) {
            return { sig: text, build: function() { return text; } };
        }

        if (kind === 'actions')
            return this.actionsSpec(name, inst);

        if (!inst)
            return plain('');

        if (kind === 'state') {
            var sv = this.stateView(inst);

            return {
                sig: [ sv.label, sv.color, sv.sub, sv.title || '' ].join('|'),
                build: function() {
                    var attrs = { 'class': 'opera-state' };
                    var lines = [ E('div', {}, sv.label) ];

                    if (sv.title)
                        attrs.title = sv.title;

                    if (sv.sub)
                        lines.push(E('div', {}, sv.sub));

                    return E('div', attrs, [
                        E('span', { 'class': 'opera-dot', 'style': 'background:' + sv.color }),
                        E('div', {}, lines)
                    ]);
                }
            };
        }

        if (kind === 'ping')
            return plain(this.pingText(inst));

        if (kind === 'pid' || kind === 'rss' || kind === 'uptime') {
            return plain(!inst.pid ? '' :
                (kind === 'pid' ? String(inst.pid) :
                    (kind === 'rss' ? formatKBToMB(inst.vmrss) : formatUptime(inst.uptime))));
        }

        return plain('');
    },

    actionsSpec: function(name, inst) {
        var self = this;
        var s = this._section;
        var running = !!(inst && inst.pid);
        var locked = this._busy || !inst || !!inst.future;
        var offRestart = locked || !(inst && inst.enabled);
        var offTest = locked || !running || !inst.listening;

        return {
            sig: [ offRestart, offTest ].map(function(x) { return x ? '1' : '0'; }).join(''),
            build: function() {
                var ro = (s && s.map && s.map.readonly) ? 'disabled' : null;

                function rowButton(label, cls, handler) {
                    return E('button', {
                        'type': 'button',
                        'class': 'btn cbi-button ' + cls,
                        'disabled': ro,
                        'click': handler
                    }, label);
                }

                return E('div', { 'class': 'opera-act' }, [
                    self.actionButton(_('Restart'), 'restart', name, offRestart, null, svgIcon('restart')),
                    self.actionButton(_('Test'), 'test', name, offTest, null, svgIcon('test')),
                    rowButton(_('Edit'), 'cbi-button-edit', _ui.createHandlerFn(s, 'renderMoreOptionsModal', name)),
                    rowButton(_('Delete'), 'cbi-button-remove', _ui.createHandlerFn(s, 'handleRemove', name))
                ]);
            }
        };
    },

    fillCell: function(node) {
        var spec = this.cellSpec(node);

        if (node.__operaSig === spec.sig)
            return;

        node.__operaSig = spec.sig;
        setContent(node, spec.build());
    },

    applyData: function() {
        var data = this._last;
        var busy = this._busy;

        if (!data || !this._root)
            return;

        this._byName = {};
        data.instances.forEach(L.bind(function(i) { this._byName[i.name] = i; }, this));

        var cells = this._root.querySelectorAll('[data-opera-cell]');
        for (var k = 0; k < cells.length; k++)
            this.fillCell(cells[k]);

        if (this._errNode.textContent !== '')
            setContent(this._errNode, '');

        var counts = { running: 0, stopped: 0, disabled: 0 };
        data.instances.forEach(function(i) { counts[instanceState(i)]++; });

        var parts = [];
        if (counts.running)
            parts.push(_('Running') + (': %d').format(counts.running));
        if (counts.stopped)
            parts.push(_('Stopped') + (': %d').format(counts.stopped));
        if (counts.disabled)
            parts.push(_('Disabled') + (': %d').format(counts.disabled));
        var freeMem = formatKBToMB(data.freeMem);
        if (freeMem)
            parts.push(_('Total Available') + ': ' + freeMem);

        var description = parts.join('; ') || ' ';
        if (this._section.description !== description) {
            this._section.description = description;

            var descr = this._mapNode ? this._mapNode.querySelector('.cbi-section-descr') : null;
            if (descr && descr.textContent !== description)
                descr.textContent = description;
        }

        var b = this._buttons;

        b.toggleEnabled.disabled = busy;

        this._autostartEnabled = !!data.autostart;
        b.toggleEnabled.checked = this._autostartEnabled;
    },

    isShown: function() {
        return !document.hidden && !!this._root && this._root.offsetParent !== null;
    },

    onShow: function() {
        if (!this.isShown())
            return;

        this._autoAt = 0;
        this._pingForce = true;
        this.refreshStatus();
    },

    refreshStatus: function() {
        var self = this;

        if (!this._root)
            return Promise.resolve();

        if (this._refreshPromise) {
            this._refreshAgain = true;
            return this._refreshPromise;
        }

        var request = this.fetchRuntime().then(L.bind(function(data) {
            this._last = data;

            this.applyCachedState(data.instances);
            this.applyData();

            return L.resolveDefault(this.probeServers(data.instances), false).then(L.bind(function(changed) {
                if (!this._root || this._last !== data)
                    return;

                if (changed)
                    this.applyData();

                this.scheduleFastRefresh();

                var force = this._pingForce;
                this._pingForce = false;
                this.pingTick(force);
            }, this));
        }, this)).catch(L.bind(function(err) {
            setContent(this._errNode, E('div', { 'class': 'alert-message danger' }, E('p', {},
                _('Status read failed:') + ' ' + ((err && err.message) ? err.message : _('unknown error')))));
        }, this));

        this._refreshPromise = request.then(function() {
            self._refreshPromise = null;

            if (self._refreshAgain) {
                self._refreshAgain = false;
                return self.refreshStatus();
            }
        }, function(err) {
            self._refreshPromise = null;
            self._refreshAgain = false;
            throw err;
        });

        return this._refreshPromise;
    },

    setActionState: function(text) {
        if (this._actionNode)
            this._actionNode.textContent = text || _('No action executed yet');
    },

    runAction: function(startText, job) {
        var self = this;

        this._busy = true;
        this.applyData();
        this.setActionState(startText);

        return job().then(function(msg) {
            return msg;
        }, function(err) {
            var detail = (err && err.message) ? err.message : '';

            return (detail && detail !== _('Operation failed')) ?
                _('Operation failed') + ': ' + detail : _('Operation failed');
        }).then(function(msg) {
            self._busy = false;
            return self.refreshStatus().then(function() {
                self.setActionState(msg);
            });
        });
    },

    delay: function(ms) {
        return new Promise(function(resolve) { window.setTimeout(resolve, ms); });
    },

    handleAction: function(action, inst) {
        var self = this;
        var job, startText, label;

        if (this._busy)
            return Promise.resolve();

        if (action === 'test') {
            var c = this._byName[inst];
            if (!c)
                return Promise.resolve();

            var addr = testAddress(c.bind);
            var url = 'http://ipv4.icanhazip.com';
            var args = ['--silent', '--show-error', '--max-time', '15'].concat(curlProxyArgs(c), [url]);

            startText = _('Testing proxy of instance %s via %s %s ...').format(inst, c.mode, addr);
            job = function() {
                return L.resolveDefault(self._fs.exec_direct('/usr/bin/curl', args, 'text'), '')
                    .then(function(output) {
                        var ip = String(output || '').trim();
                        if (!ip)
                            throw new Error(_('Empty response from test target'));
                        return _('Proxy test of instance %s succeeded. Exit IP: %s').format(inst, ip);
                    });
            };
        }
        else if (action === 'toggle_enabled') {
            var isEnabled = this._autostartEnabled;
            var rcAction = isEnabled ? 'disable' : 'enable';

            startText = isEnabled ? _('Disabling autostart ...') : _('Enabling autostart ...');
            job = function() {
                return self._callInitAction(SERVICE_NAME, rcAction).then(function() {
                    return self.readAutostart();
                }).then(function(now) {
                    if (now === null)
                        throw new Error(_('Status read failed:') + ' ' + _('unknown error'));

                    self._autoValue = now;
                    self._autoAt = Date.now();

                    if (now !== !isEnabled)
                        throw new Error(_('Operation failed'));

                    return isEnabled ? _('Autostart disabled') : _('Autostart enabled');
                });
            };
        }
        else {
            label = _('Restart') + ' (' + inst + ')';

            startText = _('Executing action: %s ...').format(label);
            job = function() {
                return self._fs.exec(INIT_SCRIPT, [ action, inst ]).then(function(res) {
                    if (res && res.code !== 0)
                        throw new Error(String(res.stderr || res.stdout || '').trim() || _('Operation failed'));
                }).then(function() {
                    return self.delay(1500);
                }).then(function() {
                    return _('Last action completed: %s').format(label);
                });
            };
        }

        return this.runAction(startText, job);
    },

    register: function(s) {
        var form = this._form;
        var svc = this;
        var o;

        this._section = s;

        s.addremove = true;
        s.anonymous = true;
        s.nodescriptions = true;
        s.title = _('Instances');
        s.description = ' ';
        s.addbtntitle = _('Add instance');
        s.modaltitle = function(section_id) {
            return _('Instance %s').format(section_id);
        };

        s.renderSectionAdd = function(extra_class) {
            if (!this.addremove)
                return E([]);

            var title = this.addbtntitle || _('Add');
            var readonly = !!this.map.readonly;
            var createEl = E('div', { 'class': 'cbi-section-create' });
            var nameEl = E('input', {
                'type': 'text',
                'class': 'cbi-section-create-name',
                'placeholder': _('Instance name'),
                'aria-label': _('Instance name'),
                'disabled': readonly ? 'disabled' : null
            });
            var addBtn = E('input', {
                'class': 'cbi-button cbi-button-add',
                'type': 'submit',
                'value': title,
                'title': title,
                'disabled': 'disabled'
            });

            function refresh() {
                var st = addNameState(nameEl.value);

                addBtn.disabled = readonly || !st.ok;
                addBtn.title = st.text || title;

                if (st.mark)
                    nameEl.classList.add('cbi-input-invalid');
                else
                    nameEl.classList.remove('cbi-input-invalid');

                if (st.mark)
                    nameEl.title = st.text;
                else
                    nameEl.removeAttribute('title');
            }

            addBtn.addEventListener('click', _ui.createHandlerFn(this, function(ev) {
                refresh();

                if (addBtn.disabled)
                    return;

                return this.handleAdd(ev, nameEl.value);
            }));

            [ 'input', 'change', 'focus' ].forEach(function(name) {
                nameEl.addEventListener(name, refresh);
            });

            if (extra_class != null)
                createEl.classList.add(extra_class);

            createEl.appendChild(E('div', {}, nameEl));
            createEl.appendChild(addBtn);

            refresh();

            return createEl;
        };

        s.renderRowActions = function(section_id) {
            var node = E('div', {
                'data-opera-cell': 'actions',
                'data-opera-inst': section_id
            });

            svc.fillCell(node);

            return E('div', { 'class': 'td cbi-section-table-cell nowrap cbi-section-actions' }, node);
        };

        s.handleAdd = function(ev, name) {
            var st = addNameState(name);

            if (!st.ok) {
                if (st.text)
                    _ui.addNotification(null, E('p', st.text), 'warning');

                return;
            }

            return form.GridSection.prototype.handleAdd.call(this, ev, name);
        };

        var NameFlag = form.Flag.extend({
            renderWidget: function(section_id) {
                var opt = this;
                var res = form.Flag.prototype.renderWidget.apply(this, arguments);

                function revalidateAll() {
                    _uci.sections(CFG, 'service').forEach(function(sec) {
                        var el = opt.getUIElement(sec['.name']);

                        if (el && typeof(el.triggerValidation) === 'function')
                            el.triggerValidation();
                    });
                }

                function wrap(box) {
                    var cb = (box && box.querySelector) ? box.querySelector('input[type="checkbox"]') : null;

                    if (cb) {
                        cb.setAttribute('aria-label', section_id);
                        cb.addEventListener('click', revalidateAll);
                    }

                    return E('div', { 'style': 'display:flex;align-items:center;gap:6px' }, [
                        box,
                        E('span', {}, section_id)
                    ]);
                }

                return (res && typeof res.then === 'function') ? res.then(wrap) : wrap(res);
            }
        });

        var LiveCell = form.DummyValue.extend({
            cell: '',

            renderWidget: function(section_id) {
                var node = E('div', {
                    'data-opera-cell': this.cell,
                    'data-opera-inst': section_id
                });

                svc.fillCell(node);

                return node;
            }
        });

        var EndpointCell = form.DummyValue.extend({
            renderWidget: function(section_id) {
                var bind = _uci.get(CFG, section_id, 'bind_address') || DEFAULT_BIND;
                var mode = isTrue(_uci.get(CFG, section_id, 'socks_mode')) ? _('SOCKS5') : _('HTTP');
                var country = _uci.get(CFG, section_id, 'country') || 'EU';

                return E('div', {}, [
                    E('div', {}, bind),
                    E('div', {}, [
                        E('span', { 'class': 'opera-mode' }, mode),
                        E('span', { 'class': 'opera-country' }, country),
                        E('span', {}, _uci.get(CFG, section_id, 'auth_user') ? 'A' : '')
                    ])
                ]);
            }
        });

        o = s.option(NameFlag, 'enabled', _('Name'));
        o.modalonly = false;
        o.editable = true;
        o.rmempty = false;
        o.enabled = '1';
        o.disabled = '0';
        o.validate = validateEnabledFlag;
        o.cfgvalue = function(section_id) {
            return isTrue(_uci.get(CFG, section_id, 'enabled')) ? '1' : '0';
        };
        o.description = _('Start this instance. An instance without this flag is not started');

        o = s.option(LiveCell, 'opera_state', _('State'));
        o.cell = 'state';
        o.modalonly = false;
        o.editable = true;

        o = s.option(LiveCell, 'opera_ping', _('Ping'));
        o.cell = 'ping';
        o.modalonly = false;
        o.editable = true;

        o = s.option(EndpointCell, 'opera_endpoint', _('Proxy'));
        o.modalonly = false;
        o.editable = true;

        var taboption = function(tab, cls, name, title) {
            var opt = s.taboption(tab, cls, name, title);
            opt.modalonly = true;
            return opt;
        };

        s.tab('general', _('General'));
        s.tab('api',     _('API'));
        s.tab('proxy',   _('Proxy'));
        s.tab('server',  _('Server'));

        o = taboption('general', form.Value, 'bind_address', _('Bind address'));
        o.datatype = 'hostport';
        o.validate = validateBindUnique;
        o.placeholder = DEFAULT_BIND;
        o.rmempty = true;
        o.description = _('Proxy listen address (default "0.0.0.0:18080")');

        o = taboption('general', form.ListValue, 'socks_mode', _('Proxy mode'));
        o.value('', _('HTTP'));
        o.value('1', _('SOCKS5'));
        o.optional = true;
        o.rmempty = true;
        o.onchange = function(ev, section_id) {
            var self = this;
            [ 'tls_cert', 'tls_key' ].forEach(function(name) {
                var el = self.section.getUIElement(section_id, name);
                if (el)
                    el.triggerValidation();
            });
        };
        o.description = _('Proxy server mode (default "HTTP")');

        var authChanged = function(other) {
            return function(ev, section_id) {
                var el = this.section.getUIElement(section_id, other);

                if (el)
                    el.triggerValidation();
            };
        };

        o = taboption('general', form.Value, 'auth_user', _('Auth user'));
        o.rmempty = true;
        o.validate = function(section_id, value) {
            if (value && value.indexOf(':') >= 0)
                return _('The user name must not contain a colon');

            return validateAuthValue(value, this.section.formvalue(section_id, 'auth_password'));
        };
        o.onchange = authChanged('auth_password');
        o.description = _('Username required from clients (HTTP Basic or SOCKS5 username/password); disabled when empty, must be set together with -auth-password');

        o = taboption('general', form.Value, 'auth_password', _('Auth password'));
        o.rmempty = true;
        o.validate = function(section_id, value) {
            return validateAuthValue(value, this.section.formvalue(section_id, 'auth_user'));
        };
        o.onchange = authChanged('auth_user');
        o.description = _('Password required from clients (HTTP Basic or SOCKS5 username/password); disabled when empty, must be set together with -auth-user');

        o = taboption('general', form.Value, 'tls_cert', _('TLS cert'));
        o.rmempty = true;
        o.placeholder = '/etc/opera-proxy/proxy.crt';
        o.validate = function(section_id, value) {
            return validateTLSValue(value, this.section.formvalue(section_id, 'tls_key'), this.section.formvalue(section_id, 'socks_mode'));
        };
        o.onchange = authChanged('tls_key');
        o.description = _('Path to PEM-encoded certificate (chain) for TLS on the local HTTP proxy listener; optional, must be set together with -tls-key and cannot be used with -socks-mode');

        o = taboption('general', form.Value, 'tls_key', _('TLS key'));
        o.rmempty = true;
        o.placeholder = '/etc/opera-proxy/proxy.key';
        o.validate = function(section_id, value) {
            return validateTLSValue(value, this.section.formvalue(section_id, 'tls_cert'), this.section.formvalue(section_id, 'socks_mode'));
        };
        o.onchange = authChanged('tls_cert');
        o.description = _('Path to PEM-encoded private key for TLS on the local HTTP proxy listener; optional, must be set together with -tls-cert and cannot be used with -socks-mode');

        o = taboption('general', form.ListValue, 'country', _('Country'));
        o.value('EU', _('EU - Europe'));
        o.value('AM', _('AM - Americas'));
        o.value('AS', _('AS - Asia'));
        o.optional = true;
        o.rmempty = true;
        o.description = _('Desired proxy location (default "EU")');

        o = taboption('general', form.DynamicList, 'bootstrap_dns', _('Bootstrap DNS'));
        o.validate = validateBootstrapDns;
        o.rmempty = true;
        o.description = _('List of DNS/DoH/DoT resolvers for initial discovery of SurfEasy API address') + '<br>' +
            _('Supported schemes are: dns://, https://, tls://, tcp://') + '<br>' +
            _('Examples: https://1.1.1.1/dns-query, tls://9.9.9.9:853') + '<br>' +
            _('Leave empty to use the built-in list:') + ' https://1.1.1.3/dns-query, https://8.8.8.8/dns-query, ...';

        o = taboption('general', form.Value, 'cafile', _('CA file'));
        o.datatype = 'string';
        o.placeholder = '/etc/ssl/certs/ca-certificates.crt';
        o.rmempty = true;
        o.description = _('Use custom CA certificate bundle file');

        o = taboption('general', form.Value, 'fake_sni', _('Fake SNI'));
        o.datatype = 'string';
        o.validate = common.validateDomainName;
        o.rmempty = true;
        o.description = _('Domain name to use as SNI in outbound TLS and tunneled TLS ClientHello where possible');

        o = taboption('general', form.Value, 'init_retries', _('Init retries'));
        o.datatype = 'uinteger';
        o.placeholder = '0';
        o.rmempty = true;
        o.description = _('Number of attempts for initialization steps (0 = unlimited)');

        o = taboption('general', form.Value, 'init_retry_interval', _('Init retry interval'));
        o.datatype = 'string';
        o.validate = common.validateDuration;
        o.placeholder = '5s';
        o.rmempty = true;
        o.description = _('Delay between initialization retries (default 5s)');

        o = taboption('general', form.Value, 'discover_repeat', _('Discover repeat'));
        o.validate = common.validatePositiveInt;
        o.datatype = 'uinteger';
        o.placeholder = '1';
        o.rmempty = true;
        o.description = _('Number of repeated discover requests to aggregate and deduplicate (default 1)');

        o = taboption('general', form.Value, 'discover_csv', _('Discover CSV file'));
        o.datatype = 'string';
        o.placeholder = '/root/proxies.csv';
        o.rmempty = true;
        o.description = _('Read proxy endpoints from a CSV file instead of the SurfEasy discover API (default "/root/proxies.csv")');

        o = taboption('general', form.ListValue, 'verbosity', _('Verbosity'));
        o.value('10', _('10 - debug'));
        o.value('20', _('20 - info'));
        o.value('30', _('30 - warning'));
        o.value('40', _('40 - error'));
        o.value('50', _('50 - critical'));
        o.value('60', _('60 - silent (no output)'));
        o.optional = true;
        o.rmempty = true;
        o.description = _('Logging verbosity (default 20 - info)');

        o = taboption('api', form.Value, 'api_address', _('API address override'));
        o.datatype = 'string';
        o.rmempty = true;
        o.description = _('Override IP address of api2.sec-tunnel.com');

        o = taboption('api', form.Value, 'api_client_type', _('API client type'));
        o.datatype = 'string';
        o.placeholder = 'se0316';
        o.rmempty = true;
        o.description = _('Client type reported to SurfEasy API (default "se0316")');

        o = taboption('api', form.Value, 'api_client_version', _('API client version'));
        o.datatype = 'string';
        o.placeholder = 'Stable 114.0.5282.21';
        o.rmempty = true;
        o.description = _('Client version reported to SurfEasy API (default "Stable 114.0.5282.21")');

        o = taboption('api', form.Value, 'api_login', _('API login'));
        o.datatype = 'string';
        o.placeholder = 'se0316';
        o.rmempty = true;
        o.description = _('SurfEasy API login (default "se0316")');

        o = taboption('api', form.Value, 'api_password', _('API password'));
        o.datatype = 'string';
        o.placeholder = 'SILrMEPBmJuhomxWkfm3JalqHX2Eheg1YhlEZiMh8II';
        o.rmempty = true;
        o.description = _('SurfEasy API password (default "SILrMEPBmJuhomxWkfm3JalqHX2Eheg1YhlEZiMh8II")');

        var UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36 OPR/114.0.0.0';
        o = taboption('api', form.Value, 'api_user_agent', _('API user agent'));
        o.datatype = 'string';
        o.placeholder = UA;
        o.rmempty = true;
        o.description = _('User agent reported to SurfEasy API') + '<br>' +
            _('(default "%s")').format(UA);

        o = taboption('api', form.Value, 'api_proxy', _('API proxy'));
        o.validate = common.validateProxyUrl;
        o.datatype = 'string';
        o.placeholder = 'socks5://127.0.0.1:1080';
        o.rmempty = true;
        o.description = _('Additional proxy server used to access SurfEasy API') + '<br>' +
            _('Format: &lt;http|https|socks5|socks5h&gt;://[login:password@]host[:port]');

        o = taboption('api', form.Value, 'api_proxy_file', _('API proxy candidates file'));
        o.datatype = 'string';
        o.placeholder = '/etc/opera-proxy/api-proxies.txt';
        o.rmempty = true;
        o.description = _('Path to text file with candidate proxy servers for SurfEasy API access, one per line;') + '<br>' +
            _('Proxies are tried in order until init/discover succeeds');

        o = taboption('api', form.Value, 'api_proxy_list_url', _('API proxy list URL'));
        o.validate = common.validateHttpUrl;
        o.datatype = 'string';
        o.placeholder = 'https://example.com/proxies.txt';
        o.rmempty = true;
        o.description = _('URL of a text file with candidate proxy servers for SurfEasy API access;') + '<br>' +
            _('Falls back to the candidates file above if download fails');

        o = taboption('api', form.Value, 'api_proxy_parallel', _('API proxy parallel tests'));
        o.validate = common.validatePositiveInt;
        o.datatype = 'uinteger';
        o.placeholder = '15';
        o.rmempty = true;
        o.description = _('Number of API proxy candidates tested in parallel when the candidates file is used (default 15)');

        o = taboption('proxy', form.Value, 'proxy', _('Upstream proxy'));
        o.validate = common.validateProxyUrl;
        o.datatype = 'string';
        o.placeholder = 'socks5://127.0.0.1:1080';
        o.rmempty = true;
        o.description = _('Sets base proxy to use for all dial-outs') + '<br>' +
            _('Format: &lt;http|https|socks5|socks5h&gt;://[login:password@]host[:port]') + '<br>' +
            _('Examples: http://user:password@192.168.1.1:3128, socks5://10.0.0.1:1080');

        o = taboption('proxy', form.Value, 'override_proxy_address', _('Override proxy address'));
        o.datatype = 'string';
        o.placeholder = '1.2.3.4:443';
        o.rmempty = true;
        o.description = _('Use fixed proxy address instead of server address returned by SurfEasy API');

        o = taboption('proxy', form.Value, 'proxy_blacklist', _('Proxy blacklist file'));
        o.datatype = 'string';
        o.placeholder = '/etc/opera-proxy/blacklist.txt';
        o.rmempty = true;
        o.description = _('Path to file with blacklisted proxy addresses, one host[:port] per line');

        o = taboption('proxy', form.DynamicList, 'proxy_bypass', _('Proxy bypass'));
        o.validate = validateBypassPattern;
        o.placeholder = '*.local';
        o.rmempty = true;
        o.description = _('List of destination host or URL patterns that should bypass proxying and connect directly;') + '<br>' +
            _('Matching is case-insensitive and supports * in hostnames');

        o = taboption('server', form.ListValue, 'server_selection', _('Server selection'));
        o.value('first', _('first'));
        o.value('random', _('random'));
        o.value('fastest', _('fastest'));
        o.optional = true;
        o.rmempty = true;
        o.description = _('Server selection policy (first/random/fastest) (default fastest)');

        o = taboption('server', form.Value, 'server_selection_timeout', _('Server selection timeout'));
        o.datatype = 'string';
        o.validate = common.validateDuration;
        o.placeholder = '1m';
        o.rmempty = true;
        o.description = _('Timeout given for server selection function to produce result (default 1m)');

        o = taboption('server', form.Value, 'server_selection_dl_limit', _('Server selection download limit'));
        o.datatype = 'uinteger';
        o.placeholder = '0';
        o.rmempty = true;
        o.description = _('Restrict amount of downloaded data per connection by fastest server selection (0 = unlimited)');

        var TURL = 'https://ajax.googleapis.com/ajax/libs/angularjs/1.8.2/angular.min.js';
        o = taboption('server', form.Value, 'server_selection_test_url', _('Server selection test URL'));
        o.validate = common.validateHttpUrl;
        o.datatype = 'string';
        o.placeholder = TURL;
        o.rmempty = true;
        o.description = _('URL used for download benchmark by fastest server selection policy') + '<br>' +
            _('(default "%s")').format(TURL);

        o = taboption('server', form.Value, 'refresh', _('Endpoint refresh interval'));
        o.datatype = 'string';
        o.validate = common.validateDuration;
        o.placeholder = '4h';
        o.rmempty = true;
        o.description = _('Login refresh interval (default 4h)');

        o = taboption('server', form.Value, 'refresh_retry', _('Refresh retry interval'));
        o.datatype = 'string';
        o.validate = common.validateDuration;
        o.placeholder = '5s';
        o.rmempty = true;
        o.description = _('Login refresh retry interval (default 5s)');

        o = taboption('server', form.Value, 'timeout', _('Request timeout'));
        o.datatype = 'string';
        o.validate = common.validateDuration;
        o.placeholder = '30s';
        o.rmempty = true;
        o.description = _('Timeout for network operations (default 30s)');

        o = s.option(LiveCell, 'opera_pid', 'PID');
        o.cell = 'pid';
        o.modalonly = false;
        o.editable = true;

        o = s.option(LiveCell, 'opera_rss', _('RSS'));
        o.cell = 'rss';
        o.modalonly = false;
        o.editable = true;

        o = s.option(LiveCell, 'opera_uptime', _('Uptime'));
        o.cell = 'uptime';
        o.modalonly = false;
        o.editable = true;
    },

    render: function(mapNode) {
        var self = this;

        var autoBox = new _ui.Checkbox(false, { id: 'opera-autostart', value_enabled: '1', value_disabled: '0' }).render();
        var autoInput = autoBox.querySelector('input[type="checkbox"]');

        autoInput.setAttribute('aria-label', _('Service autostart'));
        autoInput.setAttribute('data-opera-action', 'toggle_enabled');
        autoInput.setAttribute('data-opera-inst', '');

        this._buttons = { toggleEnabled: autoInput };

        this._errNode    = E('div');
        this._mapNode    = mapNode;
        this._actionNode = E('div', { 'role': 'status' });

        var panel = E('div', { 'class': 'cbi-section' }, E('div', { 'class': 'cbi-section-node' },
            E('div', { 'class': 'cbi-value cbi-value-last' }, [
                E('label', { 'class': 'cbi-value-title', 'for': autoInput.id }, _('Service autostart')),
                E('div', { 'class': 'cbi-value-field' }, [
                    autoBox,
                    E('div', { 'class': 'cbi-value-description' }, _('Start enabled instances on boot'))
                ])
            ])
        ));

        var css = '' +
            '.opera-svc .opera-state { display: flex; gap: 9px; align-items: center; }' +
            '.opera-svc .opera-act { display: inline-grid; width: max-content; ' +
                                    'grid-template-columns: auto auto; ' +
                                    'grid-template-rows: auto auto; ' +
                                    'grid-auto-flow: column; gap: 4px; }' +
            '.opera-svc .opera-country { display: inline-block; min-width: 4.5ch; }' +
            '.opera-svc .opera-mode { display: inline-block; min-width: 8.5ch; }' +
            '.opera-svc .opera-dot { width: 10px; height: 10px; border-radius: 50%; flex: none; }';

        this._root = E('div', { 'class': 'opera-svc' }, [
            E('style', {}, css),
            panel,
            this._errNode,
            mapNode,
            this._actionNode
        ]);

        this._root.addEventListener('click', function(ev) {
            var target = ev.target;
            var node = (target && target.closest) ? target.closest('[data-opera-action]') : null;

            if (!node || node.disabled)
                return;

            ev.preventDefault();
            self.handleAction(node.getAttribute('data-opera-action'),
                node.getAttribute('data-opera-inst') || '');
        });

        this.refreshStatus();

        if (!this._visRegistered) {
            this._visRegistered = true;
            document.addEventListener('visibilitychange', function() {
                if (self._root && document.body.contains(self._root))
                    self.onShow();
            });
        }

        if (!this._pollRegistered) {
            this._poll.add(function() {
                return self.isShown() ? self.refreshStatus() : Promise.resolve();
            }, 8);
            this._pollRegistered = true;
        }

        this.setActionState(_('No action executed yet'));

        return this._root;
    }
});
