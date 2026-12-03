(function () {
    // 重庆工程学院教务系统课表提取 —— 第一步：只取数。
    //
    // 移植自 shiguang_warehouse 的 CQIE/cqie_01.js（430 行）
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，作者 haha12358）
    //   上游快照 30a1a15（2026-12-01），本校脚本提交 e78acad（2026-08-30）。
    //
    // 移植改动：
    //   1. 改为 ES5 与 Promise 链；彻底删除 POST /api/userserver/user-switch-session 写操作、
    //      showSingleSelection 选学期弹窗、showAlert 确认弹窗、showPrompt 学号弹窗、toast 与控制台日志。
    //   2. 入口守卫零请求拦截：仅放行 njw.cqie.edu.cn 与标准端口（''、'80'、'443'，允许 http:/https:），
    //      拒绝 i.cqie.edu.cn 门户页、外校主机与非标准端口；检查 pathname 与去问号后的 SPA hash 是否含登录路由
    //      （/login、/authserver、/cas、/sso、/oauth、/pass，不扫 query，放行 ?loginFrom=portal），
    //      并递归检查当前页及可见同源子框架内是否存在可见密码框（跳过隐藏改密弹窗）。
    //   3. 从 localStorage 优先、sessionStorage 次之读取 cqu_edu_ACCESS_TOKEN 或 cqu_edu_CURRENT_TOKEN
    //      （去除双引号）仅作 Authorization: Bearer 请求头；从 USER_INFO 或 *_USER_INFO 键提取学号，
    //      缺失时再查 GET /authserver/simple-user，令牌与学号仅留内存局部变量，绝不写入输出或报错。
    //   4. 全部请求使用同源相对路径、credentials: 'include'、cache: 'no-store'、redirect: 'manual'
    //      及 8 秒 AbortController 超时；鉴权失败（401/403/HTML/opaqueredirect）立即报错不掩盖，
    //      自动选定服务端当前 curSessionId（为空时按 beginDate 或学期名排序取最新并标 termInferred），
    //      按白名单裁剪输出 { semester, maxWeek, timeSlotsFailed, timeSlots, items, now }。
    //
    // 请求清单（均为同源相对路径，credentials: 'include'）：
    //   1. GET  /api/resourceapi/session/info-detail                         读取 curSessionId 与 sessionFinder（必选）
    //   2. GET  /api/timetable/optionFinder/session-release-schedule         读取已发布课表学期列表（可选降级）
    //   3. GET  /api/resourceapi/session/list                                补全学期 beginDate（可选降级）
    //   4. GET  /authserver/simple-user                                      缓存无学号时补取学号（按需只读）
    //   5. GET  /api/resourceapi/session/detail/<sessionId>                  读取当前学期 beginDate（可选降级）
    //   6. GET  /api/timetable/course/maxWeek/<sessionId>                    读取当前学期 maxWeek（可选降级）
    //   7. GET  /api/resourceapi/timePattern/get-large-period                读取节次时间配置（可选降级）
    //   8. POST /api/timetable/class/timetable/stu/schedule-detail           读取个人课表（主查询）
    //   9. POST /api/timetable/class/timetable/student/my-table-detail       主查询为空或非鉴权失败时回退读取

    var EXPECTED_HOST = 'njw.cqie.edu.cn';
    var TOKEN_KEYS = ['cqu_edu_ACCESS_TOKEN', 'cqu_edu_CURRENT_TOKEN'];
    var REQUEST_TIMEOUT_MS = 8000;

    var PATH_SESSION_INFO = '/api/resourceapi/session/info-detail';
    var PATH_SESSION_RELEASE = '/api/timetable/optionFinder/session-release-schedule';
    var PATH_SESSION_LIST = '/api/resourceapi/session/list';
    var PATH_SIMPLE_USER = '/authserver/simple-user';
    var PATH_SESSION_DETAIL = '/api/resourceapi/session/detail/';
    var PATH_MAX_WEEK = '/api/timetable/course/maxWeek/';
    var PATH_LARGE_PERIOD = '/api/resourceapi/timePattern/get-large-period';
    var PATH_SCHED_PRIMARY = '/api/timetable/class/timetable/stu/schedule-detail';
    var PATH_SCHED_FALLBACK = '/api/timetable/class/timetable/student/my-table-detail';

    var ITEM_FIELDS = [
        'courseName', 'instructorName', 'position', 'roomName',
        'weekDay', 'periodFormat', 'teachingWeekFormat', 'teachingWeek'
    ];
    var TERM_NUM = {
        '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8,
        '春': 1, '夏': 2, '秋': 3, '冬': 4
    };
    var INVALID_SIDS = { '0': true, '200': true, '401': true, '403': true, '404': true, '500': true };

    var WRONG_SITE_MSG = '当前不是重庆工程学院新教务系统页面，请先登录并进入新教务系统后再点「提取课表」';
    var LOGIN_PAGE_MSG = '当前页面处于登录状态，请先登录重庆工程学院新教务系统后再点「提取课表」';
    var NO_TOKEN_MSG = '没有检测到登录状态，请先登录重庆工程学院新教务系统后再点「提取课表」';
    var READ_TOKEN_ERR_MSG = '无法读取登录状态，请重新登录重庆工程学院新教务系统后再点「提取课表」';
    var SESSION_EXPIRED_MSG = '登录状态可能已失效，请重新登录重庆工程学院新教务系统后再点「提取课表」';
    var NO_STUDENT_ID_MSG = '未能识别当前账号的学号信息，请重新登录重庆工程学院新教务系统后再点「提取课表」';

    function hasOwn(obj, key) {
        return Object.prototype.hasOwnProperty.call(obj, key);
    }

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
        if (host !== EXPECTED_HOST || (proto !== 'http:' && proto !== 'https:') || (port !== '' && port !== '80' && port !== '443')) {
            throw new Error(WRONG_SITE_MSG);
        }
        if (isLoginRoute(loc.pathname, loc.hash) || hasVisiblePassword(window.document, window, 0)) {
            throw new Error(LOGIN_PAGE_MSG);
        }
    }

    function readToken() {
        var stores = [window.localStorage, window.sessionStorage];
        var readFailed = false;
        for (var s = 0; s < stores.length; s++) {
            var store = stores[s];
            if (!store || typeof store.getItem !== 'function') continue;
            for (var k = 0; k < TOKEN_KEYS.length; k++) {
                try {
                    var raw = store.getItem(TOKEN_KEYS[k]);
                    if (typeof raw === 'string') {
                        var cleaned = text(raw.replace(/"/g, ''));
                        if (cleaned) return cleaned;
                    }
                } catch (e) {
                    readFailed = true;
                }
            }
        }
        if (readFailed) {
            throw new Error(READ_TOKEN_ERR_MSG);
        }
        throw new Error(NO_TOKEN_MSG);
    }

    function isPlausibleStudentId(value) {
        if (value === null || value === undefined) return false;
        var s = text(value);
        if (s.length < 4) return false;
        return !hasOwn(INVALID_SIDS, s);
    }

    function getCachedStudentId() {
        var stores = [window.localStorage, window.sessionStorage];
        for (var s = 0; s < stores.length; s++) {
            var store = stores[s];
            if (!store) continue;
            var keys;
            try {
                keys = Object.keys(store);
            } catch (e) {
                continue;
            }
            for (var i = 0; i < keys.length; i++) {
                var key = keys[i];
                if (key !== 'USER_INFO' && !/_USER_INFO$/.test(key)) continue;
                try {
                    var raw = store.getItem(key);
                    if (!raw) continue;
                    var info = JSON.parse(raw);
                    if (!info || typeof info !== 'object' || Array.isArray(info)) continue;
                    var sid = (info.code !== undefined && info.code !== null) ? info.code : info.userCode;
                    if (isPlausibleStudentId(sid)) return text(sid);
                } catch (e2) {
                    /* 缓存内容不是合法文本，跳过 */
                }
            }
        }
        return null;
    }

    function makeError(message, kind) {
        var err = new Error(message);
        err.ncKind = kind;
        return err;
    }

    function requestJson(path, token, label, method, bodyObj) {
        var controller = typeof AbortController === 'function' ? new AbortController() : null;
        var headers = {
            'Accept': 'application/json, text/plain, */*',
            'Authorization': 'Bearer ' + token
        };
        var options = {
            method: method || 'GET',
            credentials: 'include',
            cache: 'no-store',
            redirect: 'manual',
            headers: headers
        };
        if (bodyObj !== undefined && bodyObj !== null) {
            headers['Content-Type'] = 'application/json';
            options.body = JSON.stringify(bodyObj);
        }
        if (controller) options.signal = controller.signal;

        return new Promise(function (resolve, reject) {
            var settled = false;
            var timer = setTimeout(function () {
                if (settled) return;
                settled = true;
                if (controller) {
                    try { controller.abort(); } catch (e) { /* 忽略中止异常 */ }
                }
                reject(makeError('读取' + label + '超时，请确认网络和登录状态后重试', 'timeout'));
            }, REQUEST_TIMEOUT_MS);

            function finish(fn, value) {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                fn(value);
            }

            fetch(path, options).then(function (response) {
                if (response.type === 'opaqueredirect' || response.status === 401 || response.status === 403) {
                    finish(reject, makeError(SESSION_EXPIRED_MSG, 'auth'));
                    return;
                }
                if (!response.ok) {
                    finish(reject, makeError('教务系统返回错误（代码 ' + response.status + '），请重新登录或稍后重试', 'http'));
                    return;
                }
                response.text().then(function (raw) {
                    var trimmed = String(raw || '').replace(/^\s+|\s+$/g, '');
                    if (!trimmed) {
                        finish(resolve, null);
                        return;
                    }
                    if (trimmed.charAt(0) === '<') {
                        finish(reject, makeError(SESSION_EXPIRED_MSG, 'auth'));
                        return;
                    }
                    var payload;
                    try {
                        payload = JSON.parse(trimmed);
                    } catch (e) {
                        finish(reject, makeError('教务系统没有返回可读取的' + label + '，请重新登录后再试', 'nonjson'));
                        return;
                    }
                    finish(resolve, payload);
                }, function () {
                    finish(reject, makeError('教务系统没有返回可读取的' + label + '，请稍后重试', 'read'));
                });
            }, function () {
                finish(reject, makeError('连不上教务系统，请确认网络畅通并已登录重庆工程学院新教务系统后重试', 'network'));
            });
        });
    }

    function unwrap(json) {
        if (json && typeof json === 'object' && !Array.isArray(json) && json.data !== undefined) {
            return json.data;
        }
        return json;
    }

    function sessionSortKey(session) {
        var bStr = session.beginDate ? String(session.beginDate) : '';
        var dateMatch = /^(\d{4})-(\d{2})-(\d{2})/.exec(bStr);
        if (dateMatch) {
            return Number(dateMatch[1] + dateMatch[2] + dateMatch[3]);
        }
        var name = session.name || '';
        var ym = /\d{4}/.exec(name);
        var year = ym ? Number(ym[0]) : 0;
        var termMatch = /第([一二三四五六七八\d]+)学期|([春夏秋冬])/.exec(name);
        var term = 0;
        if (termMatch) {
            if (termMatch[1] !== undefined) {
                term = hasOwn(TERM_NUM, termMatch[1]) ? TERM_NUM[termMatch[1]] : (parseInt(termMatch[1], 10) || 0);
            } else if (termMatch[2] !== undefined) {
                term = hasOwn(TERM_NUM, termMatch[2]) ? TERM_NUM[termMatch[2]] : 0;
            }
        }
        return year * 100 + term;
    }

    function normalizeSessionList(arr) {
        var out = [];
        if (!Array.isArray(arr)) return out;
        for (var i = 0; i < arr.length; i++) {
            var s = arr[i];
            if (!s || typeof s !== 'object' || Array.isArray(s)) continue;
            if (s.id === null || s.id === undefined) continue;
            var idStr = text(s.id);
            if (!idStr) continue;
            var nameStr = (s.name !== null && s.name !== undefined && text(s.name)) ? text(s.name) : idStr;
            var beginStr = (s.beginDate !== null && s.beginDate !== undefined && text(s.beginDate)) ? text(s.beginDate) : null;
            out.push({ id: idStr, name: nameStr, beginDate: beginStr });
        }
        return out;
    }

    function findSessionById(list, targetId) {
        for (var i = 0; i < list.length; i++) {
            if (list[i].id === targetId) return list[i];
        }
        return null;
    }

    function fetchSessionInfo(token) {
        return requestJson(PATH_SESSION_INFO, token, '学期信息', 'GET').then(function (infoJson) {
            if (!infoJson || typeof infoJson !== 'object' || Array.isArray(infoJson)) {
                throw makeError('教务系统返回的学期信息格式异常，请重新登录后再试', 'format');
            }
            var data = unwrap(infoJson);
            if (!data || typeof data !== 'object' || Array.isArray(data)) data = {};
            var rawCurId = infoJson.curSessionId !== undefined && infoJson.curSessionId !== null
                ? infoJson.curSessionId
                : (data.curSessionId !== undefined && data.curSessionId !== null
                    ? data.curSessionId
                    : (data.id !== undefined && data.id !== null ? data.id : infoJson.id));
            var curSessionId = (rawCurId !== undefined && rawCurId !== null && text(rawCurId)) ? text(rawCurId) : null;

            var rawFinder = Array.isArray(infoJson.sessionFinder)
                ? infoJson.sessionFinder
                : (Array.isArray(data.sessionFinder) ? data.sessionFinder : []);
            var finderSessions = normalizeSessionList(rawFinder);

            return requestJson(PATH_SESSION_RELEASE, token, '已发布课表的学期', 'GET').then(function (releaseJson) {
                var releaseData = unwrap(releaseJson);
                return normalizeSessionList(releaseData);
            }, function (err) {
                if (err && err.ncKind === 'auth') throw err;
                return [];
            }).then(function (releaseSessions) {
                var sessions = releaseSessions.length > 0 ? releaseSessions : finderSessions;

                return requestJson(PATH_SESSION_LIST, token, '学期列表', 'GET').then(function (listJson) {
                    var listData = unwrap(listJson);
                    var voList = (listData && typeof listData === 'object' && Array.isArray(listData.sessionVOList))
                        ? listData.sessionVOList
                        : (listJson && typeof listJson === 'object' && Array.isArray(listJson.sessionVOList) ? listJson.sessionVOList : []);
                    var byId = {};
                    for (var i = 0; i < voList.length; i++) {
                        var vo = voList[i];
                        if (!vo || typeof vo !== 'object' || vo.id === null || vo.id === undefined) continue;
                        var vid = text(vo.id);
                        if (vid && vo.beginDate !== null && vo.beginDate !== undefined && text(vo.beginDate)) {
                            byId['s' + vid] = text(vo.beginDate);
                        }
                    }
                    for (var j = 0; j < sessions.length; j++) {
                        if (!sessions[j].beginDate && hasOwn(byId, 's' + sessions[j].id)) {
                            sessions[j].beginDate = byId['s' + sessions[j].id];
                        }
                    }
                    for (var k = 0; k < finderSessions.length; k++) {
                        if (!finderSessions[k].beginDate && hasOwn(byId, 's' + finderSessions[k].id)) {
                            finderSessions[k].beginDate = byId['s' + finderSessions[k].id];
                        }
                    }
                    return { curSessionId: curSessionId, sessions: sessions, finderSessions: finderSessions };
                }, function (err) {
                    if (err && err.ncKind === 'auth') throw err;
                    return { curSessionId: curSessionId, sessions: sessions, finderSessions: finderSessions };
                });
            });
        }).then(function (info) {
            if (info.curSessionId) {
                var matched = findSessionById(info.sessions, info.curSessionId) || findSessionById(info.finderSessions, info.curSessionId);
                return {
                    id: info.curSessionId,
                    name: matched ? matched.name : '',
                    beginDate: matched ? matched.beginDate : null,
                    termInferred: false
                };
            }
            if (!info.sessions.length) {
                throw makeError('没有找到可用的学期信息，请确认已登录重庆工程学院新教务系统后再试', 'empty');
            }
            var sorted = info.sessions.slice(0);
            sorted.sort(function (a, b) {
                return sessionSortKey(b) - sessionSortKey(a);
            });
            return {
                id: sorted[0].id,
                name: sorted[0].name,
                beginDate: sorted[0].beginDate,
                termInferred: true
            };
        });
    }

    function fetchStudentId(token) {
        var cached = getCachedStudentId();
        if (cached) return Promise.resolve(cached);
        return requestJson(PATH_SIMPLE_USER, token, '账号信息', 'GET').then(function (json) {
            var candidates = [json, unwrap(json)];
            for (var i = 0; i < candidates.length; i++) {
                var info = candidates[i];
                if (!info || typeof info !== 'object' || Array.isArray(info)) continue;
                var sid = info.code !== undefined && info.code !== null
                    ? info.code
                    : (info.userCode !== undefined && info.userCode !== null ? info.userCode : info.account);
                if (isPlausibleStudentId(sid)) return text(sid);
            }
            throw makeError(NO_STUDENT_ID_MSG, 'studentId');
        }, function (err) {
            if (err && err.ncKind === 'auth') throw err;
            throw makeError(NO_STUDENT_ID_MSG, 'studentId');
        });
    }

    function fetchSessionBeginDate(sessionId, token) {
        var url = PATH_SESSION_DETAIL + encodeURIComponent(sessionId);
        return requestJson(url, token, '学期起止信息', 'GET').then(function (json) {
            if (!json || typeof json !== 'object' || Array.isArray(json)) {
                return { detailFailed: false, beginDate: null };
            }
            var data = unwrap(json);
            if (!data || typeof data !== 'object' || Array.isArray(data)) data = {};
            var raw = (data.beginDate !== undefined && data.beginDate !== null)
                ? data.beginDate
                : (json.beginDate !== undefined && json.beginDate !== null ? json.beginDate : null);
            return {
                detailFailed: false,
                beginDate: (raw !== null && text(raw)) ? text(raw) : null
            };
        }, function (err) {
            if (err && err.ncKind === 'auth') throw err;
            return { detailFailed: true, beginDate: null };
        });
    }

    function fetchMaxWeek(sessionId, token) {
        var url = PATH_MAX_WEEK + encodeURIComponent(sessionId);
        return requestJson(url, token, '最大周数', 'GET').then(function (json) {
            var val = unwrap(json);
            if (typeof val !== 'number' && typeof val !== 'string') return null;
            if (val === '') return null;
            var n = Number(val);
            if (isFinite(n) && Math.floor(n) === n && n > 0) return n;
            return null;
        }, function (err) {
            if (err && err.ncKind === 'auth') throw err;
            return null;
        });
    }

    function fetchTimeSlots(token) {
        return requestJson(PATH_LARGE_PERIOD, token, '节次时间', 'GET').then(function (json) {
            var groups = unwrap(json);
            if (!Array.isArray(groups)) {
                return { timeSlotsFailed: false, timeSlots: [] };
            }
            var periods = (groups[0] && Array.isArray(groups[0].periodList)) ? groups[0].periodList : [];
            if (periods.length === 0 && groups.length > 0) {
                for (var g = 0; g < groups.length; g++) {
                    var plist = (groups[g] && Array.isArray(groups[g].periodList)) ? groups[g].periodList : [];
                    for (var k = 0; k < plist.length; k++) {
                        periods.push(plist[k]);
                    }
                }
            }
            var out = [];
            for (var i = 0; i < periods.length; i++) {
                var p = periods[i];
                if (!p || typeof p !== 'object' || Array.isArray(p)) continue;
                out.push({
                    smallPeriod: p.smallPeriod !== undefined ? p.smallPeriod : null,
                    startTime: p.startTime !== undefined ? p.startTime : null,
                    endTime: p.endTime !== undefined ? p.endTime : null
                });
            }
            return { timeSlotsFailed: false, timeSlots: out };
        }, function (err) {
            if (err && err.ncKind === 'auth') throw err;
            return { timeSlotsFailed: true, timeSlots: [] };
        });
    }

    function pickScheduleItems(list) {
        var out = [];
        for (var i = 0; i < list.length; i++) {
            var src = list[i];
            if (!src || typeof src !== 'object' || Array.isArray(src)) continue;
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

    function fetchScheduleList(url, studentId, token, label) {
        return requestJson(url, token, label, 'POST', [studentId]).then(function (json) {
            if (!json || typeof json !== 'object' || Array.isArray(json)) return [];
            var payload = unwrap(json);
            if (payload && typeof payload === 'object' && Array.isArray(payload.classTimetableVOList)) {
                return payload.classTimetableVOList;
            }
            if (Array.isArray(json.classTimetableVOList)) {
                return json.classTimetableVOList;
            }
            return [];
        });
    }

    function fetchSchedule(sessionId, studentId, token) {
        var encId = encodeURIComponent(sessionId);
        var primary = PATH_SCHED_PRIMARY + '?sessionId=' + encId;
        var fallback = PATH_SCHED_FALLBACK + '?sessionId=' + encId;
        return fetchScheduleList(primary, studentId, token, '课表').then(function (list) {
            if (list && list.length > 0) return pickScheduleItems(list);
            return fetchScheduleList(fallback, studentId, token, '课表').then(pickScheduleItems);
        }, function (err) {
            if (err && err.ncKind === 'auth') throw err;
            return fetchScheduleList(fallback, studentId, token, '课表').then(pickScheduleItems);
        });
    }

    checkEntryGuard();
    var token = readToken();
    var today = localTodayIso(new Date());

    return fetchSessionInfo(token).then(function (chosen) {
        return fetchStudentId(token).then(function (studentId) {
            return Promise.all([
                fetchSessionBeginDate(chosen.id, token),
                fetchMaxWeek(chosen.id, token),
                fetchTimeSlots(token),
                fetchSchedule(chosen.id, studentId, token)
            ]).then(function (results) {
                var detailRes = results[0];
                var maxWeek = results[1];
                var timeRes = results[2];
                var items = results[3];
                var beginDate = detailRes.beginDate !== null ? detailRes.beginDate : chosen.beginDate;
                return JSON.stringify({
                    semester: {
                        id: chosen.id,
                        name: chosen.name,
                        beginDate: beginDate,
                        termInferred: chosen.termInferred,
                        detailFailed: detailRes.detailFailed
                    },
                    maxWeek: maxWeek,
                    timeSlotsFailed: timeRes.timeSlotsFailed,
                    timeSlots: timeRes.timeSlots,
                    items: items,
                    now: today
                });
            });
        });
    });
})()
