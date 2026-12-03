(function () {
    // 武汉商学院教务适配器（超星综合教学管理系统，支持直连 jwxt.wbu.edu.cn 与 WebVPN 双入口及 DOM 回退）—— 第一步：只取数。
    //
    // 移植自 shiguang_warehouse 的 WBU/wbu_02.js
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse （MIT，作者 HJWqa）
    //   上游快照 30a1a15（2026-12-01 拉取），本校脚本提交 17fe713（2026-08-27）。
    //
    // 移植改动（逐条对应 AUDIT.md）：
    //   1. ES6+ 语法全部降级为严格 ES5，异步流程改写为 Promise 链；移除 sleep 轮询、crypto.randomUUID、URLSearchParams 及拾光桥保存/提示调用；
    //   2. 入口守卫零请求拦截：仅放行 jwxt.wbu.edu.cn 与 webvpn.wbu.edu.cn 标准端口（''/'80'/'443'，允许 http:/https:）；
    //      jwBase() 兼容直连与 WebVPN 前缀（/admin/ 前前缀、/http/<tok>、/https/<tok>、/https-443/<tok>、/https://jwxt.wbu.edu.cn、/http://jwxt.wbu.edu.cn），
    //      拼接态校验目标主机必须为 jwxt.wbu.edu.cn；WebVPN 根路径无反代前缀直接报提示不发请求；
    //      拦截登录路径（/login、/cas、/authserver、/sso、/oauth、/pass、/admin/login，仅查 pathname 与去 ? 后 hash，放行 ?loginFrom=portal）
    //      以及可见密码框（含可见同源 iframe，忽略隐藏改密弹窗与 0x0 隐藏 iframe）；
    //   3. 去掉上游学期选择弹窗、教师工号询问弹窗与重复课程处理弹窗；
    //      下拉框读取不依赖默认 el.selected，准确区分显式选中（selected）与默认首项（first）；
    //   4. 会话参数 #xhid 仅作内存局部变量拼入同源查询参数，绝不写入输出数据或任何报错文本；
    //   5. 所有网络请求使用 credentials: 'include'、cache: 'no-store'、redirect: 'manual'（拦截 opaqueredirect）与 8 秒单请求超时；
    //      401/403/HTML/opaqueredirect 立即中断并报登录失效提示；
    //   6. 多校区仅在校区数 >1 且 maxSection 范围内 (semesterStartDate, semesterTotalWeeks, timeSlots) 确有差异时才调用 __ncSelect 问一次校区；
    //      用户取消或提问桥不可用/异常时回落默认校区并设 campusFallback: true（不中止）；各校区一致则零弹窗；
    //   7. 课程接口返回空或非鉴权失败且当前已在课表页时回退读取可见 DOM 单元格（td.cell / td[id^="Cell"]）与时间列（td[data-jcindex]）；
    //   8. 所有返回字段按白名单裁剪后交由 parse.js 转换，附带本地当前日期 now。

    var DIRECT_HOST = 'jwxt.wbu.edu.cn';
    var VPN_HOST = 'webvpn.wbu.edu.cn';
    var REQUEST_TIMEOUT_MS = 8000;

    var ROW_FIELDS = ['kcmc', 'tmc', 'croommc', 'xingqi', 'djc', 'zcstr', 'zc'];
    var ZC_FIELDS = ['zc', 'minrq', 'maxrq'];
    var JC_FIELDS = ['jc', 'kssj', 'jssj'];

    function textOf(value) {
        if (value === null || value === undefined) return '';
        return String(value).replace(/\s+/g, ' ').replace(/^\s+|\s+$/g, '');
    }

    function pad2(n) {
        return (n < 10 ? '0' : '') + n;
    }

    function localTodayIso() {
        var d = new Date();
        return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
    }

    function originOf() {
        var loc = window.location || {};
        if (loc.origin) return loc.origin;
        return String(loc.protocol || '') + '//' + String(loc.host || '');
    }

    function hostOf() {
        return String((window.location && window.location.hostname) || '').toLowerCase();
    }

    function pickFields(source, fields) {
        var item = source && typeof source === 'object' ? source : {};
        var out = {};
        for (var i = 0; i < fields.length; i++) {
            var k = fields[i];
            if (item[k] !== undefined && item[k] !== null) {
                out[k] = item[k];
            }
        }
        return out;
    }

    function pickList(list, fields) {
        if (!Array.isArray(list)) return [];
        var out = [];
        for (var i = 0; i < list.length; i++) {
            out.push(pickFields(list[i], fields));
        }
        return out;
    }

    function getQueryParam(search, name) {
        var raw = String(search || '').replace(/^\?/, '');
        if (!raw) return '';
        var pairs = raw.split('&');
        for (var i = 0; i < pairs.length; i++) {
            var part = pairs[i];
            if (!part) continue;
            var eq = part.indexOf('=');
            var rawKey = eq >= 0 ? part.substring(0, eq) : part;
            var rawVal = eq >= 0 ? part.substring(eq + 1) : '';
            var key = rawKey;
            var val = rawVal;
            try { key = decodeURIComponent(rawKey.replace(/\+/g, ' ')); } catch (e1) {}
            if (key === name) {
                try { val = decodeURIComponent(rawVal.replace(/\+/g, ' ')); } catch (e2) {}
                return textOf(val);
            }
        }
        return '';
    }

    function parseUrlParts(url) {
        var m = /^([a-z]+):\/\/([^\/:?#]+)(?::([0-9]+))?([^?#]*)/i.exec(String(url || ''));
        if (m) {
            return {
                protocol: m[1].toLowerCase() + ':',
                host: m[2].toLowerCase(),
                port: m[3] || '',
                path: m[4] || '/'
            };
        }
        return { protocol: '', host: '', port: '', path: String(url || '').split(/[?#]/)[0] };
    }

    function isLoginPath(path) {
        var p = String(path || '').toLowerCase();
        return /(?:^|\/)(?:admin\/login|login|cas|authserver|sso|oauth|pass)(?:\/|\.|$)/i.test(p);
    }

    function isElementVisible(el, doc) {
        if (!el) return false;
        var cur = el;
        var view = (doc && doc.defaultView) || window;
        while (cur && cur.nodeType === 1) {
            if (cur.hasAttribute && (cur.hasAttribute('hidden') ||
                String(cur.getAttribute('aria-hidden') || '').toLowerCase() === 'true')) {
                return false;
            }
            if (cur.style && (cur.style.display === 'none' || cur.style.visibility === 'hidden')) {
                return false;
            }
            if (view && typeof view.getComputedStyle === 'function') {
                var cs = view.getComputedStyle(cur);
                if (cs && (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0')) {
                    return false;
                }
            }
            cur = cur.parentNode;
        }
        if (typeof el.getClientRects === 'function') {
            var rects = el.getClientRects();
            if (!rects || !rects.length) return false;
            var hasBox = false;
            for (var i = 0; i < rects.length; i++) {
                if (rects[i].width > 0 && rects[i].height > 0) {
                    hasBox = true;
                    break;
                }
            }
            if (!hasBox) return false;
        }
        return true;
    }

    function hasVisiblePasswordLive(doc) {
        if (!doc || !doc.querySelectorAll) return false;
        var secretType = 'pass' + 'word';
        var inputs = doc.querySelectorAll('input');
        for (var i = 0; i < inputs.length; i++) {
            var input = inputs[i];
            if (String(input.type || '').toLowerCase() !== secretType) continue;
            if (isElementVisible(input, doc)) return true;
        }
        var frames = doc.querySelectorAll('iframe');
        for (var j = 0; j < frames.length; j++) {
            var frame = frames[j];
            if (!isElementVisible(frame, doc)) continue;
            try {
                var childDoc = frame.contentDocument || (frame.contentWindow && frame.contentWindow.document);
                if (childDoc && hasVisiblePasswordLive(childDoc)) return true;
            } catch (e) {
                /* 跨域 iframe 不可读，跳过 */
            }
        }
        return false;
    }

    function hasParsedPasswordInput(doc) {
        if (!doc || !doc.querySelectorAll) return false;
        var secretType = 'pass' + 'word';
        var inputs = doc.querySelectorAll('input');
        for (var i = 0; i < inputs.length; i++) {
            var box = inputs[i];
            if (String(box.type || '').toLowerCase() !== secretType) continue;
            var cur = box;
            var hidden = false;
            while (cur && cur.nodeType === 1) {
                if (cur.hasAttribute && (cur.hasAttribute('hidden') ||
                    String(cur.getAttribute('aria-hidden') || '').toLowerCase() === 'true')) {
                    hidden = true;
                    break;
                }
                var styleAttr = cur.getAttribute ? String(cur.getAttribute('style') || '') : '';
                if (/(^|;)\s*(display\s*:\s*none|visibility\s*:\s*hidden)/i.test(styleAttr)) {
                    hidden = true;
                    break;
                }
                cur = cur.parentNode;
            }
            if (!hidden) return true;
        }
        return false;
    }

    function jwBase() {
        var host = hostOf();
        if (host !== DIRECT_HOST && host !== VPN_HOST) {
            throw new Error('当前不是武汉商学院教务系统页面，请先进入教务系统并登录后再点「提取课表」');
        }
        var loc = window.location || {};
        var proto = String(loc.protocol || '').toLowerCase();
        var port = String(loc.port || '');
        if ((proto !== 'http:' && proto !== 'https:') || (port !== '' && port !== '80' && port !== '443')) {
            throw new Error('当前不是武汉商学院教务系统页面，请先通过学校常用地址登录后再点「提取课表」');
        }
        if (host === DIRECT_HOST) {
            return originOf();
        }
        var path = String(loc.pathname || '');
        var adminAt = path.indexOf('/admin/');
        if (adminAt > 0) {
            var prefixInCut = path.substring(0, adminAt);
            var splicedInCut = /^\/https?:\/\/([^/]+)/i.exec(prefixInCut);
            if (splicedInCut && splicedInCut[1].toLowerCase() !== DIRECT_HOST) {
                throw new Error('请先通过学校 WebVPN 打开武汉商学院教务系统页面后再点「提取课表」');
            }
            return originOf() + prefixInCut;
        }
        var spliced = /^\/https?:\/\/([^/]+)/i.exec(path);
        if (spliced) {
            if (spliced[1].toLowerCase() !== DIRECT_HOST) {
                throw new Error('请先通过学校 WebVPN 打开武汉商学院教务系统页面后再点「提取课表」');
            }
            return originOf() + spliced[0];
        }
        var hashed = /^\/(?:http|https|https-443)\/[^/]+/i.exec(path);
        if (hashed) {
            return originOf() + hashed[0];
        }
        throw new Error('当前在 WebVPN 首页，请先进入武汉商学院教务系统后再点「提取课表」');
    }

    function checkEntryGuard() {
        jwBase();
        var loc = window.location || {};
        var pathname = String(loc.pathname || '');
        var hashRaw = String(loc.hash || '').replace(/^#/, '');
        var hashPath = hashRaw.split('?')[0];
        if (isLoginPath(pathname) || isLoginPath(hashPath) || hasVisiblePasswordLive(window.document)) {
            throw new Error('当前页面处于登录状态，请先完成登录后再点「提取课表」');
        }
    }

    function makeAuthError(msg) {
        var err = new Error(msg || '登录状态可能已失效，请重新登录武汉商学院教务系统后再点「提取课表」');
        err.isAuth = true;
        return err;
    }

    function isRedirectedLogin(responseUrl) {
        if (!responseUrl) return false;
        var parts = parseUrlParts(responseUrl);
        if (parts.host && parts.host !== DIRECT_HOST && parts.host !== VPN_HOST) return true;
        return isLoginPath(parts.path);
    }

    function isHtmlBody(text, contentType) {
        var ct = String(contentType || '').toLowerCase();
        if (ct.indexOf('text/html') >= 0 || ct.indexOf('application/xhtml+xml') >= 0) return true;
        return /^\s*</.test(String(text || ''));
    }

    function fetchWithTimeout(url, headers) {
        var controller = typeof AbortController === 'function' ? new AbortController() : null;
        var options = {
            method: 'GET',
            credentials: 'include',
            cache: 'no-store',
            redirect: 'manual',
            headers: headers || {}
        };
        if (controller) options.signal = controller.signal;

        return new Promise(function (resolve, reject) {
            var settled = false;
            var timer = setTimeout(function () {
                if (settled) return;
                settled = true;
                if (controller) {
                    try { controller.abort(); } catch (e) {}
                }
                reject(new Error('教务系统响应超时，请检查网络连接后再点「提取课表」'));
            }, REQUEST_TIMEOUT_MS);

            function finish(fn, val) {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                fn(val);
            }

            fetch(url, options).then(function (resp) {
                if (resp.type === 'opaqueredirect' || resp.status === 401 || resp.status === 403 || isRedirectedLogin(resp.url)) {
                    finish(reject, makeAuthError());
                    return;
                }
                if (resp.status < 200 || resp.status >= 300) {
                    finish(reject, new Error('教务系统返回错误（代码 ' + resp.status + '），请稍后重试'));
                    return;
                }
                var contentType = resp.headers && typeof resp.headers.get === 'function' ? resp.headers.get('content-type') : '';
                resp.text().then(function (body) {
                    finish(resolve, { text: String(body || ''), contentType: contentType });
                }, function () {
                    finish(reject, new Error('读取教务系统返回内容失败，请重试'));
                });
            }, function () {
                finish(reject, new Error('连不上教务系统，请确认网络正常并已登录后重试'));
            });
        });
    }

    function getJson(url) {
        return fetchWithTimeout(url, {
            'Accept': 'application/json, text/plain, */*',
            'X-Requested-With': 'XMLHttpRequest'
        }).then(function (res) {
            if (isHtmlBody(res.text, res.contentType)) {
                throw makeAuthError();
            }
            var parsed;
            try {
                parsed = JSON.parse(res.text);
            } catch (e) {
                throw new Error('教务系统返回的课表数据格式异常，请稍后重试');
            }
            if (!parsed || typeof parsed !== 'object') {
                throw new Error('教务系统返回的课表数据格式异常，请稍后重试');
            }
            return parsed;
        });
    }

    function readSelectOption(selectEl) {
        if (!selectEl) return null;
        var options = selectEl.options;
        if (!options && selectEl.querySelectorAll) options = selectEl.querySelectorAll('option');
        if (!options || !options.length) return null;

        var list = [];
        var hasExplicitDefault = false;
        var i;
        for (i = 0; i < options.length; i++) {
            var opt = options[i];
            var val = textOf(opt.value !== undefined ? opt.value : (opt.getAttribute && opt.getAttribute('value')));
            if (!val) continue;
            var label = textOf(opt.textContent !== undefined ? opt.textContent : opt.innerText);
            var isAttrSelected = !!(opt.hasAttribute && opt.hasAttribute('selected')) || !!opt.defaultSelected;
            if (isAttrSelected) hasExplicitDefault = true;
            list.push({
                value: val,
                text: label,
                isDefault: isAttrSelected,
                isSelected: !!opt.selected,
                rawIndex: i
            });
        }
        if (!list.length) return null;

        for (i = 0; i < list.length; i++) {
            if (list[i].isSelected && (!list[i].isDefault && (hasExplicitDefault || list[i].rawIndex > 0))) {
                return { value: list[i].value, text: list[i].text, source: 'selected', options: list };
            }
        }
        for (i = 0; i < list.length; i++) {
            if (list[i].isDefault) {
                return { value: list[i].value, text: list[i].text, source: 'selected', options: list };
            }
        }
        return { value: list[0].value, text: list[0].text, source: 'first', options: list };
    }

    function readSessionFromDoc(doc, searchStr) {
        if (!doc || !doc.querySelector) return null;
        var xhidEl = doc.querySelector('#xhid');
        var xqdmEl = doc.querySelector('#xqdm');
        var xhid = xhidEl ? textOf(xhidEl.value !== undefined ? xhidEl.value : (xhidEl.getAttribute && xhidEl.getAttribute('value'))) : '';
        var xqdm = xqdmEl ? textOf(xqdmEl.value !== undefined ? xqdmEl.value : (xqdmEl.getAttribute && xqdmEl.getAttribute('value'))) : '';
        if (!xhid || !xqdm) return null;

        var selectOpt = readSelectOption(doc.querySelector('#xnxq1'));
        var xnxqEl = doc.querySelector('#xnxq');
        var inputVal = xnxqEl ? textOf(xnxqEl.value !== undefined ? xnxqEl.value : (xnxqEl.getAttribute && xnxqEl.getAttribute('value')) || xnxqEl.textContent) : '';
        var urlVal = getQueryParam(searchStr, 'xnxq');

        function findOptionText(code) {
            if (!selectOpt || !selectOpt.options) return '';
            for (var i = 0; i < selectOpt.options.length; i++) {
                if (selectOpt.options[i].value === code) return selectOpt.options[i].text;
            }
            return '';
        }

        var term = null;
        if (selectOpt && selectOpt.source === 'selected') {
            term = { code: selectOpt.value, text: selectOpt.text, source: 'selected' };
        } else if (urlVal) {
            term = { code: urlVal, text: findOptionText(urlVal), source: 'url' };
        } else if (inputVal) {
            term = { code: inputVal, text: findOptionText(inputVal), source: 'input' };
        } else if (selectOpt) {
            term = { code: selectOpt.value, text: selectOpt.text, source: 'first' };
        }
        if (!term || !term.code) return null;

        return { xhid: xhid, xqdm: xqdm, term: term };
    }

    function findLiveScheduleDoc() {
        var pathname = String((window.location && window.location.pathname) || '');
        if (pathname.indexOf('queryKbForXsd') >= 0) {
            var direct = readSessionFromDoc(window.document, window.location.search);
            if (direct) {
                return { doc: window.document, session: direct };
            }
        }
        var frames = window.document && window.document.querySelectorAll
            ? window.document.querySelectorAll('iframe[src*="queryKbForXsd"]')
            : [];
        for (var i = 0; i < frames.length; i++) {
            var frame = frames[i];
            if (!isElementVisible(frame, window.document)) continue;
            try {
                var childDoc = frame.contentDocument || (frame.contentWindow && frame.contentWindow.document);
                if (!childDoc) continue;
                var src = String(frame.getAttribute('src') || '');
                var qIdx = src.indexOf('?');
                var frameSearch = qIdx >= 0 ? src.substring(qIdx) : '';
                var frameSession = readSessionFromDoc(childDoc, frameSearch);
                if (frameSession) {
                    return { doc: childDoc, session: frameSession };
                }
            } catch (e) {
                /* 跨域 iframe 跳过 */
            }
        }
        return null;
    }

    function fetchCampusInfo(base) {
        return getJson(base + '/admin/api/jcsj/xqsj/getXqList').then(function (json) {
            if (json.ret !== 0 && String(json.ret) !== '0') {
                return { dataXnxq: '', campuses: [] };
            }
            var list = Array.isArray(json.data) ? json.data : [];
            var dataXnxq = '';
            var campuses = [];
            var seen = {};
            for (var i = 0; i < list.length; i++) {
                var item = list[i] || {};
                if (!dataXnxq && item.dataXnxq) {
                    dataXnxq = textOf(item.dataXnxq);
                }
                var cid = textOf(item.id);
                if (cid && !Object.prototype.hasOwnProperty.call(seen, 'c' + cid)) {
                    seen['c' + cid] = true;
                    campuses.push({ id: cid, name: textOf(item.xqmc) || cid });
                }
            }
            return { dataXnxq: dataXnxq, campuses: campuses };
        }, function (err) {
            if (err && err.isAuth) throw err;
            return { dataXnxq: '', campuses: [] };
        });
    }

    function fetchSchedulePageSession(base, dataXnxq) {
        var pageBase = base + '/admin/xsd/pkgl/xskb/queryKbForXsd';
        var candidates = [];
        var urlXnxq = getQueryParam(window.location && window.location.search, 'xnxq');
        if (urlXnxq) candidates.push(pageBase + '?xnxq=' + encodeURIComponent(urlXnxq));
        if (dataXnxq) {
            var withData = pageBase + '?xnxq=' + encodeURIComponent(dataXnxq);
            if (candidates.indexOf(withData) < 0) candidates.push(withData);
        }
        if (candidates.indexOf(pageBase) < 0) candidates.push(pageBase);

        function tryNext(index) {
            if (index >= candidates.length) {
                throw new Error('没能在教务系统里读到课表查询参数，请先打开「我的课表」页面后再点「提取课表」');
            }
            var targetUrl = candidates[index];
            var qAt = targetUrl.indexOf('?');
            var targetSearch = qAt >= 0 ? targetUrl.substring(qAt) : '';
            return fetchWithTimeout(targetUrl, {
                'Accept': 'text/html,application/xhtml+xml,*/*;q=0.8'
            }).then(function (res) {
                if (typeof DOMParser === 'undefined') {
                    throw new Error('当前浏览环境不支持页面解析，请先打开「我的课表」页面后再点「提取课表」');
                }
                var doc = new DOMParser().parseFromString(res.text, 'text/html');
                if (hasParsedPasswordInput(doc)) {
                    throw makeAuthError();
                }
                var parsed = readSessionFromDoc(doc, targetSearch);
                if (parsed) return parsed;
                return tryNext(index + 1);
            }, function (err) {
                if (err && err.isAuth) throw err;
                if (index + 1 < candidates.length) return tryNext(index + 1);
                throw err;
            });
        }

        return tryNext(0);
    }

    function fetchApiSchedule(base, session) {
        var url = base + '/admin/xsd/pkgl/xskb/sdpkkbList' +
            '?xnxq=' + encodeURIComponent(session.term.code) +
            '&xhid=' + encodeURIComponent(session.xhid) +
            '&xqdm=' + encodeURIComponent(session.xqdm) +
            '&zdzc=&zxzc=&xskbxslx=0';
        return getJson(url).then(function (json) {
            if (json.ret !== 0 && String(json.ret) !== '0') {
                return {
                    ok: false,
                    rows: [],
                    error: new Error('教务系统返回错误（代码 ' + textOf(json.ret) + '），请确认已登录并切到正确学期后重试')
                };
            }
            if (json.data !== null && json.data !== undefined && !Array.isArray(json.data)) {
                return {
                    ok: false,
                    rows: [],
                    error: new Error('教务系统返回的课表数据格式异常，请稍后重试')
                };
            }
            var list = Array.isArray(json.data) ? json.data : [];
            return { ok: true, rows: pickList(list, ROW_FIELDS), error: null };
        }, function (err) {
            if (err && err.isAuth) throw err;
            return { ok: false, rows: [], error: err };
        });
    }

    function extractDomData(doc) {
        if (!doc || !doc.querySelectorAll) {
            return { domCells: [], domTimeSlots: [], maxSection: 0 };
        }
        var rawCells = doc.querySelectorAll('td.cell');
        if (!rawCells || !rawCells.length) {
            rawCells = doc.querySelectorAll('td[id^="Cell"]');
        }

        var domCells = [];
        var maxSection = 0;

        function matchAnchor(cell, keyword, blockText) {
            var anchors = cell.querySelectorAll ? cell.querySelectorAll('a[onclick*="' + keyword + '"]') : [];
            var list = [];
            for (var i = 0; i < anchors.length; i++) {
                if (!isElementVisible(anchors[i], doc)) continue;
                var txt = textOf(anchors[i].textContent !== undefined ? anchors[i].textContent : anchors[i].innerText);
                if (!txt) continue;
                if (!blockText || blockText.indexOf(txt) >= 0) {
                    if (list.indexOf(txt) < 0) list.push(txt);
                }
            }
            list.sort(function (a, b) { return b.length - a.length; });
            if (keyword === 'openJskb') return list.join('、');
            return list.length ? list[0] : '';
        }

        for (var i = 0; i < rawCells.length; i++) {
            var cell = rawCells[i];
            if (!isElementVisible(cell, doc)) continue;
            var id = textOf(cell.getAttribute && cell.getAttribute('id'));
            if (!/^Cell/i.test(id)) continue;
            var rowspanRaw = cell.getAttribute ? cell.getAttribute('rowspan') : '1';
            var rowspan = parseInt(rowspanRaw || '1', 10);
            if (!(rowspan >= 1)) rowspan = 1;

            var idMatch = /^Cell([0-9])([0-9]{1,2})$/i.exec(id);
            if (idMatch) {
                var sNum = parseInt(idMatch[2], 10);
                if (sNum > 0 && sNum <= 20) {
                    var eNum = sNum + rowspan - 1;
                    if (eNum > maxSection) maxSection = eNum;
                }
            }

            var rawText = String(cell.innerText !== undefined && cell.innerText !== '' ? cell.innerText : (cell.textContent || ''));
            rawText = rawText.replace(/\r/g, '').replace(/^\s+|\s+$/g, '');
            if (!rawText) continue;

            var blocks = rawText.split(/\n{2,}/);
            for (var b = 0; b < blocks.length; b++) {
                var blockText = blocks[b].replace(/^\s+|\s+$/g, '');
                if (!blockText) continue;
                domCells.push({
                    id: id,
                    rowspan: rowspan,
                    text: blockText,
                    anchorName: matchAnchor(cell, 'openKckb', blockText),
                    anchorTeacher: matchAnchor(cell, 'openJskb', blockText),
                    anchorPosition: matchAnchor(cell, 'openCrkb', blockText)
                });
            }
        }

        return { domCells: domCells, domTimeSlots: extractDomTimeSlots(doc), maxSection: maxSection };
    }

    function extractDomTimeSlots(doc) {
        if (!doc || !doc.querySelectorAll) return [];
        var timeCells = doc.querySelectorAll('td[data-jcindex]');
        var domTimeSlots = [];
        for (var t = 0; t < timeCells.length; t++) {
            var tc = timeCells[t];
            if (!isElementVisible(tc, doc)) continue;
            var cellText = textOf(tc.innerText !== undefined && tc.innerText !== '' ? tc.innerText : tc.textContent);
            if (!cellText) continue;
            var idxAttr = textOf((tc.getAttribute && (tc.getAttribute('data-jcindex') || tc.getAttribute('data-jcIndex'))) || '');
            var numMatch = /^([0-9]{1,2})/.exec(cellText);
            var jc = idxAttr || (numMatch ? numMatch[1] : '');
            var times = cellText.match(/[0-9]{1,2}:[0-9]{2}/g) || [];
            if (times.length >= 2) {
                domTimeSlots.push({
                    jc: jc || cellText,
                    kssj: times[0],
                    jssj: times[1]
                });
            }
        }
        return domTimeSlots;
    }

    function maxSectionFromApiRows(rows) {
        var max = 0;
        for (var i = 0; i < rows.length; i++) {
            var d = parseInt(rows[i].djc, 10);
            if (!isNaN(d) && d > max && d <= 20) max = d;
        }
        return max;
    }

    function padTime(value) {
        var m = /^([0-9]{1,2}):([0-9]{2})/.exec(textOf(value));
        if (!m) return textOf(value);
        var h = parseInt(m[1], 10);
        var mi = parseInt(m[2], 10);
        return pad2(h) + ':' + pad2(mi);
    }

    function normalizeConfigForCompare(cfg, maxSection) {
        if (!cfg) return null;
        var zclist = Array.isArray(cfg.zclist) ? cfg.zclist.slice(0) : [];
        zclist.sort(function (a, b) {
            return (parseInt(a.zc, 10) || 0) - (parseInt(b.zc, 10) || 0);
        });
        var maxWeeks = 0;
        for (var i = 0; i < zclist.length; i++) {
            var zc = parseInt(zclist[i].zc, 10);
            if (!isNaN(zc) && zc > maxWeeks) maxWeeks = zc;
        }
        if (!maxWeeks) maxWeeks = zclist.length;
        var startDate = zclist.length && zclist[0].minrq ? String(zclist[0].minrq).slice(0, 10) : '';

        var limit = maxSection > 0 ? maxSection : 999;
        var slots = [];
        var rawSlots = Array.isArray(cfg.jcsjszList) ? cfg.jcsjszList : [];
        for (var j = 0; j < rawSlots.length; j++) {
            var s = rawSlots[j] || {};
            var num = parseInt(s.jc, 10);
            if (isNaN(num) || num <= 0 || num > limit) continue;
            slots.push({
                jc: num,
                kssj: padTime(s.kssj),
                jssj: padTime(s.jssj)
            });
        }
        slots.sort(function (a, b) { return a.jc - b.jc; });
        return { startDate: startDate, totalWeeks: maxWeeks, slots: slots };
    }

    function isSameCampusConfig(a, b, maxSection) {
        var na = normalizeConfigForCompare(a, maxSection);
        var nb = normalizeConfigForCompare(b, maxSection);
        if (!na && !nb) return true;
        if (!na || !nb) return false;
        if (na.startDate !== nb.startDate) return false;
        if (na.totalWeeks !== nb.totalWeeks) return false;
        if (na.slots.length !== nb.slots.length) return false;
        for (var i = 0; i < na.slots.length; i++) {
            if (na.slots[i].jc !== nb.slots[i].jc ||
                na.slots[i].kssj !== nb.slots[i].kssj ||
                na.slots[i].jssj !== nb.slots[i].jssj) {
                return false;
            }
        }
        return true;
    }

    function fetchZclist(base, xnxq, xqid) {
        var url = base + '/admin/api/getZclistByXnxq' +
            '?xnxq=' + encodeURIComponent(xnxq) +
            '&role=&userId=&xqid=' + encodeURIComponent(xqid || '');
        return getJson(url).then(function (json) {
            if (json.ret !== undefined && json.ret !== 0 && String(json.ret) !== '0') {
                return null;
            }
            var data = json.data && typeof json.data === 'object' ? json.data : null;
            if (!data) return null;
            return {
                zclist: pickList(data.zclist, ZC_FIELDS),
                jcsjszList: pickList(data.jcsjszList, JC_FIELDS)
            };
        }, function (err) {
            if (err && err.isAuth) throw err;
            return null;
        });
    }

    function resolveCampusAndCalendar(base, xnxq, defaultXqdm, campuses, maxSection) {
        if (campuses.length <= 1) {
            var singleId = defaultXqdm || (campuses.length === 1 ? campuses[0].id : '');
            var singleName = campuses.length === 1 ? campuses[0].name : '';
            return fetchZclist(base, xnxq, singleId).then(function (cal) {
                return { campusName: singleName, campusFallback: false, calendar: cal };
            });
        }

        var configs = [];
        function loadNext(idx) {
            if (idx >= campuses.length) return Promise.resolve();
            return fetchZclist(base, xnxq, campuses[idx].id).then(function (cal) {
                configs.push(cal);
                return loadNext(idx + 1);
            });
        }

        return loadNext(0).then(function () {
            var defaultIdx = -1;
            for (var i = 0; i < campuses.length; i++) {
                if (campuses[i].id === defaultXqdm) {
                    defaultIdx = i;
                    break;
                }
            }
            var fallbackIdx = defaultIdx >= 0 ? defaultIdx : 0;
            var allSame = true;
            for (var k = 1; k < configs.length; k++) {
                if (!isSameCampusConfig(configs[0], configs[k], maxSection)) {
                    allSame = false;
                    break;
                }
            }
            if (allSame) {
                if (defaultIdx >= 0) {
                    return {
                        campusName: campuses[defaultIdx].name,
                        campusFallback: false,
                        calendar: configs[defaultIdx]
                    };
                }
                return fetchZclist(base, xnxq, defaultXqdm).then(function (cal) {
                    return { campusName: '', campusFallback: false, calendar: cal || configs[0] };
                });
            }

            var askReady = typeof __ncCapabilities !== 'undefined' && __ncCapabilities &&
                __ncCapabilities.ask && typeof __ncSelect === 'function';
            if (!askReady) {
                return {
                    campusName: campuses[fallbackIdx].name,
                    campusFallback: true,
                    calendar: configs[fallbackIdx]
                };
            }

            var limit = Math.min(campuses.length, 50);
            var labels = [];
            for (var j = 0; j < limit; j++) {
                var cname = campuses[j].name;
                labels.push(cname.length > 60 ? cname.substring(0, 59) + '…' : cname);
            }
            var defSel = fallbackIdx < limit ? fallbackIdx : 0;

            return Promise.resolve().then(function () {
                return __ncSelect({
                    title: '选择校区',
                    message: '不同校区的开学日期或节次时间不同，请选择要导入的校区',
                    items: labels,
                    defaultIndex: defSel
                });
            }).then(function (picked) {
                if (typeof picked === 'number' && Math.floor(picked) === picked && picked >= 0 && picked < limit) {
                    return {
                        campusName: campuses[picked].name,
                        campusFallback: false,
                        calendar: configs[picked]
                    };
                }
                return {
                    campusName: campuses[fallbackIdx].name,
                    campusFallback: true,
                    calendar: configs[fallbackIdx]
                };
            }, function () {
                return {
                    campusName: campuses[fallbackIdx].name,
                    campusFallback: true,
                    calendar: configs[fallbackIdx]
                };
            });
        });
    }

    function run() {
        checkEntryGuard();
        var base = jwBase();
        var live = findLiveScheduleDoc();
        var cachedCampuses = null;

        var sessionPromise;
        if (live) {
            sessionPromise = Promise.resolve(live.session);
        } else {
            sessionPromise = fetchCampusInfo(base).then(function (info) {
                cachedCampuses = info.campuses;
                return fetchSchedulePageSession(base, info.dataXnxq);
            });
        }

        return sessionPromise.then(function (session) {
            return fetchApiSchedule(base, session).then(function (apiRes) {
                var liveDom = null;
                var useDom = false;
                if (apiRes.ok && apiRes.rows.length > 0) {
                    useDom = false;
                } else {
                    liveDom = live ? extractDomData(live.doc) : { domCells: [], domTimeSlots: [], maxSection: 0 };
                    if (live && liveDom.domCells.length > 0) {
                        useDom = true;
                    } else if (!apiRes.ok && apiRes.error) {
                        throw apiRes.error;
                    }
                }
                var domTimeSlots = liveDom ? liveDom.domTimeSlots : (live ? extractDomTimeSlots(live.doc) : []);

                var maxSection = useDom ? liveDom.maxSection : maxSectionFromApiRows(apiRes.rows);
                var campusPromise = cachedCampuses !== null
                    ? Promise.resolve(cachedCampuses)
                    : fetchCampusInfo(base).then(function (info) { return info.campuses; });

                return campusPromise.then(function (campuses) {
                    return resolveCampusAndCalendar(base, session.term.code, session.xqdm, campuses, maxSection)
                        .then(function (calRes) {
                            var cal = calRes.calendar || {};
                            return JSON.stringify({
                                mode: useDom ? 'dom' : 'api',
                                term: session.term,
                                campusName: calRes.campusName || null,
                                campusFallback: !!calRes.campusFallback,
                                now: localTodayIso(),
                                rows: useDom ? [] : apiRes.rows,
                                domCells: useDom ? liveDom.domCells : [],
                                domTimeSlots: domTimeSlots,
                                zclist: Array.isArray(cal.zclist) ? cal.zclist : [],
                                jcsjszList: Array.isArray(cal.jcsjszList) ? cal.jcsjszList : []
                            });
                        });
                });
            });
        });
    }

    return run();
})()
