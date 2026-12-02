(function () {
    // 重庆理工大学教务适配器（/api/courseSchedule/* 同源 POST 数据接口）—— 第一步：只取数。
    //
    // 移植自 shiguang_warehouse 的 CQUT/cqut_01.js（518 行）
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，作者 Dawn Drizzle）
    //   上游快照 30a1a15（2026-12-01），本校脚本提交 ff4ef8d（2026-08-23）。
    //
    // 移植改动：
    //   1. 改为 ES5 与 Promise 链；去掉上游学期选择弹窗、toast 提示、保存桥与调试日志，改为白名单原始数据交 parse.js。
    //   2. 入口守卫零请求拦截：仅放行 timetable-cfc.cqut.edu.cn（http:/https:，标准端口为空、80 或 443），
    //      拒绝登录路径（只查 pathname 与去问号后的 SPA hash，放行 ?loginFrom=portal）及当前页或可见同源子框架内的可见密码框。
    //   3. 同源 POST /api/courseSchedule/* 均启用 8 秒 AbortController 超时并在完成时 clearTimeout；
    //      getUserInfo 仅提取内存局部变量 userID 与 campusName，绝不写入输出或报错，无 campusName 时跳过时间表接口并降级。
    //   4. 并发拉取学期概览与校区节次时间（getCampusTimeInfo 遇 401/403/非数据页面报错，其余非 2xx 或超时降级置 timeSlotsFailed）；
    //      请求第 1 周校验 yearTerm 一致性后，其余周次按每批 3 个、20 秒总上限并发抓取（429/5xx 且余量超 5 秒重试 1 次），
    //      返回学期不一致直接报错，过半周失败报错，部分周失败记入 failedWeeks 继续解析。

    var HOST = 'timetable-cfc.cqut.edu.cn';
    var USER_INFO_PATH = '/api/courseSchedule/getUserInfo';
    var CAMPUS_TIME_PATH = '/api/courseSchedule/getCampusTimeInfo';
    var WEEK_EVENTS_PATH = '/api/courseSchedule/listWeekEvents';

    var REQUEST_TIMEOUT_MS = 8000;
    var TOTAL_DEADLINE_MS = 20000;
    var RETRY_MIN_REMAINING_MS = 5000;
    var MAX_WEEKS = 30;
    var BATCH_SIZE = 3;

    var WRONG_SITE_MESSAGE = '请在重庆理工大学课表页面里登录后再提取课表';
    var LOGIN_MESSAGE = '当前打开的是登录页，请先登录重庆理工大学课表页面后再提取课表';
    var SESSION_EXPIRED_MESSAGE = '登录状态可能已失效，请重新登录重庆理工大学课表页面后再试';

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
            throw new Error(WRONG_SITE_MESSAGE);
        }
        if (isLoginRoute(loc.pathname, loc.hash) || hasVisiblePassword(doc, window, 0)) {
            throw new Error(LOGIN_MESSAGE);
        }
    }

    function makeError(message, status, authExpired) {
        var err = new Error(message);
        if (status !== undefined) err.status = status;
        if (authExpired) err.authExpired = true;
        return err;
    }

    function apiPost(path, body, label, deadlineMs) {
        var remaining = deadlineMs ? (deadlineMs - Date.now()) : REQUEST_TIMEOUT_MS;
        if (deadlineMs && remaining <= 0) {
            return Promise.reject(makeError(label + '读取超时，请稍后重试', 0, false));
        }
        var timeoutMs = Math.min(REQUEST_TIMEOUT_MS, remaining);
        var controller = typeof AbortController === 'function' ? new AbortController() : null;
        var options = {
            method: 'POST',
            credentials: 'include',
            cache: 'no-store',
            redirect: 'manual',
            headers: {
                'Accept': 'application/json, text/plain, */*',
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(body === undefined ? {} : body)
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
                    finish(reject, makeError(SESSION_EXPIRED_MESSAGE, 0, true));
                    return;
                }
                if (resp.status === 401 || resp.status === 403) {
                    finish(reject, makeError(SESSION_EXPIRED_MESSAGE, resp.status, true));
                    return;
                }
                if (!resp.ok) {
                    finish(reject, makeError('教务系统返回错误（代码 ' + resp.status + '），请稍后重试', resp.status, false));
                    return;
                }
                resp.text().then(function (rawText) {
                    var trimmed = text(rawText);
                    if (!trimmed || trimmed.charAt(0) === '<') {
                        finish(reject, makeError(SESSION_EXPIRED_MESSAGE, resp.status, true));
                        return;
                    }
                    try {
                        finish(resolve, JSON.parse(trimmed));
                    } catch (e) {
                        finish(reject, makeError(SESSION_EXPIRED_MESSAGE, resp.status, true));
                    }
                }, function () {
                    finish(reject, makeError(SESSION_EXPIRED_MESSAGE, resp.status, true));
                });
            }, function () {
                finish(reject, makeError(label + '读取失败：连不上教务系统，请确认网络和登录状态后再试', 0, false));
            });
        });
    }

    function normalizePositiveInts(values) {
        if (!Array.isArray(values)) return [];
        var seen = {};
        var out = [];
        for (var i = 0; i < values.length; i++) {
            var raw = values[i];
            if (raw === null || raw === undefined || text(raw) === '') continue;
            var n = Number(raw);
            if (!isFinite(n) || Math.floor(n) !== n || n <= 0) continue;
            if (!Object.prototype.hasOwnProperty.call(seen, 'n' + n)) {
                seen['n' + n] = true;
                out.push(n);
            }
        }
        out.sort(function (a, b) { return a - b; });
        return out;
    }

    function pickTimeSlots(raw) {
        var out = [];
        for (var i = 0; i < raw.length; i++) {
            var item = raw[i];
            if (!item || typeof item !== 'object') continue;
            out.push({
                sessionNum: item.sessionNum,
                startTime: text(item.startTime),
                endTime: text(item.endTime)
            });
        }
        return out;
    }

    function pickSessionList(raw) {
        if (!Array.isArray(raw)) return [];
        var out = [];
        for (var i = 0; i < raw.length; i++) {
            out.push(raw[i]);
        }
        return out;
    }

    function pickEvent(ev) {
        if (!ev || typeof ev !== 'object') return null;
        return {
            eventName: text(ev.eventName),
            memberName: text(ev.memberName),
            address: text(ev.address),
            weekDay: ev.weekDay,
            sessionStart: ev.sessionStart,
            sessionLast: ev.sessionLast,
            sessionList: pickSessionList(ev.sessionList),
            weekList: Array.isArray(ev.weekList) ? ev.weekList.slice(0) : []
        };
    }

    function pickEvents(list) {
        if (!Array.isArray(list)) return [];
        var out = [];
        for (var i = 0; i < list.length; i++) {
            var ev = pickEvent(list[i]);
            if (ev) out.push(ev);
        }
        return out;
    }

    function selectYearTerm(overview) {
        var cur = text(overview && overview.yearTerm);
        if (cur) return cur;
        var list = (overview && Array.isArray(overview.yearTermList)) ? overview.yearTermList : [];
        for (var i = 0; i < list.length; i++) {
            var item = text(list[i]);
            if (item) return item;
        }
        return '';
    }

    checkEntryGuard();
    var nowIso = localTodayIso();

    return apiPost(USER_INFO_PATH, {}, '用户信息', 0).then(function (userInfo) {
        // 仅在内存局部变量保留 username 与 campusName，绝不写入输出或报错内容。
        var userID = text(userInfo && userInfo.username);
        var campusName = text(userInfo && userInfo.userCustomSetting && userInfo.userCustomSetting.campusName);
        if (!userID) {
            throw new Error('未能获取到账号信息，请重新登录重庆理工大学课表页面后再试');
        }

        var overviewPromise = apiPost(WEEK_EVENTS_PATH, {
            userID: userID,
            weekNum: null,
            yearTerm: null
        }, '学期信息', 0);

        var timePromise = campusName
            ? apiPost(CAMPUS_TIME_PATH, { campusName: campusName }, '节次时间', 0).then(function (slotData) {
                if (!Array.isArray(slotData)) {
                    return { timeSlots: null, failed: true };
                }
                return { timeSlots: pickTimeSlots(slotData), failed: false };
            }, function (err) {
                if (err && err.authExpired) {
                    throw err;
                }
                return { timeSlots: null, failed: true };
            })
            : Promise.resolve({ timeSlots: null, failed: true });

        return Promise.all([overviewPromise, timePromise]).then(function (meta) {
            var overview = meta[0];
            var timeRes = meta[1];
            var yearTerm = selectYearTerm(overview);
            if (!yearTerm) {
                throw new Error('未能获取到可用学期，请确认已登录后重试');
            }

            return apiPost(WEEK_EVENTS_PATH, {
                userID: userID,
                weekNum: '1',
                yearTerm: yearTerm
            }, '第 1 周课表', 0).then(function (firstWeekData) {
                var firstActualTerm = text(firstWeekData && firstWeekData.yearTerm);
                if (firstActualTerm && firstActualTerm !== yearTerm) {
                    throw new Error('教务系统返回的学期与所选学期不一致，请重新进入课表页面后再试');
                }

                var rawWeekList = normalizePositiveInts(firstWeekData && firstWeekData.weekList);
                var fetchWeeks = [];
                for (var wi = 0; wi < rawWeekList.length; wi++) {
                    if (rawWeekList[wi] <= MAX_WEEKS) fetchWeeks.push(rawWeekList[wi]);
                }
                if (rawWeekList.length > 0 && rawWeekList.indexOf(1) < 0) {
                    rawWeekList.unshift(1);
                }
                if (fetchWeeks.indexOf(1) < 0) {
                    fetchWeeks.unshift(1);
                }

                var weekDays = (firstWeekData && Array.isArray(firstWeekData.weekDayList))
                    ? firstWeekData.weekDayList : [];
                var firstWeekDate = (weekDays[0] && typeof weekDays[0] === 'object')
                    ? text(weekDays[0].weekDate) : '';

                var restWeeks = [];
                for (var ri = 0; ri < fetchWeeks.length; ri++) {
                    if (fetchWeeks[ri] !== 1) restWeeks.push(fetchWeeks[ri]);
                }

                var deadlineMs = Date.now() + TOTAL_DEADLINE_MS;
                var weekResults = [{ week: 1, events: pickEvents(firstWeekData && firstWeekData.eventList) }];
                var failedWeeks = [];
                var lastError = '';
                var fatalError = null;

                function fetchOneWeek(wk) {
                    function attempt(allowRetry) {
                        if (fatalError) return Promise.resolve();
                        if (Date.now() >= deadlineMs) {
                            return Promise.reject(makeError('读取课表总耗时超限', 0, false));
                        }
                        return apiPost(WEEK_EVENTS_PATH, {
                            userID: userID,
                            weekNum: String(wk),
                            yearTerm: yearTerm
                        }, '第 ' + wk + ' 周课表', deadlineMs).then(function (wkData) {
                            var actualTerm = text(wkData && wkData.yearTerm);
                            if (actualTerm && actualTerm !== yearTerm) {
                                fatalError = new Error('教务系统返回的学期与所选学期不一致，请重新进入课表页面后再试');
                                throw fatalError;
                            }
                            weekResults.push({
                                week: wk,
                                events: pickEvents(wkData && wkData.eventList)
                            });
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

                function runBatch(offset) {
                    if (fatalError) return Promise.reject(fatalError);
                    if (offset >= restWeeks.length) return Promise.resolve();
                    if (Date.now() >= deadlineMs) {
                        for (var r = offset; r < restWeeks.length; r++) {
                            failedWeeks.push(restWeeks[r]);
                        }
                        return Promise.resolve();
                    }
                    var slice = restWeeks.slice(offset, offset + BATCH_SIZE);
                    var jobs = [];
                    for (var s = 0; s < slice.length; s++) {
                        jobs.push(fetchOneWeek(slice[s]));
                    }
                    return Promise.all(jobs).then(function () {
                        return runBatch(offset + BATCH_SIZE);
                    });
                }

                return runBatch(0).then(function () {
                    if (fatalError) throw fatalError;
                    failedWeeks.sort(function (a, b) { return a - b; });
                    if (restWeeks.length > 0 && failedWeeks.length > Math.floor(restWeeks.length / 2)) {
                        throw new Error(lastError || '多数周次课表读取失败，请稍后重试');
                    }

                    weekResults.sort(function (a, b) { return a.week - b.week; });
                    var seen = {};
                    var events = [];
                    for (var wIdx = 0; wIdx < weekResults.length; wIdx++) {
                        var evList = weekResults[wIdx].events;
                        for (var eIdx = 0; eIdx < evList.length; eIdx++) {
                            var ev = evList[eIdx];
                            var key = JSON.stringify(ev);
                            if (!Object.prototype.hasOwnProperty.call(seen, key)) {
                                seen[key] = true;
                                events.push(ev);
                            }
                        }
                    }

                    return JSON.stringify({
                        semester: {
                            yearTerm: yearTerm,
                            firstWeekDate: firstWeekDate,
                            weekList: rawWeekList,
                            failedWeeks: failedWeeks,
                            timeSlotsFailed: timeRes.failed
                        },
                        timeSlots: timeRes.timeSlots,
                        events: events,
                        now: nowIso
                    });
                });
            });
        });
    });
})()
