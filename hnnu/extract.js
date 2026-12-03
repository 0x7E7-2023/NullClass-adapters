(function () {
    // 淮南师范学院教务适配器（xxmh.hnnu.edu.cn X-Access-Token 分批 GET 接口）—— 第一步：只取数。
    //
    // 移植自 shiguang_warehouse 的 HNNU/hnnu_01.js（190 行）
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，作者 Haooz）
    //   上游快照 30a1a15（2026-12-01），本校脚本提交 943eac2（2026-09-02）。
    //
    // 移植改动：
    //   1. 改为 ES5 与 Promise 链；去掉上游选学期弹窗、toast 提示与保存桥，改为自动确定学期并输出白名单数据交 parse.js。
    //   2. 入口守卫零请求拦截：仅放行 xxmh.hnnu.edu.cn（http:/https:，标准端口为空、80 或 443），
    //      拒绝登录路径（只查 pathname 与去问号后的 SPA hash，放行 ?loginFrom=portal）及当前页或可见同源子框架内的可见密码框；
    //      读取 localStorage('token')（去首尾引号与空白），缺失时零请求报登录提示，token 仅作请求头局部变量绝不外泄。
    //   3. 同源 GET /zhxyApi/term/rhptTerm/get/nowTerm 必选获取 schoolYearKey、nowDate 与可选 termCode；
    //      若无合法 termCode（autumn/spring）则按 nowDate（兜底本机日期）推算并标 termCodeInferred: true。
    //   4. 对第 1..20 周并发分批请求 GET /zhxyApi/workhall/api/weeklySchedule（每批 3 并发、单请求 8 秒 AbortController 超时、总截止 20 秒），
    //      429/5xx 且余量超 5 秒重试 1 次；401/403/HTML/opaqueredirect 立刻报错中止；记录 failedWeeks，超过 10 周失败报错，否则降级继续。
    //
    // 请求清单（均为 xxmh.hnnu.edu.cn 同源相对路径 GET，credentials: 'include'，头含 X-Access-Token）：
    //   1. GET /zhxyApi/term/rhptTerm/get/nowTerm
    //   2. GET /zhxyApi/workhall/api/weeklySchedule?_t=<ts>&schoolYear=<enc>&termCode=<enc>&count=<1..20>

    var HOST = 'xxmh.hnnu.edu.cn';
    var NOW_TERM_PATH = '/zhxyApi/term/rhptTerm/get/nowTerm';
    var WEEKLY_SCHEDULE_PATH = '/zhxyApi/workhall/api/weeklySchedule';

    var TOTAL_QUERY_WEEKS = 20;
    var BATCH_SIZE = 3;
    var REQUEST_TIMEOUT_MS = 8000;
    var TOTAL_DEADLINE_MS = 20000;
    var RETRY_MIN_REMAINING_MS = 5000;

    var WRONG_SITE_MSG = '当前不是淮南师范学院课表页面，请先登录淮南师范学院门户后再点「提取课表」';
    var LOGIN_PAGE_MSG = '当前打开的是登录页，请先登录淮南师范学院门户后再提取课表';
    var NO_TOKEN_MSG = '没有检测到登录状态，请先登录淮南师范学院门户后再提取课表';
    var SESSION_EXPIRED_MSG = '登录状态可能已失效，请重新登录淮南师范学院门户后再试';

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

    function isElementVisible(el, win) {
        if (!el || el.nodeType !== 1) return false;
        if (!el.getClientRects || el.getClientRects().length === 0) return false;
        if (el.tagName === 'IFRAME' || el.tagName === 'FRAME') {
            if (el.getBoundingClientRect) {
                var box = el.getBoundingClientRect();
                if (!box || box.width <= 0 || box.height <= 0) return false;
            }
        }
        var view = win || window;
        var cur = el;
        while (cur && cur.nodeType === 1) {
            if (cur.hasAttribute && (cur.hasAttribute('hidden') || String(cur.getAttribute('aria-hidden') || '').toLowerCase() === 'true')) {
                return false;
            }
            if (view && typeof view.getComputedStyle === 'function') {
                try {
                    var st = view.getComputedStyle(cur);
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
        if (!doc || !doc.getElementsByTagName || depth > 4) return false;
        var inputs = doc.getElementsByTagName('input');
        for (var i = 0; i < inputs.length; i++) {
            if (String(inputs[i].type || '').toLowerCase() !== 'password') continue;
            if (isElementVisible(inputs[i], win)) return true;
        }
        if (doc.querySelectorAll) {
            var frames = doc.querySelectorAll('iframe, frame');
            for (var f = 0; f < frames.length; f++) {
                if (!isElementVisible(frames[f], win)) continue;
                try {
                    var childDoc = frames[f].contentDocument || (frames[f].contentWindow && frames[f].contentWindow.document);
                    var childWin = frames[f].contentWindow || win;
                    if (childDoc && hasVisiblePassword(childDoc, childWin, depth + 1)) return true;
                } catch (e) { /* 跨域框架跳过 */ }
            }
        }
        return false;
    }

    function isLoginRoute(pathname, hash) {
        var p = String(pathname || '').toLowerCase();
        var h = String(hash || '').toLowerCase().split('?')[0];
        var hNoSharp = h.replace(/^#/, '');
        var re = /\/(?:login|authserver|cas|sso|oauth|pass)(?:\/|$|[._-])/;
        return re.test(p) ||
            re.test(hNoSharp) ||
            /^(?:auth\/)?(?:login|authserver|cas|sso|oauth|pass)(?:\/|$|[._-])/.test(hNoSharp);
    }

    function checkEntryGuard() {
        var loc = window.location || {};
        var doc = window.document;
        var proto = String(loc.protocol || '').toLowerCase();
        var host = String(loc.hostname || '').toLowerCase();
        var port = String(loc.port || '');
        if ((proto !== 'http:' && proto !== 'https:') ||
            host !== HOST ||
            (port !== '' && port !== '80' && port !== '443')) {
            throw new Error(WRONG_SITE_MSG);
        }
        if (isLoginRoute(loc.pathname, loc.hash) || hasVisiblePassword(doc, window, 0)) {
            throw new Error(LOGIN_PAGE_MSG);
        }
    }

    function readToken() {
        var raw = null;
        try {
            if (window.localStorage && typeof window.localStorage.getItem === 'function') {
                raw = window.localStorage.getItem('token');
            }
        } catch (e) {
            raw = null;
        }
        if (raw === null || raw === undefined) return '';
        var s = String(raw).replace(/^\s+|\s+$/g, '');
        while (s.length >= 2 && ((s.charAt(0) === '"' && s.charAt(s.length - 1) === '"') ||
            (s.charAt(0) === '\'' && s.charAt(s.length - 1) === '\''))) {
            s = s.substring(1, s.length - 1).replace(/^\s+|\s+$/g, '');
        }
        return s;
    }

    function makeError(message, status, authExpired) {
        var err = new Error(message);
        if (status !== undefined) err.status = status;
        if (authExpired) err.authExpired = true;
        return err;
    }

    function apiGet(path, token, label, deadlineMs) {
        var remaining = deadlineMs ? (deadlineMs - Date.now()) : REQUEST_TIMEOUT_MS;
        if (deadlineMs && remaining <= 0) {
            return Promise.reject(makeError(label + '读取超时，请稍后重试', 0, false));
        }
        var timeoutMs = Math.min(REQUEST_TIMEOUT_MS, remaining);
        var controller = typeof AbortController === 'function' ? new AbortController() : null;
        var options = {
            method: 'GET',
            credentials: 'include',
            cache: 'no-store',
            redirect: 'manual',
            headers: {
                'Accept': 'application/json, text/plain, */*',
                'X-Access-Token': token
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
                reject(makeError(label + '读取超时，请确认网络和登录状态后重试', 0, false));
            }, timeoutMs);

            function finish(fn, value) {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                fn(value);
            }

            fetch(path, options).then(function (resp) {
                if (resp.type === 'opaqueredirect') {
                    finish(reject, makeError(SESSION_EXPIRED_MSG, 0, true));
                    return;
                }
                if (resp.status === 401 || resp.status === 403) {
                    finish(reject, makeError(SESSION_EXPIRED_MSG, resp.status, true));
                    return;
                }
                if (!resp.ok) {
                    finish(reject, makeError('教务系统返回错误（代码 ' + resp.status + '），请稍后重试', resp.status, false));
                    return;
                }
                resp.text().then(function (rawText) {
                    var trimmed = text(rawText);
                    if (!trimmed || trimmed.charAt(0) === '<') {
                        finish(reject, makeError(SESSION_EXPIRED_MSG, resp.status, true));
                        return;
                    }
                    var payload;
                    try {
                        payload = JSON.parse(trimmed);
                    } catch (e) {
                        finish(reject, makeError(SESSION_EXPIRED_MSG, resp.status, true));
                        return;
                    }
                    if (payload && typeof payload === 'object') {
                        var codeStr = (payload.code !== undefined && payload.code !== null) ? text(payload.code) : '';
                        if (codeStr === '401' || codeStr === '403') {
                            finish(reject, makeError(SESSION_EXPIRED_MSG, parseInt(codeStr, 10), true));
                            return;
                        }
                    }
                    finish(resolve, payload);
                }, function () {
                    finish(reject, makeError(SESSION_EXPIRED_MSG, resp.status, true));
                });
            }, function () {
                finish(reject, makeError(label + '读取失败：连不上教务系统，请确认网络和登录状态后再试', 0, false));
            }).then(undefined, function (err) {
                finish(reject, err instanceof Error ? err : makeError(label + '读取失败，请稍后重试', 0, false));
            });
        });
    }

    function monthFromDateText(dateText) {
        var s = text(dateText);
        var m = /^[0-9]{4}[-/]([0-9]{1,2})[-/][0-9]{1,2}/.exec(s);
        if (m) {
            var mon = parseInt(m[1], 10);
            if (mon >= 1 && mon <= 12) return mon;
        }
        return new Date().getMonth() + 1;
    }

    function resolveTermCode(rawTermCode, nowDateText) {
        var tc = text(rawTermCode).toLowerCase();
        if (tc === 'autumn' || tc === 'spring') {
            return { termCode: tc, inferred: false };
        }
        var month = monthFromDateText(nowDateText);
        var inferredCode = (month >= 2 && month <= 7) ? 'spring' : 'autumn';
        return { termCode: inferredCode, inferred: true };
    }

    function pickScheduleItem(item, queryWeek) {
        if (!item || typeof item !== 'object') return null;
        return {
            courseName: text(item.courseName),
            teacherName: text(item.teacherName),
            address: text(item.address),
            WEEK: item.WEEK,
            SESSION: item.SESSION,
            continuedSession: item.continuedSession,
            count: text(item.count),
            queryWeek: queryWeek
        };
    }

    checkEntryGuard();
    var token = readToken();
    if (!token) {
        throw new Error(NO_TOKEN_MSG);
    }
    var nowIso = localTodayIso();

    return apiGet(NOW_TERM_PATH, token, '学期信息', 0).then(function (nowTermData) {
        if (!nowTermData || nowTermData.success !== true || !nowTermData.result || typeof nowTermData.result !== 'object') {
            throw new Error('未能获取到学期信息，请重新登录淮南师范学院门户后再试');
        }
        var res = nowTermData.result;
        var schoolYearKey = text(res.schoolYearKey);
        if (!schoolYearKey) {
            throw new Error('未能获取到当前学年信息，请重新登录淮南师范学院门户后再试');
        }
        var nowDate = text(res.nowDate);
        var termChoice = resolveTermCode(res.termCode, nowDate);
        var termCode = termChoice.termCode;
        var termCodeInferred = termChoice.inferred;

        var deadlineMs = Date.now() + TOTAL_DEADLINE_MS;
        var weekResults = [];
        var failedWeeks = [];
        var lastError = '';
        var fatalError = null;

        function fetchOneWeek(wk) {
            function attempt(allowRetry) {
                if (fatalError) return Promise.resolve();
                if (Date.now() >= deadlineMs) {
                    failedWeeks.push(wk);
                    return Promise.resolve();
                }
                var url = WEEKLY_SCHEDULE_PATH +
                    '?_t=' + Date.now() +
                    '&schoolYear=' + encodeURIComponent(schoolYearKey) +
                    '&termCode=' + encodeURIComponent(termCode) +
                    '&count=' + encodeURIComponent(String(wk));

                return apiGet(url, token, '第 ' + wk + ' 周课表', deadlineMs).then(function (wkData) {
                    if (!wkData || wkData.success !== true || !Array.isArray(wkData.result)) {
                        lastError = '教务系统返回的课表数据格式异常，请稍后重试';
                        failedWeeks.push(wk);
                        return;
                    }
                    var picked = [];
                    for (var i = 0; i < wkData.result.length; i++) {
                        var row = pickScheduleItem(wkData.result[i], wk);
                        if (row) picked.push(row);
                    }
                    weekResults.push({ week: wk, rows: picked });
                }, function (err) {
                    if (fatalError) return Promise.reject(fatalError);
                    if (err && err.authExpired) {
                        fatalError = err;
                        return Promise.reject(err);
                    }
                    var retryable = err && (err.status === 429 || err.status >= 500);
                    if (allowRetry && retryable && (deadlineMs - Date.now()) > RETRY_MIN_REMAINING_MS) {
                        return attempt(false);
                    }
                    if (err && err.message) lastError = err.message;
                    failedWeeks.push(wk);
                });
            }
            return attempt(true);
        }

        function runBatch(startWeek) {
            if (fatalError) return Promise.reject(fatalError);
            if (startWeek > TOTAL_QUERY_WEEKS) return Promise.resolve();
            if (Date.now() >= deadlineMs) {
                for (var rem = startWeek; rem <= TOTAL_QUERY_WEEKS; rem++) {
                    failedWeeks.push(rem);
                }
                return Promise.resolve();
            }
            var jobs = [];
            var endWeek = Math.min(TOTAL_QUERY_WEEKS, startWeek + BATCH_SIZE - 1);
            for (var wk = startWeek; wk <= endWeek; wk++) {
                jobs.push(fetchOneWeek(wk));
            }
            return Promise.all(jobs).then(function () {
                return runBatch(endWeek + 1);
            });
        }

        return runBatch(1).then(function () {
            if (fatalError) throw fatalError;

            var failedSeen = {};
            var cleanFailedWeeks = [];
            for (var fi = 0; fi < failedWeeks.length; fi++) {
                var fw = failedWeeks[fi];
                if (!Object.prototype.hasOwnProperty.call(failedSeen, 'w' + fw)) {
                    failedSeen['w' + fw] = true;
                    cleanFailedWeeks.push(fw);
                }
            }
            cleanFailedWeeks.sort(function (a, b) { return a - b; });

            if (cleanFailedWeeks.length > Math.floor(TOTAL_QUERY_WEEKS / 2)) {
                throw new Error(lastError || '多数周次课表读取失败，请稍后重试');
            }

            weekResults.sort(function (a, b) { return a.week - b.week; });
            var seenItems = {};
            var items = [];
            for (var wi = 0; wi < weekResults.length; wi++) {
                var rows = weekResults[wi].rows;
                for (var ri = 0; ri < rows.length; ri++) {
                    var item = rows[ri];
                    var dedupKey = item.count
                        ? JSON.stringify([item.courseName, item.teacherName, item.address, item.WEEK, item.SESSION, item.continuedSession, item.count])
                        : JSON.stringify([item.courseName, item.teacherName, item.address, item.WEEK, item.SESSION, item.continuedSession, item.queryWeek]);
                    if (!Object.prototype.hasOwnProperty.call(seenItems, dedupKey)) {
                        seenItems[dedupKey] = true;
                        items.push(item);
                    }
                }
            }

            return JSON.stringify({
                semester: {
                    schoolYearKey: schoolYearKey,
                    nowDate: nowDate,
                    termCode: termCode,
                    termCodeInferred: termCodeInferred,
                    failedWeeks: cleanFailedWeeks
                },
                items: items,
                now: nowIso
            });
        });
    });
})()
