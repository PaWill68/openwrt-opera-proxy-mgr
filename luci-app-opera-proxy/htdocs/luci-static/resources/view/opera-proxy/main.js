'use strict';
'require view';
'require form';
'require rpc';
'require poll';
'require ui';
'require uci';
'require fs';
'require view.opera-proxy.service';
'require view.opera-proxy.watchdog';
'require view.opera-proxy.logs';

function parseVersion(res) {
    var text = res ? String(res.stdout || res.stderr || '') : '';
    var lines = text.split(/\r?\n/).map(function(l) { return l.trim(); }).filter(Boolean);
    return lines.length ? lines[0] : '';
}

return view.extend({
    _service: null,
    _watchdog: null,
    _maps: null,
    _logs: null,
    _deps: null,
    _version: '',

    load: function() {
        var self = this;

        this._deps = {
            form: form,
            fs:   fs,
            ui:   ui,
            uci:  uci,
            poll: poll,
            rpc:  rpc
        };

        return Promise.all([
            uci.load('opera-proxy'),
            L.require('view.opera-proxy.service'),
            L.require('view.opera-proxy.watchdog'),
            L.require('view.opera-proxy.logs'),
            L.resolveDefault(fs.exec('/usr/bin/opera-proxy', ['-version']), null)
        ]).then(function(mods) {
            self._service  = mods[1];
            self._watchdog = mods[2];
            self._logs     = mods[3];
            self._version  = parseVersion(mods[4]);

            self._service.init(self._deps);
            self._watchdog.init(self._deps);
            self._logs.init(self._deps);
        });
    },

    buildTabs: function(panes) {
        var menu = E('ul', { 'class': 'cbi-tabmenu' });
        var items = [];

        function select(idx) {
            items.forEach(function(it, i) {
                it.li.className = (i === idx) ? 'cbi-tab' : 'cbi-tab-disabled';
                it.box.style.display = (i === idx) ? '' : 'none';
            });

            if (items[idx] && items[idx].onShow)
                items[idx].onShow();
        }

        panes.forEach(function(p, i) {
            var li = E('li', { 'class': 'cbi-tab-disabled' },
                E('a', {
                    'href': '#',
                    'click': function(ev) {
                        ev.preventDefault();
                        select(i);
                    }
                }, p.title));

            menu.appendChild(li);
            items.push({ li: li, onShow: p.onShow, box: E('div', { 'style': 'margin-bottom:1.0em' }, p.node) });
        });

        select(0);

        return E('div', {}, [ menu ].concat(items.map(function(it) { return it.box; })));
    },

    render: function() {
        var self = this;
        var m, s, wm;

        m = new form.Map('opera-proxy');
        s = m.section(form.GridSection, 'service');
        this._service.register(s);

        wm = new form.Map('opera-proxy');
        this._watchdog.register(wm);

        this._maps = [ wm, m ];

        return Promise.all([ m.render(), wm.render() ]).then(function(maps) {
            var mapNode = maps[0];

            var title = E('h2', { 'name': 'content' }, [ _('Opera Proxy') ]);
            if (self._version)
                title.appendChild(E('span', {
                    'style': 'font-size:14px;font-weight:normal;opacity:0.6;margin-left:6px'
                }, self._version));

            var descr = E('div', { 'class': 'cbi-map-descr' },
                _('Opera Proxy for OpenWrt with LuCI control panel: several named instances, runtime status of each instance, per-instance proxy test and logs.'));

            var tabs = self.buildTabs([
                { title: _('Service'),  node: self._service.render(mapNode),
                  onShow: function() { self._service.onShow(); } },
                { title: _('Watchdog'), node: self._watchdog.render(maps[1]),
                  onShow: function() { self._watchdog.onShow(); } },
                { title: _('Logs'),     node: self._logs.render(),
                  onShow: function() { self._logs.onShow(); } }
            ]);

            return E('div', {}, [ title, descr, tabs ]);
        });
    },

    handleSave: function(ev) {
        var self = this;
        var chain = Promise.resolve();

        (this._maps || []).forEach(function(map) {
            chain = chain.then(function() { return map.save(); });
        });

        return chain.then(function() {
            return self._service.refreshStatus();
        });
    },

    handleSaveApply: function(ev, mode) {
        var self = this;

        return this.super('handleSaveApply', [ev, mode]).then(function(res) {
            return self._service.refreshStatus().then(function() { return res; });
        });
    }
});
