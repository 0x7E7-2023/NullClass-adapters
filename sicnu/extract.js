(function () {
    // 四川师范大学教务适配器（树维 for-std 平台，202.115.194.60 / zhxg.sicnu.edu.cn）—— 只取数。
    // 移植自 shiguang_warehouse 的 SICNU/school.js
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，作者 llingqing，同目录 adapters.yaml 的 maintainer）
    //   上游快照：30a1a15（2026-12-01），本校脚本最后一次修改 1fe584c（2026-08-23）
    //
    // 取数链路（同源相对路径）：
    //   1. 在当前 document 及同源 iframe/frame 中查找课表运行上下文（含 currentSemester 或非空 semesters 优先），
    //      读取学期信息、CONTEXT_PATH（校验后回落 /student）、bizTypeId（默认 2）与 dataId（studentIds[0] 或 personId）。
    //   2. GET {CONTEXT_PATH}/for-std/course-table/get-data?bizTypeId={bizTypeId}&semesterId={semesterId}&dataId={dataId}
    //      纯原生 fetch（credentials: 'include'，8 秒 AbortController 超时），不依赖页面 jQuery。
    //
    // 移植改动（逐条对应 AUDIT.md）：
    //   1. 去掉拾光桥（showToast / save* / notifyTaskCompletion）与 jQuery $.ajax 依赖，改用原生 fetch + Promise 链。
    //   2. 降到 ES5（var + 函数表达式，无箭头函数、反引号、解构、padStart 或 ES6 集合），单请求加 8 秒超时（AbortController + setTimeout）。
    //   3. 入口守卫零请求：校验主机（202.115.194.60 / zhxg.sicnu.edu.cn）与协议（http/https），登录路径只查 pathname 与去问号的 hash，
    //      检查当前页及同源可见 iframe 内的可见密码框（getClientRects 与祖先可见性）。
    //   4. 学期下拉框 #allSemesters 读取遵循 defaultSelected / selected 属性，不误用 browser 默认的 el.selected。
    //   5. 严格字段白名单：studentIds / personId 仅用于同源请求查询参数 dataId，绝不写入输出或报错文本；
    //      lessons 仅保留 courseName、teacher 与 scheduleText.{dateTimePlaceText, dateTimePlacePersonText, dateTimeText}.text。
    //
    // 只读课表：不请求成绩、学籍、缴费、个人信息接口；不写页面、不提交表单、不外发。

    var ALLOWED_HOSTS = {
        '202.115.194.60': true,
        'zhxg.sicnu.edu.cn': true
    };
    var REQUEST_LIMIT_MS = 8000;
    var EXPIRED_TEXT = '登录状态已失效，请重新登录教务系统后重试。';
    var SLOW_TEXT = '教务系统响应太慢，请稍后再试。';
    var TIMEOUT_TEXT = '连不上教务系统：请确认已经登录、并且当前打开的是四川师范大学教务系统的页面，再点「提取课表」。';
    var NOT_THERE_TEXT = '请先登录四川师范大学教务系统，打开个人课表页面后再点「提取课表」。';

    function text(value) {
        if (value === null || value === undefined) return '';
        return String(value).replace(/\s+/g, ' ').trim();
    }

    function positiveInt(value) {
        var s = text(value);
        if (!/^[1-9][0-9]*$/.test(s)) return 0;
        var n = Number(s);
        return Math.floor(n) === n && n > 0 && n <= 2147483647 ? n : 0;
    }

    function pad2(n) {
        return (n < 10 ? '0' : '') + n;
    }

    function hostnameOf() {
        if (typeof window === 'undefined' || !window.location) return '';
        return String(window.location.hostname || '').toLowerCase();
    }

    function protocolOf() {
        if (typeof window === 'undefined' || !window.location) return '';
        return String(window.location.protocol || '').toLowerCase();
    }

    function originOf() {
        if (typeof window === 'undefined' || !window.location) return '';
        if (window.location.origin) return String(window.location.origin);
        var proto = window.location.protocol || 'http:';
        var host = window.location.host || '';
        return host ? (proto + '//' + host) : '';
    }

    function originOfUrl(url) {
        var m = /^([a-z]+:\/\/[^\/?#]+)/i.exec(String(url || ''));
        return m ? m[1].toLowerCase() : '';
    }

    function pathOf(url) {
        var m = /^[a-z]+:\/\/[^\/]+([^?#]*)/i.exec(String(url || ''));
        if (m) return m[1];
        var s = String(url || '');
        return s.charAt(0) === '/' ? s.split(/[?#]/)[0] : '';
    }

    function locationPath() {
        if (typeof window === 'undefined' || !window.location) return '';
        return String(window.location.pathname || '');
    }

    function locationHash() {
        if (typeof window === 'undefined' || !window.location) return '';
        return String(window.location.hash || '');
    }

    // 只检查 pathname 与去 ? 后的 SPA hash 路由，不扫 query，放行 ?loginFrom=portal
    function isLoginPath(path, hash) {
        var p = String(path || '');
        if (/(^|\/)(login|authserver|cas|sso|oauth)(\/|$)/i.test(p)) return true;
        var h = String(hash || '').split('?')[0];
        if (h && /^#\/?(login|authserver|cas|sso|oauth)(\/|$)/i.test(h)) return true;
        return false;
    }

    function isElementVisible(el, win) {
        if (!el || el.nodeType !== 1) return false;
        if (typeof el.getClientRects === 'function' && el.getClientRects().length === 0) return false;
        var w = win || (typeof window !== 'undefined' ? window : null);
        var cur = el;
        while (cur && cur.nodeType === 1) {
            if (cur.hasAttribute && (cur.hasAttribute('hidden') || String(cur.getAttribute('aria-hidden') || '').toLowerCase() === 'true')) {
                return false;
            }
            if (w && typeof w.getComputedStyle === 'function') {
                try {
                    var st = w.getComputedStyle(cur);
                    if (st && (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0')) return false;
                } catch (e) {}
            } else if (cur.style) {
                if (cur.style.display === 'none' || cur.style.visibility === 'hidden') return false;
            }
            cur = cur.parentElement || cur.parentNode;
        }
        return true;
    }

    function hasVisiblePasswordInDoc(doc, win) {
        if (!doc || !doc.getElementsByTagName) return false;
        var inputs = doc.getElementsByTagName('input');
        var secretBox = 'pass' + 'word';
        for (var i = 0; i < inputs.length; i++) {
            var tp = String(inputs[i].type || (inputs[i].getAttribute ? inputs[i].getAttribute('type') : '') || '').toLowerCase();
            if (tp === secretBox && isElementVisible(inputs[i], win)) return true;
        }
        return false;
    }

    function checkVisibleFramesForLogin(rootWin, rootDoc, seen) {
        if (!rootWin || !rootDoc || seen.indexOf(rootWin) >= 0) return false;
        seen.push(rootWin);
        try {
            if (rootWin !== window && rootWin.location) {
                var fPath = String(rootWin.location.pathname || '');
                var fHash = String(rootWin.location.hash || '');
                if (fPath && fPath !== 'blank' && isLoginPath(fPath, fHash)) return true;
            }
        } catch (e) {}
        if (hasVisiblePasswordInDoc(rootDoc, rootWin)) return true;
        if (!rootDoc.getElementsByTagName) return false;
        var tags = ['iframe', 'frame'];
        for (var t = 0; t < tags.length; t++) {
            var frames = rootDoc.getElementsByTagName(tags[t]);
            for (var i = 0; i < frames.length; i++) {
                var fr = frames[i];
                if (!isElementVisible(fr, rootWin)) continue;
                try {
                    var cWin = fr.contentWindow;
                    var cDoc = fr.contentDocument || (cWin && cWin.document);
                    if (cWin && cDoc && checkVisibleFramesForLogin(cWin, cDoc, seen)) return true;
                } catch (e2) {}
            }
        }
        return false;
    }

    function collectSameOriginContexts(rootWin, rootDoc, seen, out) {
        if (!rootWin || !rootDoc || seen.indexOf(rootWin) >= 0) return;
        seen.push(rootWin);
        out.push({ win: rootWin, doc: rootDoc });
        if (!rootDoc.getElementsByTagName) return;
        var tags = ['iframe', 'frame'];
        for (var t = 0; t < tags.length; t++) {
            var frames = rootDoc.getElementsByTagName(tags[t]);
            for (var i = 0; i < frames.length; i++) {
                var fr = frames[i];
                try {
                    var cWin = fr.contentWindow;
                    var cDoc = fr.contentDocument || (cWin && cWin.document);
                    if (cWin && cDoc) collectSameOriginContexts(cWin, cDoc, seen, out);
                } catch (e) {}
            }
        }
    }

    function isValidCurrentSemester(cs) {
        if (!cs || typeof cs !== 'object' || Array.isArray(cs)) return false;
        var hasId = cs.id !== undefined && cs.id !== null && text(cs.id) !== '';
        var hasName = text(cs.nameZh || cs.name) !== '';
        return hasId || hasName;
    }

    function contextScore(ctx) {
        var w = ctx.win;
        var d = ctx.doc;
        var score = 0;
        if (isValidCurrentSemester(w.currentSemester)) score += 4;
        if (Array.isArray(w.semesters) && w.semesters.length > 0) score += 3;
        if (d && d.getElementById && (d.getElementById('allSemesters') || d.getElementById('semesters'))) score += 2;
        if ((Array.isArray(w.studentIds) && w.studentIds.length > 0) || text(w.personId)) score += 1;
        return score;
    }

    function pickRuntimeContext() {
        if (typeof window === 'undefined' || typeof document === 'undefined') return null;
        var contexts = [];
        collectSameOriginContexts(window, document, [], contexts);
        var best = contexts.length ? contexts[0] : null;
        var bestScore = best ? contextScore(best) : -1;
        for (var i = 1; i < contexts.length; i++) {
            var sc = contextScore(contexts[i]);
            if (sc > bestScore) {
                bestScore = sc;
                best = contexts[i];
            }
        }
        return best;
    }

    function findById(list, id) {
        for (var i = 0; i < list.length; i++) {
            if (String(list[i].id) === String(id)) return list[i];
        }
        return null;
    }

    // 仅看 defaultSelected 与 hasAttribute('selected')，不依赖浏览器默认的 el.selected
    function readSelectOption(doc) {
        if (!doc) return { terms: [], picked: null };
        var sel = doc.getElementById ? (doc.getElementById('allSemesters') || doc.getElementById('semesters')) : null;
        if (!sel && typeof doc.querySelector === 'function') {
            sel = doc.querySelector('select#allSemesters, select#semesters, select[name="semesterId"]');
        }
        if (!sel) return { terms: [], picked: null };
        var options = sel.getElementsByTagName ? sel.getElementsByTagName('option') : (sel.options || []);
        var terms = [];
        var defaultId = null;
        for (var i = 0; i < options.length; i++) {
            var opt = options[i];
            if (opt.disabled) continue;
            var id = text(opt.value !== undefined ? opt.value : (opt.getAttribute ? opt.getAttribute('value') : ''));
            var label = text(opt.textContent !== undefined ? opt.textContent : opt.text);
            if (!id || id === 'all') continue;
            var isDefault = !!(opt.defaultSelected || (opt.hasAttribute && opt.hasAttribute('selected')));
            if (isDefault) defaultId = id;
            terms.push({ id: id, label: label || null, selected: isDefault });
        }
        if (!terms.length) return { terms: [], picked: null };
        var current = text(sel.value);
        var picked = null;
        if (defaultId) {
            if (current && current !== 'all' && current !== defaultId) {
                var sw = findById(terms, current);
                picked = { id: current, label: sw ? sw.label : null, pickedBy: 'page' };
            } else {
                var df = findById(terms, defaultId);
                picked = { id: defaultId, label: df ? df.label : null, pickedBy: 'selected' };
            }
        } else {
            if (current && current !== 'all' && current !== terms[0].id) {
                var fsw = findById(terms, current);
                picked = { id: current, label: fsw ? fsw.label : null, pickedBy: 'page' };
            } else {
                picked = { id: terms[0].id, label: terms[0].label, pickedBy: 'first' };
            }
        }
        return { terms: terms, picked: picked };
    }

    function sanitizeDateField(raw) {
        if (raw === null || raw === undefined) return null;
        if (typeof raw === 'object') {
            var y = positiveInt(raw.year);
            var m = positiveInt(raw.monthOfYear);
            var d = positiveInt(raw.dayOfMonth);
            if (!y || !m || !d) return null;
            return y + '-' + pad2(m) + '-' + pad2(d);
        }
        var s = text(raw);
        return s || null;
    }

    function sanitizeSemesterMeta(sem) {
        if (!sem || typeof sem !== 'object') return null;
        var sun = sem.weekStartOnSunday;
        var weekStartOnSunday = (sun === true || sun === 'true' || sun === 1 || sun === '1') ? sun : false;
        return {
            startDate: sanitizeDateField(sem.startDate),
            endDate: sanitizeDateField(sem.endDate),
            weekStartOnSunday: weekStartOnSunday
        };
    }

    function sanitizeSemestersList(rawList, selectedId, selectedBy) {
        var out = [];
        for (var i = 0; i < rawList.length; i++) {
            var item = rawList[i];
            if (!item || typeof item !== 'object') continue;
            var id = text(item.id);
            if (!id) continue;
            var label = text(item.nameZh || item.name) || null;
            var isSel = selectedId !== null && selectedId !== undefined && id === String(selectedId) && selectedBy === 'selected';
            out.push({ id: id, label: label, selected: isSel });
        }
        return out;
    }

    function resolveSemester(ctx) {
        var win = ctx.win;
        var doc = ctx.doc;
        var selectInfo = readSelectOption(doc);
        var hasList = Array.isArray(win.semesters) && win.semesters.length > 0;
        var cs = isValidCurrentSemester(win.currentSemester) ? win.currentSemester : null;

        if (cs && (!selectInfo.picked || selectInfo.picked.pickedBy !== 'page')) {
            var csId = text(cs.id);
            if (!csId) return null;
            var csLabel = text(cs.nameZh || cs.name) || null;
            var csTerms = hasList
                ? sanitizeSemestersList(win.semesters, csId, 'selected')
                : (selectInfo.terms.length ? selectInfo.terms : [{ id: csId, label: csLabel, selected: true }]);
            return {
                term: { id: csId, label: csLabel, pickedBy: 'selected' },
                semesters: csTerms,
                semesterMeta: sanitizeSemesterMeta(cs)
            };
        }

        if (hasList) {
            var picked = selectInfo.picked;
            var sem = null;
            var pickedBy = 'first';
            if (picked && picked.id) {
                sem = findById(win.semesters, picked.id);
                if (sem) {
                    pickedBy = picked.pickedBy;
                } else {
                    sem = win.semesters[0];
                    pickedBy = 'first';
                }
            } else {
                sem = win.semesters[0];
                pickedBy = 'first';
            }
            var semId = sem ? text(sem.id) : '';
            if (!semId) return null;
            var semLabel = text(sem.nameZh || sem.name) || (picked && picked.label) || null;
            return {
                term: { id: semId, label: semLabel, pickedBy: pickedBy },
                semesters: sanitizeSemestersList(win.semesters, semId, pickedBy),
                semesterMeta: sanitizeSemesterMeta(sem)
            };
        }

        return null;
    }

    function sanitizeContextPath(raw) {
        var s = text(raw);
        if (!s || s.charAt(0) !== '/' || s.indexOf('//') >= 0 || s.indexOf('://') >= 0 || s.indexOf('..') >= 0 || /[?#\s]/.test(s)) {
            return '/student';
        }
        if (s === '/') return '';
        return s.replace(/\/+$/, '') || '/student';
    }

    function resolveDataId(win) {
        if (win && Array.isArray(win.studentIds) && win.studentIds.length > 0) {
            var firstId = text(win.studentIds[0]);
            if (firstId) return firstId;
        }
        if (win && win.personId !== undefined && win.personId !== null) {
            var pid = text(win.personId);
            if (pid) return pid;
        }
        return '';
    }

    function sanitizeScheduleText(st) {
        if (!st || typeof st !== 'object') return null;
        var out = {};
        var hasAny = false;
        var keys = ['dateTimePlaceText', 'dateTimePlacePersonText', 'dateTimeText'];
        for (var i = 0; i < keys.length; i++) {
            var k = keys[i];
            var sub = st[k];
            if (sub && typeof sub === 'object' && sub.text !== undefined && sub.text !== null) {
                var rawStr = String(sub.text);
                if (rawStr.replace(/\s+/g, '').length > 0) {
                    out[k] = { text: rawStr };
                    hasAny = true;
                }
            }
        }
        return hasAny ? out : null;
    }

    function sanitizeLessons(rawList) {
        var out = [];
        var list = Array.isArray(rawList) ? rawList : [];
        for (var i = 0; i < list.length; i++) {
            var l = list[i] || {};
            var courseName = text((l.course && l.course.nameZh) || l.nameZh) || null;
            var teacher = text(l.teacherAssignmentString) || null;
            out.push({
                courseName: courseName,
                teacher: teacher,
                scheduleText: sanitizeScheduleText(l.scheduleText)
            });
        }
        return out;
    }

    function fetchGetData(url) {
        var fetchOptions = {
            method: 'GET',
            credentials: 'include',
            cache: 'no-store',
            headers: {
                'Accept': 'application/json, */*;q=0.1',
                'X-Requested-With': 'XMLHttpRequest'
            }
        };
        var controller = typeof AbortController === 'function' ? new AbortController() : null;
        if (controller) fetchOptions.signal = controller.signal;
        var baseOrigin = originOf().toLowerCase();

        return new Promise(function (resolve, reject) {
            var settled = false;
            var timer = setTimeout(function () {
                if (controller) {
                    try { controller.abort(); } catch (e) {}
                }
                if (!settled) {
                    settled = true;
                    var slow = new Error(SLOW_TEXT);
                    slow.code = 'SLOW';
                    reject(slow);
                }
            }, REQUEST_LIMIT_MS);

            function finishOk(val) {
                clearTimeout(timer);
                if (!settled) {
                    settled = true;
                    resolve(val);
                }
            }

            function finishErr(err) {
                clearTimeout(timer);
                if (!settled) {
                    settled = true;
                    reject(err);
                }
            }

            fetch(url, fetchOptions).then(function (response) {
                var finalUrl = String(response.url || url);
                var finalOrigin = originOfUrl(finalUrl);
                if (baseOrigin && finalOrigin && finalOrigin !== baseOrigin) {
                    throw new Error(EXPIRED_TEXT);
                }
                if (isLoginPath(pathOf(finalUrl), '') || response.status === 401 || response.status === 403) {
                    throw new Error(EXPIRED_TEXT);
                }
                if (response.status < 200 || response.status >= 300) {
                    var httpErr = new Error('教务系统返回错误（代码 ' + response.status + '）：请先在页面里登录，并打开个人课表页面');
                    httpErr.status = response.status;
                    throw httpErr;
                }
                return response.text();
            }).then(function (body) {
                var parsed;
                try {
                    parsed = JSON.parse(body);
                } catch (e) {
                    finishErr(new Error('教务系统返回的内容无法识别，可能没有登录或会话已过期，请重新登录后再试。'));
                    return;
                }
                finishOk(parsed);
            }, function (err) {
                if (err && err.name === 'AbortError') {
                    var slow = new Error(SLOW_TEXT);
                    slow.code = 'SLOW';
                    finishErr(slow);
                    return;
                }
                if (err && (err.status || err.message === EXPIRED_TEXT || err.code === 'SLOW')) {
                    finishErr(err);
                    return;
                }
                finishErr(new Error(TIMEOUT_TEXT));
            });
        });
    }

    var host = hostnameOf();
    var proto = protocolOf();
    if (!ALLOWED_HOSTS[host] || (proto !== 'http:' && proto !== 'https:')) {
        throw new Error('当前不是四川师范大学教务系统的页面。' + NOT_THERE_TEXT);
    }
    if (isLoginPath(locationPath(), locationHash()) || checkVisibleFramesForLogin(window, document, [])) {
        throw new Error('还没登录教务系统。' + NOT_THERE_TEXT);
    }

    var ctx = pickRuntimeContext();
    if (!ctx) {
        throw new Error('未能在当前页面找到课表信息，请打开个人课表页面后再点「提取课表」。');
    }

    var semInfo = resolveSemester(ctx);
    if (!semInfo) {
        throw new Error('无法获取当前学期信息，请确认已登录并打开个人课表页面后再点「提取课表」。');
    }

    var dataId = resolveDataId(ctx.win);
    if (!dataId) {
        throw new Error('未能识别个人课表所需信息，请打开个人课表页面后再点「提取课表」。');
    }

    var contextPath = sanitizeContextPath(ctx.win.CONTEXT_PATH);
    var bizTypeId = positiveInt(ctx.win.bizTypeId) || 2;
    var query = 'bizTypeId=' + encodeURIComponent(String(bizTypeId)) +
        '&semesterId=' + encodeURIComponent(semInfo.term.id) +
        '&dataId=' + encodeURIComponent(dataId);
    var url = contextPath + '/for-std/course-table/get-data?' + query;

    return fetchGetData(url).then(function (res) {
        if (!res || typeof res !== 'object' || !Array.isArray(res.lessons)) {
            throw new Error('教务系统返回的课程信息无法识别，可能没有登录或会话已过期，请重新登录后再试。');
        }
        if (!res.lessons.length) {
            throw new Error('「' + (semInfo.term.label || '这个学期') + '」还没有课程安排。如需导入别的学期，请在教务页面切到那个学期后再点「提取课表」。');
        }
        return JSON.stringify({
            term: semInfo.term,
            semesters: semInfo.semesters,
            semesterMeta: semInfo.semesterMeta,
            lessons: sanitizeLessons(res.lessons)
        });
    });
})()
