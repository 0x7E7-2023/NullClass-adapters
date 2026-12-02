(function () {
    // 滇西科技师范学院教务适配器（金智 ehall wdkb + kbapp 双模式）—— 第一步：只取数。
    //
    // 移植自 shiguang_warehouse 的 WYNU/wynu.js
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，作者 ZGxudQ）
    //   上游快照 30a1a15（2026-12-01），本校脚本最后一次修改 300536d（2026-11-22）。
    //
    // 移植改动：
    //   1. 去掉上游的弹窗（showAlert / showSingleSelection）、toast 与保存桥，改为返回原始白名单 JSON 交 parse.js。
    //   2. 入口校验按页面可见密码框、pathname 登录路径（不扫 query）、主机（拒绝 ciap 与非 ehall）及 /sys/(wdkb|kbapp) 拦截，零请求报错。
    //   3. 全部请求走 origin + systemRoot + '/' 同源路径，单请求 8s 超时（AbortController + 定时器），校验 datas 与 code 为空 / "0" / "200"。
    //   4. wdkb 模式自动匹配当前学期（dqxnxq，取不到按 DM 降序首项并标 termSource），并行取课表、调课、dzkz/jc 节次表、cxjcs 校历。
    //   5. kbapp 模式仅读取 currentUser.do 的 datas.welcomeInfo.xnxqdm，不读取也不带出任何个人信息；并发 3 批逐周抓课，
    //      强制 20s 内部总截止时间、最多抓前 30 周，单周失败或超时记入 skippedWeeks；并用 DOMParser 预解详情 HTML 为 { plainText, anchorText }。
    var LOGIN_REQUIRED = '请登录滇西科技师范学院教务系统，打开「学生课表」或「我的课表」后再提取';
    var MAX_WEEKS = 30;
    var REQUEST_TIMEOUT_MS = 8000;
    var TOTAL_DEADLINE_MS = 20000;

    var COURSE_FIELDS = ['KBID', 'KCM', 'SYXMMC', 'SKJS', 'JSM', 'JASMC', 'SKXQ', 'KSJC', 'JSJC', 'SKZC'];
    var CHANGE_FIELDS = ['KBID', 'KCM', 'SKZC', 'SKXQ', 'KSJC', 'JSJC', 'XSKZC', 'XSKXQ', 'XKSJC', 'XJSJC', 'XSKJS', 'XJASMC'];
    var PERIOD_FIELDS = ['DM', 'KSSJ', 'JSSJ'];
    var SECTION_FIELDS = ['name', 'startTime', 'endTime'];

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

    function hasVisiblePassword(doc) {
        if (!doc || !doc.querySelectorAll) return false;
        var inputs = doc.querySelectorAll('input[type="password"]');
        for (var i = 0; i < inputs.length; i++) {
            if (inputs[i].getClientRects && inputs[i].getClientRects().length > 0) return true;
        }
        return false;
    }

    function isLoginPath(pathname) {
        var p = String(pathname || '').toLowerCase();
        return /\/authserver(?:\/|$)/.test(p) || /\/login(?:\/|$|\.)/.test(p);
    }

    function inspectLocation() {
        var loc = window.location || {};
        var doc = window.document;
        var host = String(loc.hostname || '').toLowerCase();
        var pathname = String(loc.pathname || '');
        if (hasVisiblePassword(doc) || isLoginPath(pathname) || host === 'ciap.wynu.edu.cn') {
            return { error: '当前打开的是登录页。' + LOGIN_REQUIRED };
        }
        if (host !== 'ehall.wynu.edu.cn') {
            return { error: '当前不是滇西科技师范学院教务系统页面。' + LOGIN_REQUIRED };
        }
        var moduleMatch = /^(.*\/sys)\/(wdkb|kbapp)(?:\/|$)/.exec(pathname);
        if (!moduleMatch) {
            var p = pathname.toLowerCase();
            if (p.indexOf('/new/') === 0 || p.indexOf('/homeapp') >= 0) {
                return { error: '当前打开的是教务门户或首页，请先打开「学生课表」或「我的课表」后再提取' };
            }
            return { error: LOGIN_REQUIRED };
        }
        var origin = loc.origin || (loc.protocol + '//' + loc.host);
        return {
            error: '',
            base: origin + moduleMatch[1] + '/',
            mode: moduleMatch[2]
        };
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

    function pick(rows, fields) {
        var out = [];
        for (var i = 0; i < rows.length; i++) {
            var src = rows[i] || {};
            var dst = {};
            for (var j = 0; j < fields.length; j++) {
                if (Object.prototype.hasOwnProperty.call(src, fields[j])) {
                    dst[fields[j]] = src[fields[j]];
                }
            }
            out.push(dst);
        }
        return out;
    }

    var env = inspectLocation();
    if (env.error) throw new Error(env.error);

    var base = env.base;
    var mode = env.mode;
    var today = localTodayIso();

    function request(path, label, params, deadlineMs) {
        var remaining = deadlineMs ? deadlineMs - Date.now() : REQUEST_TIMEOUT_MS;
        if (deadlineMs && remaining <= 0) {
            return Promise.reject(new Error(label + '读取超时，请稍后再试'));
        }
        var timeoutMs = Math.min(REQUEST_TIMEOUT_MS, remaining);
        var controller = typeof AbortController === 'function' ? new AbortController() : null;
        var headers = {
            'Accept': 'application/json',
            'X-Requested-With': 'XMLHttpRequest'
        };
        var options = {
            method: params === undefined ? 'GET' : 'POST',
            credentials: 'same-origin',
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

            fetch(base + path, options).then(function (response) {
                if (response.type === 'opaqueredirect') {
                    finish(reject, new Error(label + '读取失败：登录状态可能已失效，请重新登录后再试'));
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
                    finish(reject, new Error(label + '读取失败：登录状态可能已失效，请重新登录后再试'));
                });
            }, function () {
                finish(reject, new Error(label + '读取失败：连不上教务系统，请确认已登录并打开课表后再试'));
            });
        });
    }

    function requestRows(action, label, params, optional) {
        return request('wdkb/modules/' + action + '.do', label, params === undefined ? null : params, 0).then(function (datas) {
            var key = action.substring(action.lastIndexOf('/') + 1);
            var rows = datas && datas[key] ? datas[key].rows : null;
            if (!Array.isArray(rows)) {
                if (optional) return null;
                throw new Error(label + '读取失败：教务系统没有返回课表列表，请重新登录后再试');
            }
            return rows;
        }, function (err) {
            if (optional) return null;
            throw err;
        });
    }

    function loadWdkb() {
        return Promise.all([
            requestRows('jshkcb/xnxqcx', '学期列表', null, false),
            requestRows('jshkcb/dqxnxq', '当前学期', null, true)
        ]).then(function (pair) {
            var terms = pair[0];
            var current = pair[1];
            var valid = [];
            for (var i = 0; i < terms.length; i++) {
                if (terms[i] && text(terms[i].DM)) valid.push(terms[i]);
            }
            valid.sort(function (a, b) {
                var dmA = text(a.DM);
                var dmB = text(b.DM);
                return dmB < dmA ? -1 : (dmB > dmA ? 1 : 0);
            });
            var choices = valid.slice(0, 10);
            if (!choices.length) {
                throw new Error('教务系统没有返回可导入的学期，请重新登录后再试');
            }
            var currentDm = current && current[0] ? text(current[0].DM) : '';
            var chosen = null;
            var termSource = 'first';
            if (currentDm) {
                for (var j = 0; j < choices.length; j++) {
                    if (text(choices[j].DM) === currentDm) {
                        chosen = choices[j];
                        termSource = 'current';
                        break;
                    }
                }
            }
            if (!chosen) chosen = choices[0];

            var dm = text(chosen.DM);
            var xn = text(chosen.XNDM);
            var xq = text(chosen.XQDM);
            var termName = text(chosen.MC) || dm;
            var query = { XNXQDM: dm };
            var calPromise = (xn && xq)
                ? requestRows('jshkcb/cxjcs', '学期信息', { XN: xn, XQ: xq }, true)
                : Promise.resolve(null);

            return Promise.all([
                requestRows('xskcb/cxxszhxqkb', '学生课表', query, false),
                requestRows('xskcb/xsdkkc', '调课记录', { XNXQDM: dm, '*order': '-SQSJ' }, true),
                requestRows('dzkz/jc', '节次时间', null, true),
                calPromise
            ]).then(function (res) {
                var calRows = res[3];
                var calRow = calRows && calRows[0] ? calRows[0] : {};
                return JSON.stringify({
                    mode: 'wdkb',
                    term: {
                        name: termName,
                        code: dm,
                        xn: xn,
                        xq: xq,
                        source: termSource,
                        startDate: text(calRow.XQKSRQ).substring(0, 10),
                        totalWeeks: text(calRow.ZZC)
                    },
                    today: today,
                    courseRows: pick(res[0], COURSE_FIELDS),
                    changeRows: res[1] ? pick(res[1], CHANGE_FIELDS) : null,
                    periodRows: res[2] ? pick(res[2], PERIOD_FIELDS) : null
                });
            });
        });
    }

    function parseHtmlDetail(html) {
        var raw = text(html);
        if (!raw) return null;
        if (typeof DOMParser === 'function') {
            var doc = new DOMParser().parseFromString('<div>' + raw + '</div>', 'text/html');
            var root = doc && doc.body ? doc.body : doc;
            var anchor = root && root.querySelector ? root.querySelector('a') : null;
            var plain = text(root ? root.textContent : '');
            var anchorText = text(anchor ? anchor.textContent : '');
            return plain ? { plainText: plain, anchorText: anchorText } : null;
        }
        var stripped = text(raw.replace(/<[^>]*>/g, ' '));
        return stripped ? { plainText: stripped, anchorText: '' } : null;
    }

    function extractDetails(item) {
        var cells = item.cellWeekTeacherClassroomDetail;
        var title = item.multiCourseTitleDetail !== null && item.multiCourseTitleDetail !== undefined
            ? item.multiCourseTitleDetail
            : item.titleDetail;
        var rawList = [];
        var i;
        if (Array.isArray(cells) && cells.length) {
            for (i = 0; i < cells.length; i++) {
                rawList.push(cells[i] ? cells[i].text : '');
            }
        } else if (Array.isArray(title)) {
            rawList = title.slice(1);
        }
        var out = [];
        for (i = 0; i < rawList.length; i++) {
            var parsed = parseHtmlDetail(rawList[i]);
            if (parsed) out.push(parsed);
        }
        return out;
    }

    function pickKbappItem(item) {
        item = item || {};
        return {
            courseName: text(item.courseName),
            dayOfWeek: item.dayOfWeek,
            beginSection: item.beginSection,
            endSection: item.endSection,
            beginTime: text(item.beginTime),
            endTime: text(item.endTime),
            week: text(item.week),
            campusName: text(item.campusName),
            placeName: text(item.placeName),
            teacherName: text(item.teacherName),
            details: extractDetails(item)
        };
    }

    function loadKbapp() {
        var deadlineMs = Date.now() + TOTAL_DEADLINE_MS;
        return request('homeapp/api/home/currentUser.do', '当前学期', undefined, deadlineMs).then(function (userDatas) {
            // 仅读取 welcomeInfo.xnxqdm，不读取也不保留任何个人身份信息。
            var termCode = userDatas && userDatas.welcomeInfo ? text(userDatas.welcomeInfo.xnxqdm) : '';
            if (!termCode) {
                throw new Error('教务系统没有返回当前学期，请重新登录后打开「我的课表」再试');
            }
            var params = { XNXQDM: termCode, XQDM: '01' };
            return Promise.all([
                request('kbapp/api/wdkbcx/getMySectionList.do', '节次时间', params, deadlineMs).then(function (d) {
                    return d;
                }, function () {
                    return null;
                }),
                request('homeapp/api/home/getTermWeeks.do', '教学周', { termCode: termCode }, deadlineMs)
            ]).then(function (res) {
                var sectionsDatas = res[0];
                var termWeeks = res[1];
                if (!Array.isArray(termWeeks) || !termWeeks.length) {
                    throw new Error('教务系统没有返回有效的教学周，请稍后再试');
                }
                var sorted = termWeeks.slice(0).sort(function (a, b) {
                    return Number((a || {}).serialNumber) - Number((b || {}).serialNumber);
                });
                for (var i = 0; i < sorted.length; i++) {
                    if (Number((sorted[i] || {}).serialNumber) !== i + 1) {
                        throw new Error('教务系统返回的教学周不连续，请稍后再试');
                    }
                }
                var rawTotalWeeks = sorted.length;
                var fetchWeeks = sorted.slice(0, MAX_WEEKS);
                var weekItems = [];
                var skippedWeeks = [];
                var lastError = '';

                function runBatch(offset) {
                    if (offset >= fetchWeeks.length) return Promise.resolve();
                    if (Date.now() >= deadlineMs) {
                        for (var r = offset; r < fetchWeeks.length; r++) {
                            skippedWeeks.push(Number(fetchWeeks[r].serialNumber));
                        }
                        return Promise.resolve();
                    }
                    var slice = fetchWeeks.slice(offset, offset + 3);
                    var jobs = [];
                    for (var s = 0; s < slice.length; s++) {
                        (function (wk) {
                            if (Date.now() >= deadlineMs) {
                                skippedWeeks.push(wk);
                                jobs.push(Promise.resolve());
                                return;
                            }
                            jobs.push(
                                request('kbapp/api/wdkbcx/getMyScheduleDetail.do', '第 ' + wk + ' 周课表', {
                                    XNXQDM: termCode,
                                    XQDM: '01',
                                    ZC: wk
                                }, deadlineMs).then(function (detailDatas) {
                                    var items = detailDatas && detailDatas.getMyScheduleDetail
                                        ? detailDatas.getMyScheduleDetail.arrangedList
                                        : null;
                                    if (!Array.isArray(items)) {
                                        lastError = '第 ' + wk + ' 周课表缺少排课列表';
                                        skippedWeeks.push(wk);
                                        return;
                                    }
                                    var picked = [];
                                    for (var k = 0; k < items.length; k++) {
                                        picked.push(pickKbappItem(items[k]));
                                    }
                                    weekItems.push({ week: wk, items: picked });
                                }, function (err) {
                                    if (err && err.message) lastError = err.message;
                                    skippedWeeks.push(wk);
                                })
                            );
                        })(Number(slice[s].serialNumber));
                    }
                    return Promise.all(jobs).then(function () {
                        return runBatch(offset + 3);
                    });
                }

                return runBatch(0).then(function () {
                    if (!weekItems.length) {
                        throw new Error(lastError || '所有周次的课表都读取失败，请确认已登录教务系统后再试');
                    }
                    weekItems.sort(function (a, b) { return a.week - b.week; });
                    skippedWeeks.sort(function (a, b) { return a - b; });
                    var sectionList = sectionsDatas && Array.isArray(sectionsDatas.getMySectionList)
                        ? pick(sectionsDatas.getMySectionList, SECTION_FIELDS)
                        : null;
                    return JSON.stringify({
                        mode: 'kbapp',
                        term: {
                            name: termCode,
                            code: termCode,
                            startDate: sorted[0] ? text(sorted[0].startDate).substring(0, 10) : '',
                            totalWeeks: rawTotalWeeks
                        },
                        today: today,
                        sectionRows: sectionList,
                        weekItems: weekItems,
                        skippedWeeks: skippedWeeks
                    });
                });
            });
        });
    }

    return mode === 'wdkb' ? loadWdkb() : loadKbapp();
})()
