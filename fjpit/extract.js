(function () {
    // 福建信息职业技术学院教务适配器（福信智慧教务 jw-api.fjpit.com/api 跨源结构化接口）—— 第一步：只取数。
    //
    // 移植自 shiguang_warehouse 的 FJPIT/fjpit_01.js（444 行）
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，作者 Panda君）
    //   上游快照 30a1a15（2026-12-01），本校脚本提交 cc23003（2026-11-20）。
    //
    // 移植改动：
    //   1. 改为 ES5 与 Promise 链；去掉上游 5 分钟轮询等登录、toast 与汇总弹窗，改为白名单原始数据交 parse.js。
    //   2. 入口守卫零请求拦截：校验 jw.fjpit.com 及标准端口（空或 80 或 443，支持 http 与 https），拒绝登录路径
    //      （只查 pathname 与去问号后的 hash，放行 ?loginFrom=portal）及当前页或可见同源子框架内的可见密码框。
    //   3. 从 Vue Pinia 全局状态通过 forEach 遍历读取 accessToken（优先键名含 access 者），绝不写入输出；无令牌零请求报错。
    //   4. 请求 jw-api.fjpit.com/api 携带 ba-token 与 server: 1 等头，单请求 8 秒超时并在完成时 clearTimeout；
    //      /semesters 与 /semesterConfig 必须成功，/scheduleTime 失败置 scheduleTimeFailed；逐周按每批 3 个、20 秒总上限并发
    //      （余量超 5 秒轻量重试 1 次），失败超半数报错，否则记入 failedWeeks。

    var FRONT_HOST = 'jw.fjpit.com';
    var API_BASE = 'https://jw-api.fjpit.com/api';
    var REQUEST_TIMEOUT_MS = 8000;
    var TOTAL_DEADLINE_MS = 20000;
    var RETRY_MIN_REMAINING_MS = 5000;
    var MAX_WEEKS = 30;
    var BATCH_SIZE = 3;

    var WRONG_SITE_MESSAGE = '请在福建信息职业技术学院教务系统页面里登录后再提取课表';
    var LOGIN_MESSAGE = '当前打开的是登录页，请先登录福建信息职业技术学院教务系统后再提取课表';
    var NO_TOKEN_MESSAGE = '未检测到登录状态，请先登录教务系统后再提取课表';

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

    function makeUuid() {
        try {
            if (typeof crypto !== 'undefined' && crypto && typeof crypto.randomUUID === 'function') {
                return crypto.randomUUID();
            }
        } catch (e) { /* 忽略随机数异常 */ }
        return 'p-' + Date.now() + '-' + Math.random().toString(36).slice(2);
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
            host !== FRONT_HOST ||
            (port !== '' && port !== '80' && port !== '443')) {
            throw new Error(WRONG_SITE_MESSAGE);
        }
        if (isLoginRoute(loc.pathname, loc.hash) || hasVisiblePassword(doc, window, 0)) {
            throw new Error(LOGIN_MESSAGE);
        }
    }

    function getAccessToken() {
        var doc = window.document;
        var root = (doc.querySelector && doc.querySelector('#app')) ||
            (doc.body && doc.body.firstElementChild);
        var app = root && root.__vue_app__;
        var gp = app && app.config && app.config.globalProperties;
        var pinia = gp && gp.$pinia;
        var stores = pinia && pinia._s;
        if (!stores) return null;
        var preferred = null;
        var fallback = null;
        function inspectStore(store, key) {
            if (store && typeof store.accessToken === 'string' && store.accessToken) {
                if (String(key).indexOf('access') >= 0) {
                    if (!preferred) preferred = store.accessToken;
                } else if (!fallback) {
                    fallback = store.accessToken;
                }
            }
        }
        if (typeof stores.forEach === 'function') {
            stores.forEach(function (store, key) {
                inspectStore(store, key);
            });
        } else if (typeof stores === 'object') {
            for (var k in stores) {
                if (Object.prototype.hasOwnProperty.call(stores, k)) {
                    inspectStore(stores[k], k);
                }
            }
        }
        return preferred || fallback;
    }

    function buildHeaders(token) {
        var headers = {
            'Accept': 'application/json, text/plain, */*',
            'Content-Type': 'application/json;charset=UTF-8',
            'server': '1',
            'unique-request-id': makeUuid(),
            'Accept-Language': 'zh-CN,zh;q=0.9'
        };
        if (token) headers['ba-token'] = token;
        return headers;
    }

    function apiRequest(method, path, body, token, deadlineMs) {
        var remaining = deadlineMs ? (deadlineMs - Date.now()) : REQUEST_TIMEOUT_MS;
        if (deadlineMs && remaining <= 0) {
            return Promise.reject(new Error('读取课表超时，请稍后重试'));
        }
        var timeoutMs = Math.min(REQUEST_TIMEOUT_MS, remaining);
        var controller = typeof AbortController === 'function' ? new AbortController() : null;
        var options = {
            method: method,
            headers: buildHeaders(token),
            credentials: 'include',
            mode: 'cors',
            cache: 'no-store'
        };
        if (controller) options.signal = controller.signal;
        if (body !== undefined) options.body = JSON.stringify(body);

        return new Promise(function (resolve, reject) {
            var settled = false;
            var timer = setTimeout(function () {
                if (settled) return;
                settled = true;
                if (controller) {
                    try { controller.abort(); } catch (e) { /* 忽略中止异常 */ }
                }
                reject(new Error('读取课表超时，请确认网络和登录状态后重试'));
            }, timeoutMs);

            function finish(fn, value) {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                fn(value);
            }

            fetch(API_BASE + path, options).then(function (resp) {
                if (!resp.ok) {
                    finish(reject, new Error('教务系统返回错误（代码 ' + resp.status + '），请重新登录后再试'));
                    return;
                }
                resp.json().then(function (payload) {
                    if (!payload || payload.code !== 1) {
                        var codeText = (payload && payload.code !== undefined && payload.code !== null)
                            ? text(payload.code) : '未知';
                        if (codeText === '401' || codeText === '403') {
                            finish(reject, new Error('登录状态可能已失效，请重新登录教务系统后再试'));
                            return;
                        }
                        finish(reject, new Error('教务系统返回错误（代码 ' + codeText + '），请确认已登录后重试'));
                        return;
                    }
                    finish(resolve, payload.data);
                }, function () {
                    finish(reject, new Error('教务系统没有返回可读取的数据，请重新登录后再试'));
                });
            }, function () {
                finish(reject, new Error('连不上教务系统，请确认网络畅通并已登录后再试'));
            });
        });
    }

    function pickTimeSlots(raw) {
        if (!raw || typeof raw !== 'object') return [];
        var list = [];
        if (Array.isArray(raw)) {
            list = raw;
        } else {
            var keys = Object.keys(raw);
            for (var k = 0; k < keys.length; k++) {
                list.push(raw[keys[k]]);
            }
        }
        var out = [];
        for (var i = 0; i < list.length; i++) {
            var item = list[i];
            if (!item || typeof item !== 'object') continue;
            out.push({
                jcdm: item.jcdm,
                jcmc: text(item.jcmc),
                jcskkssj: text(item.jcskkssj),
                jcskjssj: text(item.jcskjssj)
            });
        }
        return out;
    }

    function pickEntry(rec, week) {
        if (!rec || typeof rec !== 'object') return null;
        return {
            week: week,
            day: rec.DayIndex !== undefined ? rec.DayIndex : rec.day,
            startNode: rec.startNode,
            endNode: rec.endNode,
            course: text(rec.course),
            teacherName: text(rec.teacherName),
            spaceName: text(rec.spaceName)
        };
    }

    checkEntryGuard();
    var token = getAccessToken();
    if (!token) throw new Error(NO_TOKEN_MESSAGE);
    var nowIso = localTodayIso();

    return apiRequest('GET', '/semesters', undefined, token, 0).then(function (semData) {
        var semList = (semData && Array.isArray(semData.semesters)) ? semData.semesters : [];
        if (!semList.length) {
            throw new Error('教务系统没有返回学期信息，请确认已登录后重试');
        }
        var cur = null;
        for (var si = 0; si < semList.length; si++) {
            if (semList[si] && semList[si].isCurrent) {
                cur = semList[si];
                break;
            }
        }
        if (!cur) cur = semList[0];
        var semesterValue = text(cur && cur.value);
        var semesterLabel = text(cur && cur.label);
        if (!semesterValue) {
            throw new Error('教务系统没有返回有效学期标识，请重新登录后再试');
        }
        var showXxq = (cur && cur.isCurrent && cur.isXxq) ? 1 : 0;

        var slotPromise = apiRequest('POST', '/scheduleTime', { dqz: 1 }, token, 0).then(function (slotData) {
            return { timeSlots: pickTimeSlots(slotData), failed: false };
        }, function () {
            return { timeSlots: null, failed: true };
        });

        var cfgPromise = apiRequest('POST', '/semesterConfig', { semester: semesterValue }, token, 0);

        return Promise.all([cfgPromise, slotPromise]).then(function (meta) {
            var cfgData = meta[0];
            var slotRes = meta[1];
            var sc = (cfgData && cfgData.semestersConfig) ? cfgData.semestersConfig : (cfgData || {});
            var rawTotalWeeks = Number(sc.totalWeeks);
            if (!isFinite(rawTotalWeeks) || Math.floor(rawTotalWeeks) !== rawTotalWeeks || rawTotalWeeks < 1) {
                throw new Error('教务系统没有返回有效的学期总周数，请重新登录后再试');
            }
            var startDate = text(sc.startDate);
            var fetchWeeks = Math.min(rawTotalWeeks, MAX_WEEKS);
            var deadlineMs = Date.now() + TOTAL_DEADLINE_MS;

            var weekNumbers = [];
            for (var w = 1; w <= fetchWeeks; w++) weekNumbers.push(w);

            var weekResults = [];
            var failedWeeks = [];
            var lastError = '';

            function fetchOneWeek(wk) {
                function attempt(allowRetry) {
                    if (Date.now() >= deadlineMs) {
                        return Promise.reject(new Error('读取课表总耗时超限'));
                    }
                    return apiRequest('POST', '/schedule', {
                        semester: semesterValue,
                        week: wk,
                        showxxq: showXxq
                    }, token, deadlineMs).then(function (d) {
                        var list = (d && Array.isArray(d.list)) ? d.list : [];
                        var picked = [];
                        for (var i = 0; i < list.length; i++) {
                            var entry = pickEntry(list[i], wk);
                            if (entry) picked.push(entry);
                        }
                        weekResults.push({ week: wk, entries: picked });
                    }, function (err) {
                        if (allowRetry && (deadlineMs - Date.now()) > RETRY_MIN_REMAINING_MS) {
                            return attempt(false);
                        }
                        if (err && err.message) lastError = err.message;
                        failedWeeks.push(wk);
                    });
                }
                return attempt(true);
            }

            function runBatch(offset) {
                if (offset >= weekNumbers.length) return Promise.resolve();
                if (Date.now() >= deadlineMs) {
                    for (var r = offset; r < weekNumbers.length; r++) {
                        failedWeeks.push(weekNumbers[r]);
                    }
                    return Promise.resolve();
                }
                var slice = weekNumbers.slice(offset, offset + BATCH_SIZE);
                var jobs = [];
                for (var s = 0; s < slice.length; s++) {
                    jobs.push(fetchOneWeek(slice[s]));
                }
                return Promise.all(jobs).then(function () {
                    return runBatch(offset + BATCH_SIZE);
                });
            }

            return runBatch(0).then(function () {
                failedWeeks.sort(function (a, b) { return a - b; });
                if (failedWeeks.length > Math.floor(fetchWeeks / 2)) {
                    throw new Error(lastError || ('多数周次课表读取失败（' + failedWeeks.length + '/' + fetchWeeks + '），请稍后重试'));
                }
                weekResults.sort(function (a, b) { return a.week - b.week; });
                var entries = [];
                for (var wi = 0; wi < weekResults.length; wi++) {
                    var items = weekResults[wi].entries;
                    for (var ii = 0; ii < items.length; ii++) {
                        entries.push(items[ii]);
                    }
                }
                return JSON.stringify({
                    semester: {
                        value: semesterValue,
                        label: semesterLabel
                    },
                    config: {
                        startDate: startDate,
                        totalWeeks: rawTotalWeeks
                    },
                    timeSlots: slotRes.timeSlots,
                    scheduleTimeFailed: slotRes.failed,
                    entries: entries,
                    failedWeeks: failedWeeks,
                    now: nowIso
                });
            });
        });
    });
})()
