(function () {
    // 信阳农林学院教务适配器（青果教务 v2，入口 https://jwgl.xyafu.edu.cn/，无子目录前缀）—— 第一步：只取数，
    // 把学期选择信息与课表格子里的逐行可见文字交出去。
    //
    // 移植自 shiguang_warehouse 的 XYAFU/xyafu_01.js（435 行）
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，作者 glxgo）
    //   上游快照 30a1a15（2026-12-01）
    //   本校脚本最后一次修改 1fe584c（2026-08-23）
    //
    // 上游的做法：递归查找同源 frame 里的 #xnxq（找不到则 GET /student/xkjg.wdkb.jsp?menucode=S20301），
    // 弹窗让用户选择学期，再从控制页 HTML 正则或 #mytable frame 的 URL params 解码提取学号 xh；
    // 若当前同源 frame 已有 #mytable 且 params 含所选 xn/xq 则直接读 DOM，否则 GET /student/wsxk.xskcb10319.jsp
    // （按 gbk/utf-8 解码），查找 #mytable 或含「星期一」与「[」的 table，提取 padding-bottom 块或单行文本并保存。
    //
    // 移植改动（逐条对应 AUDIT.md 第 4 节）：
    //   ① 取消弹窗，自动读取学期：按 页面实时切换值（与 defaultSelected 不同 -> 'page'）>
    //      hasAttribute('selected')（'selected'）> 首项（'first'）决定学期并记录 { xn, xq, name, source, count }
    //   ② 只取数：课表格子按「padding-bottom 块或叶子 div -> courses，无 div 含 [ -> rawLines，其余有字 -> stray」
    //      交出原始文本行；周次、节次、单行文本兜底、合并与两套 10 节表全在 parse.js 处理
    //   ③ 入口守卫（零请求）：主机必须是 jwgl.xyafu.edu.cn（拒绝 sso.xyafu.edu.cn 及外校）；
    //      仅检查 pathname 登录路径（不扫 query，放行 ?loginFrom=portal），并过滤隐藏密码框/表单（仅认可见登录元素）
    //   ④ 编码、隐匿元素过滤与 xh 隔离：控制页按响应头或 utf-8/gbk 互退，课表页按响应头或默认 gbk/utf-8 互退；
    //      检查「凭证已失效」与离线登录表单；xh 仅用于同源 wsxk.xskcb10319.jsp 请求，绝不进输出或报错
    //   ⑤ 8 秒超时：fetch 与 arrayBuffer 读取均加 8 秒 AbortController 超时
    //   ⑥ 上游宿主桥调用（showAlert / showSingleSelection / saveCourseConfig / savePresetTimeSlots /
    //      saveImportedCourses / showToast / notifyTaskCompletion）全部不移植：空课由宿主负责保存

    var JW_HOST = 'jwgl.xyafu.edu.cn';
    var CONTROL_PATH = '/student/xkjg.wdkb.jsp?menucode=S20301';
    var SCHEDULE_PATH = '/student/wsxk.xskcb10319.jsp';

    var REQUEST_TIMEOUT_MS = 8000;
    var LINE_LIMIT = 200;
    var STRAY_LIMIT = 20;

    function originOf() {
        var loc = window.location;
        if (loc.origin) return loc.origin;
        return loc.protocol + '//' + loc.host;
    }

    function textOf(value) {
        if (value === null || value === undefined) return '';
        return String(value).replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/\u00A0/g, ' ').replace(/\s+/g, ' ').trim();
    }

    function pad2(n) {
        return (n < 10 ? '0' : '') + n;
    }

    function localTodayIso() {
        var now = new Date();
        return now.getFullYear() + '-' + pad2(now.getMonth() + 1) + '-' + pad2(now.getDate());
    }

    function b64(str) {
        return window.btoa(unescape(encodeURIComponent(str)));
    }

    function decodeBase64(encoded) {
        if (!encoded) return '';
        try {
            return window.atob(encoded);
        } catch (e) {
            try {
                return window.atob(decodeURIComponent(encoded));
            } catch (e2) {
                return '';
            }
        }
    }

    function parseQueryMap(query) {
        var out = {};
        var s = String(query || '').replace(/^\?/, '');
        if (!s) return out;
        var pairs = s.split('&');
        for (var i = 0; i < pairs.length; i++) {
            var idx = pairs[i].indexOf('=');
            var k = idx >= 0 ? pairs[i].substring(0, idx) : pairs[i];
            var v = idx >= 0 ? pairs[i].substring(idx + 1) : '';
            try { k = decodeURIComponent(k); } catch (e) {}
            try { v = decodeURIComponent(v); } catch (e2) {}
            if (k) out[k] = textOf(v);
        }
        return out;
    }

    function paramFromSearch(search, name) {
        var s = String(search || '').replace(/^\?/, '');
        if (!s) return '';
        var pairs = s.split('&');
        for (var i = 0; i < pairs.length; i++) {
            var idx = pairs[i].indexOf('=');
            var k = idx >= 0 ? pairs[i].substring(0, idx) : pairs[i];
            if (k === name) {
                var v = idx >= 0 ? pairs[i].substring(idx + 1) : '';
                try { return decodeURIComponent(v); } catch (e) { return v; }
            }
        }
        return '';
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

    // 离线响应（DOMParser 无布局树）：仅检查非内联隐藏的密码框或登录表单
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

    function decodeResponseHtml(buffer, headerEnc, defaultEnc, fallbackEnc) {
        if (headerEnc) return decodeBytes(buffer, headerEnc);
        var primary = decodeBytes(buffer, defaultEnc);
        var metaRe = fallbackEnc === 'gbk'
            ? /<meta[^>]+charset\s*=\s*["']?(?:gbk|gb2312)/i
            : /<meta[^>]+charset\s*=\s*["']?utf-8/i;
        if (primary.indexOf('\ufffd') >= 0 || metaRe.test(primary)) {
            var alt = decodeBytes(buffer, fallbackEnc);
            if (alt.indexOf('\ufffd') < 0 || metaRe.test(primary)) return alt;
        }
        return primary;
    }

    function stripCharset(html) {
        return String(html || '').replace(/charset\s*=\s*["']?(?:gbk|gb2312)["']?/gi, 'charset=utf-8');
    }

    // ---------- 1. 查找控制页与课表框架 ----------

    function findControlFrame(win) {
        try {
            if (win.document && win.document.querySelector('#xnxq')) return win;
        } catch (e) {}
        var count = 0;
        try { count = win.frames ? win.frames.length : 0; } catch (e2) { count = 0; }
        for (var i = 0; i < count; i++) {
            try {
                var found = findControlFrame(win.frames[i]);
                if (found) return found;
            } catch (e3) {}
        }
        return null;
    }

    function findTimetableFrame(win) {
        try {
            if (win.document && win.document.getElementById('mytable')) return win;
        } catch (e) {}
        var count = 0;
        try { count = win.frames ? win.frames.length : 0; } catch (e2) { count = 0; }
        for (var i = 0; i < count; i++) {
            try {
                var found = findTimetableFrame(win.frames[i]);
                if (found) return found;
            } catch (e3) {}
        }
        return null;
    }

    function loadControlState(base) {
        var controlFrame = findControlFrame(window);
        if (controlFrame) {
            var doc = controlFrame.document;
            var rawHtml = doc && doc.documentElement ? doc.documentElement.outerHTML : '';
            return Promise.resolve({ doc: doc, rawHtml: rawHtml, fromLive: true });
        }
        return fetchWithTimeout(base + CONTROL_PATH, {
            method: 'GET',
            credentials: 'include'
        }).then(function (response) {
            if (response.status < 200 || response.status >= 300) throw failure(response);
            if (isLoginPath(pathOf(response.url))) {
                throw new Error('登录状态已失效，请先在教务系统完成登录，再点「提取课表」');
            }
            var ct = response.headers ? response.headers.get('content-type') : '';
            var headerEnc = charsetOf(ct);
            return readBufferWithTimeout(response).then(function (buffer) {
                var html = decodeResponseHtml(buffer, headerEnc, 'utf-8', 'gbk');
                if (html.indexOf('凭证已失效') >= 0) {
                    throw new Error('登录状态已失效，请重新登录教务系统后再点「提取课表」');
                }
                var parsed = new DOMParser().parseFromString(stripCharset(html), 'text/html');
                if (!parsed.querySelector('#xnxq') && looksLikeLoginDoc(parsed)) {
                    throw new Error('登录状态已失效，请重新登录教务系统后再点「提取课表」');
                }
                return { doc: parsed, rawHtml: html, fromLive: false };
            });
        });
    }

    function readTermAndXh(controlState) {
        var controlDoc = controlState.doc;
        var select = controlDoc ? controlDoc.querySelector('#xnxq') : null;
        if (!select) {
            throw new Error('在教务页面里没有找到学期选择器，请先登录教务系统并进入「学生个人课表」页面后再点「提取课表」');
        }

        var allOptions = select.querySelectorAll('option');
        var options = [];
        var anyDefaultSelected = false;
        var i;
        for (i = 0; i < allOptions.length; i++) {
            var opt = allOptions[i];
            if (opt.defaultSelected || (opt.hasAttribute && opt.hasAttribute('selected'))) {
                anyDefaultSelected = true;
            }
            var val = textOf(opt.value);
            if (!val) continue;
            var label = textOf(opt.textContent) || val;
            options.push({
                el: opt,
                value: val,
                name: label.length > 40 ? label.substring(0, 40) : label,
                isFirstOption: i === 0
            });
        }
        if (!options.length) {
            throw new Error('没有读取到可选学期，请先进入「学生个人课表」页面后再点「提取课表」');
        }

        var chosen = null;
        var source = '';
        if (controlState.fromLive) {
            for (i = 0; i < options.length; i++) {
                var item = options[i];
                var switched = anyDefaultSelected
                    ? (item.el.selected && !item.el.defaultSelected)
                    : (item.el.selected && !item.isFirstOption);
                if (switched) {
                    chosen = item;
                    source = 'page';
                    break;
                }
            }
        }
        if (!chosen) {
            for (i = 0; i < options.length; i++) {
                if (options[i].el.hasAttribute && options[i].el.hasAttribute('selected')) {
                    chosen = options[i];
                    source = 'selected';
                    break;
                }
            }
        }
        if (!chosen) {
            chosen = options[0];
            source = 'first';
        }

        var parts = chosen.value.split('-');
        var xn = parts[0] ? textOf(parts[0]) : '';
        var xq = parts.length > 1 ? textOf(parts[1]) : '';
        if (!xn || xq === '') {
            throw new Error('教务系统返回的学期格式无法识别，请确认当前学期后再点「提取课表」');
        }

        var xh = '';
        var htmlMatch = /wsxk\.xskcb10319\.jsp\?params=([^"'&\s>]+)/.exec(String(controlState.rawHtml || ''));
        if (htmlMatch) {
            var enc1 = htmlMatch[1];
            try { enc1 = decodeURIComponent(enc1); } catch (e) {}
            xh = parseQueryMap(decodeBase64(enc1)).xh || '';
        }
        if (!xh) {
            var tableFrame = findTimetableFrame(window);
            if (tableFrame) {
                var fp = paramFromSearch(tableFrame.location.search, 'params');
                if (fp) xh = parseQueryMap(decodeBase64(fp)).xh || '';
            }
        }
        if (!xh) {
            var wp = paramFromSearch(window.location.search, 'params');
            if (wp) xh = parseQueryMap(decodeBase64(wp)).xh || '';
        }

        return {
            term: {
                xn: xn,
                xq: xq,
                name: chosen.name,
                source: source,
                count: options.length
            },
            xh: xh
        };
    }

    // ---------- 2. 课表提取 ----------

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
        var isBlock = (tag === 'P' || tag === 'DIV' || tag === 'LI' || tag === 'TR');
        if (isBlock && lines[lines.length - 1] !== '') lines.push('');
        var kids = node.childNodes || [];
        for (var i = 0; i < kids.length; i++) {
            walkVisibleLines(kids[i], lines);
        }
        if (isBlock && lines[lines.length - 1] !== '') lines.push('');
    }

    function linesOfEl(el) {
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
                var txt2 = textOf(cells[j].textContent);
                if (txt2.indexOf('[') >= 0 || txt2.indexOf('［') >= 0) return false;
            }
            return true;
        }
        return false;
    }

    function findScheduleTable(doc) {
        if (!doc) return null;
        var byId = doc.getElementById ? doc.getElementById('mytable') : null;
        if (byId && !isHiddenInChain(byId, null)) return byId;
        if (!doc.querySelectorAll) return null;
        var tables = doc.querySelectorAll('table');
        for (var i = 0; i < tables.length; i++) {
            var tbl = tables[i];
            if (isHiddenInChain(tbl, null)) continue;
            var tblText = String(tbl.textContent || '');
            if (tblText.indexOf('星期一') < 0 || (tblText.indexOf('[') < 0 && tblText.indexOf('［') < 0)) continue;
            var nested = tbl.querySelectorAll('table');
            var hasInner = false;
            for (var n = 0; n < nested.length; n++) {
                if (isHiddenInChain(nested[n], tbl)) continue;
                var nt = String(nested[n].textContent || '');
                if (nt.indexOf('星期一') >= 0 && (nt.indexOf('[') >= 0 || nt.indexOf('［') >= 0)) {
                    hasInner = true;
                    break;
                }
            }
            if (!hasInner) return tbl;
        }
        return null;
    }

    function hasInnerPbDiv(div) {
        if (!div || !div.querySelectorAll) return false;
        var inner = div.querySelectorAll('div[style*="padding-bottom"]');
        for (var i = 0; i < inner.length; i++) {
            if (!isHiddenInChain(inner[i], div)) return true;
        }
        return false;
    }

    function hasInnerCourseDiv(div) {
        if (!div || !div.querySelectorAll) return false;
        var inner = div.querySelectorAll('div');
        for (var i = 0; i < inner.length; i++) {
            var txt = textOf(inner[i].textContent);
            if (!isHiddenInChain(inner[i], div) && (txt.indexOf('[') >= 0 || txt.indexOf('［') >= 0)) {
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
            if (!cells || cells.length < 7) continue;
            if (isHeaderRow(cells)) continue;
            var offset = cells.length - 7;
            for (var d = 0; d < 7; d++) {
                var td = cells[offset + d];
                if (!td || isHiddenEl(td)) continue;
                var cellText = visibleCellText(td);
                if (!cellText) continue;
                var hasBracket = cellText.indexOf('[') >= 0 || cellText.indexOf('［') >= 0;
                var cell = { d: d + 1 };
                if (!hasBracket) {
                    cell.stray = cellText.length > STRAY_LIMIT ? cellText.substring(0, STRAY_LIMIT) : cellText;
                    out.push(cell);
                    continue;
                }

                var courses = [];
                var pbDivs = td.querySelectorAll ? td.querySelectorAll('div[style*="padding-bottom"]') : [];
                var k;
                var lines;
                for (k = 0; k < pbDivs.length; k++) {
                    if (isHiddenInChain(pbDivs[k], td)) continue;
                    if (hasInnerPbDiv(pbDivs[k])) continue;
                    lines = linesOfEl(pbDivs[k]);
                    if (lines.length) courses.push(lines);
                }
                if (!courses.length) {
                    var allDivs = td.querySelectorAll ? td.querySelectorAll('div') : [];
                    for (k = 0; k < allDivs.length; k++) {
                        if (isHiddenInChain(allDivs[k], td)) continue;
                        if (hasInnerCourseDiv(allDivs[k])) continue;
                        lines = linesOfEl(allDivs[k]);
                        if (lines.length) courses.push(lines);
                    }
                }

                if (courses.length) {
                    cell.courses = courses;
                    out.push(cell);
                } else {
                    var rawLines = linesOfEl(td);
                    if (rawLines.length) {
                        cell.rawLines = rawLines;
                        out.push(cell);
                    }
                }
            }
        }
        return out;
    }

    function loadScheduleCells(base, term, xh) {
        var tableFrame = findTimetableFrame(window);
        if (tableFrame && tableFrame.document && tableFrame.document.getElementById('mytable')) {
            var fp = paramFromSearch(tableFrame.location.search, 'params');
            if (fp) {
                var qp = parseQueryMap(decodeBase64(fp));
                if (qp.xn === term.xn && qp.xq === term.xq) {
                    return Promise.resolve(cellsOf(tableFrame.document));
                }
            }
        }
        if (!xh) {
            return Promise.reject(new Error('没能读取到学号信息，请先在教务系统里点击进入「学生个人课表」页面后再点「提取课表」'));
        }
        var params = b64('xn=' + term.xn + '&xq=' + term.xq + '&xh=' + xh);
        var url = base + SCHEDULE_PATH + '?params=' + encodeURIComponent(params);
        return fetchWithTimeout(url, {
            method: 'GET',
            credentials: 'include'
        }).then(function (response) {
            if (response.status < 200 || response.status >= 300) throw failure(response);
            var landed = pathOf(response.url);
            var ct = response.headers ? response.headers.get('content-type') : '';
            var headerEnc = charsetOf(ct);
            return readBufferWithTimeout(response).then(function (buffer) {
                var html = decodeResponseHtml(buffer, headerEnc, 'gbk', 'utf-8');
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

    // ---------- 入口执行 ----------

    if (!onJwHost()) {
        throw new Error('请先登录信阳农林学院的教务系统，打开教务首页或课表页后再点「提取课表」');
    }
    if (onLoginPage()) {
        throw new Error('当前打开的是登录页。请先登录教务系统，再点「提取课表」');
    }

    var base = originOf();
    return loadControlState(base).then(function (controlState) {
        var resolved = readTermAndXh(controlState);
        return loadScheduleCells(base, resolved.term, resolved.xh).then(function (cells) {
            return JSON.stringify({
                term: resolved.term,
                today: localTodayIso(),
                hasTable: cells !== null,
                cells: cells || []
            });
        });
    });
})()
