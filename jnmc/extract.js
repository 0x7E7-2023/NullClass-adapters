(function () {
    // 济宁医学院教务适配器（乘方教务，210.44.16.13）—— 第一步：只取数，把教务的原始数据按白名单交出去。
    //
    // 移植自 shiguang_warehouse 的 JNMC/jnmc.js（376 行）
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，作者 yukoimi）
    //   上游快照 30a1a15（2026-12-01），本校脚本最后一次修改 2fd7de0（2026-10-02）。
    // 模板：同平台已审计的 cmc / cqut / sicnu。
    //
    // 移植改动：
    //   1. 改为 ES5 与 Promise 链；彻底去掉上游 showAlert / showSingleSelection 弹窗及拾光保存桥调用，
    //      只做白名单取数交给 parse.js。
    //   2. 入口守卫零请求拦截：仅放行 210.44.16.13（http:/https:，标准端口 '' / '80' / '443'），
    //      只查 pathname 与去问号后的 SPA hash 中的登录路径（放行 ?loginFrom=portal），
    //      并检查当前页及可见同源 iframe 内的可见密码框（隐藏修改密码弹窗不误判）。
    //   3. 全部同源相对路径请求均启用 8 秒 AbortController 超时（完成或失败时 clearTimeout），
    //      credentials: 'include'、cache: 'no-store'、redirect: 'manual'（拦 opaqueredirect）：
    //      - 必选 GET /xsgrkbcx!getXsgrbkList.action，DOMParser 解析 #xnxqdm
    //        （defaultSelected / hasAttribute('selected') 优先，兜底首非空项，不盲查 el.selected），
    //        记录 selectedTerm: { value, label, source } 与 otherTermCount；
    //      - 必选 GET /xsgrkbcx!xsAllKbList.action?xnxqdm=<enc>，用正则提取 var kbxx=[…] 并 JSON.parse，
    //        行白名单仅留 { kcmc, teaxms, jxcdmc, jxcdmcs, xq, jcdm2, zcs }；
    //      - 按 kbxx 最大周次（上限封顶 30 周）分批并发拉取 GET /xsgrkbcx!getKbRq.action?xnxqdm=<enc>&zc=<week>
    //        （每批 3 并发、8 秒单超时、20 秒总截止，429/5xx 余量 >5 秒重试 1 次；
    //        401/403/HTML/opaqueredirect 立即报登录失效；非鉴权失败记入 failedWeeks，全失败仍可用 kbxx 兜底）。
    //
    // 输出：{ selectedTerm, otherTermCount, kbxx, weeklyRows, weekDates, successfulWeeks, failedWeeks, now }

    var HOST = '210.44.16.13';
    var PAGE_PATH = '/xsgrkbcx!getXsgrbkList.action';
    var ALL_KB_PATH = '/xsgrkbcx!xsAllKbList.action';
    var WEEK_KB_PATH = '/xsgrkbcx!getKbRq.action';

    var REQUEST_TIMEOUT_MS = 8000;
    var TOTAL_DEADLINE_MS = 20000;
    var RETRY_MIN_REMAINING_MS = 5000;
    var BATCH_SIZE = 3;
    var MAX_WEEK = 30;
    var MAX_PAGE_LEN = 3000000;
    var MAX_WEEK_LEN = 2000000;
    var MAX_DATE_ROWS = 20;

    var LOGIN_HINT = '请先在页面里登录济宁医学院教务系统，确认能看到课表后，再点「提取课表」';
    var PORTAL_HINT = '当前打开的不是济宁医学院的教务系统页面。请先登录教务系统，确认能看到课表后，再点「提取课表」';
    var EXPIRED_HINT = '登录状态已失效，请重新登录济宁医学院教务系统后再试';

    var KBXX_FIELDS = ['kcmc', 'teaxms', 'jxcdmc', 'jxcdmcs', 'xq', 'jcdm2', 'zcs'];
    var WEEKLY_FIELDS = ['kcmc', 'teaxms', 'jxcdmc', 'jxcdmcs', 'xq', 'jcdm2'];

    function textOf(value) {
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

    function has(dict, key) {
        return Object.prototype.hasOwnProperty.call(dict, key);
    }

    function isHiddenAttr(el) {
        if (!el || !el.hasAttribute) return false;
        if (el.hasAttribute('hidden')) return true;
        return String(el.getAttribute('aria-hidden') || '').toLowerCase() === 'true';
    }

    function isElementVisible(el, win) {
        if (!el || el.nodeType !== 1) return false;
        if (typeof el.getClientRects === 'function' && el.getClientRects().length === 0) return false;
        if (el.tagName === 'IFRAME' || el.tagName === 'FRAME') {
            if (el.getBoundingClientRect) {
                var box = el.getBoundingClientRect();
                if (!box || box.width <= 0 || box.height <= 0) return false;
            }
        }
        var view = win || window;
        var cur = el;
        while (cur && cur.nodeType === 1) {
            if (isHiddenAttr(cur)) return false;
            if (view && typeof view.getComputedStyle === 'function') {
                try {
                    var st = view.getComputedStyle(cur);
                    if (st && (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0')) return false;
                } catch (e) { /* 忽略样式读取异常 */ }
            } else if (cur.style && (cur.style.display === 'none' || cur.style.visibility === 'hidden')) {
                return false;
            }
            cur = cur.parentElement || cur.parentNode;
        }
        return true;
    }

    function isVisibleOffline(el) {
        var cur = el;
        while (cur && cur.nodeType === 1) {
            if (isHiddenAttr(cur)) return false;
            if (cur.style && (cur.style.display === 'none' || cur.style.visibility === 'hidden')) return false;
            var styleAttr = cur.getAttribute ? String(cur.getAttribute('style') || '').toLowerCase() : '';
            if (styleAttr && (/display\s*:\s*none/.test(styleAttr) || /visibility\s*:\s*hidden/.test(styleAttr))) {
                return false;
            }
            cur = cur.parentElement || cur.parentNode;
        }
        return true;
    }

    function hasVisiblePasswordInDoc(doc, win, offline) {
        if (!doc || !doc.getElementsByTagName) return false;
        var inputs = doc.getElementsByTagName('input');
        var secretType = 'pass' + 'word';
        for (var i = 0; i < inputs.length; i++) {
            var tp = String(inputs[i].type || (inputs[i].getAttribute ? inputs[i].getAttribute('type') : '') || '').toLowerCase();
            if (tp !== secretType) continue;
            if (offline) {
                if (isVisibleOffline(inputs[i])) return true;
            } else if (isElementVisible(inputs[i], win)) {
                return true;
            }
        }
        return false;
    }

    function isLoginRoute(pathname, hash) {
        var p = String(pathname || '');
        if (/(?:^|\/)(?:login|authserver|cas|sso|oauth|pass)(?:\/|$|[._-])/i.test(p)) return true;
        var h = String(hash || '').split('?')[0].replace(/^#/, '');
        if (h && /(?:^|\/)(?:login|authserver|cas|sso|oauth|pass)(?:\/|$|[._-])/i.test(h)) return true;
        return false;
    }

    function hasLoginFrameOrBox(rootWin, rootDoc, seen, depth) {
        if (!rootWin || !rootDoc || depth > 4 || seen.indexOf(rootWin) >= 0) return false;
        seen.push(rootWin);
        try {
            if (rootWin !== window && rootWin.location) {
                var fp = String(rootWin.location.pathname || '');
                var fh = String(rootWin.location.hash || '');
                if (fp && fp !== 'blank' && isLoginRoute(fp, fh)) return true;
            }
        } catch (e) { /* 忽略跨域 frame */ }
        if (hasVisiblePasswordInDoc(rootDoc, rootWin, false)) return true;
        if (!rootDoc.getElementsByTagName) return false;
        var tags = ['iframe', 'frame'];
        for (var t = 0; t < tags.length; t++) {
            var frames = rootDoc.getElementsByTagName(tags[t]);
            for (var i = 0; i < frames.length; i++) {
                if (!isElementVisible(frames[i], rootWin)) continue;
                try {
                    var cWin = frames[i].contentWindow;
                    var cDoc = frames[i].contentDocument || (cWin && cWin.document);
                    if (cWin && cDoc && hasLoginFrameOrBox(cWin, cDoc, seen, depth + 1)) return true;
                } catch (e2) { /* 跨域框架跳过 */ }
            }
        }
        return false;
    }

    function checkEntryGuard() {
        var loc = window.location || {};
        var proto = String(loc.protocol || '').toLowerCase();
        var hostName = String(loc.hostname || '').toLowerCase();
        var port = String(loc.port || '');
        if ((proto !== 'http:' && proto !== 'https:') || hostName !== HOST || (port !== '' && port !== '80' && port !== '443')) {
            throw new Error(PORTAL_HINT);
        }
        if (isLoginRoute(loc.pathname, loc.hash) || hasLoginFrameOrBox(window, document, [], 0)) {
            throw new Error('当前打开的是登录页。' + LOGIN_HINT);
        }
    }

    function makeError(message, status, authExpired) {
        var err = new Error(message);
        if (status !== undefined) err.status = status;
        if (authExpired) err.authExpired = true;
        return err;
    }

    function fetchWithTimeout(path, timeoutLimit) {
        var controller = typeof AbortController === 'function' ? new AbortController() : null;
        var opts = {
            method: 'GET',
            credentials: 'include',
            cache: 'no-store',
            redirect: 'manual'
        };
        if (controller) opts.signal = controller.signal;
        var limit = timeoutLimit > 0 ? Math.min(REQUEST_TIMEOUT_MS, timeoutLimit) : REQUEST_TIMEOUT_MS;

        return new Promise(function (resolve, reject) {
            var settled = false;
            var timer = setTimeout(function () {
                if (settled) return;
                settled = true;
                if (controller) {
                    try { controller.abort(); } catch (e) { /* 忽略中止异常 */ }
                }
                var timeoutErr = makeError('请求教务系统超时，请稍后再试', 0, false);
                timeoutErr.isTimeout = true;
                reject(timeoutErr);
            }, limit);

            function finish(fn, value) {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                fn(value);
            }

            fetch(path, opts).then(function (response) {
                finish(resolve, response);
            }, function (err) {
                finish(reject, err);
            });
        });
    }

    function termCodeOk(code) {
        return /^[A-Za-z0-9_-]{1,30}$/.test(code);
    }

    function isOptionDefaultSelected(opt) {
        return !!(opt.defaultSelected || (opt.hasAttribute && opt.hasAttribute('selected')));
    }

    // 严格以 defaultSelected / hasAttribute('selected') 判定默认项，不被浏览器第 0 项默认 selected 吞掉 source: 'first'
    function readSelectOption(doc, fromFetched) {
        if (!doc || !doc.getElementById) return null;
        var select = doc.getElementById('xnxqdm');
        if (!select || !select.getElementsByTagName) return null;
        var nodes = select.getElementsByTagName('option');
        var items = [];
        var anyDefault = false;
        var i;
        for (i = 0; i < nodes.length; i++) {
            var opt = nodes[i];
            if (isOptionDefaultSelected(opt)) anyDefault = true;
            if (opt.disabled) continue;
            var value = textOf(opt.value !== undefined ? opt.value : (opt.getAttribute ? opt.getAttribute('value') : '')).replace(/\s+/g, '');
            if (!termCodeOk(value)) continue;
            items.push({
                el: opt,
                value: value,
                label: textOf(opt.textContent !== undefined ? opt.textContent : opt.text).substring(0, 60),
                isFirst: i === 0,
                isDefault: isOptionDefaultSelected(opt)
            });
        }
        if (!items.length) return null;
        var otherTermCount = Math.max(0, items.length - 1);

        if (!fromFetched) {
            for (i = 0; i < items.length; i++) {
                var switched = anyDefault
                    ? (items[i].el.selected === true && !items[i].isDefault)
                    : (items[i].el.selected === true && !items[i].isFirst);
                if (switched) {
                    return {
                        selectedTerm: { value: items[i].value, label: items[i].label, source: 'page' },
                        otherTermCount: otherTermCount
                    };
                }
            }
        }
        for (i = 0; i < items.length; i++) {
            if (items[i].isDefault) {
                return {
                    selectedTerm: { value: items[i].value, label: items[i].label, source: fromFetched ? 'default' : 'selected' },
                    otherTermCount: otherTermCount
                };
            }
        }
        return {
            selectedTerm: { value: items[0].value, label: items[0].label, source: 'first' },
            otherTermCount: otherTermCount
        };
    }

    function readLivePageSwitch(rootWin, rootDoc, seen, depth) {
        if (!rootWin || !rootDoc || depth > 4 || seen.indexOf(rootWin) >= 0) return null;
        seen.push(rootWin);
        var info = readSelectOption(rootDoc, false);
        if (info && info.selectedTerm && info.selectedTerm.source === 'page') return info;
        if (!rootDoc.getElementsByTagName) return null;
        var tags = ['iframe', 'frame'];
        for (var t = 0; t < tags.length; t++) {
            var frames = rootDoc.getElementsByTagName(tags[t]);
            for (var i = 0; i < frames.length; i++) {
                try {
                    var cWin = frames[i].contentWindow;
                    var cDoc = frames[i].contentDocument || (cWin && cWin.document);
                    if (cWin && cDoc) {
                        var sub = readLivePageSwitch(cWin, cDoc, seen, depth + 1);
                        if (sub) return sub;
                    }
                } catch (e) { /* 跨域框架跳过 */ }
            }
        }
        return null;
    }

    function pathOfUrl(url) {
        var m = /^[a-z]+:\/\/[^\/]+([^?#]*)/i.exec(String(url || ''));
        if (m) return m[1];
        var s = String(url || '');
        return s.charAt(0) === '/' ? s.split(/[?#]/)[0] : '';
    }

    function checkResponseStatus(response, allowNonAuthNull) {
        if (response.type === 'opaqueredirect') {
            throw makeError(EXPIRED_HINT + '。' + LOGIN_HINT, 0, true);
        }
        if (response.url && isLoginRoute(pathOfUrl(response.url), '')) {
            throw makeError(EXPIRED_HINT + '。' + LOGIN_HINT, response.status, true);
        }
        if (response.status === 401 || response.status === 403) {
            throw makeError('教务系统拒绝访问（代码 ' + response.status + '）：' + LOGIN_HINT, response.status, true);
        }
        if (response.status < 200 || response.status >= 300) {
            if (allowNonAuthNull) {
                throw makeError('教务系统返回错误（代码 ' + response.status + '）', response.status, false);
            }
            throw makeError('教务系统返回错误（代码 ' + response.status + '）：登录状态可能已失效。' + LOGIN_HINT, response.status, false);
        }
    }

    function parseHtmlDoc(source) {
        if (typeof DOMParser === 'undefined') return null;
        try {
            return new DOMParser().parseFromString(source, 'text/html');
        } catch (e) {
            return null;
        }
    }

    function fetchSchedulePage() {
        return fetchWithTimeout(PAGE_PATH, REQUEST_TIMEOUT_MS).then(function (response) {
            checkResponseStatus(response, false);
            return response.text();
        }, function (err) {
            if (err && err.authExpired) throw err;
            if (err && err.status) throw err;
            if (err && err.isTimeout) throw new Error('打开课表页面超时，请确认网络和登录状态后再试');
            throw new Error('连不上教务系统：登录状态可能已失效。' + LOGIN_HINT);
        }).then(function (html) {
            var source = String(html || '');
            if (!source || source.length > MAX_PAGE_LEN) {
                throw new Error('没读到学期列表：课表页面内容异常。' + LOGIN_HINT);
            }
            var doc = parseHtmlDoc(source);
            if (!doc) {
                throw new Error('当前环境无法解析课表页面，请稍后再试');
            }
            if (hasVisiblePasswordInDoc(doc, null, true)) {
                throw makeError(EXPIRED_HINT + '。' + LOGIN_HINT, 0, true);
            }
            var liveSwitch = readLivePageSwitch(window, document, [], 0);
            var termInfo = liveSwitch || readSelectOption(doc, true);
            if (!termInfo || !termInfo.selectedTerm) {
                throw new Error(
                    '没读到当前学期：登录状态可能已失效，或教务系统改了课表页面。' +
                    '请重新登录并打开课表页面后再点「提取课表」'
                );
            }
            return termInfo;
        });
    }

    function pickFields(src, fields) {
        var kept = {};
        for (var i = 0; i < fields.length; i++) {
            var field = fields[i];
            if (src[field] !== undefined && src[field] !== null) {
                kept[field] = src[field];
            }
        }
        return kept;
    }

    function fetchAllKb(xnxqdm) {
        var path = ALL_KB_PATH + '?xnxqdm=' + encodeURIComponent(xnxqdm);
        return fetchWithTimeout(path, REQUEST_TIMEOUT_MS).then(function (response) {
            checkResponseStatus(response, false);
            return response.text();
        }, function (err) {
            if (err && err.authExpired) throw err;
            if (err && err.status) throw err;
            if (err && err.isTimeout) throw new Error('读取整学期课表超时，请确认网络和登录状态后再试');
            throw new Error('连不上教务系统：登录状态可能已失效。' + LOGIN_HINT);
        }).then(function (htmlText) {
            var source = String(htmlText || '');
            if (!source || source.length > MAX_PAGE_LEN) {
                throw new Error('整学期课表返回内容异常，请重新登录教务系统后再试');
            }
            var doc = parseHtmlDoc(source);
            if (doc && hasVisiblePasswordInDoc(doc, null, true)) {
                throw makeError(EXPIRED_HINT + '。' + LOGIN_HINT, 0, true);
            }
            var match = /var\s+kbxx\s*=\s*(\[[\s\S]*?\]);/.exec(source);
            if (!match) {
                throw new Error('教务系统没有返回课表数据：登录状态可能已失效。' + LOGIN_HINT);
            }
            var kbxx;
            try {
                kbxx = JSON.parse(match[1]);
            } catch (e) {
                throw new Error('课表数据解析失败：登录状态可能已失效。' + LOGIN_HINT);
            }
            if (!(kbxx instanceof Array)) {
                throw new Error('课表数据格式不正确，请重新登录教务系统后再试');
            }
            var out = [];
            for (var i = 0; i < kbxx.length; i++) {
                var item = kbxx[i];
                if (!item || typeof item !== 'object') continue;
                out.push(pickFields(item, KBXX_FIELDS));
            }
            return out;
        });
    }

    function maxWeekInKbxx(kbxx) {
        var maxW = 0;
        for (var i = 0; i < kbxx.length; i++) {
            var raw = textOf(kbxx[i].zcs);
            if (!raw) continue;
            var cleaned = raw.replace(/[，、；;]/g, ',').replace(/[～~—－–至到]/g, '-');
            var parts = cleaned.split(',');
            for (var p = 0; p < parts.length; p++) {
                var seg = parts[p];
                var found = seg.match(/[0-9]+(?:\s*-\s*[0-9]+)?/g) || [];
                for (var f = 0; f < found.length; f++) {
                    var bounds = found[f].split('-');
                    var a = parseInt(bounds[0], 10);
                    var b = bounds.length > 1 ? parseInt(bounds[1], 10) : a;
                    if (!isNaN(a) && a >= 1) {
                        var cappedA = Math.min(a, MAX_WEEK);
                        if (cappedA > maxW) maxW = cappedA;
                    }
                    if (!isNaN(b) && b >= 1) {
                        var cappedB = Math.min(b, MAX_WEEK);
                        if (cappedB > maxW) maxW = cappedB;
                    }
                }
            }
        }
        return maxW;
    }

    function sanitizeWeekDates(dateArr) {
        if (!(dateArr instanceof Array) || !dateArr.length) return null;
        var out = [];
        var hasValidRq = false;
        for (var i = 0; i < dateArr.length && out.length < MAX_DATE_ROWS; i++) {
            var item = dateArr[i];
            if (!item || typeof item !== 'object') continue;
            var rq = textOf(item.rq).substring(0, 30);
            var xqmc = textOf(item.xqmc).substring(0, 10);
            if (/^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}/.test(rq)) hasValidRq = true;
            if (rq || xqmc) {
                out.push({ xqmc: xqmc, rq: rq });
            }
        }
        return hasValidRq && out.length ? out : null;
    }

    function fetchWeekOnce(xnxqdm, week, deadlineMs) {
        var remaining = deadlineMs - Date.now();
        if (remaining <= 0) {
            return Promise.reject(makeError('按周课表读取超时', 0, false));
        }
        var path = WEEK_KB_PATH + '?xnxqdm=' + encodeURIComponent(xnxqdm) + '&zc=' + encodeURIComponent(String(week));
        return fetchWithTimeout(path, remaining).then(function (response) {
            checkResponseStatus(response, true);
            return response.text();
        }).then(function (rawBody) {
            var body = String(rawBody || '');
            if (!body || body.length > MAX_WEEK_LEN) {
                throw makeError('按周课表内容异常', 0, false);
            }
            var trimmed = textOf(body);
            if (!trimmed || trimmed.charAt(0) === '<') {
                throw makeError(EXPIRED_HINT + '。' + LOGIN_HINT, 0, true);
            }
            var payload;
            try {
                payload = JSON.parse(trimmed);
            } catch (e) {
                throw makeError('按周课表返回无法识别', 0, false);
            }
            if (!(payload instanceof Array) || !(payload[0] instanceof Array)) {
                throw makeError('按周课表格式不符合预期', 0, false);
            }
            var rows = [];
            for (var i = 0; i < payload[0].length; i++) {
                var item = payload[0][i];
                if (!item || typeof item !== 'object') continue;
                var kept = pickFields(item, WEEKLY_FIELDS);
                kept.week = week;
                rows.push(kept);
            }
            var dates = (payload[1] instanceof Array) ? sanitizeWeekDates(payload[1]) : null;
            return { week: week, rows: rows, dates: dates };
        });
    }

    function fetchAllWeeks(xnxqdm, maxWeek) {
        if (maxWeek < 1) {
            return Promise.resolve({ weeklyRows: [], weekDates: [], successfulWeeks: [], failedWeeks: [] });
        }
        var weeks = [];
        for (var w = 1; w <= maxWeek; w++) weeks.push(w);

        var deadlineMs = Date.now() + TOTAL_DEADLINE_MS;
        var resultsByWeek = {};
        var failedWeeks = [];
        var fatalError = null;

        function fetchWeekWithRetry(wk) {
            function attempt(allowRetry) {
                if (fatalError) return Promise.resolve();
                if (Date.now() >= deadlineMs) {
                    failedWeeks.push(wk);
                    return Promise.resolve();
                }
                return fetchWeekOnce(xnxqdm, wk, deadlineMs).then(function (res) {
                    resultsByWeek[wk] = res;
                }, function (err) {
                    if (fatalError) return Promise.reject(fatalError);
                    if (err && err.authExpired) {
                        fatalError = err;
                        return Promise.reject(err);
                    }
                    var status = err && err.status;
                    var retryable = status === 429 || (status >= 500 && status <= 599);
                    if (allowRetry && retryable && (deadlineMs - Date.now()) > RETRY_MIN_REMAINING_MS) {
                        return attempt(false);
                    }
                    failedWeeks.push(wk);
                });
            }
            return attempt(true);
        }

        function runBatch(offset) {
            if (fatalError) return Promise.reject(fatalError);
            if (offset >= weeks.length) return Promise.resolve();
            if (Date.now() >= deadlineMs) {
                for (var r = offset; r < weeks.length; r++) {
                    failedWeeks.push(weeks[r]);
                }
                return Promise.resolve();
            }
            var slice = weeks.slice(offset, offset + BATCH_SIZE);
            var jobs = [];
            for (var s = 0; s < slice.length; s++) {
                jobs.push(fetchWeekWithRetry(slice[s]));
            }
            return Promise.all(jobs).then(function () {
                return runBatch(offset + BATCH_SIZE);
            });
        }

        return runBatch(0).then(function () {
            if (fatalError) throw fatalError;
            var weeklyRows = [];
            var weekDates = [];
            var successfulWeeks = [];
            for (var k = 0; k < weeks.length; k++) {
                var wkNum = weeks[k];
                if (!has(resultsByWeek, String(wkNum))) continue;
                var info = resultsByWeek[wkNum];
                successfulWeeks.push(wkNum);
                for (var ri = 0; ri < info.rows.length; ri++) {
                    weeklyRows.push(info.rows[ri]);
                }
                if (info.dates) {
                    weekDates.push({ week: wkNum, dates: info.dates });
                }
            }
            failedWeeks.sort(function (a, b) { return a - b; });
            return {
                weeklyRows: weeklyRows,
                weekDates: weekDates,
                successfulWeeks: successfulWeeks,
                failedWeeks: failedWeeks
            };
        });
    }

    checkEntryGuard();

    return fetchSchedulePage().then(function (termInfo) {
        var term = termInfo.selectedTerm;
        return fetchAllKb(term.value).then(function (kbxx) {
            if (!kbxx.length) {
                throw new Error(
                    '教务系统里「' + (term.label || term.value) + '」没有取到课表数据：可能是该学期课表还没发布，' +
                    '也可能学期不对。请在教务页面里切换到有课的学期，确认能查到你的课表后再点「提取课表」。'
                );
            }
            var maxWeek = maxWeekInKbxx(kbxx);
            return fetchAllWeeks(term.value, maxWeek).then(function (weeklyRes) {
                return JSON.stringify({
                    selectedTerm: term,
                    otherTermCount: termInfo.otherTermCount,
                    kbxx: kbxx,
                    weeklyRows: weeklyRes.weeklyRows,
                    weekDates: weeklyRes.weekDates,
                    successfulWeeks: weeklyRes.successfulWeeks,
                    failedWeeks: weeklyRes.failedWeeks,
                    now: localTodayIso()
                });
            });
        });
    });
})()
