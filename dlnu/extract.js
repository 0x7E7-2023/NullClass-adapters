(function () {
    // 大连民族大学教务系统（移动强智 /njwhd/ REST）适配器 —— 第一步：只取数。
    //
    // 移植自 shiguang_warehouse 的 DLNU/dlnu.js
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，作者 ZGxudQ）
    //   上游快照 30a1a15（2026-12-01 拉取），本校脚本最后一次修改 16b188a（2026-11-20）。
    //
    // 移植改动：
    //   1. ES6 改为 ES5 与 Promise 链；去掉上游拾光桥保存回调、弹窗确认、toast 与任务完成通知，改为输出白名单数据。
    //   2. 入口守卫零请求：校验主机 jwyd.dlnu.edu.cn、空端口、http/https 协议；拒绝 /login 路径、#/login 路由及可见密码框。
    //   3. 令牌边界：依次读取 sessionStorage 与 localStorage 中的 Token/token/access_token/Access-Token（加 try/catch）；
    //      令牌只放入发往同源 /njwhd/ 路径的 token 请求头，绝不写入返回数据、报错或提醒。
    //   4. 学期自动选择：不弹窗询问，自动采用 isdqxq === '1' 的当前学期，否则取列表第 1 项并标记 source 与数量。
    //   5. 校区选择：仅 1 个校区直接选用（source: 'only'）；多个校区时若宿主提问桥可用则调用 __ncSelect 询问一次
    //      （选项截 60 字、最多 50 项），取消或桥不可用/失败时回落第 1 个校区并标记 source: 'default'。
    //   6. 单请求 8 秒超时（AbortController + 定时器），redirect: 'manual' 拦截 opaqueredirect，校验 401/403 与返回 code。
    //   7. 全部课表与日期字段按白名单提取，可选接口失败或返回空数据时交 null，交由 parse.js 降级并提醒。
    //
    // 请求清单（全部同源 POST /njwhd/<route>，credentials: 'same-origin'，仅携带 token 请求头）：
    //   1. POST /njwhd/getXnxqList             空请求体，读取学期列表
    //   2. POST /njwhd/Get_sjkbms              空请求体，读取校区列表
    //   3. POST /njwhd/student/curriculum      xnxq01id=<term>&kbjcmsid=<campus>&week=all，读取整学期排课（必填）
    //   4. POST /njwhd/student/curriculum      xnxq01id=<term>&kbjcmsid=<campus>&week=1，读取第一周日期（可选）
    //   5. POST /njwhd/teachingWeek            semester=<term>，读取教学周数量与最大周次（可选）

    var HOST = 'jwyd.dlnu.edu.cn';
    var TOKEN_KEYS = ['Token', 'token', 'access_token', 'Access-Token'];
    var ROW_FIELDS = [
        'courseName', 'teacherName', 'location', 'classWeekDetails', 'classWeek',
        'weekNoteDetail', 'classTime', 'startTime', 'endTIme', 'endTime'
    ];
    var REQUEST_TIMEOUT_MS = 8000;
    var LOGIN_HINT = '请打开大连民族大学教务系统并登录后再点「提取课表」';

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

    function isValidCalendarIso(iso) {
        var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
        if (!m) return false;
        var y = parseInt(m[1], 10);
        var mon = parseInt(m[2], 10);
        var day = parseInt(m[3], 10);
        if (mon < 1 || mon > 12 || day < 1 || day > 31) return false;
        var d = new Date(Date.UTC(y, mon - 1, day));
        return d.getUTCFullYear() === y && d.getUTCMonth() === mon - 1 && d.getUTCDate() === day;
    }

    function originOf() {
        var loc = window.location || {};
        if (loc.origin) return loc.origin;
        return loc.protocol + '//' + loc.host;
    }

    function isNodeVisible(el) {
        if (!el || !el.getClientRects || el.getClientRects().length === 0) return false;
        var cur = el;
        while (cur && cur.nodeType === 1) {
            if (cur.hasAttribute && (cur.hasAttribute('hidden') || cur.getAttribute('aria-hidden') === 'true')) {
                return false;
            }
            if (window.getComputedStyle) {
                var st = window.getComputedStyle(cur);
                if (st && (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0')) {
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
            if (isNodeVisible(inputs[i])) return true;
        }
        return false;
    }

    function checkEntryGuard() {
        var loc = window.location || {};
        var host = String(loc.hostname || '').toLowerCase();
        var port = String(loc.port || '');
        var proto = String(loc.protocol || '').toLowerCase();
        if (host !== HOST || port !== '' || (proto !== 'http:' && proto !== 'https:')) {
            throw new Error('当前不是大连民族大学教务系统页面，' + LOGIN_HINT);
        }
        var pathname = String(loc.pathname || '').toLowerCase();
        var hash = String(loc.hash || '');
        if (pathname.indexOf('/login') >= 0 || /^#\/login(\/|\?|$)/i.test(hash) || hasVisiblePassword(window.document)) {
            throw new Error('当前页面处于登录状态，' + LOGIN_HINT);
        }
    }

    function readToken() {
        var storages = [];
        try { if (window.sessionStorage) storages.push(window.sessionStorage); } catch (e1) { /* 忽略存储访问异常 */ }
        try { if (window.localStorage) storages.push(window.localStorage); } catch (e2) { /* 忽略存储访问异常 */ }
        for (var s = 0; s < storages.length; s++) {
            var store = storages[s];
            for (var k = 0; k < TOKEN_KEYS.length; k++) {
                try {
                    var val = text(store.getItem(TOKEN_KEYS[k]));
                    if (val) return val;
                } catch (e3) {
                    /* 忽略单次键读取异常 */
                }
            }
        }
        throw new Error('没有找到登录状态，' + LOGIN_HINT);
    }

    function encodeForm(params) {
        if (!params) return '';
        var parts = [];
        for (var key in params) {
            if (Object.prototype.hasOwnProperty.call(params, key) && params[key] !== undefined && params[key] !== null) {
                parts.push(encodeURIComponent(key) + '=' + encodeURIComponent(String(params[key])));
            }
        }
        return parts.join('&');
    }

    function requestRoute(token, route, params, label, allowMissingData) {
        var url = originOf() + '/njwhd/' + route;
        var failure = label + '读取失败，请稍后重试';
        var controller = typeof AbortController === 'function' ? new AbortController() : null;
        var options = {
            method: 'POST',
            credentials: 'same-origin',
            redirect: 'manual',
            headers: {
                'token': token,
                'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8'
            },
            body: encodeForm(params)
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
                reject(new Error(label + '读取超时，请确认网络和登录状态后重试'));
            }, REQUEST_TIMEOUT_MS);

            function finish(fn, val) {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                fn(val);
            }

            fetch(url, options).then(function (response) {
                if (response.type === 'opaqueredirect' || response.status === 401 || response.status === 403) {
                    finish(reject, new Error('登录状态已失效，请重新登录教务系统后再点「提取课表」'));
                    return;
                }
                if (!response.ok) {
                    finish(reject, new Error(label + '读取失败：教务系统返回错误（代码 ' + response.status + '），请稍后重试'));
                    return;
                }
                response.text().then(function (raw) {
                    var result;
                    try {
                        result = JSON.parse(String(raw));
                    } catch (e) {
                        finish(reject, new Error(label + '读取失败：教务系统没有返回可读取的数据，请重新登录后再试'));
                        return;
                    }
                    if (!result || typeof result !== 'object') {
                        finish(reject, new Error(failure));
                        return;
                    }
                    if (Array.isArray(result)) {
                        finish(resolve, result);
                        return;
                    }
                    var code = text(result.code);
                    var msg = text(result.Msg || result.msg || result.message);
                    if (code === '401' || code === '403' || code === '-1' ||
                        (code !== '1' && /登录|未授权|过期|token/i.test(msg))) {
                        finish(reject, new Error('登录状态已失效，请重新登录教务系统后再点「提取课表」'));
                        return;
                    }
                    if (code && code !== '1') {
                        finish(reject, new Error(failure));
                        return;
                    }
                    if (Array.isArray(result.data)) {
                        finish(resolve, result.data);
                        return;
                    }
                    if (allowMissingData && code === '1' && (result.data === null || result.data === undefined)) {
                        finish(resolve, null);
                        return;
                    }
                    finish(reject, new Error(failure));
                }, function () {
                    finish(reject, new Error(failure));
                });
            }, function () {
                finish(reject, new Error('连不上教务系统，请确认已登录并重试'));
            });
        });
    }

    function optionalRoute(token, route, params, label) {
        return requestRoute(token, route, params, label, true).then(function (rows) {
            return rows;
        }, function () {
            return null;
        });
    }

    function selectTerm(rawTerms) {
        var list = [];
        for (var i = 0; i < rawTerms.length; i++) {
            var row = rawTerms[i] || {};
            var id = text(row.xnxq01id);
            if (!id) continue;
            list.push({
                id: id,
                name: text(row.xqmc) || id,
                current: text(row.isdqxq) === '1'
            });
        }
        if (!list.length) {
            throw new Error('教务系统没有返回可选的学期，请重新登录后再试');
        }
        for (var j = 0; j < list.length; j++) {
            if (list[j].current) {
                return { id: list[j].id, name: list[j].name, source: 'current', count: list.length };
            }
        }
        return { id: list[0].id, name: list[0].name, source: 'first', count: list.length };
    }

    function chooseCampus(rawCampuses) {
        var campuses = [];
        var seen = {};
        for (var i = 0; i < rawCampuses.length; i++) {
            var mode = rawCampuses[i] || {};
            var id = text(mode.kbjcmsid);
            if (!id || Object.prototype.hasOwnProperty.call(seen, 'c' + id)) continue;
            seen['c' + id] = true;
            campuses.push({
                id: id,
                name: text(mode.kbjcmsmc || mode.kbjcmc) || id
            });
        }
        if (!campuses.length) {
            throw new Error('教务系统没有返回可选的校区，请重新登录后再试');
        }
        if (campuses.length === 1) {
            return Promise.resolve({
                id: campuses[0].id,
                name: campuses[0].name,
                source: 'only',
                count: 1
            });
        }
        var askReady = typeof __ncCapabilities !== 'undefined' && __ncCapabilities &&
            __ncCapabilities.ask && typeof __ncSelect === 'function';
        if (!askReady) {
            return Promise.resolve({
                id: campuses[0].id,
                name: campuses[0].name,
                source: 'default',
                count: campuses.length
            });
        }
        var limit = Math.min(campuses.length, 50);
        var items = [];
        for (var j = 0; j < limit; j++) {
            var cname = campuses[j].name;
            items.push(cname.length > 60 ? cname.substring(0, 59) + '…' : cname);
        }
        return __ncSelect({
            title: '选择校区',
            message: '不同校区的节次时间不同，请选择要导入的校区',
            items: items,
            defaultIndex: 0
        }).then(function (index) {
            if (typeof index === 'number' && Math.floor(index) === index && index >= 0 && index < limit) {
                var picked = campuses[index];
                return { id: picked.id, name: picked.name, source: 'selected', count: campuses.length };
            }
            return { id: campuses[0].id, name: campuses[0].name, source: 'default', count: campuses.length };
        }, function () {
            return { id: campuses[0].id, name: campuses[0].name, source: 'default', count: campuses.length };
        });
    }

    function pickCourseRows(timetable) {
        var rows = [];
        for (var b = 0; b < timetable.length; b++) {
            var block = timetable[b];
            if (!block || typeof block !== 'object' ||
                (block.item !== null && block.item !== undefined && !Array.isArray(block.item))) {
                throw new Error('教务课表数据格式异常，请稍后重试');
            }
            var items = block.item || [];
            for (var i = 0; i < items.length; i++) {
                var src = items[i] || {};
                var dst = {};
                for (var f = 0; f < ROW_FIELDS.length; f++) {
                    var key = ROW_FIELDS[f];
                    if (Object.prototype.hasOwnProperty.call(src, key) && src[key] !== undefined) {
                        dst[key] = src[key];
                    }
                }
                rows.push(dst);
            }
        }
        return rows;
    }

    function extractFirstWeekDates(firstWeek) {
        if (!Array.isArray(firstWeek)) return null;
        var out = [];
        for (var b = 0; b < firstWeek.length; b++) {
            var block = firstWeek[b];
            var dates = block && Array.isArray(block.date) ? block.date : [];
            for (var d = 0; d < dates.length; d++) {
                var item = dates[d];
                var m = /^(\d{4}-\d{2}-\d{2})/.exec(text(item && item.mxrq));
                if (m && isValidCalendarIso(m[1])) {
                    out.push(m[1]);
                }
            }
        }
        return out;
    }

    function extractTeachingWeeks(calendar) {
        if (!Array.isArray(calendar)) return null;
        var maxW = null;
        for (var i = 0; i < calendar.length; i++) {
            var row = calendar[i];
            var rawW = (row && typeof row === 'object' && row.week !== undefined && row.week !== null) ? row.week : row;
            var s = text(rawW);
            if (!s) continue;
            var n = Number(s);
            if (isFinite(n) && Math.floor(n) === n && n >= 1) {
                if (maxW === null || n > maxW) maxW = n;
            }
        }
        return { count: calendar.length, maxWeek: maxW };
    }

    checkEntryGuard();
    var token = readToken();
    var today = localTodayIso();

    return requestRoute(token, 'getXnxqList', null, '学期列表', false).then(function (rawTerms) {
        var term = selectTerm(rawTerms);
        return requestRoute(token, 'Get_sjkbms', null, '校区列表', false).then(function (rawCampuses) {
            return chooseCampus(rawCampuses).then(function (campus) {
                var query = { xnxq01id: term.id, kbjcmsid: campus.id };
                return Promise.all([
                    requestRoute(token, 'student/curriculum', { xnxq01id: query.xnxq01id, kbjcmsid: query.kbjcmsid, week: 'all' }, '整学期课表', false),
                    optionalRoute(token, 'student/curriculum', { xnxq01id: query.xnxq01id, kbjcmsid: query.kbjcmsid, week: '1' }, '第一周日期'),
                    optionalRoute(token, 'teachingWeek', { semester: term.id }, '教学周')
                ]).then(function (results) {
                    return JSON.stringify({
                        term: term,
                        campus: campus,
                        today: today,
                        firstWeekDates: extractFirstWeekDates(results[1]),
                        teachingWeeks: extractTeachingWeeks(results[2]),
                        rows: pickCourseRows(results[0])
                    });
                });
            });
        });
    });
})()
