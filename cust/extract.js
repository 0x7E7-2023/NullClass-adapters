(function () {
    // 长春理工大学（朝阳校区）融合课表 kbpro 适配器 —— 第一步：只取数。
    //
    // 移植自 shiguang_warehouse 的 CUST/cust_chaoyang.js
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，作者 itdong）
    //   上游快照 30a1a15（2026-12-01），本校脚本提交 b8c3b4b（2026-10-13）。
    //
    // 移植改动：
    //   1. ES6 改为 ES5 与 Promise 链；彻底去掉 window.location.replace 自动跳转、setTimeout 延迟、
    //      shiguangBridge 保存回调、showToast 与控制台日志。
    //   2. 入口守卫零请求拦截：仅放行 kbpro.cust.edu.cn 与标准端口（空端口/80/443，http/https）；
    //      拒绝 pathname 与去问号后的 SPA hash 含 /login、/authserver、/cas、/sso、/oauth、/pass
    //      （不扫 query，放行 ?loginFrom=portal），并递归检查当前页及可见同源子框架内是否存在可见密码框。
    //   3. 依次向同源相对路径发起带 8 秒 AbortController 超时与 manual 重定向拦截的 GET 请求：
    //      /Schedule/scheduleInfo 可选降级（401/403/HTML 登录页/opaqueredirect 立即报登录失效，
    //      其余错误记 infoFailed: true 后继续抓取课表）；/Schedule/getSchedulejson 必选并校验数组。
    //   4. 仅按白名单提取 info（termName、schoolStartTime、weekNum、dateList[].weekOrder）、
    //      items（11 项排课与时段边界）及本地日期 now（yyyy-MM-dd），丢弃其余与潜在个人信息。
    //
    // 请求清单（均为同源相对路径，credentials: 'include'）：
    //   1. GET /Schedule/scheduleInfo      读取学期名称、开学日期、当前周与周次列表（可选降级）
    //   2. GET /Schedule/getSchedulejson   读取朝阳校区融合课表课程明细（必选）

    var HOST = 'kbpro.cust.edu.cn';
    var REQUEST_TIMEOUT_MS = 8000;
    var INFO_PATH = '/Schedule/scheduleInfo';
    var SCHEDULE_PATH = '/Schedule/getSchedulejson';
    var ITEM_FIELDS = [
        'courseName', 'teacherName', 'campus', 'buildingName', 'classroomName',
        'dayOfWeek', 'beginSection', 'endSection', 'weekDescription', 'beginTime', 'endTime'
    ];

    var WRONG_SITE_MSG = '当前不是长春理工大学朝阳校区课表页面，请打开长春理工大学融合课表页面并登录后再点「提取课表」';
    var LOGIN_PAGE_MSG = '当前页面处于登录状态，请先登录长春理工大学融合课表后再点「提取课表」';
    var SESSION_EXPIRED_MSG = '登录状态可能已失效，请重新登录长春理工大学融合课表后再点「提取课表」';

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

    function hasOwn(obj, key) {
        return Object.prototype.hasOwnProperty.call(obj, key);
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
        if (host !== HOST || (port !== '' && port !== '80' && port !== '443') || (proto !== 'http:' && proto !== 'https:')) {
            throw new Error(WRONG_SITE_MSG);
        }
        if (isLoginRoute(loc.pathname, loc.hash) || hasVisiblePassword(window.document, window, 0)) {
            throw new Error(LOGIN_PAGE_MSG);
        }
    }

    function requestJson(path) {
        var controller = typeof AbortController === 'function' ? new AbortController() : null;
        var options = {
            method: 'GET',
            credentials: 'include',
            cache: 'no-store',
            redirect: 'manual',
            headers: {
                'Accept': 'application/json, text/plain, */*',
                'Cache-Control': 'no-cache',
                'Pragma': 'no-cache'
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
                var timeoutErr = new Error('读取课表超时，请确认网络和登录状态后重试');
                timeoutErr.ncKind = 'timeout';
                reject(timeoutErr);
            }, REQUEST_TIMEOUT_MS);

            function finish(fn, value) {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                fn(value);
            }

            fetch(path, options).then(function (response) {
                if (response.type === 'opaqueredirect') {
                    var redirErr = new Error(SESSION_EXPIRED_MSG);
                    redirErr.ncKind = 'auth';
                    finish(reject, redirErr);
                    return;
                }
                if (response.status === 401 || response.status === 403) {
                    var authErr = new Error(SESSION_EXPIRED_MSG);
                    authErr.ncKind = 'auth';
                    finish(reject, authErr);
                    return;
                }
                if (!response.ok) {
                    var statusErr = new Error('教务系统返回错误（代码 ' + response.status + '），请重新登录或稍后重试');
                    statusErr.ncKind = 'http';
                    finish(reject, statusErr);
                    return;
                }
                response.text().then(function (raw) {
                    var trimmed = String(raw || '').replace(/^\s+|\s+$/g, '');
                    if (!trimmed || trimmed.charAt(0) === '<') {
                        var htmlErr = new Error(SESSION_EXPIRED_MSG);
                        htmlErr.ncKind = 'auth';
                        finish(reject, htmlErr);
                        return;
                    }
                    var payload;
                    try {
                        payload = JSON.parse(trimmed);
                    } catch (e) {
                        var parseErr = new Error('教务系统没有返回可读取的课表数据，请重新登录后再试');
                        parseErr.ncKind = 'nonjson';
                        finish(reject, parseErr);
                        return;
                    }
                    finish(resolve, payload);
                }, function () {
                    var readErr = new Error('教务系统没有返回可读取的课表数据，请稍后重试');
                    readErr.ncKind = 'read';
                    finish(reject, readErr);
                });
            }, function () {
                var netErr = new Error('连不上教务系统，请确认网络畅通并已登录长春理工大学融合课表后重试');
                netErr.ncKind = 'network';
                finish(reject, netErr);
            });
        });
    }

    function pickScheduleInfo(raw) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
            return null;
        }
        var out = {};
        if (hasOwn(raw, 'termName') && raw.termName !== undefined) out.termName = raw.termName;
        if (hasOwn(raw, 'schoolStartTime') && raw.schoolStartTime !== undefined) out.schoolStartTime = raw.schoolStartTime;
        if (hasOwn(raw, 'weekNum') && raw.weekNum !== undefined) out.weekNum = raw.weekNum;
        if (Array.isArray(raw.dateList)) {
            var dates = [];
            for (var i = 0; i < raw.dateList.length; i++) {
                var entry = raw.dateList[i];
                if (entry && typeof entry === 'object' && hasOwn(entry, 'weekOrder') && entry.weekOrder !== undefined) {
                    dates.push({ weekOrder: entry.weekOrder });
                }
            }
            out.dateList = dates;
        }
        return out;
    }

    function pickScheduleItems(list) {
        var out = [];
        for (var i = 0; i < list.length; i++) {
            var src = list[i];
            if (!src || typeof src !== 'object') continue;
            var dst = {};
            for (var k = 0; k < ITEM_FIELDS.length; k++) {
                var field = ITEM_FIELDS[k];
                if (hasOwn(src, field) && src[field] !== undefined) {
                    dst[field] = src[field];
                }
            }
            out.push(dst);
        }
        return out;
    }

    checkEntryGuard();
    var today = localTodayIso(new Date());

    return requestJson(INFO_PATH).then(function (rawInfo) {
        var pickedInfo = pickScheduleInfo(rawInfo);
        if (!pickedInfo) {
            return { infoFailed: true, info: null };
        }
        return { infoFailed: false, info: pickedInfo };
    }, function (err) {
        if (err && err.ncKind === 'auth') {
            throw err;
        }
        return { infoFailed: true, info: null };
    }).then(function (infoWrap) {
        return requestJson(SCHEDULE_PATH).then(function (rawSchedule) {
            if (!Array.isArray(rawSchedule)) {
                throw new Error('教务系统返回的课表数据格式异常，请重新登录后再试');
            }
            return JSON.stringify({
                infoFailed: infoWrap.infoFailed,
                info: infoWrap.info,
                items: pickScheduleItems(rawSchedule),
                now: today
            });
        });
    });
})()
