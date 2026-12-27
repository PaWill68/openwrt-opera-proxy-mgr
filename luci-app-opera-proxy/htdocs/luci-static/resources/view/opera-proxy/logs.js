'use strict';

var BOTTOM_THRESHOLD_PX = 40;

var CFG = 'opera-proxy';
var SERVICE_NAME = 'opera-proxy';

var SOURCE_KEY = 'opera-proxy-log-source';
var SOURCES = [ 'both', 'opera', 'watchdog' ];

var WATCHDOG_RE = /opera-proxy-watchdog/;

function escapeRegExp(s) {
    return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function shellQuote(arg) {
    arg = String(arg);
    if (arg !== '' && /^[A-Za-z0-9_\-.,:\/=+@%]+$/.test(arg))
        return arg;
    return "'" + arg.replace(/'/g, "'\\''") + "'";
}

return L.Class.extend({
    _fs: null,
    _poll: null,
    _rpc: null,
    _callServiceList: null,
    _callUciGet: null,

    _logNode: null,
    _sourceNode: null,
    _newEntriesBtn: null,
    _pendingText: null,
    _stickToBottom: true,
    _lastScrollTop: 0,
    _cmdDetails: null,
    _cmdNode: null,
    _pollRegistered: false,
    _source: 'both',

    init: function(deps) {
        this._fs   = deps.fs;
        this._poll = deps.poll;
        this._rpc  = deps.rpc;

        try {
            var saved = window.localStorage.getItem(SOURCE_KEY);

            if (SOURCES.indexOf(saved) >= 0)
                this._source = saved;
        } catch (e) { }

        this._callServiceList = this._rpc.declare({
            object: 'service',
            method: 'list',
            params: [ 'name' ],
            expect: { '': {} }
        });

        this._callUciGet = this._rpc.declare({
            object: 'uci',
            method: 'get',
            params: [ 'config' ],
            expect: { values: {} }
        });
    },

    fetchInstances: function() {
        return Promise.all([
            L.resolveDefault(this._callUciGet(CFG), {}),
            L.resolveDefault(this._callServiceList(SERVICE_NAME), {})
        ]).then(function(res) {
            var values = res[0] || {};
            var procs = ((res[1] || {})[SERVICE_NAME] || {}).instances || {};

            var secs = Object.keys(values)
                .map(function(k) { return values[k]; })
                .filter(function(sec) { return sec['.type'] === 'service'; });

            secs.sort(function(a, b) {
                return (a['.index'] || 0) - (b['.index'] || 0);
            });

            var names = secs.map(function(sec) { return sec['.name']; });

            Object.keys(procs).forEach(function(name) {
                if (names.indexOf(name) < 0)
                    names.push(name);
            });

            return { names: names, procs: procs };
        });
    },

    buildLogFilter: function(names) {
        var parts = [ 'opera-proxy' ];

        names.forEach(function(name) {
            parts.push('(?:^|\\s)' + escapeRegExp(name) + '(?:\\[\\d+\\])?:');
        });

        return new RegExp('(?:' + parts.join('|') + ')');
    },

    matchesSource: function(line) {
        if (this._source === 'watchdog')
            return WATCHDOG_RE.test(line);
        if (this._source === 'opera')
            return !WATCHDOG_RE.test(line);
        return true;
    },

    setSource: function(source) {
        if (SOURCES.indexOf(source) < 0 || source === this._source)
            return;

        this._source = source;

        try {
            window.localStorage.setItem(SOURCE_KEY, source);
        } catch (e) { }

        this._stickToBottom = true;
        this.refreshLogs({ force: true });
    },

    isScrolledToBottom: function() {
        var node = this._logNode;
        if (!node)
            return true;
        return (node.scrollHeight - node.scrollTop - node.clientHeight) < BOTTOM_THRESHOLD_PX;
    },

    applyPending: function() {
        var node = this._logNode;
        if (!node || this._pendingText == null)
            return;

        node.value = this._pendingText;
        node.scrollTop = node.scrollHeight;
        this._pendingText = null;
        this.showNewEntriesBadge(false);
    },

    onShow: function() {
        var node = this._logNode;
        if (!node)
            return;

        if (this._stickToBottom)
            node.scrollTop = node.scrollHeight;
        else
            node.scrollTop = this._lastScrollTop;

        if (this._stickToBottom && this._pendingText != null)
            this.applyPending();
        else
            this.showNewEntriesBadge(this._pendingText != null);

        this.refreshLogs();
        if (this._cmdDetails && this._cmdDetails.open)
            this.refreshCommand();
    },

    showNewEntriesBadge: function(show) {
        if (this._newEntriesBtn)
            this._newEntriesBtn.style.display = show ? 'inline-flex' : 'none';
    },

    refreshLogs: function(opts) {
        if (!this._logNode)
            return Promise.resolve();

        var self = this;
        var force = !!(opts && opts.force);
        var wasAtBottom = force || this._stickToBottom;

        return this.fetchInstances().then(function(info) {
            var filter = self.buildLogFilter(info.names);

            return L.resolveDefault(self._fs.exec_direct('/sbin/logread', [], 'text'), '').then(function(output) {
                var lines = String(output || '').split(/\r?\n/).filter(function(line) {
                    return filter.test(line) && self.matchesSource(line);
                });
                var text = lines.join('\n').trim() || (self._source === 'watchdog'
                    ? _('No opera-proxy-watchdog log entries yet')
                    : _('No opera-proxy log entries yet'));

                if (text === self._logNode.value) {
                    self._pendingText = null;
                    self.showNewEntriesBadge(false);
                    return;
                }

                if (wasAtBottom) {
                    self._logNode.value = text;
                    self._logNode.scrollTop = self._logNode.scrollHeight;
                    self._pendingText = null;
                    self.showNewEntriesBadge(false);
                } else {
                    self._pendingText = text;
                    self.showNewEntriesBadge(true);
                }
            });
        }).catch(function(err) {
            if (!self._logNode)
                return;
            self._logNode.value = (err && err.message) ? err.message : _('Unable to read logs');
        });
    },

    refreshCommand: function() {
        if (!this._cmdNode)
            return Promise.resolve();

        var self = this;

        return this.fetchInstances().then(function(info) {
            if (!info.names.length) {
                self._cmdNode.textContent = _('No instances configured');
                return;
            }

            self._cmdNode.textContent = info.names.map(function(name) {
                var p = info.procs[name];
                var head = '# ' + name;

                if (!p || !Array.isArray(p.command) || !p.command.length)
                    return head + '\n' + _('Instance is not running');

                var text = head + '\n' + p.command.map(shellQuote).join(' ');
                if (p.running === false)
                    text += '\n' + _('Instance is registered but not running');

                return text;
            }).join('\n\n');
        }).catch(function(err) {
            self._cmdNode.textContent = (err && err.message) ? err.message : _('Unable to read the service command line');
        });
    },

    render: function() {
        var self = this;

        this._logNode = E('textarea', {
            'readonly': 'readonly',
            'wrap': 'off',
            'style': 'width:100%;min-height:420px;font-family:monospace;font-size:12px;' +
                'background:#111827;color:#e5e7eb;border:1px solid #374151;' +
                'border-radius:8px;padding:10px'
        });

        this._newEntriesBtn = E('button', {
            'type': 'button',
            'style': 'display:none;position:absolute;right:16px;bottom:16px;' +
                'padding:4px 12px;border-radius:12px;border:none;cursor:pointer;' +
                'font-size:12px;font-weight:600;color:#fff;background:#2563eb;' +
                'box-shadow:0 2px 6px rgba(0,0,0,0.35)'
        }, _('New entries') + ' \u2193');

        this._cmdNode = E('pre', {
            'style': 'margin:8px 0 0;padding:10px;font-family:monospace;font-size:12px;' +
                'white-space:pre-wrap;word-break:break-all;' +
                'background:#111827;color:#e5e7eb;border:1px solid #374151;' +
                'border-radius:8px'
        });

        function sourceRadio(value, text, tip) {
            var input = E('input', {
                'type': 'radio',
                'name': 'opera_proxy_log_source',
                'value': value,
                'change': function() { self.setSource(value); }
            });

            input.checked = (self._source === value);

            return E('label', { 'data-tooltip': tip }, [ input, ' ', text ]);
        }

        this._sourceNode = E('div', { 'style': 'margin:0 0 24px' }, [
            E('label', {}, _('Show messages from') + ':'), ' ',
            E('span', {}, [
                sourceRadio('both', _('both'), _('Messages of opera-proxy and opera-proxy-watchdog')),
                ' \u00a0 ',
                sourceRadio('opera', _('opera'), _('Messages of opera-proxy only')),
                ' \u00a0 ',
                sourceRadio('watchdog', _('watchdog'), _('Messages of opera-proxy-watchdog only'))
            ])
        ]);

        this._cmdDetails = E('details', { 'style': 'margin-top:12px' }, [
            E('summary', { 'style': 'cursor:pointer;user-select:none' }, _('Service command line')),
            this._cmdNode
        ]);

        this._logNode.addEventListener('scroll', function() {
            if (self._logNode.offsetParent === null)
                return;

            self._stickToBottom = self.isScrolledToBottom();
            self._lastScrollTop = self._logNode.scrollTop;
        });

        this._newEntriesBtn.addEventListener('click', function(ev) {
            ev.preventDefault();
            self.applyPending();
        });

        this._cmdDetails.addEventListener('toggle', function() {
            if (self._cmdDetails.open)
                self.refreshCommand();
        });

        this.refreshLogs({ force: true });

        if (!this._pollRegistered) {
            this._poll.add(function() {
                if (document.hidden || self._logNode.offsetParent === null)
                    return Promise.resolve();

                var tasks = [ self.refreshLogs() ];
                if (self._cmdDetails && self._cmdDetails.open)
                    tasks.push(self.refreshCommand());
                return Promise.all(tasks);
            }, 8);
            this._pollRegistered = true;
        }

        return E('div', { 'style': 'width:100%' }, [
            this._sourceNode,
            E('div', { 'style': 'position:relative' }, [ this._logNode, this._newEntriesBtn ]),
            this._cmdDetails
        ]);
    }
});
