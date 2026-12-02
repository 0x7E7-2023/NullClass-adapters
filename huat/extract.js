(function () {
    // 湖北汽车工业学院教务适配器（neweas.huat.edu.cn X-Token 同源 POST 两接口）—— 第一步：只取数。
    //
    // 移植自 shiguang_warehouse 的 HUAT/HUAT.js（592 行）
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，作者 老考滤一下）
    //   上游快照 30a1a15（2026-12-01 拉取），本校脚本提交 e7d24a3（2026-08-23）。
    //
    // 移植改动：
    //   1. ES6 改为 ES5 与 Promise 链；去掉上游拾光桥弹窗、选学期与季节交互、保存回调与日志输出，改为输出白名单数据。
    //   2. 入口守卫零请求：仅放行 neweas.huat.edu.cn 及标准端口（空端口、80、443，允许 http/https），拒绝 cas.huat.edu.cn 与外校主机；
    //      仅查 pathname 与去问号后的 SPA hash 中的 /login、/authserver、/cas、/sso、/oauth、/pass 登录路径（放行 ?loginFrom=portal），
    //      并过滤隐藏密码框，仅在当前页或可见同源 iframe 存在可见密码框时零请求报错。
    //   3. 按上游优先级读取令牌仅作局部变量入 X-Token 头，本地 ES5 atob + decodeURIComponent 解码 JWT payload sub
    //      仅作局部变量入 studId 请求体；彻底删除 getTokenDiagnostic()，任何报错与输出均绝不带出令牌、长度、来源或学号。
    //   4. 对 /api/semester/list 与 /api/teachTask/list 均加 8 秒 AbortController 超时、cache: 'no-store' 与 manual 重定向拦截，
    //      自动选定 currYearTerm === 1（否则首项），仅按白名单提取学期 6 项与教学任务 9 项输出 { semester, items, now }。
    //
    // 请求清单（仅 2 次同源 POST，credentials: 'include'）：
    //   POST /api/semester/list     获取可选学期列表并自动选定当前学期
    //   POST /api/teachTask/list    按 yearTermId 与可选 studId 拉取教学任务列表

    var HOST = 'neweas.huat.edu.cn';
    var SEMESTER_PATH = '/api/semester/list';
    var TEACH_TASK_PATH = '/api/teachTask/list';
    var REQUEST_TIMEOUT_MS = 8000;
    var STORAGE_KEYS = ['Admin-Token', 'adminToken', 'token', 'X-Token', 'x-token', 'admin_token'];
    var SEMESTER_FIELDS = ['yearTermID', 'yearTermName', 'beginDate', 'beginWeek', 'endWeek', 'currYearTerm'];
    var TASK_FIELDS = ['courName', 'roomId', 'weekDay', 'startSection', 'endSection', 'weekBegin', 'weekEnd', 'lessType'];
    var LOGIN_HINT = '请打开湖北汽车工业学院教务系统并登录后再点「提取课表」';

    function text(value) {
        if (value === null || value === undefined) return '';
        return String(value).replace(/\s+/g, ' ').replace(/^\s+|\s+$/g, '');
    }

    function pad2(n) {
        return (n < 10 ? '0' : '') + n;
    }

    function localTodayIso(now) {
        return now.getFullYear() + '-' + pad2(now.getMonth() + 1) + '-' + pad2(now.getDate());
    }

    function isNodeVisible(el, win) {
        if (!el || !el.getClientRects || el.getClientRects().length === 0) return false;
        if (el.tagName === 'IFRAME' || el.tagName === 'FRAME') {
            if (el.getBoundingClientRect) {
                var box = el.getBoundingClientRect();
                if (!box || box.width <= 0 || box.height <= 0) return false;
            }
        }
        var cur = el;
        while (cur && cur.nodeType === 1) {
            if (cur.hasAttribute && (cur.hasAttribute('hidden') || cur.getAttribute('aria-hidden') === 'true')) {
                return false;
            }
            var styleFn = (win && typeof win.getComputedStyle === 'function')
                ? win.getComputedStyle
                : (typeof window.getComputedStyle === 'function' ? window.getComputedStyle : null);
            if (styleFn) {
                var st = styleFn(cur);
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

    function hasVisiblePassword(doc, win, depth) {
        if (!doc || !doc.querySelectorAll || depth > 4) return false;
        var inputs = doc.querySelectorAll('input[type="password"]');
        for (var i = 0; i < inputs.length; i++) {
            if (isNodeVisible(inputs[i], win)) return true;
        }
        var frames = doc.querySelectorAll('iframe, frame');
        for (var f = 0; f < frames.length; f++) {
            var frame = frames[f];
            if (!isNodeVisible(frame, win)) continue;
            try {
                var childDoc = frame.contentDocument || (frame.contentWindow && frame.contentWindow.document);
                var childWin = frame.contentWindow || win;
                if (childDoc && hasVisiblePassword(childDoc, childWin, depth + 1)) {
                    return true;
                }
            } catch (e) {
                /* 忽略跨域子框架访问限制 */
            }
        }
        return false;
    }

    function isLoginRoute(pathname, hash) {
        var p = String(pathname || '').toLowerCase();
        var h = String(hash || '').toLowerCase().split('?')[0];
        var targets = [p, h];
        for (var i = 0; i < targets.length; i++) {
            var s = targets[i];
            if (s.indexOf('/login') >= 0 ||
                s.indexOf('/authserver') >= 0 ||
                s.indexOf('/cas') >= 0 ||
                s.indexOf('/sso') >= 0 ||
                s.indexOf('/oauth') >= 0 ||
                s.indexOf('/pass') >= 0 ||
                /^#\/?(login|authserver|cas|sso|oauth|pass)(?:\/|$|\.)/.test(s)) {
                return true;
            }
        }
        return false;
    }

    function checkEntryGuard() {
        var loc = window.location || {};
        var host = String(loc.hostname || '').toLowerCase();
        var port = String(loc.port || '');
        var proto = String(loc.protocol || '').toLowerCase();
        var validPort = (port === '' || port === '80' || port === '443');
        if (host !== HOST || !validPort || (proto !== 'http:' && proto !== 'https:')) {
            throw new Error('当前不是湖北汽车工业学院新版教务系统页面，' + LOGIN_HINT);
        }
        if (isLoginRoute(loc.pathname, loc.hash) || hasVisiblePassword(window.document, window, 0)) {
            throw new Error('当前页面处于登录状态，' + LOGIN_HINT);
        }
    }

    function readStorageItem(storage, key) {
        if (!storage || typeof storage.getItem !== 'function') return '';
        try {
            return text(storage.getItem(key));
        } catch (e) {
            return '';
        }
    }

    function getAuthToken() {
        var i;
        var val;
        for (i = 0; i < STORAGE_KEYS.length; i++) {
            var key = STORAGE_KEYS[i];
            val = readStorageItem(window.localStorage, key);
            if (val) return val;
            val = readStorageItem(window.sessionStorage, key);
            if (val) return val;
        }
        try {
            var cookieStr = String(document.cookie || '');
            var m = /(?:^|;\s*)Admin-Token=([^;]+)/.exec(cookieStr);
            if (m && text(m[1])) return text(m[1]);
        } catch (e) {
            /* 忽略 Cookie 读取受限 */
        }
        if (typeof window.token === 'string' && text(window.token)) {
            return text(window.token);
        }
        if (typeof window.userToken === 'string' && text(window.userToken)) {
            return text(window.userToken);
        }
        return '';
    }

    function decodeJwtPayload(jwt) {
        if (!jwt) return null;
        var parts = String(jwt).split('.');
        if (parts.length !== 3 || !parts[1]) return null;
        try {
            var b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
            while (b64.length % 4 !== 0) {
                b64 += '=';
            }
            var raw = window.atob(b64);
            var escaped = '';
            for (var i = 0; i < raw.length; i++) {
                escaped += '%' + ('00' + raw.charCodeAt(i).toString(16)).slice(-2);
            }
            return JSON.parse(decodeURIComponent(escaped));
        } catch (e) {
            return null;
        }
    }

    function getStudentId(token) {
        var payload = decodeJwtPayload(token);
        if (!payload || typeof payload !== 'object') return '';
        if (payload.sub === undefined || payload.sub === null) return '';
        return text(payload.sub);
    }

    function pickFields(src, fields) {
        var dst = {};
        for (var i = 0; i < fields.length; i++) {
            var key = fields[i];
            if (Object.prototype.hasOwnProperty.call(src, key) && src[key] !== undefined) {
                dst[key] = src[key];
            }
        }
        return dst;
    }

    function pickSemester(list) {
        var valid = [];
        for (var i = 0; i < list.length; i++) {
            var item = list[i];
            if (item && typeof item === 'object') {
                valid.push(item);
            }
        }
        if (!valid.length) {
            throw new Error('教务系统没有返回可选学期，请确认已登录后重试');
        }
        var chosen = valid[0];
        for (var j = 0; j < valid.length; j++) {
            if (valid[j].currYearTerm === 1) {
                chosen = valid[j];
                break;
            }
        }
        return pickFields(chosen, SEMESTER_FIELDS);
    }

    function pickItems(list) {
        var out = [];
        for (var i = 0; i < list.length; i++) {
            var task = list[i];
            if (!task || typeof task !== 'object') continue;
            var dst = pickFields(task, TASK_FIELDS);
            var teachers = [];
            if (Array.isArray(task.teacherList)) {
                for (var j = 0; j < task.teacherList.length; j++) {
                    var t = task.teacherList[j];
                    if (t && typeof t === 'object' && t.teacherName !== undefined && t.teacherName !== null) {
                        teachers.push(t.teacherName);
                    }
                }
            }
            dst.teachers = teachers;
            out.push(dst);
        }
        return out;
    }

    function postApiJson(path, headers, bodyObj, dataLabel) {
        var controller = typeof AbortController === 'function' ? new AbortController() : null;
        var options = {
            method: 'POST',
            credentials: 'include',
            cache: 'no-store',
            redirect: 'manual',
            headers: headers
        };
        if (bodyObj !== null && bodyObj !== undefined) {
            options.body = JSON.stringify(bodyObj);
        }
        if (controller) {
            options.signal = controller.signal;
        }

        return new Promise(function (resolve, reject) {
            var settled = false;
            var timer = setTimeout(function () {
                if (settled) return;
                settled = true;
                if (controller) {
                    try { controller.abort(); } catch (e) { /* 忽略中止异常 */ }
                }
                reject(new Error('读取' + dataLabel + '超时，请确认网络和登录状态后重试'));
            }, REQUEST_TIMEOUT_MS);

            function finish(fn, value) {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                fn(value);
            }

            fetch(path, options).then(function (response) {
                if (response.type === 'opaqueredirect') {
                    finish(reject, new Error('登录状态可能已失效，' + LOGIN_HINT));
                    return;
                }
                if (response.status === 401 || response.status === 403) {
                    finish(reject, new Error('登录状态可能已失效，' + LOGIN_HINT));
                    return;
                }
                if (!response.ok) {
                    finish(reject, new Error('教务系统返回错误（代码 ' + response.status + '），请重新登录或稍后重试'));
                    return;
                }
                response.text().then(function (raw) {
                    var trimmed = String(raw || '').replace(/^\s+|\s+$/g, '');
                    if (!trimmed || trimmed.charAt(0) === '<') {
                        finish(reject, new Error('登录状态可能已失效，没有读到' + dataLabel + '，' + LOGIN_HINT));
                        return;
                    }
                    var payload;
                    try {
                        payload = JSON.parse(trimmed);
                    } catch (e) {
                        finish(reject, new Error('教务系统没有返回可读取的' + dataLabel + '，请重新登录后再试'));
                        return;
                    }
                    if (!payload || typeof payload !== 'object' || payload.code !== 200 || !Array.isArray(payload.data)) {
                        var codeText = (payload && payload.code !== undefined && payload.code !== null) ? text(payload.code) : '';
                        if (codeText === '401' || codeText === '403') {
                            finish(reject, new Error('登录状态可能已失效，' + LOGIN_HINT));
                            return;
                        }
                        if (codeText && codeText !== '200') {
                            finish(reject, new Error('教务系统返回错误（代码 ' + codeText + '），请重新登录或稍后重试'));
                            return;
                        }
                        finish(reject, new Error('教务系统返回的' + dataLabel + '格式异常，请重新登录后再试'));
                        return;
                    }
                    finish(resolve, payload.data);
                }, function () {
                    finish(reject, new Error('教务系统没有返回可读取的' + dataLabel + '，请稍后重试'));
                });
            }, function () {
                finish(reject, new Error('连不上教务系统，请确认网络畅通并已登录湖北汽车工业学院教务系统后重试'));
            });
        });
    }

    checkEntryGuard();
    var token = getAuthToken();
    if (!token) {
        throw new Error('没有检测到登录状态，' + LOGIN_HINT);
    }
    var studId = getStudentId(token);
    var now = localTodayIso(new Date());

    return postApiJson(
        SEMESTER_PATH,
        {
            'Accept': 'application/json, text/plain, */*',
            'X-Token': token
        },
        null,
        '学期信息'
    ).then(function (semesterList) {
        var semester = pickSemester(semesterList);
        var yearTermId = (semester.yearTermID !== undefined && semester.yearTermID !== null) ? semester.yearTermID : '';
        return postApiJson(
            TEACH_TASK_PATH,
            {
                'Content-Type': 'application/json',
                'X-Token': token,
                'X-Requested-With': 'XMLHttpRequest'
            },
            {
                weekNum: '',
                yearTermId: yearTermId,
                studId: studId
            },
            '课表数据'
        ).then(function (taskList) {
            return JSON.stringify({
                semester: semester,
                items: pickItems(taskList),
                now: now
            });
        });
    });
})()
