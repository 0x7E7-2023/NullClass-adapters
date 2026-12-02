(function () {
    // 安徽中医药高等专科学校教务适配器（青果教务 v2，入口 /ahzyygzjw/）—— 第一步：只取数，
    // 把课表格子里的逐行可见文字或文本回落行原样交出去。
    //
    // 移植自 shiguang_warehouse 的 AHZYYGZ/AHZYYGZ.js（423 行）
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，作者 glxgo）
    //   上游快照 30a1a15（2026-12-01）
    //   本校脚本最后一次修改 1fe584c（2026-08-23）
    //
    // 上游的做法：先在当前页面及同源框架里找 #xnxq，找不到再请求 student/xkjg.wdkb.jsp?menucode=S20301
    // 读取 #xnxq 学期选项并弹窗选择，同时从控制页或课表框架 URL 的 Base64 params 参数解码取得内部学号 xh；
    // 然后复用已打开的 #mytable 或请求 student/wsxk.xskcb10319.jsp?params=Base64(xn&xq&xh)（GBK/UTF-8 解码），
    // 查找 #mytable 或含「星期一」和「[」的表格，遍历 cells.length >= 7 的行取末尾 7 格，
    // 优先按 padding-bottom:5px 块提取或回落到文本行扫描，合并后连同硬编码 12 节表通过桥保存。
    //
    // 移植改动（逐条对应 AUDIT.md 第 5 节）：
    //   1. 学期自动选择与 xh 隐私隔离：不弹窗，按 page > selected > first 自动选择 #xnxq 的有效学期；
    //      xh 仅用于拼接同源 wsxk.xskcb10319.jsp 请求的 Base64 params，绝不带出到返回数据或报错信息
    //   2. 只取数交 parse.js：课表格子 -> { d, courses / rawLines / stray } 原样交出；
    //      拆周次、拆节次、多行与单行文本回落、合并、12 节时间表、开学日推算全部移入 parse.js
    //   3. 前缀推导与零请求守卫：若 pathname 匹配 /^(\/[^\/]+)\// 且首段非 /student，用该前缀，否则兜底 /ahzyygzjw；
    //      主机非 jwxt.ahzyygz.edu.cn、pathname 含登录路径片段（不扫 query，放行 ?loginFrom=portal）、
    //      或当前页（含可见同源框架）存在可见密码框/登录表单时零请求报错；离线响应查非内联隐藏登录元素
    //   4. 编码与隐藏元素：控制页按响应头或 utf-8/gbk 解码，课表页按响应头或 gbk/utf-8 互退解码；
    //      提取课程文本时跳过隐藏祖先与隐藏子节点，每行限制 200 字，stray 限制 20 字，不带出个人信息
    //   5. 请求超时：每个请求加 8 秒 AbortController 超时与响应体读取超时
    //   6. 删除上游宿主桥调用（showAlert / showSingleSelection / showToast / saveCourseConfig /
    //      savePresetTimeSlots / saveImportedCourses / notifyTaskCompletion）：由空课宿主统一接管保存

    var JW_HOST = 'jwxt.ahzyygz.edu.cn';
    var DEFAULT_PREFIX = '/ahzyygzjw';
    var CONTROL_PAGE = '/student/xkjg.wdkb.jsp?menucode=S20301';
    var TIMETABLE_PAGE = '/student/wsxk.xskcb10319.jsp';

    var REQUEST_TIMEOUT_MS = 8000;
    var LINE_LIMIT = 200;
    var STRAY_LIMIT = 20;
    var CODE_SHAPE = /^[0-9]{4}-[01]$/;

    function originOf() {
        var loc = window.location;
        if (loc.origin) return loc.origin;
        return loc.protocol + '//' + loc.host;
    }

    function pathPrefix() {
        var m = /^(\/[^\/]+)\//.exec(String(window.location.pathname || ''));
        if (m && m[1].toLowerCase() !== '/student') return m[1];
        return DEFAULT_PREFIX;
    }

    function webRoot() {
        return originOf() + pathPrefix();
    }

    function textOf(value) {
        if (value === null || value === undefined) return '';
        return String(value)
            .replace(/[\u200B-\u200D\uFEFF]/g, '')
            .replace(/\s+/g, ' ')
            .trim();
    }

    function b64(str) {
        return window.btoa(unescape(encodeURIComponent(str)));
    }

    function decodeB64(encoded) {
        try {
            return window.atob(encoded);
        } catch (e) {
            return '';
        }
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
            p.indexOf('/caslogin') >= 0 ||
            p.indexOf('/cas/login') >= 0 ||
            p.indexOf('/authserver/login') >= 0 ||
            p.indexOf('/sso/login') >= 0 ||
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
        var proto = String(window.location.protocol || '').toLowerCase();
        if (proto !== 'http:' && proto !== 'https:') return false;
        return String(window.location.hostname || '').toLowerCase() === JW_HOST;
    }

    // 离线响应没有布局树，只检查非内联隐藏的密码框或登录表单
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

    function decodeControlBuffer(buffer, headerEnc) {
        if (headerEnc) return decodeBytes(buffer, headerEnc);
        try {
            return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
        } catch (e) {
            return decodeBytes(buffer, 'gbk');
        }
    }

    function stripCharset(html) {
        return String(html || '').replace(/charset\s*=\s*["']?gbk["']?/gi, 'charset=utf-8');
    }

    // ---------- 1. 控制页 #xnxq 与内部学号 ----------

    function findControlFrame(win) {
        try {
            if (win && win.document && win.document.querySelector('#xnxq')) return win;
        } catch (e) {}
        var frames = win && win.frames ? win.frames : [];
        for (var i = 0; i < frames.length; i++) {
            try {
                var found = findControlFrame(frames[i]);
                if (found) return found;
            } catch (e) {}
        }
        return null;
    }

    function findTimetableFrame(win) {
        try {
            var tbl = win && win.document ? win.document.getElementById('mytable') : null;
            if (tbl && !isHiddenInChain(tbl, null)) return win;
        } catch (e) {}
        var frames = win && win.frames ? win.frames : [];
        for (var i = 0; i < frames.length; i++) {
            try {
                var found = findTimetableFrame(frames[i]);
                if (found) return found;
            } catch (e) {}
        }
        return null;
    }

    function extractParamsFromHtml(html) {
        var m = /wsxk\.xskcb10319\.jsp\?params=([^"'&\s>]+)/i.exec(String(html || ''));
        if (!m) return '';
        try {
            return decodeURIComponent(m[1]);
        } catch (e) {
            return m[1];
        }
    }

    function queryParamOf(search, name) {
        var re = new RegExp('(?:^|[?&])' + name + '=([^&#]*)');
        var m = re.exec(String(search || ''));
        if (!m) return '';
        try {
            return decodeURIComponent(m[1]);
        } catch (e) {
            return m[1];
        }
    }

    function parseQueryField(plain, key) {
        var pairs = String(plain || '').split('&');
        for (var i = 0; i < pairs.length; i++) {
            var idx = pairs[i].indexOf('=');
            if (idx < 0) continue;
            if (pairs[i].substring(0, idx) === key) {
                return textOf(pairs[i].substring(idx + 1));
            }
        }
        return '';
    }

    function selectTermFromControl(doc) {
        var select = doc && doc.querySelector ? doc.querySelector('#xnxq') : null;
        if (!select) {
            throw new Error('没能读取到学期选择器，请先登录并点开「学生个人课表」页面后再点「提取课表」');
        }
        var optEls = select.querySelectorAll('option');
        var options = [];
        var attrIdx = -1;
        var curIdx = -1;
        for (var i = 0; i < optEls.length; i++) {
            var opt = optEls[i];
            var value = String(opt.value === null || opt.value === undefined ? '' : opt.value).replace(/\s+/g, '');
            if (!CODE_SHAPE.test(value)) continue;
            var label = textOf(opt.textContent);
            var item = {
                value: value,
                text: label ? label.substring(0, 40) : value,
                selected: !!opt.selected,
                attrSelected: opt.hasAttribute ? opt.hasAttribute('selected') : false
            };
            if (item.attrSelected) attrIdx = options.length;
            if (item.selected) curIdx = options.length;
            options.push(item);
        }
        if (!options.length) {
            throw new Error('没能读到可用的学期列表，请先进入「学生个人课表」页面后再点「提取课表」');
        }

        var chosen;
        var source;
        if (attrIdx >= 0) {
            if (curIdx >= 0 && curIdx !== attrIdx) {
                chosen = options[curIdx];
                source = 'page';
            } else {
                chosen = options[attrIdx];
                source = 'selected';
            }
        } else if (curIdx > 0) {
            chosen = options[curIdx];
            source = 'page';
        } else {
            chosen = options[0];
            source = 'first';
        }

        var parts = chosen.value.split('-');
        return {
            xn: parts[0],
            xq: parts[1],
            name: chosen.text,
            source: source,
            count: options.length
        };
    }

    function resolveControlAndTerm(root) {
        var frame = findControlFrame(window);
        if (frame) {
            var frameDoc = frame.document;
            var frameHtml = frameDoc.documentElement ? frameDoc.documentElement.outerHTML : '';
            return Promise.resolve({ doc: frameDoc, html: frameHtml });
        }
        return fetchWithTimeout(root + CONTROL_PAGE, {
            method: 'GET',
            credentials: 'include'
        }).then(function (response) {
            if (response.status < 200 || response.status >= 300) throw failure(response);
            if (isLoginPath(pathOf(response.url))) {
                throw new Error('登录状态已失效，请重新登录教务系统后再点「提取课表」');
            }
            var ct = response.headers ? response.headers.get('content-type') : '';
            var headerEnc = charsetOf(ct);
            return readBufferWithTimeout(response).then(function (buffer) {
                var html = decodeControlBuffer(buffer, headerEnc);
                if (html.indexOf('凭证已失效') >= 0) {
                    throw new Error('登录状态已失效，请重新登录教务系统后再点「提取课表」');
                }
                var doc = new DOMParser().parseFromString(stripCharset(html), 'text/html');
                if (looksLikeLoginDoc(doc)) {
                    throw new Error('登录状态已失效，请重新登录教务系统后再点「提取课表」');
                }
                return { doc: doc, html: html };
            });
        });
    }

    function resolveXh(controlHtml) {
        var candidates = [];
        var p1 = extractParamsFromHtml(controlHtml);
        if (p1) candidates.push(p1);
        var ttFrame = findTimetableFrame(window);
        if (ttFrame) {
            try {
                var p2 = queryParamOf(ttFrame.location.search, 'params');
                if (p2) candidates.push(p2);
            } catch (e) {}
        }
        var p3 = queryParamOf(window.location.search, 'params');
        if (p3) candidates.push(p3);
        if (window.document && window.document.documentElement) {
            var p4 = extractParamsFromHtml(window.document.documentElement.outerHTML);
            if (p4) candidates.push(p4);
        }
        for (var i = 0; i < candidates.length; i++) {
            var decoded = decodeB64(candidates[i]);
            var xh = parseQueryField(decoded, 'xh');
            if (xh) return xh;
        }
        throw new Error('没能读取到课表所需的学生信息，请先在教务系统里点开「学生个人课表」页面后再点「提取课表」');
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
        var isBlock = tag === 'P' || tag === 'DIV' || tag === 'LI' || tag === 'TR';
        if (isBlock && lines[lines.length - 1] !== '') lines.push('');
        var kids = node.childNodes || [];
        for (var i = 0; i < kids.length; i++) {
            walkVisibleLines(kids[i], lines);
        }
        if (isBlock && lines[lines.length - 1] !== '') lines.push('');
    }

    function linesOfNode(el) {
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
        var byId = doc.getElementById ? doc.getElementById('mytable') : null;
        if (byId && !isHiddenInChain(byId, null)) return byId;

        var tables = doc.querySelectorAll('table');
        var fallback = null;
        for (var i = 0; i < tables.length; i++) {
            var tbl = tables[i];
            if (isHiddenInChain(tbl, null)) continue;
            var txt = String(tbl.textContent || '');
            if (txt.indexOf('星期一') < 0) continue;
            var nested = tbl.querySelectorAll('table');
            var hasInner = false;
            for (var n = 0; n < nested.length; n++) {
                if (!isHiddenInChain(nested[n], tbl) && String(nested[n].textContent || '').indexOf('星期一') >= 0) {
                    hasInner = true;
                    break;
                }
            }
            if (hasInner) continue;
            if (txt.indexOf('[') >= 0) return tbl;
            if (!fallback) fallback = tbl;
        }
        return fallback;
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
            if (!cells || cells.length < 7) continue;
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
                    var lines = linesOfNode(divs[k]);
                    if (lines.length) courses.push(lines);
                }
                var cell = { d: d + 1 };
                if (courses.length) {
                    cell.courses = courses;
                    out.push(cell);
                } else {
                    var visible = visibleCellText(td);
                    if (!visible) continue;
                    var normalized = visible.replace(/［/g, '[').replace(/］/g, ']');
                    if (normalized.indexOf('[') >= 0) {
                        var rawLines = linesOfNode(td);
                        if (rawLines.length) {
                            cell.rawLines = rawLines;
                            out.push(cell);
                        }
                    } else {
                        cell.stray = visible.length > STRAY_LIMIT ? visible.substring(0, STRAY_LIMIT) : visible;
                        out.push(cell);
                    }
                }
            }
        }
        return out;
    }

    function decodeScheduleBuffer(buffer, headerEnc) {
        if (headerEnc) return decodeBytes(buffer, headerEnc);
        var gbkHtml = decodeBytes(buffer, 'gbk');
        if (gbkHtml.indexOf('星期一') >= 0 || gbkHtml.indexOf('凭证已失效') >= 0) {
            return gbkHtml;
        }
        var utfHtml = decodeBytes(buffer, 'utf-8');
        if (utfHtml.indexOf('星期一') >= 0 || utfHtml.indexOf('凭证已失效') >= 0 || /type\s*=\s*["']?password/i.test(utfHtml)) {
            return utfHtml;
        }
        return gbkHtml;
    }

    function fetchSchedule(root, term, xh) {
        var currentFrame = findTimetableFrame(window);
        if (currentFrame) {
            try {
                var currentParams = queryParamOf(currentFrame.location.search, 'params');
                var decoded = decodeB64(currentParams);
                if (parseQueryField(decoded, 'xn') === term.xn && parseQueryField(decoded, 'xq') === term.xq) {
                    var directCells = cellsOf(currentFrame.document);
                    if (directCells !== null) return Promise.resolve(directCells);
                }
            } catch (e) {}
        }

        var params = b64('xn=' + term.xn + '&xq=' + term.xq + '&xh=' + xh);
        var url = root + TIMETABLE_PAGE + '?params=' + encodeURIComponent(params);
        return fetchWithTimeout(url, {
            method: 'GET',
            credentials: 'include'
        }).then(function (response) {
            if (response.status < 200 || response.status >= 300) throw failure(response);
            var landed = pathOf(response.url);
            var ct = response.headers ? response.headers.get('content-type') : '';
            var headerEnc = charsetOf(ct);
            return readBufferWithTimeout(response).then(function (buffer) {
                var html = decodeScheduleBuffer(buffer, headerEnc);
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

    if (onLoginPage()) {
        throw new Error('当前打开的是登录页。请先登录教务系统，再点「提取课表」');
    }
    if (!onJwHost()) {
        throw new Error('请先登录安徽中医药高等专科学校的教务系统，打开教务首页或课表页后再点「提取课表」');
    }

    var root = webRoot();

    return resolveControlAndTerm(root).then(function (control) {
        var term = selectTermFromControl(control.doc);
        var xh = resolveXh(control.html);
        return fetchSchedule(root, term, xh).then(function (cells) {
            return JSON.stringify({
                term: term,
                hasTable: cells !== null,
                cells: cells || []
            });
        });
    });
})()
