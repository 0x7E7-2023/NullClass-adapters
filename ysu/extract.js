(function () {
    // 燕山大学（研究生）管理系统课表提取 —— 第一步：只取数。
    //
    // 移植自 shiguang_warehouse 的 YSU/ysu_yjs.js
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，作者 Haooz）
    //   上游快照 30a1a15（2026-12-01），本校脚本提交 4142b75（2026-10-07）。
    //
    // 移植改动：
    //   1. 改为 ES5 与 Promise 链；去掉上游 promptUserToStart、showSingleSelection 选学期弹窗、
    //      saveImportedCourses、savePresetTimeSlots、showToast 与 notifyTaskCompletion。
    //   2. 入口守卫零请求拦截：仅放行 yjsxt.ysu.edu.cn 与标准端口（空、80、443，允许 http/https）；
    //      拒绝 cer.ysu.edu.cn 统一认证页及其他主机；校验 pathname 与去问号后的 SPA hash 是否含
    //      /login、/authserver、/cas、/sso、/oauth、/pass（不扫 query，放行 ?loginFrom=portal），
    //      并递归检查当前页及可见同源子框架内是否存在可见密码框。
    //   3. 按 cookie(satoken) -> localStorage('satoken') -> sessionStorage('satoken') 顺序读取令牌，
    //      仅留作局部变量用于同源请求头 token，绝不写入输出或错误文案；缺失时零请求报错。
    //   4. 按当前日期推算 inferredTerm（9-12 月 Y-(Y+1)-1，1 月 (Y-1)-Y-1，2-8 月 (Y-1)-Y-2），
    //      先后请求 setting/current 与 table/byStudent（均为 8 秒 AbortController 超时与 manual 重定向拦截）：
    //      setting/current 对 401/403/HTML/opaqueredirect 必阻断，其它非 2xx 或缺失结构时容错降级；
    //      byStudent 仅按白名单提取 courseName、classTimeRange、teachers 与 classroomName。
    //
    // 请求清单（均为 yjsxt.ysu.edu.cn 同源相对路径 GET，credentials: 'include'，头含 token）：
    //   1. GET /api/schedule/class/setting/current?yearTerm=<inferredTerm>
    //   2. GET /api/schedule/table/byStudent?page=0&size=200&t=<timestamp>&yearTerm=<selectedTerm>

    var HOST = 'yjsxt.ysu.edu.cn';
    var SETTING_PATH = '/api/schedule/class/setting/current';
    var SCHEDULE_PATH = '/api/schedule/table/byStudent';
    var REQUEST_TIMEOUT_MS = 8000;

    var WRONG_SITE_MSG = '当前不是燕山大学研究生管理系统页面，请先登录燕山大学研究生管理系统后再点「提取课表」';
    var LOGIN_PAGE_MSG = '当前页面处于登录状态，请先登录燕山大学研究生管理系统后再点「提取课表」';
    var NO_TOKEN_MSG = '没有检测到登录状态，请先登录燕山大学研究生管理系统后再点「提取课表」';
    var SESSION_EXPIRED_MSG = '登录状态可能已失效，请重新登录燕山大学研究生管理系统后再点「提取课表」';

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
        var portOk = port === '' || port === '80' || port === '443';
        if (host !== HOST || !portOk || (proto !== 'http:' && proto !== 'https:')) {
            throw new Error(WRONG_SITE_MSG);
        }
        if (isLoginRoute(loc.pathname, loc.hash) || hasVisiblePassword(window.document, window, 0)) {
            throw new Error(LOGIN_PAGE_MSG);
        }
    }

    function getSatoken() {
        var rawCookie = '';
        try {
            rawCookie = String(document.cookie || '');
        } catch (e) {
            rawCookie = '';
        }
        if (rawCookie) {
            var parts = rawCookie.split(';');
            for (var i = 0; i < parts.length; i++) {
                var entry = parts[i].replace(/^\s+|\s+$/g, '');
                if (entry.indexOf('satoken=') === 0) {
                    var val = entry.substring(8);
                    if (val) {
                        try {
                            var decoded = text(decodeURIComponent(val));
                            if (decoded) return decoded;
                        } catch (e) {
                            var fallback = text(val);
                            if (fallback) return fallback;
                        }
                    }
                }
            }
        }
        try {
            var lsVal = text(window.localStorage && window.localStorage.getItem('satoken'));
            if (lsVal) return lsVal;
        } catch (e) { /* 忽略存储读取异常 */ }
        try {
            var ssVal = text(window.sessionStorage && window.sessionStorage.getItem('satoken'));
            if (ssVal) return ssVal;
        } catch (e) { /* 忽略存储读取异常 */ }
        return '';
    }

    function inferYearTerm(now) {
        var year = now.getFullYear();
        var month = now.getMonth() + 1;
        if (month >= 9) return year + '-' + (year + 1) + '-1';
        if (month <= 1) return (year - 1) + '-' + year + '-1';
        return (year - 1) + '-' + year + '-2';
    }

    function extractHhmm(value) {
        if (value === null || value === undefined) return '';
        var s = text(value);
        if (!s) return '';
        if (/^\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2}/.test(s)) {
            return s.slice(11, 16);
        }
        return s;
    }

    function pickTimeSlots(list) {
        var out = [];
        for (var i = 0; i < list.length; i++) {
            var item = list[i];
            if (!item || typeof item !== 'object') continue;
            var startVal = '';
            var endVal = '';
            if (Array.isArray(item.lessonTime) && item.lessonTime.length >= 2) {
                startVal = extractHhmm(item.lessonTime[0]);
                endVal = extractHhmm(item.lessonTime[1]);
            } else {
                startVal = extractHhmm(item.startTime);
                endVal = extractHhmm(item.endTime);
            }
            out.push({
                lessonNumber: item.lessonNumber,
                startTime: startVal,
                endTime: endVal
            });
        }
        return out;
    }

    function pickCourseItems(list) {
        var out = [];
        for (var i = 0; i < list.length; i++) {
            var item = list[i];
            if (!item || typeof item !== 'object') continue;
            var dst = {};
            if (Object.prototype.hasOwnProperty.call(item, 'courseName') && item.courseName !== undefined) {
                dst.courseName = item.courseName;
            }
            if (Object.prototype.hasOwnProperty.call(item, 'classTimeRange') && item.classTimeRange !== undefined) {
                dst.classTimeRange = item.classTimeRange;
            }
            var rawTeachers = Array.isArray(item.courseTeacher)
                ? item.courseTeacher
                : (Array.isArray(item.teachers) ? item.teachers : []);
            var teacherNames = [];
            for (var t = 0; t < rawTeachers.length; t++) {
                var tItem = rawTeachers[t];
                if (typeof tItem === 'string') {
                    teacherNames.push(tItem);
                } else if (tItem && typeof tItem === 'object' && tItem.name !== undefined && tItem.name !== null) {
                    teacherNames.push(String(tItem.name));
                }
            }
            dst.teachers = teacherNames;
            if (Object.prototype.hasOwnProperty.call(item, 'classroomName') && item.classroomName !== undefined) {
                dst.classroomName = item.classroomName;
            }
            out.push(dst);
        }
        return out;
    }

    function fetchRawGet(url, token) {
        var controller = typeof AbortController === 'function' ? new AbortController() : null;
        var options = {
            method: 'GET',
            credentials: 'include',
            cache: 'no-store',
            redirect: 'manual',
            headers: {
                'Accept': 'application/json, text/plain, */*',
                'token': token
            }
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
                reject({ kind: 'timeout' });
            }, REQUEST_TIMEOUT_MS);

            function finish(fn, value) {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                fn(value);
            }

            fetch(url, options).then(function (response) {
                if (response.type === 'opaqueredirect') {
                    finish(reject, { kind: 'auth' });
                    return;
                }
                if (response.status === 401 || response.status === 403) {
                    finish(reject, { kind: 'auth' });
                    return;
                }
                response.text().then(function (raw) {
                    var trimmed = String(raw || '').replace(/^\s+|\s+$/g, '');
                    if (trimmed.charAt(0) === '<') {
                        finish(reject, { kind: 'auth' });
                        return;
                    }
                    if (!response.ok) {
                        finish(reject, { kind: 'http', status: response.status });
                        return;
                    }
                    if (!trimmed) {
                        finish(reject, { kind: 'empty' });
                        return;
                    }
                    var payload;
                    try {
                        payload = JSON.parse(trimmed);
                    } catch (e) {
                        finish(reject, { kind: 'bad_json' });
                        return;
                    }
                    if (!payload || typeof payload !== 'object') {
                        finish(reject, { kind: 'bad_shape' });
                        return;
                    }
                    var codeStr = (payload.code !== undefined && payload.code !== null) ? text(payload.code) : '';
                    if (codeStr === '401' || codeStr === '403') {
                        finish(reject, { kind: 'auth' });
                        return;
                    }
                    finish(resolve, payload);
                }, function () {
                    finish(reject, { kind: 'read_fail' });
                });
            }, function () {
                finish(reject, { kind: 'network' });
            });
        });
    }

    function toUserError(err) {
        if (!err || typeof err !== 'object') {
            return new Error('读取课表失败，请稍后重试');
        }
        if (err.kind === 'auth') return new Error(SESSION_EXPIRED_MSG);
        if (err.kind === 'timeout') return new Error('读取课表超时，请确认网络和登录状态后重试');
        if (err.kind === 'http') return new Error('教务系统返回错误（代码 ' + err.status + '），请重新登录或稍后重试');
        if (err.kind === 'empty') return new Error(SESSION_EXPIRED_MSG);
        if (err.kind === 'bad_json' || err.kind === 'read_fail') {
            return new Error('教务系统没有返回可读取的课表数据，请重新登录后再试');
        }
        if (err.kind === 'bad_shape') {
            return new Error('教务系统返回的课表数据格式异常，请重新登录后再试');
        }
        if (err.kind === 'code') {
            return new Error('教务系统返回错误（代码 ' + err.code + '），请重新登录或稍后重试');
        }
        if (err.kind === 'network') {
            return new Error('连不上教务系统，请确认网络畅通并已登录燕山大学研究生管理系统后重试');
        }
        return err instanceof Error ? err : new Error('读取课表失败，请稍后重试');
    }

    function fetchSetting(inferredTerm, token) {
        var url = SETTING_PATH + '?yearTerm=' + encodeURIComponent(inferredTerm);
        return fetchRawGet(url, token).then(function (payload) {
            var d = payload && payload.data && typeof payload.data === 'object' ? payload.data : null;
            var hasYearTerm = !!(d && Array.isArray(d.yearTerm));
            var hasLessonConfig = !!(d && Array.isArray(d.lessonConfig));
            var terms = [];
            if (hasYearTerm) {
                for (var i = 0; i < d.yearTerm.length; i++) {
                    var t = text(d.yearTerm[i]);
                    if (t) terms.push(t);
                }
            }
            var selectedTerm = inferredTerm;
            var hasSelected = false;
            if (terms.length > 0) {
                selectedTerm = terms.indexOf(inferredTerm) >= 0 ? inferredTerm : terms[0];
                hasSelected = true;
            }
            var timeSlots = hasLessonConfig ? pickTimeSlots(d.lessonConfig) : [];
            return {
                selectedTerm: selectedTerm,
                settingFailed: !hasSelected || !hasLessonConfig,
                timeSlots: timeSlots
            };
        }, function (err) {
            if (err && err.kind === 'auth') {
                throw toUserError(err);
            }
            return {
                selectedTerm: inferredTerm,
                settingFailed: true,
                timeSlots: []
            };
        });
    }

    function fetchSchedule(selectedTerm, token) {
        var url = SCHEDULE_PATH + '?page=0&size=200&t=' + Date.now() + '&yearTerm=' + encodeURIComponent(selectedTerm);
        return fetchRawGet(url, token).then(function (payload) {
            if (!Array.isArray(payload.data)) {
                var codeStr = (payload.code !== undefined && payload.code !== null) ? text(payload.code) : '';
                if (codeStr && codeStr !== '200' && codeStr !== '0') {
                    throw toUserError({ kind: 'code', code: codeStr });
                }
                throw toUserError({ kind: 'bad_shape' });
            }
            return pickCourseItems(payload.data);
        }, function (err) {
            throw toUserError(err);
        });
    }

    checkEntryGuard();
    var token = getSatoken();
    if (!token) {
        throw new Error(NO_TOKEN_MSG);
    }

    var now = new Date();
    var inferredTerm = inferYearTerm(now);
    var today = localTodayIso(now);

    return fetchSetting(inferredTerm, token).then(function (setting) {
        return fetchSchedule(setting.selectedTerm, token).then(function (items) {
            return JSON.stringify({
                term: setting.selectedTerm,
                inferredTerm: inferredTerm,
                settingFailed: setting.settingFailed,
                timeSlots: setting.timeSlots,
                items: items,
                now: today
            });
        });
    });
})()
