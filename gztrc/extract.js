(function () {
    // 铜仁学院联奕教务系统（17232 端口）课表提取 —— 第一步：只取数。
    //
    // 移植自 shiguang_warehouse 的 GZTRC/gztrc.js
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，作者 Daoguan-king）
    //   上游快照 30a1a15（2026-12-01），本校脚本提交 1fe584c（2026-08-23）。
    //
    // 移植改动：
    //   1. 改为 ES5 与 Promise 链；去掉上游 showSingleSelection 选学期弹窗、拾光桥保存回调、toast 提示与控制台日志。
    //   2. 入口守卫零请求拦截：仅允许 gztrc.edu.cn 且端口为 17232（http:/https:，拒绝 17230 旧版教务与无端口页面）；
    //      检查 pathname 与去问号后的 SPA hash 是否含 /login、/authserver、/cas、/sso、/oauth、/pass（不扫 query，放行 ?loginFrom=portal），
    //      并递归检查当前页及可见同源子框架内是否存在可见密码框。
    //   3. 从 document.cookie 读取 user 键（URL 解码 JSON）的 userName 作为同源请求体参数 studentId；
    //      缺失或非法时零请求报错，且严禁将 studentId、userName 或 Cookie 原文写入输出。
    //   4. 并发请求 selectCurrentXnXq（失败或 code 非 200 不阻断）与 selectXnXqListTy（过滤 YYYY-YYYY-S），
    //      优先使用当前学期，否则回落列表最新项，均带有 8 秒 AbortController 超时与 manual 重定向拦截；
    //      再 POST studentCourseSchedule 并仅按白名单提取 semester、items 与 now。
    //
    // 请求清单（均为同源相对路径，credentials: 'include'）：
    //   1. GET  /api/baseInfo/semester/selectCurrentXnXq
    //   2. GET  /api/baseInfo/semester/selectXnXqListTy
    //   3. POST /api/arrange/CourseScheduleAllQuery/studentCourseSchedule

    var HOST = 'gztrc.edu.cn';
    var PORT = '17232';
    var REQUEST_TIMEOUT_MS = 8000;
    var CURRENT_TERM_PATH = '/api/baseInfo/semester/selectCurrentXnXq';
    var TERM_LIST_PATH = '/api/baseInfo/semester/selectXnXqListTy';
    var SCHEDULE_PATH = '/api/arrange/CourseScheduleAllQuery/studentCourseSchedule';
    var TERM_CODE_RE = /^\d{4}-\d{4}-\d$/;
    var COURSE_FIELDS = ['courseName', 'teacherName', 'classroomName', 'time', 'weeks'];

    var WRONG_SITE_MSG = '当前不是铜仁学院新版教务系统页面，请打开铜仁学院教务系统（17232 端口）并登录后再点「提取课表」';
    var LOGIN_PAGE_MSG = '当前页面处于登录状态，请先登录铜仁学院教务系统后再点「提取课表」';
    var NO_USER_COOKIE_MSG = '没有检测到登录状态，请先登录铜仁学院教务系统后再点「提取课表」';
    var SESSION_EXPIRED_MSG = '登录状态可能已失效，请重新登录铜仁学院教务系统后再点「提取课表」';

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
        if (!el || el.nodeType !== 1 || !el.getClientRects || el.getClientRects().length === 0) return false;
        if (el.tagName === 'IFRAME' || el.tagName === 'FRAME') {
            if (el.getBoundingClientRect) {
                var box = el.getBoundingClientRect();
                if (!box || box.width <= 0 || box.height <= 0) return false;
            }
        }
        var cur = el;
        while (cur && cur.nodeType === 1) {
            if (cur.hasAttribute && (cur.hasAttribute('hidden') || String(cur.getAttribute('aria-hidden') || '').toLowerCase() === 'true')) {
                return false;
            }
            var styleFn = (win && typeof win.getComputedStyle === 'function')
                ? win.getComputedStyle
                : (typeof window.getComputedStyle === 'function' ? window.getComputedStyle : null);
            if (styleFn) {
                try {
                    var st = styleFn(cur);
                    if (st && (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0')) {
                        return false;
                    }
                } catch (e) { /* 忽略样式读取异常 */ }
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
        var hNoSharp = h.replace(/^#/, '');
        var targets = [p, hNoSharp];
        for (var i = 0; i < targets.length; i++) {
            var s = targets[i];
            if (s.indexOf('/login') >= 0 ||
                s.indexOf('/authserver') >= 0 ||
                s.indexOf('/cas') >= 0 ||
                s.indexOf('/sso') >= 0 ||
                s.indexOf('/oauth') >= 0 ||
                s.indexOf('/pass') >= 0) {
                return true;
            }
        }
        return /^(?:login|authserver|cas|sso|oauth|pass)(?:\/|$|[._-])/.test(hNoSharp);
    }

    function checkEntryGuard() {
        var loc = window.location || {};
        var host = String(loc.hostname || '').toLowerCase();
        var port = String(loc.port || '');
        var proto = String(loc.protocol || '').toLowerCase();
        if (host !== HOST || port !== PORT || (proto !== 'http:' && proto !== 'https:')) {
            throw new Error(WRONG_SITE_MSG);
        }
        if (isLoginRoute(loc.pathname, loc.hash) || hasVisiblePassword(window.document, window, 0)) {
            throw new Error(LOGIN_PAGE_MSG);
        }
    }

    function readStudentIdFromCookie() {
        var raw = '';
        try {
            raw = String(document.cookie || '');
        } catch (e) {
            return '';
        }
        var parts = raw.split(';');
        for (var i = 0; i < parts.length; i++) {
            var entry = parts[i].replace(/^\s+|\s+$/g, '');
            if (entry.indexOf('user=') === 0) {
                var encoded = entry.substring(5);
                try {
                    var parsed = JSON.parse(decodeURIComponent(encoded));
                    if (parsed && typeof parsed === 'object') {
                        var uname = text(parsed.userName);
                        if (uname) return uname;
                    }
                } catch (e) {
                    return '';
                }
            }
        }
        return '';
    }

    function requestJson(path, method, bodyObj) {
        var controller = typeof AbortController === 'function' ? new AbortController() : null;
        var headers = {
            'Accept': 'application/json, text/plain, */*'
        };
        var options = {
            method: method,
            credentials: 'include',
            cache: 'no-store',
            redirect: 'manual',
            headers: headers
        };
        if (controller) options.signal = controller.signal;
        if (bodyObj !== undefined && bodyObj !== null) {
            headers['Content-Type'] = 'application/json';
            options.body = JSON.stringify(bodyObj);
        }

        return new Promise(function (resolve, reject) {
            var settled = false;
            var timer = setTimeout(function () {
                if (settled) return;
                settled = true;
                if (controller) {
                    try { controller.abort(); } catch (e) { /* 忽略中止异常 */ }
                }
                reject(new Error('读取课表超时，请确认网络和登录状态后重试'));
            }, REQUEST_TIMEOUT_MS);

            function finish(fn, value) {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                fn(value);
            }

            fetch(path, options).then(function (response) {
                if (response.type === 'opaqueredirect') {
                    finish(reject, new Error(SESSION_EXPIRED_MSG));
                    return;
                }
                if (!response.ok) {
                    finish(reject, new Error('教务系统返回错误（代码 ' + response.status + '），请重新登录或稍后重试'));
                    return;
                }
                response.text().then(function (raw) {
                    var trimmed = String(raw || '').replace(/^\s+|\s+$/g, '');
                    if (!trimmed || trimmed.charAt(0) === '<') {
                        finish(reject, new Error(SESSION_EXPIRED_MSG));
                        return;
                    }
                    var payload;
                    try {
                        payload = JSON.parse(trimmed);
                    } catch (e) {
                        finish(reject, new Error('教务系统没有返回可读取的课表数据，请重新登录后再试'));
                        return;
                    }
                    if (!payload || typeof payload !== 'object') {
                        finish(reject, new Error('教务系统返回的课表数据格式异常，请重新登录后再试'));
                        return;
                    }
                    var codeStr = (payload.code !== undefined && payload.code !== null) ? text(payload.code) : '';
                    if (codeStr !== '200') {
                        if (codeStr === '401' || codeStr === '403') {
                            finish(reject, new Error(SESSION_EXPIRED_MSG));
                            return;
                        }
                        if (codeStr) {
                            finish(reject, new Error('教务系统返回错误（代码 ' + codeStr + '），请重新登录或稍后重试'));
                            return;
                        }
                        finish(reject, new Error('教务系统返回的课表数据格式异常，请重新登录后再试'));
                        return;
                    }
                    finish(resolve, payload);
                }, function () {
                    finish(reject, new Error('教务系统没有返回可读取的课表数据，请稍后重试'));
                });
            }, function () {
                finish(reject, new Error('连不上教务系统，请确认网络畅通并已登录铜仁学院教务系统后重试'));
            });
        });
    }

    function pickScheduleItems(list) {
        var out = [];
        for (var i = 0; i < list.length; i++) {
            var item = list[i];
            if (!item || typeof item !== 'object') continue;
            var weekCode = (item.week && typeof item.week === 'object' && item.week.weekCode !== undefined)
                ? item.week.weekCode
                : null;
            var rawCourses = Array.isArray(item.courseList) ? item.courseList : [];
            var courses = [];
            for (var j = 0; j < rawCourses.length; j++) {
                var src = rawCourses[j];
                if (!src || typeof src !== 'object') continue;
                var dst = {};
                for (var k = 0; k < COURSE_FIELDS.length; k++) {
                    var field = COURSE_FIELDS[k];
                    if (Object.prototype.hasOwnProperty.call(src, field) && src[field] !== undefined) {
                        dst[field] = src[field];
                    }
                }
                courses.push(dst);
            }
            out.push({
                weekCode: weekCode,
                courses: courses
            });
        }
        return out;
    }

    function selectLatestSemester(list) {
        var best = '';
        for (var i = 0; i < list.length; i++) {
            var code = text(list[i]);
            if (!TERM_CODE_RE.test(code)) continue;
            if (!best || code >= best) {
                best = code;
            }
        }
        return best;
    }

    checkEntryGuard();
    var studentId = readStudentIdFromCookie();
    if (!studentId) {
        throw new Error(NO_USER_COOKIE_MSG);
    }

    var today = localTodayIso(new Date());

    var currentPromise = requestJson(CURRENT_TERM_PATH, 'GET', null).then(function (payload) {
        var d = payload && payload.data && typeof payload.data === 'object' ? payload.data : null;
        if (!d) return { failed: true, code: '', ksrq: '' };
        var code = text(d.semester);
        var ksrq = text(d.ksrq);
        if (!TERM_CODE_RE.test(code)) return { failed: true, code: '', ksrq: ksrq };
        return { failed: false, code: code, ksrq: ksrq };
    }, function () {
        return { failed: true, code: '', ksrq: '' };
    });

    var listPromise = requestJson(TERM_LIST_PATH, 'GET', null).then(function (payload) {
        var arr = payload && Array.isArray(payload.data) ? payload.data : [];
        return { failed: false, latest: selectLatestSemester(arr), error: null };
    }, function (err) {
        return { failed: true, latest: '', error: err };
    });

    return Promise.all([currentPromise, listPromise]).then(function (results) {
        var cur = results[0];
        var lst = results[1];
        var chosenCode = '';
        var chosenKsrq = '';
        var chosenSource = '';

        if (!cur.failed && cur.code) {
            chosenCode = cur.code;
            chosenKsrq = cur.ksrq;
            chosenSource = 'current';
        } else if (lst.latest) {
            chosenCode = lst.latest;
            chosenKsrq = '';
            chosenSource = 'list';
        } else {
            if (lst.error) throw lst.error;
            throw new Error('没有找到可用的学期信息，请确认已登录铜仁学院教务系统后再试');
        }

        var weeksArg = [];
        for (var w = 1; w <= 25; w++) weeksArg.push(w);

        return requestJson(SCHEDULE_PATH, 'POST', {
            semester: chosenCode,
            weeks: weeksArg,
            studentId: studentId,
            querySource: 'single',
            oddOrDouble: 1,
            startWeek: '1',
            stopWeek: '25'
        }).then(function (schedulePayload) {
            if (!Array.isArray(schedulePayload.data)) {
                throw new Error('教务系统返回的课表数据格式异常，请重新登录后再试');
            }
            return JSON.stringify({
                semester: {
                    code: chosenCode,
                    ksrq: chosenKsrq,
                    source: chosenSource
                },
                items: pickScheduleItems(schedulePayload.data),
                now: today
            });
        });
    });
})()
