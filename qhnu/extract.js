(function () {
    // 青海师范大学（研究生）教务系统课表提取 —— 第一步：只取数。
    //
    // 移植自 shiguang_warehouse 的 QHNU/qhnu_01.js（686 行）
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，作者 shixiaogaoya）
    //   上游快照 30a1a15（2026-12-01），本校脚本提交 a214870（2026-09-02）。
    //
    // 移植改动：
    //   1. 改为 ES5 与 Promise 链；去掉上游 showSingleSelection 选学期弹窗、拾光桥保存回调、toast 提示与控制台日志。
    //   2. 入口守卫零请求拦截：仅放行 yjsxt.qhnu.edu.cn 与标准端口（''、'80'、'443'，允许 http:/https:），
    //      拒绝 one.qhnu.edu.cn 统一门户及其他主机；检查 pathname 与去问号后的 SPA hash 是否含登录路由
    //      （/login、/authserver、/cas、/sso、/oauth、/pass，不扫 query，放行 ?loginFrom=portal），
    //      并递归检查当前页及可见同源子框架内是否存在可见密码框（跳过隐藏改密弹窗）。
    //   3. 仅通过 window.localStorage.getItem('sys-auth-token') 读取令牌作 Authorization: Bearer 请求头
    //      （不枚举存储，绝不写入输出、报错或测试样例），缺失时零请求报错。
    //   4. 分页拉取学期列表与选定学期课表（上限 20 页防死循环，校验 content、totalElements 一致性、
    //      空页、重复与溢出），单请求 8 秒 AbortController 超时且 redirect: 'manual' 拦截 opaqueredirect；
    //      自动选定当前学期（优先 sfdq === '0'，否则按 YYYY年(秋|夏|春)季学期 倒序取最新），
    //      严格按白名单提取 selectedSemester、items 与 now。
    //
    // 请求清单（均为同源相对路径，credentials: 'include'）：
    //   1. GET /adminApi/kernel/config/xqgl/NoAuth?page=<p>&size=999&sort=xqdm,desc
    //   2. GET /adminApi/cloud-jx/api/xs/stuxkjg/NotAuth?page=<p>&size=999&sort=createTime,desc&xqcode=<id>

    var EXPECTED_HOST = 'yjsxt.qhnu.edu.cn';
    var TOKEN_KEY = 'sys-auth-token';
    var SEMESTER_PATH = '/adminApi/kernel/config/xqgl/NoAuth';
    var SCHEDULE_PATH = '/adminApi/cloud-jx/api/xs/stuxkjg/NotAuth';
    var REQUEST_TIMEOUT_MS = 8000;
    var PAGE_SIZE = 999;
    var MAX_PAGES = 20;

    var WRONG_SITE_MSG = '当前不是青海师范大学研究生教务系统页面，请先进入研究生教务系统并登录后再点「提取课表」';
    var LOGIN_PAGE_MSG = '当前页面处于登录状态，请先登录青海师范大学研究生教务系统后再点「提取课表」';
    var NO_TOKEN_MSG = '没有检测到登录状态，请先登录青海师范大学研究生教务系统后再点「提取课表」';
    var READ_TOKEN_ERR_MSG = '无法读取登录状态，请重新登录青海师范大学研究生教务系统后再点「提取课表」';
    var SESSION_EXPIRED_MSG = '登录状态可能已失效，请重新登录青海师范大学研究生教务系统后再点「提取课表」';

    var JSS_FIELDS = ['js_Xm', 'jsmc', 'lxfs', 'kszc', 'jszc', 'skzc_Dm', 'sjms'];
    var SEASON_ORDER = { '秋': 0, '夏': 1, '春': 2 };

    function hasOwn(obj, key) {
        return Object.prototype.hasOwnProperty.call(obj, key);
    }

    function text(value) {
        if (value === null || value === undefined) return '';
        return String(value).replace(/\s+/g, ' ').replace(/^\s+|\s+$/g, '');
    }

    function isInt(value) {
        return typeof value === 'number' && isFinite(value) && Math.floor(value) === value;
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
        var raw = null;
        try {
            raw = window.localStorage.getItem(TOKEN_KEY);
        } catch (e) {
            throw new Error(READ_TOKEN_ERR_MSG);
        }
        if (typeof raw !== 'string') {
            throw new Error(NO_TOKEN_MSG);
        }
        var trimmed = text(raw);
        if (!trimmed) {
            throw new Error(NO_TOKEN_MSG);
        }
        return trimmed;
    }

    function requestJson(path, token, label) {
        var controller = typeof AbortController === 'function' ? new AbortController() : null;
        var options = {
            method: 'GET',
            credentials: 'include',
            cache: 'no-store',
            redirect: 'manual',
            headers: {
                'Accept': 'application/json',
                'Authorization': 'Bearer ' + token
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
                reject(new Error('读取' + label + '超时，请确认网络和登录状态后重试'));
            }, REQUEST_TIMEOUT_MS);

            function finish(fn, value) {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                fn(value);
            }

            fetch(path, options).then(function (response) {
                if (response.type === 'opaqueredirect' || response.status === 401 || response.status === 403) {
                    finish(reject, new Error(SESSION_EXPIRED_MSG));
                    return;
                }
                if (!response.ok) {
                    finish(reject, new Error('教务系统返回错误（代码 ' + response.status + '），请重新登录或稍后重试'));
                    return;
                }
                response.text().then(function (raw) {
                    var trimmed = String(raw || '').replace(/^\s+|\s+$/g, '');
                    if (!trimmed || trimmed.charAt(0) === '<') {
                        finish(reject, new Error(SESSION_EXPIRED_MSG));
                        return;
                    }
                    var payload;
                    try {
                        payload = JSON.parse(trimmed);
                    } catch (e) {
                        finish(reject, new Error('教务系统没有返回可读取的' + label + '，请重新登录后再试'));
                        return;
                    }
                    finish(resolve, payload);
                }, function () {
                    finish(reject, new Error('教务系统没有返回可读取的' + label + '，请稍后重试'));
                });
            }, function () {
                finish(reject, new Error('连不上教务系统，请确认网络畅通并已登录青海师范大学研究生教务系统后重试'));
            });
        });
    }

    function validatePageResponse(payload, label) {
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
            throw new Error('教务系统返回的' + label + '格式异常，请重新登录后再试');
        }
        if (!Array.isArray(payload.content)) {
            throw new Error('教务系统返回的' + label + '缺少记录列表，请重新登录后再试');
        }
        var total = payload.totalElements;
        if (!isInt(total) || total < 0) {
            throw new Error('教务系统返回的' + label + '总数无效，请重新登录后再试');
        }
        return {
            content: payload.content,
            totalElements: total
        };
    }

    function fetchAllPages(fetchPage, getSignature, messages, allowEmpty) {
        var records = [];
        var seen = {};
        var expectedTotal = null;
        var page = 0;

        function next() {
            if (expectedTotal !== null && records.length >= expectedTotal) {
                if (records.length !== expectedTotal) {
                    return Promise.reject(new Error(messages.incomplete));
                }
                return Promise.resolve(records);
            }
            if (page >= MAX_PAGES) {
                return Promise.reject(new Error(messages.tooManyPages));
            }
            return fetchPage(page).then(function (pageResult) {
                if (expectedTotal === null) {
                    expectedTotal = pageResult.totalElements;
                    if (expectedTotal === 0 && pageResult.content.length === 0) {
                        if (allowEmpty) return records;
                        return Promise.reject(new Error(messages.empty));
                    }
                } else if (pageResult.totalElements !== expectedTotal) {
                    return Promise.reject(new Error(messages.totalChanged));
                }

                if (pageResult.content.length === 0) {
                    return Promise.reject(new Error(messages.emptyPage));
                }

                for (var i = 0; i < pageResult.content.length; i++) {
                    var item = pageResult.content[i];
                    var sig = getSignature(item);
                    var key = 's' + sig;
                    if (hasOwn(seen, key)) {
                        return Promise.reject(new Error(messages.duplicate));
                    }
                    seen[key] = true;
                    records.push(item);
                }

                if (records.length > expectedTotal) {
                    return Promise.reject(new Error(messages.overflow));
                }

                page += 1;
                return next();
            });
        }

        return next();
    }

    function requireText(value, msg) {
        if (typeof value !== 'string') {
            throw new Error(msg);
        }
        var s = text(value);
        if (!s) {
            throw new Error(msg);
        }
        return s;
    }

    function fetchAllSemesters(token) {
        return fetchAllPages(
            function (page) {
                var url = SEMESTER_PATH + '?page=' + page + '&size=' + PAGE_SIZE + '&sort=xqdm,desc';
                return requestJson(url, token, '学期列表').then(function (payload) {
                    var pageRes = validatePageResponse(payload, '学期列表');
                    var mapped = [];
                    for (var i = 0; i < pageRes.content.length; i++) {
                        var sem = pageRes.content[i];
                        if (!sem || typeof sem !== 'object' || Array.isArray(sem)) {
                            throw new Error('教务系统返回的学期列表第 ' + (i + 1) + ' 项格式异常，请稍后重试');
                        }
                        var idVal = requireText(sem.id, '教务系统返回的学期编号缺失，请稍后重试');
                        var nameVal = requireText(sem.xqmc, '教务系统返回的学期名称缺失，请稍后重试');
                        var sfdqVal = (sem.sfdq === null || sem.sfdq === undefined) ? '' : text(sem.sfdq);
                        mapped.push({
                            id: idVal,
                            xqmc: nameVal,
                            sfdq: sfdqVal
                        });
                    }
                    return {
                        totalElements: pageRes.totalElements,
                        content: mapped
                    };
                });
            },
            function (sem) { return sem.id; },
            {
                empty: '没有找到可用的学期信息，请确认已登录青海师范大学研究生教务系统后再试',
                totalChanged: '读取学期列表时总数发生变化，请稍后重试',
                emptyPage: '学期列表在读取完成前返回空页，请稍后重试',
                duplicate: '学期列表出现重复编号，请稍后重试',
                overflow: '学期列表记录数超过声明总数，请稍后重试',
                incomplete: '学期列表未完整返回，请稍后重试',
                tooManyPages: '学期列表页数过多，已停止读取，请稍后重试'
            },
            false
        );
    }

    function chooseSemester(semesters) {
        if (!semesters || semesters.length === 0) {
            throw new Error('没有找到可用的学期信息，请确认已登录青海师范大学研究生教务系统后再试');
        }
        for (var i = 0; i < semesters.length; i++) {
            if (String(semesters[i].sfdq) === '0') {
                return {
                    id: semesters[i].id,
                    xqmc: semesters[i].xqmc
                };
            }
        }
        var entries = [];
        for (var j = 0; j < semesters.length; j++) {
            var sem = semesters[j];
            var m = /^(\d{4})年(春|夏|秋)季学期$/.exec(sem.xqmc);
            entries.push({
                semester: sem,
                originalIndex: j,
                year: m ? parseInt(m[1], 10) : null,
                season: m ? m[2] : null
            });
        }
        entries.sort(function (left, right) {
            if (left.year !== null && right.year === null) return -1;
            if (left.year === null && right.year !== null) return 1;
            if (left.year !== null && right.year !== null) {
                if (left.year !== right.year) return right.year - left.year;
                var diff = SEASON_ORDER[left.season] - SEASON_ORDER[right.season];
                if (diff !== 0) return diff;
            }
            return left.originalIndex - right.originalIndex;
        });
        return {
            id: entries[0].semester.id,
            xqmc: entries[0].semester.xqmc
        };
    }

    function pickScheduleItem(src) {
        if (!src || typeof src !== 'object' || Array.isArray(src)) {
            return { kcmc: null, kcMc: null, xqEntity: null, jss: [] };
        }
        var pk = (src.pkxxwh && typeof src.pkxxwh === 'object' && !Array.isArray(src.pkxxwh)) ? src.pkxxwh : null;
        var rawXq = (src.xqEntity && typeof src.xqEntity === 'object' && !Array.isArray(src.xqEntity)) ? src.xqEntity : null;
        var xqEntity = null;
        if (rawXq) {
            xqEntity = {
                ksrq: rawXq.ksrq !== undefined ? rawXq.ksrq : null,
                jsrq: rawXq.jsrq !== undefined ? rawXq.jsrq : null,
                xqmc: rawXq.xqmc !== undefined ? rawXq.xqmc : null
            };
        }
        var rawJss = (pk && Array.isArray(pk.jss)) ? pk.jss : [];
        var jss = [];
        for (var i = 0; i < rawJss.length; i++) {
            var jsrc = rawJss[i];
            if (!jsrc || typeof jsrc !== 'object' || Array.isArray(jsrc)) continue;
            var jdst = {};
            for (var k = 0; k < JSS_FIELDS.length; k++) {
                var field = JSS_FIELDS[k];
                if (hasOwn(jsrc, field) && jsrc[field] !== undefined) {
                    jdst[field] = jsrc[field];
                }
            }
            jss.push(jdst);
        }
        return {
            kcmc: src.kcmc !== undefined ? src.kcmc : null,
            kcMc: (pk && pk.kcMc !== undefined) ? pk.kcMc : null,
            xqEntity: xqEntity,
            jss: jss
        };
    }

    function fetchAllScheduleRecords(semesterId, token) {
        return fetchAllPages(
            function (page) {
                var url = SCHEDULE_PATH + '?page=' + page + '&size=' + PAGE_SIZE +
                    '&sort=createTime,desc&xqcode=' + encodeURIComponent(semesterId);
                return requestJson(url, token, '课表').then(function (payload) {
                    return validatePageResponse(payload, '课表');
                });
            },
            function (record) { return JSON.stringify(record); },
            {
                empty: '当前学期暂无课程安排',
                totalChanged: '读取课表时总数发生变化，请稍后重试',
                emptyPage: '课表分页在读取完成前返回空页，请稍后重试',
                duplicate: '课表分页出现重复记录，请稍后重试',
                overflow: '课表记录数超过声明总数，请稍后重试',
                incomplete: '课表记录未完整返回，请稍后重试',
                tooManyPages: '课表分页页数过多，已停止读取，请稍后重试'
            },
            true
        ).then(function (records) {
            var out = [];
            for (var i = 0; i < records.length; i++) {
                out.push(pickScheduleItem(records[i]));
            }
            return out;
        });
    }

    checkEntryGuard();
    var token = readToken();
    var today = localTodayIso(new Date());

    return fetchAllSemesters(token).then(function (semesters) {
        var selected = chooseSemester(semesters);
        return fetchAllScheduleRecords(selected.id, token).then(function (items) {
            return JSON.stringify({
                selectedSemester: selected,
                items: items,
                now: today
            });
        });
    });
})()
