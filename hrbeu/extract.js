(function () {
    // 哈尔滨工程大学教务适配器（金智 EMAP jwapp / 我的课表 wdkb）—— 第一步：只取数。
    //
    // 移植自 shiguang_warehouse 的 HRBEU/hrbeu.js
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，作者 penguinway）
    //   上游快照 30a1a15（2026-12-01），本校脚本最后一次修改 45fa0de（2026-09-02）。
    //
    // 移植改动：
    //   1. 改为 ES5 与 Promise 链；去掉上游前置确认框、选学期弹窗、提示条、保存桥与控制台输出。
    //   2. 入口守卫零请求拦截：仅允许 jwgl.hrbeu.edu.cn 下 /jwapp/ 非登录页（含门户页与课表页），
    //      检查可见密码框（getClientRects 且祖先无隐藏）与 pathname/hash 登录路由（不扫 query，放行 ?loginFrom=portal）。
    //   3. 七个同源 POST 地址从当前页 /jwapp 前缀推导，credentials 为 include，单请求增加 8 秒超时控制。
    //   4. 学期取 dqxnxq 自动匹配当前学期（取不到回落列表第 1 项并标 selection）；所有表仅按白名单挑字段交出。
    //   5. 节次表、实验课、调课记录、校历为可选请求，失败时不阻断主课表，交 parse.js 统一解析、合并与提醒。
    var LIST_PATH = '/jwapp/sys/wdkb/modules/jshkcb/xnxqcx.do';
    var CURRENT_PATH = '/jwapp/sys/wdkb/modules/jshkcb/dqxnxq.do';
    var PERIOD_PATH = '/jwapp/sys/wdkb/modules/jshkcb/jc.do';
    var COURSE_PATH = '/jwapp/sys/wdkb/modules/xskcb/cxxszhxqkb.do';
    var EXPERIMENT_PATH = '/jwapp/sys/wdkb/modules/syjxkcb/cxsyjxxskb.do';
    var CHANGE_PATH = '/jwapp/sys/wdkb/modules/xskcb/xsdkkc.do';
    var CALENDAR_PATH = '/jwapp/sys/wdkb/modules/jshkcb/cxjcs.do';

    var REQUEST_TIMEOUT_MS = 8000;
    var HOST = 'jwgl.hrbeu.edu.cn';
    var LOGIN_MESSAGE = '当前打开的是登录页。请先登录哈尔滨工程大学教务系统，再点「提取课表」';
    var WRONG_SITE_MESSAGE = '请在哈尔滨工程大学教务系统里登录后再提取课表';
    var NEED_JWAPP_MESSAGE = '请先登录并进入哈尔滨工程大学教务系统页面（门户或「我的课表」），再点「提取课表」';
    var SESSION_EXPIRED_MESSAGE = '登录状态可能已失效，请重新登录哈尔滨工程大学教务系统后再试';

    var COURSE_FIELDS = ['KBID', 'KCM', 'TYXMDM_DISPLAY', 'SKJS', 'JSM', 'JASMC', 'SKXQ', 'KSJC', 'JSJC', 'SKZC', 'SYXMMC'];
    var CHANGE_FIELDS = ['KBID', 'KCM', 'YSKJS', 'SKZC', 'SKXQ', 'KSJC', 'JSJC', 'TKLXDM',
        'XSKZC', 'XSKXQ', 'XKSJC', 'XJSJC', 'XSKJS', 'JASMC', 'XJASMC'];
    var PERIOD_FIELDS = ['DM', 'KSSJ', 'JSSJ'];

    function text(value) {
        if (value === null || value === undefined) return '';
        return String(value).replace(/\s+/g, ' ').replace(/^\s+|\s+$/g, '');
    }

    function pad2(n) {
        return (n < 10 ? '0' : '') + n;
    }

    function localTodayIso() {
        var now = new Date();
        return now.getFullYear() + '-' + pad2(now.getMonth() + 1) + '-' + pad2(now.getDate());
    }

    function isElementVisible(el) {
        if (!el || !el.getClientRects || el.getClientRects().length === 0) return false;
        var cur = el;
        while (cur && cur.nodeType === 1) {
            if (cur.hasAttribute && (cur.hasAttribute('hidden') || cur.getAttribute('aria-hidden') === 'true')) {
                return false;
            }
            if (typeof window.getComputedStyle === 'function') {
                var style = window.getComputedStyle(cur);
                if (style && (style.display === 'none' || style.visibility === 'hidden')) {
                    return false;
                }
            } else if (cur.style && (cur.style.display === 'none' || cur.style.visibility === 'hidden')) {
                return false;
            }
            cur = cur.parentNode;
        }
        return true;
    }

    function hasVisiblePassword(doc) {
        if (!doc || !doc.querySelectorAll) return false;
        var inputs = doc.querySelectorAll('input[type="password"]');
        for (var i = 0; i < inputs.length; i++) {
            if (isElementVisible(inputs[i])) return true;
        }
        return false;
    }

    function isLoginRoute(pathname, hash) {
        var p = String(pathname || '').toLowerCase();
        var h = String(hash || '').toLowerCase().split('?')[0];
        return /\/authserver(?:\/|$)/.test(p) || /(?:^|\/)login(?:\/|$|\.)/.test(p) ||
            /\/authserver(?:\/|$)/.test(h) || /(?:^|\/)login(?:\/|$|\.)/.test(h);
    }

    function inspectLocation() {
        var loc = window.location || {};
        var doc = window.document;
        var host = String(loc.hostname || '').toLowerCase();
        var pathname = String(loc.pathname || '');
        if (hasVisiblePassword(doc) || isLoginRoute(pathname, loc.hash)) {
            return { error: LOGIN_MESSAGE };
        }
        if (host !== HOST) {
            return { error: WRONG_SITE_MESSAGE };
        }
        var jwIdx = pathname.indexOf('/jwapp/');
        if (jwIdx < 0) {
            return { error: NEED_JWAPP_MESSAGE };
        }
        var origin = loc.origin || (loc.protocol + '//' + loc.host);
        return {
            error: '',
            base: origin + pathname.substring(0, jwIdx)
        };
    }

    function post(url, body) {
        var controller = typeof AbortController === 'function' ? new AbortController() : null;
        var options = {
            method: 'POST',
            credentials: 'include',
            redirect: 'manual',
            headers: {
                'content-type': 'application/x-www-form-urlencoded; charset=UTF-8',
                'x-requested-with': 'XMLHttpRequest'
            },
            body: body || ''
        };
        if (controller) options.signal = controller.signal;

        return new Promise(function (resolve, reject) {
            var settled = false;
            var timer = setTimeout(function () {
                if (settled) return;
                settled = true;
                if (controller) {
                    try { controller.abort(); } catch (e) { /* 忽略中止异常 */ }
                }
                reject(new Error('读取教务数据超时，请确认网络和登录状态后重试'));
            }, REQUEST_TIMEOUT_MS);

            function finish(fn, value) {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                fn(value);
            }

            fetch(url, options).then(function (response) {
                if (response.type === 'opaqueredirect') {
                    finish(reject, new Error(SESSION_EXPIRED_MESSAGE));
                    return;
                }
                if (!response.ok) {
                    finish(reject, new Error('教务系统返回错误（代码 ' + response.status + '）：登录状态可能已失效，请重新登录后再试'));
                    return;
                }
                response.json().then(function (json) {
                    finish(resolve, json);
                }, function () {
                    finish(reject, new Error('教务系统没有返回可读取的数据：登录状态可能已失效，请重新登录后再试'));
                });
            }, function () {
                finish(reject, new Error('连不上教务系统：请确认网络畅通并已登录教务系统后再试'));
            });
        });
    }

    function optional(promise) {
        return promise.then(function (json) {
            return json;
        }, function () {
            return null;
        });
    }

    function rowsOf(json, name) {
        if (!json || !json.datas || !json.datas[name]) return null;
        var rows = json.datas[name].rows;
        return Array.isArray(rows) ? rows : null;
    }

    function loginLike(json) {
        var msg = text(json && (json.msg || json.message));
        return text(json && json.code) === '401' || /未登[录陆]|请先登录|重新登录|登录.{0,2}过期/.test(msg);
    }

    function pick(rows, fields) {
        var out = [];
        for (var i = 0; i < rows.length; i++) {
            var src = rows[i] || {};
            var dst = {};
            for (var j = 0; j < fields.length; j++) {
                if (Object.prototype.hasOwnProperty.call(src, fields[j])) {
                    dst[fields[j]] = src[fields[j]];
                }
            }
            out.push(dst);
        }
        return out;
    }

    var env = inspectLocation();
    if (env.error) throw new Error(env.error);

    var base = env.base;
    var today = localTodayIso();
    var state = {};

    return post(base + LIST_PATH, '*order=-DM').then(function (json) {
        var list = rowsOf(json, 'xnxqcx');
        if (!list || !list.length) {
            throw new Error(loginLike(json) ? SESSION_EXPIRED_MESSAGE : '没能读到学期列表：请重新登录后再试');
        }
        state.list = list;
        return optional(post(base + CURRENT_PATH, ''));
    }).then(function (json) {
        var current = rowsOf(json, 'dqxnxq');
        var currentDm = current && current[0] ? text(current[0].DM) : '';
        var top = state.list.slice(0, 10);
        var chosen = null;
        var selection = 'first';
        for (var i = 0; i < top.length; i++) {
            if (currentDm && text(top[i].DM) === currentDm) {
                chosen = top[i];
                selection = 'current';
                break;
            }
        }
        if (!chosen) chosen = top[0];
        var xn = text(chosen.XNDM);
        var xq = text(chosen.XQDM);
        var dm = text(chosen.DM);
        if (!dm && xn && xq) dm = xn + '-' + xq;
        if (!dm) {
            throw new Error('学期信息不完整，请重新登录后再试');
        }
        if ((!xn || !xq) && dm.split('-').length >= 3) {
            var parts = dm.split('-');
            if (!xn) xn = parts[0] + '-' + parts[1];
            if (!xq) xq = parts[2];
        }
        state.term = {
            xn: xn,
            xq: xq,
            dm: dm,
            name: text(chosen.MC),
            selection: selection
        };
        return optional(post(base + PERIOD_PATH, ''));
    }).then(function (json) {
        state.periods = rowsOf(json, 'jc');
        var body = 'XNXQDM=' + encodeURIComponent(state.term.dm);
        return post(base + COURSE_PATH, body);
    }).then(function (json) {
        state.courses = rowsOf(json, 'cxxszhxqkb');
        if (!state.courses) {
            throw new Error(loginLike(json) ? SESSION_EXPIRED_MESSAGE : '没能读到课表数据：请确认已登录并打开个人课表后再试');
        }
        var body = 'XNXQDM=' + encodeURIComponent(state.term.dm);
        return optional(post(base + EXPERIMENT_PATH, body));
    }).then(function (json) {
        state.experiments = rowsOf(json, 'cxsyjxxskb');
        var body = 'XNXQDM=' + encodeURIComponent(state.term.dm) + '&*order=-SQSJ';
        return optional(post(base + CHANGE_PATH, body));
    }).then(function (json) {
        state.changes = rowsOf(json, 'xsdkkc');
        if (!state.term.xn || !state.term.xq) return null;
        var body = 'XN=' + encodeURIComponent(state.term.xn) + '&XQ=' + encodeURIComponent(state.term.xq);
        return optional(post(base + CALENDAR_PATH, body));
    }).then(function (json) {
        var calendar = rowsOf(json, 'cxjcs');
        var row = calendar && calendar[0] ? calendar[0] : {};
        return JSON.stringify({
            term: {
                name: state.term.name,
                code: state.term.dm,
                xn: state.term.xn,
                xq: state.term.xq,
                selection: state.term.selection,
                startDate: text(row.XQKSRQ).substring(0, 10),
                totalWeeks: text(row.ZZC)
            },
            today: today,
            courseRows: pick(state.courses, COURSE_FIELDS),
            experimentRows: state.experiments ? pick(state.experiments, COURSE_FIELDS) : null,
            changeRows: state.changes ? pick(state.changes, CHANGE_FIELDS) : null,
            periodRows: state.periods ? pick(state.periods, PERIOD_FIELDS) : null
        });
    });
})()
