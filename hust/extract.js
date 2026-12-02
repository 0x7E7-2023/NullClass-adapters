(function () {
    // 华中科技大学 HUB 系统课表适配器 —— 第一步：只取数。
    //
    // 移植自 shiguang_warehouse 的 HUST/hust.js
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，作者 Lucas04-nhr）
    //   上游快照 30a1a15（2026-12-01 拉取），本校脚本提交 1fe584c（2026-08-23）。
    //
    // 移植改动：
    //   1. ES6 改为 ES5 与 Promise 链；去掉上游拾光桥保存回调、选学期弹窗、toast 与任务完成通知，改为输出白名单数据。
    //   2. 入口守卫零请求：校验主机 mhub.hust.edu.cn、空端口、http/https 协议；拒绝 pathname 或去问号后的 SPA hash
    //      含 /login、/authserver、/cas、/pass 登录路径片段（不扫 query，放行 ?loginFrom=portal），
    //      并拒绝当前页及可见同源 iframe 中存在可见密码框的页面。
    //   3. 自动按当前日期套用上游 getDefaultTerm 规则计算当前学年学期与 kcbxqh 参数（1 月归上一学年秋季，2 至 7 月为春季），
    //      向同源相对路径 /LsController/findNameCourse 发起单次 GET 请求并加 8 秒 AbortController 超时与 manual 重定向拦截。
    //   4. 对非 2xx、空响应或尖括号开头页面、非法数据及 code 非 200 返回大白话提示；仅按白名单提取 KCMC 与 tr 时段 7 项。
    //
    // 请求清单（仅 1 次同源 GET，credentials: 'include'）：
    //   GET /LsController/findNameCourse?kcbxqh=<termCode>    读取当前学期全部课程与 tr 时段列表

    var HOST = 'mhub.hust.edu.cn';
    var API_PATH = '/LsController/findNameCourse';
    var REQUEST_TIMEOUT_MS = 8000;
    var SLOT_FIELDS = ['XQS', 'QSJC', 'JSJC', 'QSZC', 'JSZC', 'XM', 'JSMC'];
    var LOGIN_HINT = '请打开华中科技大学 HUB 系统并登录后再点「提取课表」';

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
                s.indexOf('/pass') >= 0 ||
                /^#\/?(login|authserver|cas|pass)(?:\/|$|\.)/.test(s)) {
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
        if (host !== HOST || port !== '' || (proto !== 'http:' && proto !== 'https:')) {
            throw new Error('当前不是华中科技大学 HUB 系统页面，' + LOGIN_HINT);
        }
        if (isLoginRoute(loc.pathname, loc.hash) || hasVisiblePassword(window.document, window, 0)) {
            throw new Error('当前页面处于登录状态，' + LOGIN_HINT);
        }
    }

    function getDefaultTerm(now) {
        var year = now.getFullYear();
        var month = now.getMonth();
        var academicYear = month === 0 ? year - 1 : year;
        var semester = (month >= 1 && month <= 6) ? 2 : 1;
        return {
            academicYear: academicYear,
            semester: semester,
            termCode: String(academicYear) + String(semester)
        };
    }

    function pickCourses(list) {
        var out = [];
        for (var i = 0; i < list.length; i++) {
            var item = list[i];
            if (!item || typeof item !== 'object') continue;
            var dst = {};
            if (Object.prototype.hasOwnProperty.call(item, 'KCMC') && item.KCMC !== undefined) {
                dst.KCMC = item.KCMC;
            }
            if (Array.isArray(item.tr)) {
                var slots = [];
                for (var j = 0; j < item.tr.length; j++) {
                    var srcSlot = item.tr[j];
                    if (!srcSlot || typeof srcSlot !== 'object') continue;
                    var dstSlot = {};
                    for (var k = 0; k < SLOT_FIELDS.length; k++) {
                        var field = SLOT_FIELDS[k];
                        if (Object.prototype.hasOwnProperty.call(srcSlot, field) && srcSlot[field] !== undefined) {
                            dstSlot[field] = srcSlot[field];
                        }
                    }
                    slots.push(dstSlot);
                }
                dst.tr = slots;
            }
            out.push(dst);
        }
        return out;
    }

    function fetchCourses(termCode) {
        var url = API_PATH + '?kcbxqh=' + encodeURIComponent(termCode);
        var controller = typeof AbortController === 'function' ? new AbortController() : null;
        var options = {
            method: 'GET',
            credentials: 'include',
            redirect: 'manual',
            headers: {
                'Accept': 'application/json, text/plain, */*'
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
                reject(new Error('读取课表超时，请确认网络和登录状态后重试'));
            }, REQUEST_TIMEOUT_MS);

            function finish(fn, value) {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                fn(value);
            }

            fetch(url, options).then(function (response) {
                if (response.type === 'opaqueredirect') {
                    finish(reject, new Error('登录状态可能已失效，请重新登录华中科技大学 HUB 系统后再点「提取课表」'));
                    return;
                }
                if (!response.ok) {
                    finish(reject, new Error('教务系统返回错误（代码 ' + response.status + '），请重新登录或稍后重试'));
                    return;
                }
                response.text().then(function (raw) {
                    var trimmed = String(raw || '').replace(/^\s+|\s+$/g, '');
                    if (!trimmed || trimmed.charAt(0) === '<') {
                        finish(reject, new Error('登录状态可能已失效，没有读到课表数据，请重新登录华中科技大学 HUB 系统后再点「提取课表」'));
                        return;
                    }
                    var payload;
                    try {
                        payload = JSON.parse(trimmed);
                    } catch (e) {
                        finish(reject, new Error('教务系统没有返回可读取的课表数据，请重新登录后再试'));
                        return;
                    }
                    if (!payload || typeof payload !== 'object' || String(payload.code) !== '200' || !Array.isArray(payload.data)) {
                        var codeText = (payload && payload.code !== undefined && payload.code !== null) ? text(payload.code) : '';
                        if (codeText === '401' || codeText === '403') {
                            finish(reject, new Error('登录状态可能已失效，请重新登录华中科技大学 HUB 系统后再点「提取课表」'));
                            return;
                        }
                        if (codeText && codeText !== '200') {
                            finish(reject, new Error('教务系统返回错误（代码 ' + codeText + '），请重新登录或稍后重试'));
                            return;
                        }
                        finish(reject, new Error('教务系统返回的课表数据格式异常，请重新登录后再试'));
                        return;
                    }
                    finish(resolve, pickCourses(payload.data));
                }, function () {
                    finish(reject, new Error('教务系统没有返回可读取的课表数据，请稍后重试'));
                });
            }, function () {
                finish(reject, new Error('连不上教务系统，请确认网络畅通并已登录华中科技大学 HUB 系统后重试'));
            });
        });
    }

    checkEntryGuard();
    var now = new Date();
    var term = getDefaultTerm(now);
    var today = localTodayIso(now);

    return fetchCourses(term.termCode).then(function (courses) {
        return JSON.stringify({
            academicYear: term.academicYear,
            semester: term.semester,
            termCode: term.termCode,
            today: today,
            courses: courses
        });
    });
})()
