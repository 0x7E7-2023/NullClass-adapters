(function () {
    // 成都航空职业技术大学教务适配器（金智 EMAP jwapp/sys/kbapp 同源 4 接口）—— 第一步：只取数。
    //
    // 移植自 shiguang_warehouse 的 CAPU/capadap.js
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，作者 Xuan-Xuann）
    //   上游快照 30a1a15（2026-12-01），本校脚本最后一次修改 1fe584c（2026-08-23）。
    //
    // 移植改动：
    //   1. 改为 ES5 与 Promise 链；去掉上游前置弹窗、toast 提示与保存桥，改为输出白名单原始数据交 parse.js。
    //   2. 入口守卫零请求拦截：仅允许 jwxt.cap.edu.cn（http:/https:），检查 pathname 含 /authserver、/login、/cas
    //      （忽略 query，放行 ?loginFrom=portal）、SPA hash 登录路由（去 ? 后）及当前页与可见同源 iframe 内的可见密码框。
    //   3. 同源相对路径 fetch（credentials: 'include'），单请求 8s AbortController 超时并在完成时 clearTimeout；
    //      currentUser.do 仅白名单取 datas.welcomeInfo.xnxqdm，不读取任何个人身份信息。
    //   4. getMySectionList.do 与 getTermWeeks.do 失败时降级置 sectionFailed / weeksFailed，不阻断主流程。
    //   5. getMyScheduleDetail.do 按 1..Math.min(termWeeks.length || 20, 30) 每批并发 3 周、20s 总截止，
    //      失败或未请求周次记入 skippedWeeks；跨周去重键补全 endSection/beginTime/endTime/week/placeName 防误去重。
    var HOST = 'jwxt.cap.edu.cn';
    var REQUEST_TIMEOUT_MS = 8000;
    var TOTAL_DEADLINE_MS = 20000;
    var MAX_WEEKS = 30;
    var FALLBACK_FETCH_WEEKS = 20;
    var BATCH_SIZE = 3;

    var USER_PATH = '/jwapp/sys/homeapp/api/home/currentUser.do';
    var SECTION_PATH = '/jwapp/sys/kbapp/api/wdkbcx/getMySectionList.do';
    var WEEKS_PATH = '/jwapp/sys/homeapp/api/home/getTermWeeks.do';
    var DETAIL_PATH = '/jwapp/sys/kbapp/api/wdkbcx/getMyScheduleDetail.do';

    var LOGIN_MESSAGE = '当前打开的是登录页。请先登录成都航空职业技术大学教务系统，再点「提取课表」';
    var WRONG_SITE_MESSAGE = '请在成都航空职业技术大学教务系统页面里登录后再提取课表';
    var SESSION_EXPIRED_MESSAGE = '登录状态可能已失效，请重新登录成都航空职业技术大学教务系统后再试';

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
        var view = win || window;
        var cur = el;
        while (cur && cur.nodeType === 1) {
            if (cur.hasAttribute && (cur.hasAttribute('hidden') || String(cur.getAttribute('aria-hidden') || '').toLowerCase() === 'true')) {
                return false;
            }
            if (view && typeof view.getComputedStyle === 'function') {
                try {
                    var style = view.getComputedStyle(cur);
                    if (style && (style.display === 'none' || style.visibility === 'hidden')) {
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

    function hasVisiblePassword(doc, win) {
        if (!doc || !doc.getElementsByTagName) return false;
        var inputs = doc.getElementsByTagName('input');
        for (var i = 0; i < inputs.length; i++) {
            if (String(inputs[i].type || '').toLowerCase() !== 'password') continue;
            if (isElementVisible(inputs[i], win)) return true;
        }
        if (doc.querySelectorAll) {
            var frames = doc.querySelectorAll('iframe, frame');
            for (var k = 0; k < frames.length; k++) {
                if (!isElementVisible(frames[k], win)) continue;
                try {
                    if (hasVisiblePassword(frames[k].contentDocument, frames[k].contentWindow)) return true;
                } catch (e) { /* 跨域框架跳过 */ }
            }
        }
        return false;
    }

    function isLoginRoute(pathname, hash) {
        var p = String(pathname || '').toLowerCase();
        var h = String(hash || '').toLowerCase().split('?')[0];
        var hNoSharp = h.replace(/^#/, '');
        return /\/(?:authserver|login|cas)(?:\/|$|[._-])/.test(p) ||
            /\/(?:authserver|login|cas)(?:\/|$|[._-])/.test(hNoSharp) ||
            /^login(?:\/|$|[._-])/.test(hNoSharp);
    }

    function inspectLocation() {
        var loc = window.location || {};
        var doc = window.document;
        var proto = String(loc.protocol || '').toLowerCase();
        var host = String(loc.hostname || '').toLowerCase();
        if ((proto !== 'http:' && proto !== 'https:') || host !== HOST) {
            return { error: WRONG_SITE_MESSAGE };
        }
        if (isLoginRoute(loc.pathname, loc.hash) || hasVisiblePassword(doc, window)) {
            return { error: LOGIN_MESSAGE };
        }
        return { error: '' };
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

    function request(path, label, params, deadlineMs) {
        var remaining = deadlineMs ? deadlineMs - Date.now() : REQUEST_TIMEOUT_MS;
        if (deadlineMs && remaining <= 0) {
            return Promise.reject(new Error(label + '读取超时，请稍后再试'));
        }
        var timeoutMs = Math.min(REQUEST_TIMEOUT_MS, remaining);
        var controller = typeof AbortController === 'function' ? new AbortController() : null;
        var headers = {
            'Accept': 'application/json, text/javascript, */*; q=0.01',
            'X-Requested-With': 'XMLHttpRequest'
        };
        var options = {
            method: params === undefined || params === null ? 'GET' : 'POST',
            credentials: 'include',
            cache: 'no-store',
            redirect: 'manual',
            headers: headers
        };
        if (controller) options.signal = controller.signal;
        if (params !== undefined && params !== null) {
            headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8';
            options.body = encodeForm(params);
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
                response.json().then(function (data) {
                    var codeStr = data && data.code !== null && data.code !== undefined ? String(data.code) : '';
                    if (!data || !data.datas || (codeStr !== '' && codeStr !== '0' && codeStr !== '200')) {
                        finish(reject, new Error(label + '读取失败：教务系统返回的数据格式异常，请重新登录后再试'));
                        return;
                    }
                    finish(resolve, data.datas);
                }, function () {
                    finish(reject, new Error(label + '读取失败：' + SESSION_EXPIRED_MESSAGE));
                });
            }, function () {
                finish(reject, new Error(label + '读取失败：连不上教务系统，请确认已登录并保持在同一网站后再试'));
            });
        });
    }

    function pickSections(rows) {
        var out = [];
        for (var i = 0; i < rows.length; i++) {
            var r = rows[i] || {};
            out.push({
                name: text(r.name),
                startTime: text(r.startTime),
                endTime: text(r.endTime)
            });
        }
        return out;
    }

    function pickTermWeeks(rows) {
        var out = [];
        for (var i = 0; i < rows.length; i++) {
            var r = rows[i] || {};
            out.push({
                serialNumber: r.serialNumber,
                startDate: text(r.startDate),
                endDate: text(r.endDate),
                curWeek: !!r.curWeek
            });
        }
        return out;
    }

    function pickStringArray(list) {
        if (!Array.isArray(list)) return [];
        var out = [];
        for (var i = 0; i < list.length; i++) {
            out.push(text(list[i]));
        }
        return out;
    }

    function pickCellDetails(list) {
        if (!Array.isArray(list)) return [];
        var out = [];
        for (var i = 0; i < list.length; i++) {
            var entry = list[i];
            if (entry && typeof entry === 'object') {
                out.push({ text: text(entry.text) });
            } else if (typeof entry === 'string') {
                out.push({ text: text(entry) });
            }
        }
        return out;
    }

    function pickTags(list) {
        if (!Array.isArray(list)) return [];
        var out = [];
        for (var i = 0; i < list.length; i++) {
            var t = list[i];
            var v = typeof t === 'string' ? text(t) : text(t && t.text);
            if (v) out.push(v);
        }
        return out;
    }

    function pickArrangedItem(item) {
        item = item || {};
        return {
            courseCode: text(item.courseCode),
            courseName: text(item.courseName),
            teachClassId: text(item.teachClassId),
            dayOfWeek: item.dayOfWeek,
            beginSection: item.beginSection,
            endSection: item.endSection,
            beginTime: text(item.beginTime),
            endTime: text(item.endTime),
            week: text(item.week),
            campusName: text(item.campusName),
            placeName: text(item.placeName),
            tags: pickTags(item.tags),
            cellWeekTeacherClassroomDetail: pickCellDetails(item.cellWeekTeacherClassroomDetail),
            multiCourseTitleDetail: pickStringArray(item.multiCourseTitleDetail),
            titleDetail: pickStringArray(item.titleDetail)
        };
    }

    function dedupKey(item) {
        return JSON.stringify([
            text(item.courseCode) || text(item.courseName),
            text(item.teachClassId),
            text(item.dayOfWeek),
            text(item.beginSection),
            text(item.endSection),
            text(item.beginTime),
            text(item.endTime),
            text(item.week),
            text(item.placeName)
        ]);
    }

    var env = inspectLocation();
    if (env.error) throw new Error(env.error);

    var today = localTodayIso();

    return request(USER_PATH, '当前学期', null, 0).then(function (userDatas) {
        // 仅白名单提取 xnxqdm，绝不读取或保留姓名、学号、学院等个人身份信息。
        var termCode = userDatas && userDatas.welcomeInfo ? text(userDatas.welcomeInfo.xnxqdm) : '';
        if (!termCode) {
            throw new Error('教务系统没有返回当前学期，请重新登录后再试');
        }
        var postParams = { XNXQDM: termCode, XQDM: '01' };

        var sectionPromise = request(SECTION_PATH, '节次时间', postParams, 0).then(function (secDatas) {
            if (!secDatas || !Array.isArray(secDatas.getMySectionList)) {
                return { list: [], failed: true };
            }
            return { list: pickSections(secDatas.getMySectionList), failed: false };
        }, function () {
            return { list: [], failed: true };
        });

        var weeksPromise = request(WEEKS_PATH, '教学周', { termCode: termCode }, 0).then(function (wkDatas) {
            if (!Array.isArray(wkDatas)) {
                return { list: [], failed: true };
            }
            return { list: pickTermWeeks(wkDatas), failed: false };
        }, function () {
            return { list: [], failed: true };
        });

        return Promise.all([sectionPromise, weeksPromise]).then(function (meta) {
            var sectionRes = meta[0];
            var weeksRes = meta[1];
            var totalFetch = Math.min(weeksRes.list.length || FALLBACK_FETCH_WEEKS, MAX_WEEKS);
            var deadlineMs = Date.now() + TOTAL_DEADLINE_MS;

            var weekNumbers = [];
            for (var z = 1; z <= totalFetch; z++) weekNumbers.push(z);

            var weekResults = [];
            var skippedWeeks = [];
            var lastError = '';

            function runBatch(offset) {
                if (offset >= weekNumbers.length) return Promise.resolve();
                if (Date.now() >= deadlineMs) {
                    for (var r = offset; r < weekNumbers.length; r++) {
                        skippedWeeks.push(weekNumbers[r]);
                    }
                    return Promise.resolve();
                }
                var slice = weekNumbers.slice(offset, offset + BATCH_SIZE);
                var jobs = [];
                for (var s = 0; s < slice.length; s++) {
                    (function (zc) {
                        if (Date.now() >= deadlineMs) {
                            skippedWeeks.push(zc);
                            jobs.push(Promise.resolve());
                            return;
                        }
                        jobs.push(
                            request(DETAIL_PATH, '第 ' + zc + ' 周课表', {
                                XNXQDM: termCode,
                                XQDM: '01',
                                ZC: zc
                            }, deadlineMs).then(function (detailDatas) {
                                var list = detailDatas && detailDatas.getMyScheduleDetail
                                    ? detailDatas.getMyScheduleDetail.arrangedList
                                    : null;
                                if (!Array.isArray(list)) {
                                    lastError = '第 ' + zc + ' 周课表缺少排课列表';
                                    skippedWeeks.push(zc);
                                    return;
                                }
                                var picked = [];
                                for (var k = 0; k < list.length; k++) {
                                    picked.push(pickArrangedItem(list[k]));
                                }
                                weekResults.push({ week: zc, items: picked });
                            }, function (err) {
                                if (err && err.message) lastError = err.message;
                                skippedWeeks.push(zc);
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
                    throw new Error(lastError || '所有周次的课表都读取失败，请确认已登录教务系统后再试');
                }
                weekResults.sort(function (a, b) { return a.week - b.week; });
                skippedWeeks.sort(function (a, b) { return a - b; });

                var seen = {};
                var arrangedList = [];
                for (var wi = 0; wi < weekResults.length; wi++) {
                    var items = weekResults[wi].items;
                    for (var ii = 0; ii < items.length; ii++) {
                        var item = items[ii];
                        var key = dedupKey(item);
                        if (!Object.prototype.hasOwnProperty.call(seen, key)) {
                            seen[key] = true;
                            arrangedList.push(item);
                        }
                    }
                }

                return JSON.stringify({
                    term: {
                        code: termCode
                    },
                    today: today,
                    sectionList: sectionRes.list,
                    sectionFailed: sectionRes.failed,
                    termWeeks: weeksRes.list,
                    weeksFailed: weeksRes.failed,
                    arrangedList: arrangedList,
                    skippedWeeks: skippedWeeks
                });
            });
        });
    });
})()
