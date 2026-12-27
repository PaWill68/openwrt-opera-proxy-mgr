'use strict';
'require view.opera-proxy.common as common';

var CFG = 'opera-proxy';

var _form = null;
var _uci = null;

var DEFAULT_URL = 'https://connectivitycheck.gstatic.com/generate_204';

return L.Class.extend({
    init: function(deps) {
        _form = deps.form;
        _uci = deps.uci;
    },

    register: function(m) {
        var s, o, hint;

        m.load = function() {
            return _uci.load(CFG).then(function() {
                if (!_uci.sections(CFG, 'watchdog').length)
                    _uci.add(CFG, 'watchdog');

                return _form.Map.prototype.load.call(m);
            });
        };

        s = m.section(_form.TypedSection, 'watchdog');
        s.anonymous = true;
        s.addremove = false;

        s.cfgsections = function() {
            return _uci.sections(CFG, 'watchdog').slice(0, 1).map(function(sec) {
                return sec['.name'];
            });
        };

        o = s.option(_form.Flag, 'enabled', _('Enable watchdog'));
        o.rmempty = false;
        o.default = '0';
        o.description = _('Restart instances that stop answering through their proxy and start instances that procd gave up on');

        o = s.option(_form.Value, 'interval', _('Check interval'));
        o.datatype = 'string';
        o.validate = common.validateWholeDuration(5, 86400);
        o.placeholder = '1m';
        o.rmempty = true;
        o.description = _('Delay between check rounds (default 1m)');

        o = s.option(_form.Value, 'timeout', _('Check timeout'));
        o.datatype = 'string';
        o.validate = common.validateWholeDuration(1, 300);
        o.placeholder = '15s';
        o.rmempty = true;
        o.description = _('Time to wait for the answer to one check (default 15s)');

        o = s.option(_form.Value, 'failures', _('Failed checks in a row'));
        o.datatype = 'string';
        o.validate = common.validateIntRange(1, 20);
        o.placeholder = '3';
        o.rmempty = true;
        o.description = _('Number of failed checks in a row that counts as a failure of a working instance (default 3)');

        o = s.option(_form.Value, 'retry_delay', _('Retry delay'));
        o.datatype = 'string';
        o.validate = common.validateWholeDuration(1, 300);
        o.placeholder = '5s';
        o.rmempty = true;
        o.description = _('Delay between repeated checks after a failed one (default 5s)');

        o = s.option(_form.Value, 'startup_timeout', _('Startup timeout'));
        o.datatype = 'string';
        o.validate = common.validateWholeDuration(10, 3600);
        o.placeholder = '5m';
        o.rmempty = true;
        o.description = _('Time after the start of an instance during which failed checks are ignored; an instance that has not answered a single check by then counts as failed (default 5m)');

        o = s.option(_form.Value, 'restart_cooldown', _('Restart cooldown'));
        o.datatype = 'string';
        o.validate = common.validateWholeDuration(0, 86400);
        o.placeholder = '5m';
        o.rmempty = true;
        o.description = _('Minimum time between two automatic restarts of the same instance, 0 turns the pause off (default 5m)');

        o = s.option(_form.Value, 'max_restarts', _('Restart limit'));
        o.datatype = 'string';
        o.validate = common.validateIntRange(1, 100);
        o.placeholder = '3';
        o.rmempty = true;
        o.description = _('Maximum number of automatic restarts of one instance within the period below; when it is reached, the instance is left alone until the period frees up (default 3)');

        o = s.option(_form.Value, 'restart_window', _('Restart limit period'));
        o.datatype = 'string';
        o.validate = common.validateWholeDuration(60, 86400);
        o.placeholder = '30m';
        o.rmempty = true;
        o.description = _('Period for the restart limit (default 30m)');

        o = s.option(_form.Value, 'check_url', _('Check URL'));
        o.datatype = 'string';
        o.validate = common.validateHttpUrl;
        o.placeholder = DEFAULT_URL;
        o.rmempty = true;
        o.description = _('Address requested through the proxy of every instance, any 2xx or 3xx answer counts as success') + '<br>' +
            _('(default \"%s\")').format(DEFAULT_URL);

        o = s.option(_form.Value, 'direct_url', _('Direct check URL'));
        o.datatype = 'string';
        o.validate = common.validateHttpUrl;
        o.rmempty = true;
        hint = _('direct_url example');
        o.description = _('Address for a direct Internet check; if it cannot be opened, instances are not restarted;') + '<br>' +
            (hint !== 'direct_url example' ? hint + '<br>' : '') +
            _('Leave empty to skip the check, do not use an address that is blocked for you');
    },

    render: function(mapNode) {
        return E('div', {}, [
            E('div', { 'class': 'cbi-map-descr' },
                _('The watchdog requests an address through the proxy of every enabled instance. An instance that stops answering is restarted. Instances stopped by hand are not touched. Events are written to the system log (see the Logs tab).')),
            mapNode
        ]);
    },

    onShow: function() {}
});
