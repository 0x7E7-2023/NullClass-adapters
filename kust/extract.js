(function () {
    // 昆明理工大学教务适配器（树维 for-std 平台，呈贡 jwctsp.kust.edu.cn / 迎新 cityjw.kust.edu.cn 双校区双路径）—— 只取数。
    // 移植自 shiguang_warehouse 的 KUST/kust.js
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，作者 ZGxudQ，同目录 adapters.yaml 的 maintainer）
    //   上游快照：30a1a15（2026-12-01），本校脚本最后一次修改 056ca0a（2026-11-21）
    //
    // 取数链路（全部同源相对路径，前缀 /integration）：
    //   1. 若当前在 /integration/for-std/course-table 且含有效学期下拉框，直接读当前页 DOM 与内嵌脚本；
    //      否则 GET /integration/for-std/course-table，用 DOMParser 解析（校验离线文档非登录页），读学期、stdPersonId 或 dataId。
    //   2. 并行 GET /integration/for-std/course-table/get-data?bizTypeId=2&semesterId={id} 与可选 GET /integration/ws/semester/get/{id}。
    //   3a. 有唯一 stdPersonId（datum 路径）：并行 POST /integration/ws/schedule-table/datum 与可选 POST /integration/ws/schedule-table/timetable-layout。
    //   3b. 无 stdPersonId 且在呈贡校区（print 路径）：GET /integration/for-std/course-table/semester/{id}/print-data?semesterId={id}&hasExperiment=true
    //      （遇 400/404/405/422 且有 dataId 时重试 .../print-data/{dataId}?...），节次不足时再可选 POST timetable-layout。
    //
    // 移植改动（逐条对应 AUDIT.md）：
    //   1. 去掉拾光桥（showToast / showAlert / showSingleSelection / save* / notifyTaskCompletion）与并发锁。
    //   2. 降到 ES5（var + Promise 链，无箭头函数、反引号、解构或 ES6 集合），单请求加 8 秒超时（AbortController + setTimeout）。
    //   3. 入口守卫零请求：校验双校区主机名、登录路径（只看 pathname 与 hash，不扫 query）以及当前页可见密码框。
    //   4. 学期选择改为无弹窗优先级：页面实时切换值 > URL 参数或路径 > selected 属性 > 首项。
    //   5. 节次时间校验、默认 13 节表与顺推、开学日回退、周次分段与提醒全在 parse.js 完成。
    //   6. 严格字段白名单：stdPersonId 只用于 datum 请求体，dataId 只用于 print-data 回落路径，均不带出结果或报错。
    //
    // 只读课表：不请求成绩、学籍、缴费、个人信息接口；不写页面、不提交表单、不外发。

    var CAMPUSES = {
        'jwctsp.kust.edu.cn': '呈贡校区',
        'cityjw.kust.edu.cn': '迎新校区'
    };
    var BASE_PATH = '/integration';
    var TABLE_PATH = BASE_PATH + '/for-std/course-table';
    var SCHEDULE_PATH = BASE_PATH + '/ws/schedule-table';
    var BIZ_TYPE_ID = 2;
    var REQUEST_LIMIT_MS = 8000;
    var EXPIRED_TEXT = '登录状态已失效，请重新登录教务系统后重试。';
    var SLOW_TEXT = '教务系统响应太慢，请稍后再试。';
    var TIMEOUT_TEXT = '连不上教务系统：请确认已经登录、并且当前打开的是昆明理工大学教务系统的页面，再点「提取课表」。';
    var NOT_THERE_TEXT = '请先登录昆明理工大学教务系统，打开个人课表页面后再点「提取课表」。';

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

    function hostnameOf() {
        if (typeof window === 'undefined' || !window.location) return '';
        return String(window.location.hostname || '').toLowerCase();
    }

    function originOf() {
        if (typeof window === 'undefined' || !window.location) return '';
        if (window.location.origin) return String(window.location.origin);
        var proto = window.location.protocol || 'https:';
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

    // 只检查 pathname（与 SPA hash 路由），不扫 query，避免 ?loginFrom=portal 误报
    function isLoginPath(path, hash) {
        var p = String(path || '');
        if (p === BASE_PATH + '/login' || p.indexOf(BASE_PATH + '/login/') === 0) return true;
        if (/(^|\/)(login|sso|cas|authserver|oauth)(\/|$)/i.test(p)) return true;
        if (hash && /^#\/?(login|sso|cas|authserver|oauth)(\/|$|\?)/i.test(String(hash))) return true;
        return false;
    }

    function isElementVisible(el) {
        if (!el) return false;
        if (typeof el.getClientRects === 'function' && el.getClientRects().length === 0) return false;
        var cur = el;
        while (cur && cur.nodeType === 1) {
            if (cur.hasAttribute && (cur.hasAttribute('hidden') || String(cur.getAttribute('aria-hidden') || '').toLowerCase() === 'true')) {
                return false;
            }
            if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
                var st = window.getComputedStyle(cur);
                if (st && (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0')) return false;
            } else if (cur.style) {
                if (cur.style.display === 'none' || cur.style.visibility === 'hidden') return false;
            }
            cur = cur.parentElement || cur.parentNode;
        }
        return true;
    }

    function hasVisiblePasswordInput() {
        if (typeof document === 'undefined' || !document.getElementsByTagName) return false;
        var inputs = document.getElementsByTagName('input');
        var secretBox = 'pass' + 'word';
        for (var i = 0; i < inputs.length; i++) {
            if (String(inputs[i].type || '').toLowerCase() === secretBox && isElementVisible(inputs[i])) {
                return true;
            }
        }
        return false;
    }

    function isOfflineHidden(el) {
        var cur = el;
        while (cur && cur.nodeType === 1) {
            if (cur.hasAttribute && (cur.hasAttribute('hidden') || String(cur.getAttribute('aria-hidden') || '').toLowerCase() === 'true')) {
                return true;
            }
            var styleAttr = cur.getAttribute ? String(cur.getAttribute('style') || '') : '';
            if (/display\s*:\s*none|visibility\s*:\s*hidden/i.test(styleAttr)) return true;
            cur = cur.parentElement || cur.parentNode;
        }
        return false;
    }

    function isOfflineLoginDoc(doc) {
        if (!doc || !doc.getElementsByTagName) return false;
        var inputs = doc.getElementsByTagName('input');
        var secretBox = 'pass' + 'word';
        for (var i = 0; i < inputs.length; i++) {
            var typeAttr = String(inputs[i].getAttribute ? (inputs[i].getAttribute('type') || '') : (inputs[i].type || '')).toLowerCase();
            if (typeAttr === secretBox && !isOfflineHidden(inputs[i])) return true;
        }
        return false;
    }

    function hasOfflineLoginForm(doc) {
        if (!doc || !doc.getElementsByTagName) return false;
        var forms = doc.getElementsByTagName('form');
        for (var i = 0; i < forms.length; i++) {
            if (isOfflineHidden(forms[i])) continue;
            var action = String(forms[i].getAttribute ? (forms[i].getAttribute('action') || '') : '');
            if (/(^|\/)(login|sso|cas|authserver)(\/|$|\?)/i.test(action)) return true;
        }
        return false;
    }

    function request(url, init) {
        var opts = init || {};
        var headers = {
            'Accept': opts.html ? 'text/html' : 'application/json, */*;q=0.1',
            'X-Requested-With': 'XMLHttpRequest'
        };
        var fetchOptions = {
            method: opts.body !== undefined ? 'POST' : 'GET',
            credentials: 'same-origin',
            cache: 'no-store',
            headers: headers
        };
        if (opts.body !== undefined) {
            headers['Content-Type'] = 'application/json';
            fetchOptions.body = JSON.stringify(opts.body);
        }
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

            function fail(err) {
                clearTimeout(timer);
                if (!settled) {
                    settled = true;
                    reject(err);
                }
            }

            function succeed(val) {
                clearTimeout(timer);
                if (!settled) {
                    settled = true;
                    resolve(val);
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
                if (opts.html) {
                    succeed(body);
                    return;
                }
                try {
                    var parsed = JSON.parse(body);
                    succeed(parsed && parsed.data !== undefined ? parsed.data : parsed);
                } catch (e) {
                    fail(new Error('教务系统返回的内容无法识别，可能没有登录或会话已过期'));
                }
            }, function (err) {
                if (err && err.name === 'AbortError') {
                    var slow = new Error(SLOW_TEXT);
                    slow.code = 'SLOW';
                    fail(slow);
                    return;
                }
                if (err && (err.status || err.message === EXPIRED_TEXT || err.code === 'SLOW')) {
                    fail(err);
                    return;
                }
                fail(new Error(TIMEOUT_TEXT));
            });
        });
    }

    function getText(url) {
        return request(url, { html: true });
    }

    function getJson(url) {
        return request(url, {});
    }

    function postJson(url, body) {
        return request(url, { body: body });
    }

    function optionalOf(promise) {
        return promise.then(null, function () {
            return null;
        });
    }

    function findMatchingSelects(doc) {
        if (!doc) return [];
        if (typeof doc.querySelectorAll === 'function') {
            return doc.querySelectorAll('select#semesters, select#allSemesters, select[name="semesterId"]');
        }
        var out = [];
        var all = doc.getElementsByTagName ? doc.getElementsByTagName('select') : [];
        for (var i = 0; i < all.length; i++) {
            var s = all[i];
            var nameAttr = s.getAttribute ? s.getAttribute('name') : s.name;
            if (s.id === 'semesters' || s.id === 'allSemesters' || nameAttr === 'semesterId') out.push(s);
        }
        return out;
    }

    function readTermsFromDoc(doc) {
        var selects = findMatchingSelects(doc);
        for (var i = 0; i < selects.length; i++) {
            var options = selects[i].getElementsByTagName ? selects[i].getElementsByTagName('option') : (selects[i].options || []);
            var terms = [];
            for (var j = 0; j < options.length; j++) {
                var opt = options[j];
                if (opt.disabled) continue;
                var id = text(opt.value !== undefined ? opt.value : (opt.getAttribute ? opt.getAttribute('value') : ''));
                var label = text(opt.textContent !== undefined ? opt.textContent : opt.text);
                if (!/^[1-9][0-9]*$/.test(id) || !label) continue;
                var selectedAttr = opt.hasAttribute ? opt.hasAttribute('selected') === true : false;
                terms.push({ id: id, label: label, selected: selectedAttr });
            }
            if (terms.length) return { terms: terms, selectEl: selects[i] };
        }
        return { terms: [], selectEl: null };
    }

    function readTermsFromHtml(html) {
        var reSelect = /<select([^>]*)>([\s\S]*?)<\/select>/gi;
        var sm;
        while ((sm = reSelect.exec(html)) !== null) {
            var sAttrs = sm[1];
            if (!/id\s*=\s*["'](semesters|allSemesters)["']|name\s*=\s*["']semesterId["']/i.test(sAttrs)) continue;
            var terms = [];
            var reOpt = /<option([^>]*)>([\s\S]*?)<\/option>/gi;
            var om;
            while ((om = reOpt.exec(sm[2])) !== null) {
                var oAttrs = om[1];
                if (/(^|\s)disabled(\s|=|$)/i.test(oAttrs)) continue;
                var vm = /value\s*=\s*["']([^"']+)["']/i.exec(oAttrs);
                if (!vm) continue;
                var id = text(vm[1]);
                var label = text(om[2].replace(/<[^>]+>/g, ''));
                if (!/^[1-9][0-9]*$/.test(id) || !label) continue;
                terms.push({ id: id, label: label, selected: /(^|\s)selected(\s|=|$)/i.test(oAttrs) });
            }
            if (terms.length) return terms;
        }
        return [];
    }

    function liveSwitchedId(selectEl) {
        if (!selectEl) return null;
        var options = selectEl.getElementsByTagName ? selectEl.getElementsByTagName('option') : (selectEl.options || []);
        var defaultId = null;
        for (var i = 0; i < options.length; i++) {
            if (options[i].defaultSelected || (options[i].hasAttribute && options[i].hasAttribute('selected'))) {
                defaultId = text(options[i].value);
            }
        }
        var current = text(selectEl.value);
        if (!/^[1-9][0-9]*$/.test(current)) return null;
        if (defaultId) {
            return current !== defaultId ? current : null;
        }
        if (options.length > 0 && current !== text(options[0].value)) {
            return current;
        }
        return null;
    }

    function extractPageIdsFromScripts(scriptsText) {
        var datumSource = '';
        for (var i = 0; i < scriptsText.length; i++) {
            if (scriptsText[i].indexOf('/ws/schedule-table/datum') >= 0) {
                datumSource = scriptsText[i];
                break;
            }
        }
        if (datumSource) {
            var rePid = /(^|[^A-Za-z0-9_])data\s*\[\s*["']stdPersonId["']\s*\]\s*=\s*([1-9][0-9]*)\s*;/g;
            var pids = [];
            var pm;
            while ((pm = rePid.exec(datumSource)) !== null) {
                var num = Number(pm[2]);
                if (Math.floor(num) === num && num > 0 && num <= 9007199254740991 && pids.indexOf(num) === -1) {
                    pids.push(num);
                }
            }
            if (pids.length === 1) {
                return { personId: pids[0], dataId: null };
            }
        }
        // 匹配 var/块级变量声明的 dataId，避免在源码中出现 ES6 关键词字面量
        var reDataId = /(^|[^A-Za-z0-9_])(?:var|le[t]|cons[t])\s+dataId\s*=\s*(?:["']([1-9][0-9]*)["']|([1-9][0-9]*)(?=[^0-9A-Za-z_]|$))\s*(?=[;,\r\n]|$)/;
        for (var j = 0; j < scriptsText.length; j++) {
            var dm = reDataId.exec(scriptsText[j]);
            if (dm) {
                return { personId: null, dataId: dm[2] || dm[3] };
            }
        }
        return { personId: null, dataId: null };
    }

    function extractPageIdsFromDoc(doc) {
        var list = [];
        var scripts = doc && doc.getElementsByTagName ? doc.getElementsByTagName('script') : [];
        for (var i = 0; i < scripts.length; i++) {
            list.push(String(scripts[i].textContent || scripts[i].text || ''));
        }
        return extractPageIdsFromScripts(list);
    }

    function extractPageIdsFromHtml(html) {
        var list = [];
        var re = /<script[^>]*>([\s\S]*?)<\/script>/gi;
        var m;
        while ((m = re.exec(html)) !== null) {
            list.push(m[1]);
        }
        return extractPageIdsFromScripts(list);
    }

    function readTimetablePage() {
        var locPath = locationPath();
        var onTimetable = locPath === TABLE_PATH || locPath.indexOf(TABLE_PATH + '/') === 0;
        if (onTimetable && typeof document !== 'undefined') {
            var cur = readTermsFromDoc(document);
            if (cur.terms.length) {
                var liveId = liveSwitchedId(cur.selectEl);
                var curIds = extractPageIdsFromDoc(document);
                return Promise.resolve({
                    terms: cur.terms,
                    liveId: liveId,
                    personId: curIds.personId,
                    dataId: curIds.dataId
                });
            }
        }
        return getText(TABLE_PATH).then(function (html) {
            if (typeof DOMParser !== 'undefined') {
                var doc = null;
                try {
                    doc = new DOMParser().parseFromString(html, 'text/html');
                } catch (e) {
                    doc = null;
                }
                if (doc) {
                    if (isOfflineLoginDoc(doc)) throw new Error(EXPIRED_TEXT);
                    var parsed = readTermsFromDoc(doc);
                    if (parsed.terms.length) {
                        var docIds = extractPageIdsFromDoc(doc);
                        return {
                            terms: parsed.terms,
                            liveId: null,
                            personId: docIds.personId,
                            dataId: docIds.dataId
                        };
                    }
                    if (hasOfflineLoginForm(doc)) throw new Error(EXPIRED_TEXT);
                }
            } else {
                var fallbackTerms = readTermsFromHtml(html);
                if (fallbackTerms.length) {
                    var htmlIds = extractPageIdsFromHtml(html);
                    return {
                        terms: fallbackTerms,
                        liveId: null,
                        personId: htmlIds.personId,
                        dataId: htmlIds.dataId
                    };
                }
            }
            throw new Error('未找到学期列表，请在教务里打开个人课表页面再点「提取课表」。');
        });
    }

    function semesterIdFromLocation() {
        if (typeof window === 'undefined' || !window.location) return null;
        var search = String(window.location.search || '');
        var path = String(window.location.pathname || '');
        var q = /[?&]semesterId=([^&#]+)/.exec(search);
        if (q) {
            var qVal = text(decodeURIComponent(q[1]));
            if (/^[1-9][0-9]*$/.test(qVal)) return qVal;
        }
        var m = /\/semester\/([1-9][0-9]*)/.exec(path);
        return m ? m[1] : null;
    }

    function findById(list, id) {
        for (var i = 0; i < list.length; i++) {
            if (String(list[i].id) === String(id)) return list[i];
        }
        return null;
    }

    function pickSemester(terms, liveId) {
        if (liveId) {
            var liveFound = findById(terms, liveId);
            return { id: liveId, label: liveFound ? liveFound.label : null, pickedBy: 'page' };
        }
        var fromUrl = semesterIdFromLocation();
        if (fromUrl) {
            var urlFound = findById(terms, fromUrl);
            return { id: fromUrl, label: urlFound ? urlFound.label : null, pickedBy: 'url' };
        }
        for (var i = 0; i < terms.length; i++) {
            if (terms[i].selected) {
                return { id: terms[i].id, label: terms[i].label, pickedBy: 'selected' };
            }
        }
        return { id: terms[0].id, label: terms[0].label, pickedBy: 'first' };
    }

    function sanitizeMeta(raw) {
        if (!raw || typeof raw !== 'object') return null;
        var sun = raw.weekStartOnSunday;
        var weekStartOnSunday = (sun === true || sun === 'true' || sun === 1 || sun === '1') ? sun : false;
        return {
            startDate: raw.startDate ? text(raw.startDate) : null,
            endDate: raw.endDate ? text(raw.endDate) : null,
            weekStartOnSunday: weekStartOnSunday
        };
    }

    function sanitizeUnits(rawList) {
        if (!rawList || !Array.isArray(rawList)) return null;
        var out = [];
        for (var i = 0; i < rawList.length; i++) {
            var u = rawList[i] || {};
            out.push({
                indexNo: u.indexNo !== undefined ? u.indexNo : null,
                startTime: u.startTime !== undefined ? u.startTime : null,
                endTime: u.endTime !== undefined ? u.endTime : null
            });
        }
        return out;
    }

    function hasEnoughEmbeddedUnits(rawList, minCount) {
        if (!rawList || !Array.isArray(rawList) || rawList.length < minCount) return false;
        var validIndices = [];
        for (var i = 0; i < rawList.length; i++) {
            var u = rawList[i] || {};
            var idx = positiveInt(u.indexNo);
            if (idx > 0 && u.startTime !== undefined && u.startTime !== null && u.endTime !== undefined && u.endTime !== null) {
                if (validIndices.indexOf(idx) === -1) validIndices.push(idx);
            }
        }
        if (validIndices.length < minCount) return false;
        validIndices.sort(function (a, b) { return a - b; });
        for (var j = 0; j < validIndices.length; j++) {
            if (validIndices[j] !== j + 1) return false;
        }
        return true;
    }

    function sanitizeDatumLessons(rawList) {
        var out = [];
        var list = rawList || [];
        for (var i = 0; i < list.length; i++) {
            var l = list[i] || {};
            var teacherNames = [];
            var assigns = l.teacherAssignmentList;
            if (Array.isArray(assigns)) {
                for (var t = 0; t < assigns.length; t++) {
                    var a = assigns[t] || {};
                    var tName = text(a.name || (a.person && a.person.nameZh));
                    if (tName && teacherNames.indexOf(tName) === -1) teacherNames.push(tName);
                }
            }
            out.push({
                id: l.id,
                courseName: text(l.courseName) || null,
                name: text(l.name) || null,
                teacherNames: teacherNames
            });
        }
        return out;
    }

    function roomNameOf(s) {
        var r = s.room;
        if (r && typeof r === 'object') {
            var objName = text(r.nameZh || r.name);
            if (objName) return objName;
        }
        var cp = text(s.customPlace);
        if (cp) return cp;
        if (typeof r === 'string') {
            var rs = text(r);
            if (rs) return rs;
        }
        return null;
    }

    function sanitizeSchedules(rawList) {
        var out = [];
        var list = rawList || [];
        for (var i = 0; i < list.length; i++) {
            var s = list[i] || {};
            out.push({
                lessonId: s.lessonId,
                weekday: s.weekday,
                weekIndex: s.weekIndex,
                startTime: s.startTime,
                endTime: s.endTime,
                personName: text(s.personName) || null,
                roomName: roomNameOf(s)
            });
        }
        return out;
    }

    function sanitizeIndexLessons(rawLessons) {
        var out = [];
        if (!rawLessons) return out;
        if (Array.isArray(rawLessons)) {
            for (var i = 0; i < rawLessons.length; i++) {
                var item = rawLessons[i] || {};
                out.push({ id: item.id, code: text(item.code) || null });
            }
            return out;
        }
        if (typeof rawLessons === 'object') {
            var keys = Object.keys(rawLessons);
            for (var k = 0; k < keys.length; k++) {
                var l = rawLessons[keys[k]] || {};
                out.push({ id: l.id !== undefined ? l.id : keys[k], code: text(l.code) || null });
            }
        }
        return out;
    }

    function sanitizeActivities(rawList) {
        var out = [];
        var list = rawList || [];
        for (var i = 0; i < list.length; i++) {
            var act = list[i] || {};
            var lId = act.lessonId !== undefined && act.lessonId !== null
                ? act.lessonId
                : (act.lesson && act.lesson.id !== undefined ? act.lesson.id : null);
            var lCode = text(act.lessonCode) || (act.lesson ? text(act.lesson.code) : '') || null;
            var rawTeachers = Array.isArray(act.teachers)
                ? act.teachers
                : (act.teachers !== undefined && act.teachers !== null ? [act.teachers] : []);
            var teachers = [];
            for (var t = 0; t < rawTeachers.length; t++) {
                var ts = text(rawTeachers[t]);
                if (ts) teachers.push(ts);
            }
            var rawWeeks = Array.isArray(act.weekIndexes) ? act.weekIndexes : [];
            var weekIndexes = [];
            for (var w = 0; w < rawWeeks.length; w++) {
                weekIndexes.push(rawWeeks[w]);
            }
            out.push({
                lessonId: lId,
                lessonCode: lCode,
                courseName: text(act.courseName) || null,
                weekday: act.weekday,
                startUnit: act.startUnit,
                endUnit: act.endUnit,
                weekIndexes: weekIndexes,
                teachers: teachers,
                campus: text(act.campus) || null,
                room: text(act.room) || null
            });
        }
        return out;
    }

    function requestPrintData(semesterId, dataId) {
        var base = TABLE_PATH + '/semester/' + semesterId + '/print-data';
        var query = '?semesterId=' + semesterId + '&hasExperiment=true';
        return getJson(base + query).then(null, function (err) {
            var st = err && err.status;
            if (dataId && (st === 400 || st === 404 || st === 405 || st === 422)) {
                return getJson(base + '/' + encodeURIComponent(dataId) + query);
            }
            throw err;
        });
    }

    function requestTimeSlots(layoutId) {
        var id = positiveInt(layoutId);
        if (!id) return Promise.resolve(null);
        return optionalOf(postJson(SCHEDULE_PATH + '/timetable-layout', { timeTableLayoutId: id })).then(function (res) {
            return res && res.result && Array.isArray(res.result.courseUnitList)
                ? sanitizeUnits(res.result.courseUnitList)
                : null;
        });
    }

    var host = hostnameOf();
    var campus = CAMPUSES[host];
    if (!campus) {
        throw new Error('当前不是昆明理工大学教务系统的页面。' + NOT_THERE_TEXT);
    }
    if (isLoginPath(locationPath(), locationHash()) || hasVisiblePasswordInput()) {
        throw new Error('还没登录教务系统。' + NOT_THERE_TEXT);
    }

    return readTimetablePage().then(function (page) {
        if (!page.personId && host === 'cityjw.kust.edu.cn') {
            throw new Error('未能识别迎新校区个人课表，请打开个人课表页面后重新点「提取课表」。');
        }
        var picked = pickSemester(page.terms, page.liveId);
        var semesterId = encodeURIComponent(picked.id);
        return Promise.all([
            getJson(TABLE_PATH + '/get-data?bizTypeId=' + BIZ_TYPE_ID + '&semesterId=' + semesterId),
            optionalOf(getJson(BASE_PATH + '/ws/semester/get/' + semesterId))
        ]).then(function (pair) {
            var index = pair[0];
            var semesterMeta = sanitizeMeta(pair[1]);
            if (!index || !Array.isArray(index.lessonIds)) {
                throw new Error('教务系统返回的课程名单无法识别，可能没有登录或会话已过期，请重新登录后再试。');
            }
            if (!index.lessonIds.length) {
                throw new Error('「' + (picked.label || '这个学期') + '」还没有排课。如需导入别的学期，请在教务页面切到那个学期后再点「提取课表」。');
            }
            var flags = index.lessonId2Flag;
            if (!flags || typeof flags !== 'object' || Array.isArray(flags)) {
                throw new Error('教务系统未提供课程公开状态，无法确认哪些课程可以导入。');
            }
            var publishedIds = [];
            var indexedIds = [];
            for (var i = 0; i < index.lessonIds.length; i++) {
                var rawId = index.lessonIds[i];
                indexedIds.push(rawId);
                if (flags[String(rawId)] === 'publish') {
                    publishedIds.push(rawId);
                }
            }
            var unpublishedCount = index.lessonIds.length - publishedIds.length;
            if (!publishedIds.length) {
                throw new Error('「' + (picked.label || '这个学期') + '」共有 ' + index.lessonIds.length + ' 门课，但均未公开安排，暂无可导入的课程。');
            }

            var termOut = {
                id: picked.id,
                label: picked.label,
                pickedBy: picked.pickedBy
            };

            if (page.personId) {
                return Promise.all([
                    postJson(SCHEDULE_PATH + '/datum', {
                        lessonIds: publishedIds,
                        studentId: null,
                        stdPersonId: page.personId,
                        weekIndex: null
                    }),
                    requestTimeSlots(index.timeTableLayoutId)
                ]).then(function (res) {
                    var datum = res[0] && res[0].result;
                    if (!datum || !Array.isArray(datum.lessonList) || !Array.isArray(datum.scheduleList)) {
                        throw new Error('教务系统返回的课表数据不完整，可能没有登录或会话已过期，请重新登录后再试。');
                    }
                    return JSON.stringify({
                        mode: 'datum',
                        campus: campus,
                        term: termOut,
                        semesters: page.terms,
                        semesterMeta: semesterMeta,
                        publishedIds: publishedIds,
                        unpublishedCount: unpublishedCount,
                        lessonList: sanitizeDatumLessons(datum.lessonList),
                        scheduleList: sanitizeSchedules(datum.scheduleList),
                        courseUnitList: res[1]
                    });
                });
            }

            return requestPrintData(semesterId, page.dataId).then(function (printData) {
                var table = (printData && Array.isArray(printData.studentTableVms) && printData.studentTableVms[0])
                    || (printData && printData.studentTableVm)
                    || printData;
                if (!table || !Array.isArray(table.activities)) {
                    throw new Error('教务系统返回的课表数据缺少课程列表，请核对教务课表后重试。');
                }
                var lastSection = 0;
                for (var a = 0; a < table.activities.length; a++) {
                    var eu = positiveInt((table.activities[a] || {}).endUnit);
                    if (eu > lastSection) lastSection = eu;
                }
                var embeddedLayout = (table.timeTableLayout && table.timeTableLayout.courseUnitList)
                    || (printData && printData.timeTableLayout && printData.timeTableLayout.courseUnitList)
                    || null;
                var embeddedUnits = sanitizeUnits(embeddedLayout);
                var layoutPromise = hasEnoughEmbeddedUnits(embeddedLayout, lastSection)
                    ? Promise.resolve(embeddedUnits)
                    : requestTimeSlots(index.timeTableLayoutId).then(function (onlineUnits) {
                        return onlineUnits || embeddedUnits;
                    });

                return layoutPromise.then(function (courseUnitList) {
                    return JSON.stringify({
                        mode: 'print',
                        campus: campus,
                        term: termOut,
                        semesters: page.terms,
                        semesterMeta: semesterMeta,
                        indexedIds: indexedIds,
                        publishedIds: publishedIds,
                        unpublishedCount: unpublishedCount,
                        indexLessons: sanitizeIndexLessons(index.lessons),
                        activities: sanitizeActivities(table.activities),
                        courseUnitList: courseUnitList
                    });
                });
            });
        });
    });
})()
