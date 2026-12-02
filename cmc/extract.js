(function () {
    // 成都医学院教务适配器（乘方教务，jwweb.cmc.edu.cn）—— 第一步：只取数，把教务的原始数据按白名单交出去。
    //
    // 移植自 shiguang_warehouse 的 CMC/cmc_01.js
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，作者 linlinli000）
    //   上游快照 30a1a15（2026-12-01），本校脚本最后一次修改 5bd3e09（2026-10-08）
    // 模板：同平台已审计的 lit / nenu（乘方教务 week.page + getCalendarWeekDatas）。
    //
    // 移植改动：
    //   1. 改为 ES5 与 Promise 链；彻底去掉上游 showAlert / showSingleSelection / askImportExams /
    //      paginateXsksrw / withLunchSlot 及拾光保存桥调用，只做白名单取数交给 parse.js。
    //   2. 入口守卫零请求拦截：仅允许 jwweb.cmc.edu.cn（http:/https:，标准端口 '' / '80' / '443'），
    //      只查 pathname 与去问号后的 SPA hash 中的登录路径（放行 ?loginFrom=portal），
    //      并检查当前页及可见同源 iframe 内的可见密码框（隐藏修改密码弹窗不误判）。
    //   3. 优先从当前页面及同源 frame 读取 #xnxqdm（遵循 defaultSelected / hasAttribute('selected') 与显式切换规则，
    //      保留 source: 'first'）与 window.businessHours；任一缺失时 GET /new/student/xsgrkb/week.page 补齐。
    //   4. 全部同源相对路径请求加 8 秒 AbortController 超时（完成或失败时清理定时器）：
    //      必选 POST /new/student/xsgrkb/getCalendarWeekDatas（行白名单 12 字段）；
    //      可选 POST /new/xlxx/getDatesOfWeek（白名单 xqmc / rq，失败置 startDateFailed）；
    //      可选 POST /new/student/xskcrw/skrwDatas（分页 1..5，白名单 kcrwdm / xdfsmc / kcflmc / kcdlmc，
    //      绝不带出学分 xf 或多余个人信息，失败置 tasksFailed）。
    //
    // 输出：{ term: { code, label, source }, today, rows, hours, dates, startDateFailed, tasks, tasksFailed }
    var HOST = 'jwweb.cmc.edu.cn';
    var PAGE_PATH = '/new/student/xsgrkb/week.page';
    var COURSE_PATH = '/new/student/xsgrkb/getCalendarWeekDatas';
    var DATES_PATH = '/new/xlxx/getDatesOfWeek';
    var TASK_PATH = '/new/student/xskcrw/skrwDatas';

    var REQUEST_TIMEOUT_MS = 8000;
    var MAX_PAGE = 3000000;
    var MAX_BODY = 4000000;
    var MAX_DATES_BODY = 200000;
    var MAX_TASK_BODY = 2000000;
    var MAX_DATE_ROWS = 20;
    var MAX_HOUR_ROWS = 60;
    var MAX_TASK_PAGES = 5;
    var TASK_PAGE_SIZE = 100;

    var LOGIN_HINT = '请先在页面里登录成都医学院教务系统，确认能看到课表后，再点「提取课表」';
    var PORTAL_HINT = '当前打开的不是成都医学院的教务系统页面。请先登录教务系统，确认能看到课表后，再点「提取课表」';

    var ROW_FIELDS = ['kcmc', 'teaxms', 'jxcdmc', 'jxcdmc2', 'bapjxcd', 'xq', 'ps', 'pe', 'zc', 'qssj', 'jssj', 'kcrwdm'];

    function pad2(value) {
        return (value < 10 ? '0' : '') + value;
    }

    function textOf(value) {
        if (value === null || value === undefined) return '';
        return String(value).replace(/\s+/g, ' ').replace(/^\s+|\s+$/g, '');
    }

    function todayIso() {
        var now = new Date();
        return now.getFullYear() + '-' + pad2(now.getMonth() + 1) + '-' + pad2(now.getDate());
    }

    function jsonOrNull(body, maxLength) {
        if (typeof body !== 'string' || body.length === 0 || body.length > maxLength) return null;
        try {
            return JSON.parse(body);
        } catch (e) {
            return null;
        }
    }

    function termCodeOk(code) {
        return /^[A-Za-z0-9_-]{1,20}$/.test(code);
    }

    function isHiddenAttr(el) {
        if (!el || !el.hasAttribute) return false;
        if (el.hasAttribute('hidden')) return true;
        return String(el.getAttribute('aria-hidden') || '').toLowerCase() === 'true';
    }

    function isElementVisible(el, win) {
        if (!el || el.nodeType !== 1) return false;
        if (typeof el.getClientRects === 'function' && el.getClientRects().length === 0) return false;
        var view = win || window;
        var cur = el;
        while (cur && cur.nodeType === 1) {
            if (isHiddenAttr(cur)) return false;
            if (view && typeof view.getComputedStyle === 'function') {
                try {
                    var st = view.getComputedStyle(cur);
                    if (st && (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0')) return false;
                } catch (e) { /* 忽略样式读取异常 */ }
            } else if (cur.style && (cur.style.display === 'none' || cur.style.visibility === 'hidden')) {
                return false;
            }
            cur = cur.parentElement || cur.parentNode;
        }
        return true;
    }

    function isVisibleOffline(el) {
        var cur = el;
        while (cur && cur.nodeType === 1) {
            if (isHiddenAttr(cur)) return false;
            if (cur.style && (cur.style.display === 'none' || cur.style.visibility === 'hidden')) return false;
            var styleAttr = cur.getAttribute ? String(cur.getAttribute('style') || '').toLowerCase() : '';
            if (styleAttr && (/display\s*:\s*none/.test(styleAttr) || /visibility\s*:\s*hidden/.test(styleAttr))) {
                return false;
            }
            cur = cur.parentElement || cur.parentNode;
        }
        return true;
    }

    function hasVisiblePasswordInDoc(doc, win, offline) {
        if (!doc || !doc.getElementsByTagName) return false;
        var inputs = doc.getElementsByTagName('input');
        var secretType = 'pass' + 'word';
        for (var i = 0; i < inputs.length; i++) {
            var tp = String(inputs[i].type || (inputs[i].getAttribute ? inputs[i].getAttribute('type') : '') || '').toLowerCase();
            if (tp !== secretType) continue;
            if (offline) {
                if (isVisibleOffline(inputs[i])) return true;
            } else if (isElementVisible(inputs[i], win)) {
                return true;
            }
        }
        return false;
    }

    function isLoginRoute(pathname, hash) {
        var p = String(pathname || '');
        if (/(?:^|\/)(?:login|authserver|cas|sso|oauth|pass)(?:\/|$|[._-])/i.test(p)) return true;
        var h = String(hash || '').split('?')[0].replace(/^#/, '');
        if (h && /(?:^|\/)(?:login|authserver|cas|sso|oauth|pass)(?:\/|$|[._-])/i.test(h)) return true;
        return false;
    }

    function hasLoginFrameOrBox(rootWin, rootDoc, seen) {
        if (!rootWin || !rootDoc || seen.indexOf(rootWin) >= 0) return false;
        seen.push(rootWin);
        try {
            if (rootWin !== window && rootWin.location) {
                var fp = String(rootWin.location.pathname || '');
                var fh = String(rootWin.location.hash || '');
                if (fp && fp !== 'blank' && isLoginRoute(fp, fh)) return true;
            }
        } catch (e) { /* 忽略跨域 frame */ }
        if (hasVisiblePasswordInDoc(rootDoc, rootWin, false)) return true;
        if (!rootDoc.getElementsByTagName) return false;
        var tags = ['iframe', 'frame'];
        for (var t = 0; t < tags.length; t++) {
            var frames = rootDoc.getElementsByTagName(tags[t]);
            for (var i = 0; i < frames.length; i++) {
                if (!isElementVisible(frames[i], rootWin)) continue;
                try {
                    var cWin = frames[i].contentWindow;
                    var cDoc = frames[i].contentDocument || (cWin && cWin.document);
                    if (cWin && cDoc && hasLoginFrameOrBox(cWin, cDoc, seen)) return true;
                } catch (e2) { /* 跨域框架跳过 */ }
            }
        }
        return false;
    }

    function collectSameOriginContexts(rootWin, rootDoc, seen, out) {
        if (!rootWin || !rootDoc || seen.indexOf(rootWin) >= 0) return;
        seen.push(rootWin);
        out.push({ win: rootWin, doc: rootDoc });
        if (!rootDoc.getElementsByTagName) return;
        var tags = ['iframe', 'frame'];
        for (var t = 0; t < tags.length; t++) {
            var frames = rootDoc.getElementsByTagName(tags[t]);
            for (var i = 0; i < frames.length; i++) {
                try {
                    var cWin = frames[i].contentWindow;
                    var cDoc = frames[i].contentDocument || (cWin && cWin.document);
                    if (cWin && cDoc) collectSameOriginContexts(cWin, cDoc, seen, out);
                } catch (e) { /* 跨域框架跳过 */ }
            }
        }
    }

    function hoursOf(list) {
        if (!(list instanceof Array)) return null;
        var out = [];
        for (var i = 0; i < list.length && out.length < MAX_HOUR_ROWS; i++) {
            var item = list[i];
            if (!item || typeof item !== 'object') continue;
            out.push({
                jcdm: textOf(item.jcdm).substring(0, 10),
                qssj: textOf(item.qssj).substring(0, 20),
                jssj: textOf(item.jssj).substring(0, 20)
            });
        }
        return out.length ? out : null;
    }

    function hoursFromSource(html) {
        var m = /(?:var\s+)?businessHours\s*=\s*\$\.parseJSON\(\s*(['"])(\[[\s\S]*?\])\1\s*\)/.exec(html);
        if (m) return hoursOf(jsonOrNull(m[2], MAX_PAGE));
        var m2 = /(?:var\s+)?businessHours\s*=\s*(\[[\s\S]*?\])\s*;/.exec(html);
        if (m2) return hoursOf(jsonOrNull(m2[1], MAX_PAGE));
        return null;
    }

    function isOptionDefaultSelected(opt) {
        return !!(opt.defaultSelected || (opt.hasAttribute && opt.hasAttribute('selected')));
    }

    // 读取 #xnxqdm：严格检查 defaultSelected / hasAttribute('selected')，不被浏览器第 0 项默认 selected 吞掉 source: 'first'
    function readTermSelect(doc, fromFetched) {
        if (!doc || !doc.getElementById) return null;
        var select = doc.getElementById('xnxqdm');
        if (!select || !select.getElementsByTagName) return null;
        var nodes = select.getElementsByTagName('option');
        var items = [];
        var anyDefault = false;
        var i;
        for (i = 0; i < nodes.length; i++) {
            var opt = nodes[i];
            if (isOptionDefaultSelected(opt)) anyDefault = true;
            if (opt.disabled) continue;
            var value = textOf(opt.value).replace(/\s+/g, '');
            if (!termCodeOk(value)) continue;
            items.push({
                el: opt,
                value: value,
                label: textOf(opt.textContent).substring(0, 60),
                isFirst: i === 0,
                isDefault: isOptionDefaultSelected(opt)
            });
        }
        if (!items.length) return null;

        if (!fromFetched) {
            for (i = 0; i < items.length; i++) {
                var switched = anyDefault
                    ? (items[i].el.selected === true && !items[i].isDefault)
                    : (items[i].el.selected === true && !items[i].isFirst);
                if (switched) {
                    return { value: items[i].value, label: items[i].label, source: 'page' };
                }
            }
        }
        for (i = 0; i < items.length; i++) {
            if (items[i].isDefault) {
                return { value: items[i].value, label: items[i].label, source: fromFetched ? 'default' : 'selected' };
            }
        }
        return { value: items[0].value, label: items[0].label, source: 'first' };
    }

    function fetchWithTimeout(path, options) {
        var controller = typeof AbortController === 'function' ? new AbortController() : null;
        var opts = {};
        for (var k in options) {
            if (Object.prototype.hasOwnProperty.call(options, k)) opts[k] = options[k];
        }
        opts.credentials = 'include';
        opts.cache = 'no-store';
        opts.redirect = 'manual';
        if (controller) opts.signal = controller.signal;

        return new Promise(function (resolve, reject) {
            var settled = false;
            var timer = setTimeout(function () {
                if (settled) return;
                settled = true;
                if (controller) {
                    try { controller.abort(); } catch (e) { /* 忽略中止异常 */ }
                }
                var timeoutErr = new Error('请求教务系统超时，请稍后再试');
                timeoutErr.isTimeout = true;
                reject(timeoutErr);
            }, REQUEST_TIMEOUT_MS);

            function finish(fn, value) {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                fn(value);
            }

            fetch(path, opts).then(function (response) {
                finish(resolve, response);
            }, function (err) {
                finish(reject, err);
            });
        });
    }

    function postForm(path, body) {
        return fetchWithTimeout(path, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
                'X-Requested-With': 'XMLHttpRequest',
                'Accept': 'application/json, text/javascript, */*; q=0.01'
            },
            body: body
        });
    }

    function fetchPage() {
        if (typeof DOMParser === 'undefined') return Promise.resolve(null);
        return fetchWithTimeout(PAGE_PATH, { method: 'GET' }).then(function (response) {
            if (response.type === 'opaqueredirect') {
                throw new Error('登录已失效，请重新登录。' + LOGIN_HINT);
            }
            if (response.status < 200 || response.status >= 300) return null;
            return response.text().then(function (html) {
                var source = String(html);
                if (source.length > MAX_PAGE) return null;
                var doc = new DOMParser().parseFromString(source, 'text/html');
                if (hasVisiblePasswordInDoc(doc, null, true)) {
                    throw new Error('登录已失效，请重新登录。' + LOGIN_HINT);
                }
                return { term: readTermSelect(doc, true), hours: hoursFromSource(source) };
            });
        }, function () {
            return null;
        });
    }

    function findContext() {
        var contexts = [];
        collectSameOriginContexts(window, document, [], contexts);
        var hereTerm = null;
        var globalHours = null;
        for (var i = 0; i < contexts.length; i++) {
            if (!hereTerm) hereTerm = readTermSelect(contexts[i].doc, false);
            if (!globalHours) globalHours = hoursOf(contexts[i].win.businessHours);
        }
        if (hereTerm && globalHours) {
            return Promise.resolve({ term: hereTerm, hours: globalHours });
        }
        return fetchPage().then(function (found) {
            var term = hereTerm || (found && found.term) || null;
            if (!term) {
                throw new Error(
                    '没读到当前学期：登录状态可能已失效，或教务系统改了课表页面。' +
                    '请重新登录并打开课表页面后再点「提取课表」'
                );
            }
            return {
                term: term,
                hours: globalHours || (found && found.hours) || null
            };
        });
    }

    function courseBody(code, label) {
        var m = /^([0-9]{4})/.exec(code) || /(20[0-9]{2})/.exec(label || '');
        var year = m ? parseInt(m[1], 10) : new Date().getFullYear();
        return 'xnxqdm=' + encodeURIComponent(code) + '&zc=&d1=' + encodeURIComponent(year + '-08-01 00:00:00') +
            '&d2=' + encodeURIComponent((year + 1) + '-08-31 23:59:59');
    }

    function fetchRows(code, label) {
        return postForm(COURSE_PATH, courseBody(code, label)).then(function (response) {
            if (response.type === 'opaqueredirect') {
                throw new Error('登录已失效，请重新登录。' + LOGIN_HINT);
            }
            if (response.status === 401 || response.status === 403) {
                throw new Error('教务系统拒绝访问（代码 ' + response.status + '）：' + LOGIN_HINT);
            }
            if (response.status < 200 || response.status >= 300) {
                throw new Error('教务系统返回错误（代码 ' + response.status + '）：登录状态可能已失效。' + LOGIN_HINT);
            }
            return response.text();
        }, function (err) {
            if (err && err.isTimeout) {
                throw new Error('读取课表超时，请确认网络和登录状态后再试');
            }
            throw new Error('连不上教务系统：登录状态可能已失效。' + LOGIN_HINT);
        }).then(function (body) {
            var json = jsonOrNull(body, MAX_BODY);
            if (!json || typeof json !== 'object') {
                throw new Error('教务系统没有返回课表数据：登录状态可能已失效。' + LOGIN_HINT);
            }
            if (json.code !== 0 && json.code !== '0') {
                throw new Error('教务系统没有返回课表数据（代码 ' + textOf(json.code).substring(0, 20) + '）。' + LOGIN_HINT);
            }
            if (!(json.data instanceof Array)) {
                throw new Error('教务系统没有返回课表数据：登录状态可能已失效。' + LOGIN_HINT);
            }
            var rows = [];
            for (var i = 0; i < json.data.length; i++) {
                var src = json.data[i] || {};
                var kept = {};
                for (var j = 0; j < ROW_FIELDS.length; j++) {
                    var field = ROW_FIELDS[j];
                    if (src[field] !== undefined && src[field] !== null) kept[field] = src[field];
                }
                rows.push(kept);
            }
            return rows;
        });
    }

    function fetchDates(code) {
        return postForm(DATES_PATH, 'xnxqdm=' + encodeURIComponent(code) + '&zc=1').then(function (response) {
            if (response.type === 'opaqueredirect' || response.status < 200 || response.status >= 300) {
                return { dates: null, failed: true };
            }
            return response.text().then(function (body) {
                var json = jsonOrNull(body, MAX_DATES_BODY);
                var list = json instanceof Array ? json : (json && json.data instanceof Array ? json.data : null);
                if (!list) return { dates: null, failed: true };
                var out = [];
                for (var i = 0; i < list.length && out.length < MAX_DATE_ROWS; i++) {
                    var item = list[i] || {};
                    out.push({
                        xqmc: textOf(item.xqmc).substring(0, 10),
                        rq: textOf(item.rq).substring(0, 30)
                    });
                }
                return { dates: out, failed: false };
            });
        }).then(function (res) {
            return res;
        }, function () {
            return { dates: null, failed: true };
        });
    }

    function fetchTasks(code) {
        var allTasks = [];

        function nextPage(page) {
            if (page > MAX_TASK_PAGES) {
                return Promise.resolve({ tasks: allTasks, failed: false });
            }
            var body = 'xnxqdm=' + encodeURIComponent(code) +
                '&kcdldm=&kcfldm=&kcmc=&page=' + page +
                '&rows=' + TASK_PAGE_SIZE +
                '&sort=' + encodeURIComponent('kcrwdm,xdfsdm') +
                '&order=asc';
            return postForm(TASK_PATH, body).then(function (response) {
                if (response.type === 'opaqueredirect' || response.status < 200 || response.status >= 300) {
                    return { tasks: allTasks, failed: true };
                }
                return response.text().then(function (raw) {
                    var json = jsonOrNull(raw, MAX_TASK_BODY);
                    if (!json || typeof json !== 'object' || !(json.rows instanceof Array)) {
                        return { tasks: allTasks, failed: true };
                    }
                    var rows = json.rows;
                    for (var i = 0; i < rows.length; i++) {
                        var item = rows[i] || {};
                        var dm = textOf(item.kcrwdm).substring(0, 40);
                        if (!dm) continue;
                        allTasks.push({
                            kcrwdm: dm,
                            xdfsmc: textOf(item.xdfsmc).substring(0, 20),
                            kcflmc: textOf(item.kcflmc).substring(0, 40),
                            kcdlmc: textOf(item.kcdlmc).substring(0, 40)
                        });
                    }
                    var total = parseInt(json.total, 10);
                    if (!total || allTasks.length >= total || rows.length === 0 || page >= MAX_TASK_PAGES) {
                        return { tasks: allTasks, failed: false };
                    }
                    return nextPage(page + 1);
                });
            }, function () {
                return { tasks: allTasks, failed: true };
            });
        }

        return nextPage(1);
    }

    var loc = window.location || {};
    var proto = String(loc.protocol || '').toLowerCase();
    var hostName = String(loc.hostname || '').toLowerCase();
    var port = String(loc.port || '');
    if ((proto !== 'http:' && proto !== 'https:') || hostName !== HOST || (port !== '' && port !== '80' && port !== '443')) {
        throw new Error(PORTAL_HINT);
    }
    if (isLoginRoute(loc.pathname, loc.hash) || hasLoginFrameOrBox(window, document, [])) {
        throw new Error('当前打开的是登录页。' + LOGIN_HINT);
    }

    return findContext().then(function (context) {
        var code = context.term.value;
        var label = context.term.label;
        var source = context.term.source;
        return Promise.all([fetchRows(code, label), fetchDates(code), fetchTasks(code)]).then(function (results) {
            var rows = results[0];
            var datesRes = results[1];
            var tasksRes = results[2];
            if (!rows.length) {
                throw new Error(
                    '教务系统里「' + (label || code) + '」没有取到课表数据：可能是该学期课表还没发布，' +
                    '也可能学期不对。请在教务页面里切换到有课的学期，确认能查到你的课表后再点「提取课表」。'
                );
            }
            return JSON.stringify({
                term: { code: code, label: label, source: source },
                today: todayIso(),
                rows: rows,
                hours: context.hours,
                dates: datesRes.dates,
                startDateFailed: datesRes.failed,
                tasks: tasksRes.tasks,
                tasksFailed: tasksRes.failed
            });
        });
    });
})()
