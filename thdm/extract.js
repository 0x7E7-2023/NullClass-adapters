(function () {
    // 南昌科技职业大学教务适配器（联奕科技教务 19995 端口同源 3 接口）—— 第一步：只取数。
    //
    // 移植自 shiguang_warehouse 的 THDM/THDM_01.js
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，作者 HOLLOWDREAM）
    //   上游快照 30a1a15（2026-12-01），本校脚本提交 80ba8f4（2026-08-31）。
    //
    // 移植改动：
    //   1. 改为 ES5 与 Promise 链；去掉上游 toast、保存桥与任务完成通知，改为输出白名单数据交 parse.js。
    //   2. 入口守卫零请求拦截：仅允许 jw.tellhowedu.com 且端口必须为 19995（支持 http: 与 https:），
    //      检查 pathname 与去问号后 SPA hash 登录路由（放行 ?loginFrom=portal）及当前页与可见同源 iframe 内的可见密码框。
    //   3. 去掉上游硬编码默认学期和开学日期，改为 selectCurrentXnXq 失败或缺失时按当前日期动态推算并记 source 为 inferred；
    //      queryWeek 校验 code===200 与正整数周次（1..30 去重排序并记录超 30 周标记），空或失败报错。
    //   4. studentCourseSchedule 去掉伪造的 Origin/Referer 请求头，按每批 3 并发、单请求 8s 超时、总耗时上限 20s 抓取，
    //      失败或超时未请求周次记入 failedWeeks，全部失败才报错，并按完整字段白名单提取与去重。
    var HOST = 'jw.tellhowedu.com';
    var PORT = '19995';
    var REQUEST_TIMEOUT_MS = 8000;
    var TOTAL_DEADLINE_MS = 20000;
    var MAX_WEEKS = 30;
    var BATCH_SIZE = 3;

    var SEMESTER_PATH = '/api/baseInfo/semester/selectCurrentXnXq';
    var QUERY_WEEK_PATH = '/api/arrange/teacherServer/queryWeek';
    var SCHEDULE_PATH = '/api/arrange/CourseScheduleAllQuery/studentCourseSchedule';

    var LOGIN_MESSAGE = '当前打开的是登录页。请先登录南昌科技职业大学教务系统，再点「提取课表」';
    var WRONG_SITE_MESSAGE = '请在南昌科技职业大学教务系统页面（19995 端口）里登录后再提取课表';
    var SESSION_EXPIRED_MESSAGE = '登录状态可能已失效，请重新登录南昌科技职业大学教务系统后再试';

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

    function inferSemesterCode(now) {
        var year = now.getFullYear();
        var month = now.getMonth();
        var startYear = month === 0 ? year - 1 : (month <= 6 ? year - 1 : year);
        var termIndex = (month >= 1 && month <= 6) ? 2 : 1;
        return String(startYear) + '-' + String(startYear + 1) + '-' + String(termIndex);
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
                    var style = view.getComputedStyle(cur);
                    if (style && (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0')) {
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
                var frame = frames[f];
                if (!isElementVisible(frame, win)) continue;
                try {
                    var childDoc = frame.contentDocument || (frame.contentWindow && frame.contentWindow.document);
                    var childWin = frame.contentWindow || win;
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
        var re = /\/(?:login|authserver|cas|sso|oauth2?|pass)(?:\/|$|[._-])/;
        var reStart = /^(?:login|authserver|cas|sso|oauth2?|pass)(?:\/|$|[._-])/;
        return re.test(p) || re.test(hNoSharp) || reStart.test(hNoSharp);
    }

    function inspectLocation() {
        var loc = window.location || {};
        var doc = window.document;
        var proto = String(loc.protocol || '').toLowerCase();
        var host = String(loc.hostname || '').toLowerCase();
        var port = String(loc.port || '');
        if ((proto !== 'http:' && proto !== 'https:') || host !== HOST || port !== PORT) {
            return { error: WRONG_SITE_MESSAGE };
        }
        if (isLoginRoute(loc.pathname, loc.hash) || hasVisiblePassword(doc, window, 0)) {
            return { error: LOGIN_MESSAGE };
        }
        return { error: '' };
    }

    function requestJson(path, label, postBody, deadlineMs) {
        var remaining = deadlineMs ? deadlineMs - Date.now() : REQUEST_TIMEOUT_MS;
        if (deadlineMs && remaining <= 0) {
            return Promise.reject(new Error(label + '读取超时，请稍后再试'));
        }
        var timeoutMs = Math.min(REQUEST_TIMEOUT_MS, remaining);
        var controller = typeof AbortController === 'function' ? new AbortController() : null;
        var headers = {
            'Accept': 'application/json, text/plain, */*',
            'X-Requested-With': 'XMLHttpRequest'
        };
        var options = {
            method: postBody === undefined || postBody === null ? 'GET' : 'POST',
            credentials: 'include',
            cache: 'no-store',
            redirect: 'manual',
            headers: headers
        };
        if (controller) options.signal = controller.signal;
        if (postBody !== undefined && postBody !== null) {
            headers['Content-Type'] = 'application/json;charset=UTF-8';
            options.body = JSON.stringify(postBody);
        }

        return new Promise(function (resolve, reject) {
            var settled = false;
            var timer = setTimeout(function () {
                if (settled) return;
                settled = true;
                if (controller) {
                    try { controller.abort(); } catch (e) { /* 忽略中止异常 */ }
                }
                reject(new Error(label + '读取超时，请确认网络和登录状态后重试'));
            }, timeoutMs);

            function finish(fn, value) {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                fn(value);
            }

            fetch(path, options).then(function (response) {
                if (response.type === 'opaqueredirect') {
                    finish(reject, new Error(label + '读取失败：' + SESSION_EXPIRED_MESSAGE));
                    return;
                }
                if (!response.ok) {
                    finish(reject, new Error(label + '读取失败：教务系统返回错误（代码 ' + response.status + '），请重新登录后再试'));
                    return;
                }
                response.text().then(function (raw) {
                    var trimmed = String(raw || '').replace(/^\s+|\s+$/g, '');
                    if (!trimmed || trimmed.charAt(0) === '<') {
                        finish(reject, new Error(label + '读取失败：' + SESSION_EXPIRED_MESSAGE));
                        return;
                    }
                    var payload;
                    try {
                        payload = JSON.parse(trimmed);
                    } catch (e) {
                        finish(reject, new Error(label + '读取失败：教务系统返回的数据格式异常，请重新登录后再试'));
                        return;
                    }
                    if (!payload || typeof payload !== 'object' || payload.code !== 200) {
                        var codeText = (payload && payload.code !== undefined && payload.code !== null) ? text(payload.code) : '';
                        if (codeText === '401' || codeText === '403') {
                            finish(reject, new Error(label + '读取失败：' + SESSION_EXPIRED_MESSAGE));
                            return;
                        }
                        if (codeText && codeText !== '200') {
                            finish(reject, new Error(label + '读取失败：教务系统返回错误（代码 ' + codeText + '），请重新登录后再试'));
                            return;
                        }
                        finish(reject, new Error(label + '读取失败：教务系统返回的数据格式异常，请重新登录后再试'));
                        return;
                    }
                    finish(resolve, payload.data);
                }, function () {
                    finish(reject, new Error(label + '读取失败：' + SESSION_EXPIRED_MESSAGE));
                });
            }, function () {
                finish(reject, new Error(label + '读取失败：连不上教务系统，请确认已登录并保持在同一网站后再试'));
            });
        });
    }

    function parsePositiveInt(value) {
        if (typeof value === 'number') {
            return isFinite(value) && Math.floor(value) === value && value >= 1 ? value : null;
        }
        var s = text(value);
        if (!/^[0-9]+$/.test(s)) return null;
        var n = parseInt(s, 10);
        return isFinite(n) && n >= 1 ? n : null;
    }

    function normalizeWeeksValue(raw) {
        if (Array.isArray(raw)) {
            var parts = [];
            for (var i = 0; i < raw.length; i++) {
                var part = text(raw[i]);
                if (part) parts.push(part);
            }
            return parts.join(',');
        }
        return text(raw);
    }

    function pickCourse(raw) {
        var c = raw && typeof raw === 'object' ? raw : {};
        return {
            courseName: text(c.courseName),
            teacherName: text(c.teacherName),
            classroomName: text(c.classroomName),
            weeks: normalizeWeeksValue(c.weeks)
        };
    }

    function pickSlot(queryWeek, raw) {
        var slot = raw && typeof raw === 'object' ? raw : {};
        var t = slot.time && typeof slot.time === 'object' ? slot.time : {};
        var w = slot.week && typeof slot.week === 'object' ? slot.week : {};
        var rawWeekCode = w.weekCode;
        var weekCode = typeof rawWeekCode === 'number' && isFinite(rawWeekCode)
            ? rawWeekCode
            : text(rawWeekCode);
        var list = Array.isArray(slot.courseList) ? slot.courseList : [];
        var courses = [];
        for (var i = 0; i < list.length; i++) {
            if (list[i] && typeof list[i] === 'object') {
                courses.push(pickCourse(list[i]));
            }
        }
        return {
            queryWeek: queryWeek,
            timeCode: text(t.timeCode),
            startTime: text(t.startTime),
            endTime: text(t.endTime),
            weekCode: weekCode,
            courses: courses
        };
    }

    function dedupSlots(weekResults) {
        var seenCourses = {};
        var seenEmptySlots = {};
        var out = [];
        for (var wi = 0; wi < weekResults.length; wi++) {
            var slots = weekResults[wi].slots;
            for (var si = 0; si < slots.length; si++) {
                var slot = slots[si];
                if (!slot.courses.length) {
                    var emptyKey = JSON.stringify([slot.queryWeek, slot.timeCode, slot.startTime, slot.endTime, text(slot.weekCode)]);
                    if (!Object.prototype.hasOwnProperty.call(seenEmptySlots, emptyKey)) {
                        seenEmptySlots[emptyKey] = true;
                        out.push(slot);
                    }
                    continue;
                }
                var uniqueCourses = [];
                for (var ci = 0; ci < slot.courses.length; ci++) {
                    var c = slot.courses[ci];
                    var ckey = JSON.stringify([
                        slot.queryWeek,
                        slot.timeCode,
                        text(slot.weekCode),
                        c.courseName,
                        c.teacherName,
                        c.classroomName,
                        c.weeks
                    ]);
                    if (!Object.prototype.hasOwnProperty.call(seenCourses, ckey)) {
                        seenCourses[ckey] = true;
                        uniqueCourses.push(c);
                    }
                }
                if (uniqueCourses.length) {
                    out.push({
                        queryWeek: slot.queryWeek,
                        timeCode: slot.timeCode,
                        startTime: slot.startTime,
                        endTime: slot.endTime,
                        weekCode: slot.weekCode,
                        courses: uniqueCourses
                    });
                }
            }
        }
        return out;
    }

    var env = inspectLocation();
    if (env.error) throw new Error(env.error);

    var currentDate = new Date();
    var nowIso = localTodayIso(currentDate);
    var inferredCode = inferSemesterCode(currentDate);

    var semesterPromise = requestJson(
        SEMESTER_PATH + '?_t=' + Date.now(),
        '当前学期',
        null,
        0
    ).then(function (semData) {
        var code = semData && typeof semData === 'object' ? text(semData.semester) : '';
        if (!code) {
            return { code: inferredCode, ksrq: null, source: 'inferred' };
        }
        var rawKsrq = text(semData.ksrq);
        return {
            code: code,
            ksrq: rawKsrq || null,
            source: 'api'
        };
    }, function () {
        return { code: inferredCode, ksrq: null, source: 'inferred' };
    });

    return semesterPromise.then(function (semesterInfo) {
        var qwUrl = QUERY_WEEK_PATH + '?schoolYear=' + encodeURIComponent(semesterInfo.code) + '&_t=' + Date.now();
        return requestJson(qwUrl, '教学周次', null, 0).then(function (qwData) {
            if (!Array.isArray(qwData)) {
                throw new Error('教学周次读取失败：教务系统返回的数据格式异常，请重新登录后再试');
            }
            var seenWeek = {};
            var queryWeeks = [];
            var over30QueryWeeks = false;
            for (var i = 0; i < qwData.length; i++) {
                var wn = parsePositiveInt(qwData[i]);
                if (wn === null) continue;
                if (wn > MAX_WEEKS) {
                    over30QueryWeeks = true;
                    continue;
                }
                if (!Object.prototype.hasOwnProperty.call(seenWeek, 'w' + wn)) {
                    seenWeek['w' + wn] = true;
                    queryWeeks.push(wn);
                }
            }
            queryWeeks.sort(function (a, b) { return a - b; });
            if (!queryWeeks.length) {
                if (over30QueryWeeks) {
                    throw new Error('教务系统返回的周次均超过第 30 周，请确认当前学期后再试');
                }
                throw new Error('教务系统没有返回有效的教学周次，请确认已登录并选择正确学期后再试');
            }

            var deadlineMs = Date.now() + TOTAL_DEADLINE_MS;
            var weekResults = [];
            var failedWeeks = [];
            var lastError = '';

            function runBatch(offset) {
                if (offset >= queryWeeks.length) return Promise.resolve();
                if (Date.now() >= deadlineMs) {
                    for (var r = offset; r < queryWeeks.length; r++) {
                        failedWeeks.push(queryWeeks[r]);
                    }
                    return Promise.resolve();
                }
                var slice = queryWeeks.slice(offset, offset + BATCH_SIZE);
                var jobs = [];
                for (var s = 0; s < slice.length; s++) {
                    (function (w) {
                        if (Date.now() >= deadlineMs) {
                            failedWeeks.push(w);
                            jobs.push(Promise.resolve());
                            return;
                        }
                        var url = SCHEDULE_PATH + '?_t=' + Date.now();
                        var body = {
                            studentId: '',
                            oddOrDouble: 1,
                            source: 'xs',
                            semester: semesterInfo.code,
                            weeks: [w],
                            queryType: 'single'
                        };
                        jobs.push(
                            requestJson(url, '第 ' + w + ' 周课表', body, deadlineMs).then(function (list) {
                                if (!Array.isArray(list)) {
                                    lastError = '第 ' + w + ' 周课表返回的数据格式异常，请重新登录后再试';
                                    failedWeeks.push(w);
                                    return;
                                }
                                var picked = [];
                                for (var k = 0; k < list.length; k++) {
                                    picked.push(pickSlot(w, list[k]));
                                }
                                weekResults.push({ week: w, slots: picked });
                            }, function (err) {
                                if (err && err.message) lastError = err.message;
                                failedWeeks.push(w);
                            })
                        );
                    })(slice[s]);
                }
                return Promise.all(jobs).then(function () {
                    return runBatch(offset + BATCH_SIZE);
                });
            }

            return runBatch(0).then(function () {
                if (!weekResults.length) {
                    throw new Error(lastError || '所有周次的课表都读取失败，请确认已登录南昌科技职业大学教务系统后再试');
                }
                weekResults.sort(function (a, b) { return a.week - b.week; });
                failedWeeks.sort(function (a, b) { return a - b; });
                var dedupedSlots = dedupSlots(weekResults);

                return JSON.stringify({
                    semester: semesterInfo,
                    queryWeeks: queryWeeks,
                    over30QueryWeeks: over30QueryWeeks,
                    failedWeeks: failedWeeks,
                    slots: dedupedSlots,
                    now: nowIso
                });
            });
        });
    });
})()
