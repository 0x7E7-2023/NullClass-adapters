(function () {
    // 福州英华职业学院教务适配器（青果教务 v2，入口 https://jwxt.fzacc.com/fzyhjw/）—— 第一步：只取数，
    // 把课表格子里的逐行可见文字、V14 节次时间与日期、校历第 1 周原始文本交出去。
    //
    // 移植自 shiguang_warehouse 的 FZACC/fzacc_01.js（315 行）
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，作者 Panda君）
    //   上游快照 30a1a15（2026-12-01）
    //   本校脚本最后一次修改 d8ffd61（2026-11-26）
    //
    // 上游的做法：先 GET jw/common/showYearTerm.action 取当前学期（xn, xqM）与内部学号（userCode）；
    // 再 GET student/wsxk.xskcb10319.jsp?params=Base64(xn&xq&xh)（按响应头 charset 或默认 gbk 解码），
    // 定位首个含「星期一」的 table，遍历 cells.length >= 8 的行取末尾 7 格，提取格内课程 div 的 <br> 分行文本；
    // 然后 POST frame/desk/showLessonScheduleInfosV14.action 取节次时间与「一 <br> MM-DD」开学日，
    // 若未取到开学日再 POST public/SchoolCalendar.show.jsp 取校历「月份」与第 1 周日期，最后调用桥保存。
    //
    // 移植改动（逐条对应 AUDIT.md 第 5 节）：
    //   ① 学期自动读取：调用 showYearTerm.action 取当前学期与内部学号，同时支持当前页地址 params 参数或
    //      页面（含同源内嵌框架）#xnxq / select[name="xnxq"] 的明确选择（YYYY-0 / YYYY-1）覆盖学期，
    //      内部学号仍用接口值并只拼入课表请求的 Base64 params，绝不带出到返回数据或报错信息
    //   ② 只取数：课表格子 -> { d, courses / stray } 原样交出；V14 仅交出节次原始项与日期文本；
    //      校历仅交出「月份」与第 1 周行的原始文本；拆周次、拆节次、合并、校历回退周一全在 parse.js
    //   ③ 前缀推导与登录判断：从 pathname.match(/^(\/[^\/]+\/)/) 推导目录前缀（兜底 /fzyhjw/）；
    //      主机非 jwxt.fzacc.com、路径含登录路径片段、或当前页（含可见同源框架）有可见密码框/登录表单时
    //      零请求报错；对离线响应 HTML 检查非内联隐藏的密码框 / 登录表单
    //   ④ 编码与隐藏元素：按响应头 charset 解码（课表页与校历兜底 gbk，V14 兜底 utf-8，无头标识时按需互退）；
    //      提取课程文本时跳过隐藏祖先与隐藏子节点，每行限制 200 字，stray 限制 20 字，不带出页眉个人信息
    //   ⑤ 请求超时与可选降级：每个请求加 8 秒 AbortController 超时；V14 与校历请求失败时不阻断导入
    //   ⑥ 上游宿主桥调用（saveImportedCourses / saveCourseConfig / savePresetTimeSlots / showAlert / showToast）
    //      全部不移植：空课由宿主根据 parse.js 产出的课表数据负责保存

    var JW_HOST = 'jwxt.fzacc.com';
    var DEFAULT_ROOT = '/fzyhjw/';
    var TERM_PATH = 'jw/common/showYearTerm.action';
    var SCHEDULE_PATH = 'student/wsxk.xskcb10319.jsp';
    var V14_PATH = 'frame/desk/showLessonScheduleInfosV14.action';
    var CALENDAR_PATH = 'public/SchoolCalendar.show.jsp';

    var REQUEST_TIMEOUT_MS = 8000;
    var LINE_LIMIT = 200;
    var STRAY_LIMIT = 20;
    var SLOT_LIMIT = 30;
    var DATE_LIMIT = 14;
    var CODE_SHAPE = /^[0-9]{4}-[01]$/;

    function originOf() {
        var loc = window.location;
        if (loc.origin) return loc.origin;
        return loc.protocol + '//' + loc.host;
    }

    function webRoot() {
        var m = String(window.location.pathname || '').match(/^(\/[^\/]+\/)/);
        return originOf() + (m ? m[1] : DEFAULT_ROOT);
    }

    function textOf(value) {
        if (value === null || value === undefined) return '';
        return String(value).replace(/\s+/g, ' ').trim();
    }

    function b64(str) {
        return window.btoa(unescape(encodeURIComponent(str)));
    }

    function pathOf(url) {
        var s = String(url || '');
        var q = s.indexOf('?');
        if (q >= 0) s = s.substring(0, q);
        var h = s.indexOf('#');
        if (h >= 0) s = s.substring(0, h);
        var m = /^[a-z]+:\/\/[^\/]+(\/.*)$/i.exec(s);
        return (m ? m[1] : s).toLowerCase();
    }

    function isLoginPath(path) {
        var p = String(path || '').toLowerCase();
        return p.indexOf('/login') >= 0 ||
            p.indexOf('/cas/login') >= 0 ||
            p.indexOf('/authserver/login') >= 0 ||
            p.indexOf('/admin/login') >= 0 ||
            p.indexOf('affairlogin.jsp') >= 0;
    }

    function isHiddenEl(el) {
        if (!el || el.nodeType !== 1) return false;
        if (el.hasAttribute && el.hasAttribute('hidden')) return true;
        var aria = el.getAttribute ? String(el.getAttribute('aria-hidden') || '').toLowerCase() : '';
        if (aria === 'true') return true;
        var style = el.getAttribute ? String(el.getAttribute('style') || '') : '';
        return /(^|;)\s*(display\s*:\s*none|visibility\s*:\s*hidden)/i.test(style);
    }

    function isHiddenInChain(node, stopAt) {
        var cur = node;
        while (cur && cur.nodeType === 1) {
            if (isHiddenEl(cur)) return true;
            if (stopAt && cur === stopAt) break;
            cur = cur.parentNode;
        }
        return false;
    }

    function isVisibleInLiveDoc(el) {
        if (!el || el.nodeType !== 1) return false;
        if (el.getClientRects && el.getClientRects().length === 0) return false;
        var cur = el;
        var win = el.ownerDocument && el.ownerDocument.defaultView ? el.ownerDocument.defaultView : window;
        while (cur && cur.nodeType === 1) {
            if (isHiddenEl(cur)) return false;
            if (win && win.getComputedStyle) {
                try {
                    var cs = win.getComputedStyle(cur);
                    if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) return false;
                } catch (e) {}
            }
            cur = cur.parentNode;
        }
        return true;
    }

    function hasVisibleLoginInLiveDoc(doc) {
        if (!doc || !doc.querySelectorAll) return false;
        try {
            var pwds = doc.querySelectorAll('input[type="password"]');
            var i;
            for (i = 0; i < pwds.length; i++) {
                if (isVisibleInLiveDoc(pwds[i])) return true;
            }
            var forms = doc.querySelectorAll('form[action*="login"], form[action*="Login"]');
            for (i = 0; i < forms.length; i++) {
                if (isVisibleInLiveDoc(forms[i])) return true;
            }
        } catch (e) {
            return false;
        }
        var frames = doc.querySelectorAll('iframe, frame');
        for (var f = 0; f < frames.length; f++) {
            if (!isVisibleInLiveDoc(frames[f])) continue;
            try {
                if (hasVisibleLoginInLiveDoc(frames[f].contentDocument)) return true;
            } catch (e) {}
        }
        return false;
    }

    function onLoginPage() {
        if (isLoginPath(window.location.pathname)) return true;
        return hasVisibleLoginInLiveDoc(window.document);
    }

    function onJwHost() {
        return String(window.location.hostname || '').toLowerCase() === JW_HOST;
    }

    // 离线 HTML 响应（DOMParser 无布局树）：只检查非内联隐藏的密码框或登录表单
    function looksLikeLoginDoc(doc) {
        if (!doc || !doc.querySelectorAll) return false;
        try {
            var list = doc.querySelectorAll('input[type="password"], form[action*="login"], form[action*="Login"]');
            for (var i = 0; i < list.length; i++) {
                if (!isHiddenInChain(list[i], null)) return true;
            }
        } catch (e) {
            return false;
        }
        return false;
    }

    // ---------- 学年学期：从页面参数或选择控件优先读取 ----------

    function termFromUrl() {
        var found = /[?&]params=([^&#]*)/.exec(String(window.location.search || ''));
        if (!found) return null;
        try {
            var plain = window.atob(decodeURIComponent(found[1]));
            var parts = /(?:^|&)xn=([0-9]{4})&xq=([01])(?:&|$)/.exec(plain);
            return parts ? parts[1] + '-' + parts[2] : null;
        } catch (e) {
            return null;
        }
    }

    function termValueIn(doc) {
        if (!doc || !doc.querySelector) return null;
        var el = doc.querySelector('select[name="xnxq"], #xnxq, input[name="xnxq"]');
        if (!el) return null;
        var value = String(el.value === null || el.value === undefined ? '' : el.value).replace(/\s+/g, '');
        return CODE_SHAPE.test(value) ? value : null;
    }

    function readTermFromPage() {
        var found = termFromUrl() || termValueIn(window.document);
        if (found) return found;
        var doc = window.document;
        if (!doc || !doc.querySelectorAll) return null;
        var frames = doc.querySelectorAll('iframe, frame');
        for (var i = 0; i < frames.length; i++) {
            try {
                found = termValueIn(frames[i].contentDocument);
            } catch (e) {
                found = null;
            }
            if (found) return found;
        }
        return null;
    }

    // ---------- 网络请求与编码 ----------

    function failure(response) {
        return new Error(
            '教务系统返回错误（代码 ' + response.status + '）：' +
            '登录状态可能已失效，请重新登录后再点「提取课表」'
        );
    }

    function fetchWithTimeout(url, options) {
        var opts = {};
        for (var k in options) {
            if (Object.prototype.hasOwnProperty.call(options, k)) opts[k] = options[k];
        }
        var controller = typeof AbortController === 'function' ? new AbortController() : null;
        if (controller) opts.signal = controller.signal;
        return new Promise(function (resolve, reject) {
            var settled = false;
            var timer = setTimeout(function () {
                if (settled) return;
                settled = true;
                if (controller) {
                    try { controller.abort(); } catch (e) {}
                }
                var err = new Error('教务系统响应太慢（超过 8 秒），请检查网络或重新登录后再点「提取课表」');
                err.isTimeout = true;
                reject(err);
            }, REQUEST_TIMEOUT_MS);

            fetch(url, opts).then(function (res) {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                resolve(res);
            }, function (err) {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                if (err && err.isTimeout) { reject(err); return; }
                reject(new Error('连不上教务系统，请确认网络畅通并已登录，再点「提取课表」'));
            });
        });
    }

    function readBufferWithTimeout(response) {
        return new Promise(function (resolve, reject) {
            var settled = false;
            var timer = setTimeout(function () {
                if (settled) return;
                settled = true;
                var err = new Error('教务系统响应太慢（超过 8 秒），请检查网络或重新登录后再点「提取课表」');
                err.isTimeout = true;
                reject(err);
            }, REQUEST_TIMEOUT_MS);
            response.arrayBuffer().then(function (buf) {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                resolve(buf);
            }, function () {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                reject(new Error('读取教务页面内容失败，请重新登录后再点「提取课表」'));
            });
        });
    }

    function charsetOf(contentType) {
        var m = /charset\s*=\s*([A-Za-z0-9_-]+)/i.exec(String(contentType || ''));
        return m ? m[1].toLowerCase() : '';
    }

    function decodeBytes(buffer, enc) {
        try {
            return new TextDecoder(enc).decode(buffer);
        } catch (e) {
            try {
                return new TextDecoder('gbk').decode(buffer);
            } catch (e2) {
                return new TextDecoder('utf-8').decode(buffer);
            }
        }
    }

    function stripCharset(html) {
        return String(html || '').replace(/charset\s*=\s*["']?gbk["']?/gi, 'charset=utf-8');
    }

    // ---------- 1. 学期与内部学号 ----------

    function fetchTerm(root, pageCode) {
        return fetchWithTimeout(root + TERM_PATH, {
            method: 'GET',
            credentials: 'include'
        }).then(function (response) {
            if (response.status < 200 || response.status >= 300) throw failure(response);
            if (isLoginPath(pathOf(response.url))) {
                throw new Error('登录状态已失效，请先在教务系统完成登录，再点「提取课表」');
            }
            return response.text().then(function (raw) {
                var data;
                try {
                    data = JSON.parse(raw);
                } catch (e) {
                    throw new Error('登录状态可能已失效，请先在教务系统完成登录，再点「提取课表」');
                }
                var apiXn = data ? textOf(data.xn) : '';
                var apiXq = data && data.xqM !== undefined && data.xqM !== null ? textOf(data.xqM) : '';
                var userCode = data ? textOf(data.userCode) : '';
                if (!/^[0-9]{4}$/.test(apiXn) || !/^[01]$/.test(apiXq) || !userCode) {
                    throw new Error('登录状态可能已失效，请先在教务系统完成登录，再点「提取课表」');
                }
                if (pageCode) {
                    var parts = pageCode.split('-');
                    return { xn: parts[0], xq: parts[1], xh: userCode, source: 'page' };
                }
                return { xn: apiXn, xq: apiXq, xh: userCode, source: 'api' };
            });
        });
    }

    // ---------- 2. 课表页 -> 格子里的逐行可见文字 ----------

    function appendLineText(lines, str) {
        if (!str) return;
        lines[lines.length - 1] += str;
    }

    function walkVisibleLines(node, lines) {
        if (!node) return;
        if (node.nodeType === 3) {
            appendLineText(lines, node.nodeValue);
            return;
        }
        if (node.nodeType !== 1 || isHiddenEl(node)) return;
        var tag = String(node.tagName || '').toUpperCase();
        if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT') return;
        if (tag === 'BR') {
            lines.push('');
            return;
        }
        var kids = node.childNodes || [];
        for (var i = 0; i < kids.length; i++) {
            walkVisibleLines(kids[i], lines);
        }
    }

    function linesOfDiv(el) {
        var raw = [''];
        walkVisibleLines(el, raw);
        var out = [];
        for (var i = 0; i < raw.length; i++) {
            var line = textOf(raw[i]);
            if (line) out.push(line.length > LINE_LIMIT ? line.substring(0, LINE_LIMIT) : line);
        }
        return out;
    }

    function visibleCellText(el) {
        var raw = [''];
        walkVisibleLines(el, raw);
        return textOf(raw.join(' '));
    }

    function isHeaderRow(cells) {
        var thCount = 0;
        var weekLabelCount = 0;
        for (var i = 0; i < cells.length; i++) {
            if (String(cells[i].tagName || '').toUpperCase() === 'TH') thCount++;
            var txt = textOf(cells[i].textContent);
            if (/星期[一二三四五六日天]|周[一二三四五六日]/.test(txt)) weekLabelCount++;
        }
        if (thCount === cells.length) return true;
        if (weekLabelCount >= 2) {
            for (var j = 0; j < cells.length; j++) {
                if (cells[j].querySelector && cells[j].querySelector('div')) {
                    if (textOf(cells[j].textContent).indexOf('[') >= 0) return false;
                }
            }
            return true;
        }
        return false;
    }

    function findScheduleTable(doc) {
        if (!doc || !doc.querySelectorAll) return null;
        var tables = doc.querySelectorAll('table');
        for (var i = 0; i < tables.length; i++) {
            var tbl = tables[i];
            if (isHiddenInChain(tbl, null)) continue;
            if (String(tbl.textContent || '').indexOf('星期一') < 0) continue;
            var nested = tbl.querySelectorAll('table');
            var hasInner = false;
            for (var n = 0; n < nested.length; n++) {
                if (String(nested[n].textContent || '').indexOf('星期一') >= 0) {
                    hasInner = true;
                    break;
                }
            }
            if (!hasInner) return tbl;
        }
        return null;
    }

    function hasInnerCourseDiv(div) {
        if (!div || !div.querySelectorAll) return false;
        var inner = div.querySelectorAll('div');
        for (var i = 0; i < inner.length; i++) {
            if (!isHiddenInChain(inner[i], div) && textOf(inner[i].textContent).indexOf('[') >= 0) {
                return true;
            }
        }
        return false;
    }

    function cellsOf(doc) {
        var table = findScheduleTable(doc);
        if (!table) return null;
        var rows = table.rows || [];
        var out = [];
        for (var r = 0; r < rows.length; r++) {
            if (isHiddenInChain(rows[r], table)) continue;
            var cells = rows[r].cells;
            if (!cells || cells.length < 8) continue;
            if (isHeaderRow(cells)) continue;
            var offset = cells.length - 7;
            for (var d = 0; d < 7; d++) {
                var td = cells[offset + d];
                if (!td || isHiddenEl(td)) continue;
                var divs = td.querySelectorAll ? td.querySelectorAll('div') : [];
                var courses = [];
                for (var k = 0; k < divs.length; k++) {
                    if (isHiddenInChain(divs[k], td)) continue;
                    if (hasInnerCourseDiv(divs[k])) continue;
                    var lines = linesOfDiv(divs[k]);
                    if (lines.length) courses.push(lines);
                }
                var cell = { d: d + 1 };
                if (courses.length) {
                    cell.courses = courses;
                    out.push(cell);
                } else {
                    var stray = visibleCellText(td);
                    if (stray) {
                        cell.stray = stray.length > STRAY_LIMIT ? stray.substring(0, STRAY_LIMIT) : stray;
                        out.push(cell);
                    }
                }
            }
        }
        return out;
    }

    function fetchSchedule(root, term) {
        var params = b64('xn=' + term.xn + '&xq=' + term.xq + '&xh=' + term.xh);
        var url = root + SCHEDULE_PATH + '?params=' + encodeURIComponent(params);
        return fetchWithTimeout(url, {
            method: 'GET',
            credentials: 'include'
        }).then(function (response) {
            if (response.status < 200 || response.status >= 300) throw failure(response);
            var landed = pathOf(response.url);
            var ct = response.headers ? response.headers.get('content-type') : '';
            var enc = charsetOf(ct) || 'gbk';
            return readBufferWithTimeout(response).then(function (buffer) {
                var html = decodeBytes(buffer, enc);
                if (html.indexOf('凭证已失效') >= 0) {
                    throw new Error('登录状态已失效，请重新登录教务系统后再点「提取课表」');
                }
                var doc = new DOMParser().parseFromString(stripCharset(html), 'text/html');
                var cells = cellsOf(doc);
                if (!cells && (isLoginPath(landed) || looksLikeLoginDoc(doc))) {
                    throw new Error('登录状态已失效，请重新登录教务系统后再点「提取课表」');
                }
                return cells;
            });
        });
    }

    // ---------- 3. V14 节次时间与开学日（可选） ----------

    function parseV14Info(html) {
        var slots = [];
        var slotRe = />\s*([0-9]{1,2})\s*\(\s*([0-9]{1,2}:[0-9]{2})\s*-\s*([0-9]{1,2}:[0-9]{2})\s*\)\s*</g;
        var m;
        while (slots.length < SLOT_LIMIT && (m = slotRe.exec(html)) !== null) {
            slots.push({ n: m[1], s: m[2], e: m[3] });
        }
        var dates = [];
        var dateRe = />\s*(?:周)?一\s*<br\s*\/?>\s*([0-9]{2}-[0-9]{2})\s*</gi;
        while (dates.length < DATE_LIMIT && (m = dateRe.exec(html)) !== null) {
            dates.push(m[1]);
        }
        return { slots: slots, dates: dates };
    }

    function fetchDeskInfo(root, term) {
        var url = root + V14_PATH + '?xn=' + encodeURIComponent(term.xn) +
            '&xq=' + encodeURIComponent(term.xq) + '&jxz=1';
        return fetchWithTimeout(url, {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
            body: ''
        }).then(function (response) {
            if (response.status < 200 || response.status >= 300) return { slots: [], dates: [] };
            var ct = response.headers ? response.headers.get('content-type') : '';
            var headerEnc = charsetOf(ct);
            return readBufferWithTimeout(response).then(function (buffer) {
                var html = decodeBytes(buffer, headerEnc || 'utf-8');
                var info = parseV14Info(html);
                if (!headerEnc && !info.dates.length) {
                    var gbkInfo = parseV14Info(decodeBytes(buffer, 'gbk'));
                    if (gbkInfo.dates.length) info.dates = gbkInfo.dates;
                    if (!info.slots.length && gbkInfo.slots.length) info.slots = gbkInfo.slots;
                }
                return info;
            });
        }).then(null, function () {
            return { slots: [], dates: [] };
        });
    }

    // ---------- 4. 校历第 1 周（V14 无日期时可选兜底） ----------

    function parseCalendarHtml(html) {
        var doc = new DOMParser().parseFromString(stripCharset(html), 'text/html');
        var rows = doc.querySelectorAll('tr');
        var month = '';
        for (var i = 0; i < rows.length; i++) {
            if (isHiddenInChain(rows[i], null)) continue;
            var cells = rows[i].cells;
            if (!cells || cells.length < 2) continue;
            var c0 = textOf(cells[0].textContent);
            if (c0 === '月份') {
                month = textOf(cells[1].textContent).substring(0, 20);
                continue;
            }
            if (!/^(?:第\s*)?0?1(?:\s*周)?$/.test(c0)) continue;
            var days = [];
            for (var j = 1; j <= 7 && j < cells.length; j++) {
                days.push(textOf(cells[j].textContent).substring(0, 10));
            }
            return { month: month, days: days };
        }
        return null;
    }

    function fetchCalendarInfo(root, term) {
        var body = 'menucode=&xn=' + encodeURIComponent(term.xn) +
            '&xq_m=' + encodeURIComponent(term.xq) +
            '&rad=1&sel_xn_xq=' + encodeURIComponent(term.xn + '-' + term.xq) +
            '&btnQry=%E6%A3%80%E7%B4%A2';
        return fetchWithTimeout(root + CALENDAR_PATH, {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
            body: body
        }).then(function (response) {
            if (response.status < 200 || response.status >= 300) return null;
            var ct = response.headers ? response.headers.get('content-type') : '';
            var headerEnc = charsetOf(ct);
            return readBufferWithTimeout(response).then(function (buffer) {
                var html = decodeBytes(buffer, headerEnc || 'gbk');
                var parsed = parseCalendarHtml(html);
                if (!headerEnc && (!parsed || !parsed.month)) {
                    var utfParsed = parseCalendarHtml(decodeBytes(buffer, 'utf-8'));
                    if (utfParsed && (utfParsed.month || !parsed)) parsed = utfParsed;
                }
                return parsed;
            });
        }).then(null, function () {
            return null;
        });
    }

    if (onLoginPage()) {
        throw new Error('当前打开的是登录页。请先登录教务系统，再点「提取课表」');
    }
    if (!onJwHost()) {
        throw new Error('请先登录福州英华职业学院的教务系统，打开教务首页或课表页后再点「提取课表」');
    }

    var root = webRoot();
    var pageCode = readTermFromPage();

    return fetchTerm(root, pageCode).then(function (term) {
        return fetchSchedule(root, term).then(function (cells) {
            return fetchDeskInfo(root, term).then(function (v14) {
                var calPromise = v14.dates.length ? Promise.resolve(null) : fetchCalendarInfo(root, term);
                return calPromise.then(function (calendar) {
                    return JSON.stringify({
                        term: { xn: term.xn, xq: term.xq, source: term.source },
                        hasTable: cells !== null,
                        cells: cells || [],
                        v14: v14,
                        calendar: calendar
                    });
                });
            });
        });
    });
})()
