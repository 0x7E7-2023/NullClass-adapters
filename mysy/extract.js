(function () {
    // 绵阳师范学院教务适配器 —— 强智科技「综合教务管理系统」（#kbtable 纯 DOM 提取）。
    // 移植自 shiguang_warehouse 的 MYSY/mysy.js
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，上游作者 Guzheng3）
    // 上游 resources/MYSY/adapters.yaml：MYSY「绵阳师范学院教务系统」，maintainer「Guzheng3」，import_url = http://jw.mtc.edu.cn/
    // 上游快照 30a1a15（2026-12-01），本校脚本提交 65cb4b1（2026-09-08）。模板：ylnu（批次三十九）与 fspt（批次三十八）。
    //
    // 取数方式（纯 DOM 提取，零网络请求，无人工等待）：
    //   1. 严格检查主机须为 jw.mtc.edu.cn（允许 http: 与 https:，禁止通配后缀）、pathname 不含登录路径片段、
    //      且当前页及可见同源 iframe/frame 无可见密码框或可见登录表单，命中任一条件零请求报错；
    //   2. 按顺序查找 #kbtable：document -> iframe[name="Frame1"] -> frame[name="Frame1"] ->
    //      window.frames['Frame1'] -> 递归遍历所有同源 iframe/frame；
    //   3. 在对应文档读取可选的 #xnxq01id 选中项 { code, name }，提取 tr th[rowspan] 的时间块 { rowspan, text }，
    //      提取课表网格、remarks 与每格内 div.kbcontent 的 id 及白名单 HTML（严禁对 div.kbcontent 自身判隐藏）。
    //
    // 移植改动（逐条对应 AUDIT.md）：
    //   1. 入口主机从上游后缀匹配 /mtc\.edu\.cn$/i 收紧为精确匹配 jw.mtc.edu.cn，并增加可见密码框与登录路径拦截；
    //   2. 去掉上游 15s waitForScheduleTable 与 800ms setTimeout 人工等待，改为即时纯 DOM 查找（含递归同源框架）；
    //   3. 绝不对 div.kbcontent 自身判隐藏（仅查 td/祖先链及内部子节点隐藏），保留 div.kbcontent 的 id 与白名单 HTML；
    //   4. 去掉上游 showAlert / showToast / saveImportedCourses / savePresetTimeSlots / saveCourseConfig / notifyTaskCompletion；
    //   5. 周次、节次、占位词、去重合并、节次时间推导与兜底推算全部下移至纯函数 parse.js。
    //
    // 本适配器不发起任何网络请求，不读取密码值与本地存储，不修改页面节点，不外发任何数据。详见 AUDIT.md。
    var JW_HOST = 'jw.mtc.edu.cn';
    var TEXT_LIMIT = 40;
    var REMARK_LIMIT = 60;
    var NODE_LIMIT = 100;
    var FONT_KEYS = ['周次', '节次', '教师', '老师', '教室', '地点', '课程'];
    var LOGIN_HINT = '请先登录绵阳师范学院教务系统并打开「学期理论课表」页面后再点「提取课表」';
    var NOT_JW = '当前页面不是绵阳师范学院教务系统页面。' + LOGIN_HINT;
    var ON_LOGIN = '当前是教务系统的登录页。请先登录，打开「学期理论课表」页面后再点「提取课表」';

    function clean(value) {
        if (value === null || value === undefined) return '';
        return String(value).replace(/\s+/g, ' ').trim();
    }

    function limited(value, max) {
        var text = clean(value);
        return text.length > max ? text.substring(0, max) : text;
    }

    function pad2(n) {
        return (n < 10 ? '0' : '') + n;
    }

    // 本地日期（yyyy-MM-dd），避免 toISOString 在北京时间早 8 点前退到前一天
    function todayIso() {
        var now = new Date();
        return now.getFullYear() + '-' + pad2(now.getMonth() + 1) + '-' + pad2(now.getDate());
    }

    function tagOf(node) {
        return String((node && node.tagName) || '').toUpperCase();
    }

    function attrOf(node, name) {
        return node && node.getAttribute ? String(node.getAttribute(name) || '') : '';
    }

    function hasClass(node, name) {
        var classes = ' ' + String((node && node.className) || '').replace(/\s+/g, ' ') + ' ';
        return classes.indexOf(' ' + name + ' ') >= 0;
    }

    function isHidden(node) {
        if (!node || node.nodeType !== 1) return false;
        if (node.hasAttribute && (node.hasAttribute('hidden') || attrOf(node, 'aria-hidden').toLowerCase() === 'true')) return true;
        return /(^|;)\s*(display\s*:\s*none|visibility\s*:\s*hidden)/i.test(attrOf(node, 'style'));
    }

    function hiddenChain(node, stopTag) {
        var cur = node;
        var limit = stopTag || 'TABLE';
        while (cur && cur.nodeType === 1) {
            if (isHidden(cur)) return true;
            if (tagOf(cur) === limit) break;
            cur = cur.parentNode;
        }
        return false;
    }

    // 实时页面判断元素是否可见：排除隐藏祖先、计算样式隐藏与零尺寸隐藏弹窗（如隐藏修改密码弹窗）
    function isVisibleLive(node, win) {
        if (!node || node.nodeType !== 1) return false;
        var cur = node;
        while (cur && cur.nodeType === 1) {
            if (isHidden(cur)) return false;
            if (win && typeof win.getComputedStyle === 'function') {
                try {
                    var cs = win.getComputedStyle(cur);
                    if (cs && (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0')) return false;
                } catch (e) { /* 忽略样式读取异常 */ }
            }
            cur = cur.parentNode;
        }
        if (node.getClientRects && node.getClientRects().length === 0) return false;
        return true;
    }

    function isLoginPath(pathStr) {
        var path = String(pathStr || '').toLowerCase();
        return path.indexOf('/authserver') >= 0 ||
            path.indexOf('/login') >= 0 ||
            path.indexOf('/logintoxk') >= 0;
    }

    function hasPasswordInput(doc, win) {
        var inputs = doc.getElementsByTagName('input');
        for (var i = 0; i < inputs.length; i++) {
            if (String(inputs[i].type || '').toLowerCase() !== 'password') continue;
            if (isVisibleLive(inputs[i], win)) return true;
        }
        return false;
    }

    function hasLoginFormTag(doc, win) {
        if (!doc || !doc.querySelectorAll) return false;
        var forms = doc.querySelectorAll('form[action*="login"], form[action*="Login"], form[action*="authserver"]');
        for (var i = 0; i < forms.length; i++) {
            if (isVisibleLive(forms[i], win)) return true;
        }
        return false;
    }

    function pageLooksLikeLogin(doc, win, depth) {
        if (!doc || !doc.getElementsByTagName || depth > 5) return false;
        try {
            if (hasPasswordInput(doc, win)) return true;
            if (hasLoginFormTag(doc, win)) return true;
        } catch (e) {
            return false;
        }
        var frames = doc.querySelectorAll ? doc.querySelectorAll('iframe, frame') : [];
        for (var i = 0; i < frames.length; i++) {
            if (!isVisibleLive(frames[i], win)) continue;
            try {
                var childDoc = frames[i].contentDocument || (frames[i].contentWindow && frames[i].contentWindow.document);
                var childWin = frames[i].contentWindow || win;
                if (pageLooksLikeLogin(childDoc, childWin, depth + 1)) return true;
            } catch (e) { /* 跨域框架无法访问，跳过 */ }
        }
        return false;
    }

    function onLoginPage() {
        var path = String((window.location && window.location.pathname) || '');
        if (isLoginPath(path)) return true;
        var hash = String((window.location && window.location.hash) || '');
        if (hash.indexOf('#/') === 0 && isLoginPath(hash.split('?')[0])) return true;
        return pageLooksLikeLogin(window.document, window, 0);
    }

    function keptTitle(node) {
        var title = clean(attrOf(node, 'title'));
        for (var i = 0; i < FONT_KEYS.length; i++) {
            if (title.indexOf(FONT_KEYS[i]) >= 0) return title.length > 20 ? title.substring(0, 20) : title;
        }
        return null;
    }

    function visibleText(node) {
        var out = '';
        var kids = node.childNodes || [];
        for (var i = 0; i < kids.length; i++) {
            var kid = kids[i];
            if (kid.nodeType === 3) {
                out += kid.nodeValue;
            } else if (kid.nodeType === 1) {
                var tag = tagOf(kid);
                if (tag === 'BR') out += ' ';
                else if (tag !== 'SCRIPT' && tag !== 'STYLE' && !isHidden(kid)) out += visibleText(kid);
            }
        }
        return out;
    }

    function escapeText(value) {
        return limited(value, NODE_LIMIT).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }

    function safeHtmlOf(root) {
        var html = '';
        var kids = root.childNodes || [];
        for (var i = 0; i < kids.length; i++) {
            var kid = kids[i];
            if (kid.nodeType === 3) {
                var text = limited(kid.nodeValue, NODE_LIMIT);
                if (text) html += escapeText(text);
            } else if (kid.nodeType === 1) {
                var tag = tagOf(kid);
                if (isHidden(kid)) continue;
                if (tag === 'BR') {
                    html += '<br/>';
                } else if (tag === 'FONT') {
                    var title = keptTitle(kid);
                    var inner = visibleText(kid);
                    if (title !== null) {
                        html += '<font title="' + title.replace(/"/g, '') + '">' + escapeText(inner) + '</font>';
                    } else if (!clean(attrOf(kid, 'title'))) {
                        var plain = clean(inner);
                        if (plain) html += '<font>' + escapeText(plain) + '</font>';
                    }
                }
            }
        }
        return html;
    }

    function safeIdOf(node) {
        var raw = clean(attrOf(node, 'id'));
        return /^[A-Za-z0-9_.:-]{1,64}$/.test(raw) ? raw : '';
    }

    function partsOf(cell) {
        var divs = cell.getElementsByTagName('div');
        var out = [];
        for (var i = 0; i < divs.length; i++) {
            // 严禁对 div.kbcontent 自身判隐藏（真实强智页面详表块默认 display:none），只查父级 td/祖先链
            if (!hasClass(divs[i], 'kbcontent') || hiddenChain(divs[i].parentNode, 'TABLE')) continue;
            var html = safeHtmlOf(divs[i]).trim();
            if (!html || !clean(html.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' '))) continue;
            out.push({ id: safeIdOf(divs[i]), html: html });
        }
        return out;
    }

    function labelOf(text) {
        var one = clean(text);
        var out = [];
        var found = /(星期|周|礼拜)\s*[一二三四五六日天1-7]/.exec(one);
        if (found) out.push(found[0]);
        found = /\d+\s*[~～\-—]\s*\d+\s*小?节/.exec(one);
        if (found) out.push(found[0]);
        found = /第?\s*[一二三四五六七八九十]+\s*大?节/.exec(one);
        if (found && !out.length) out.push(found[0]);
        if (out.length) return out.join(' ');
        if (/^第?\s*\d{1,2}\s*[~～\-—]\s*\d{1,2}\s*小?节?$/.test(one)) return one;
        if (/^第?\s*\d{1,3}\s*[周节]?$/.test(one) || /^[一二三四五六日天]$/.test(one)) return one;
        return '';
    }

    function cellOf(node, col, span) {
        var hidden = hiddenChain(node, 'TABLE');
        var parts = hidden ? [] : partsOf(node);
        var text = hidden ? '' : visibleText(node);
        var cell = { col: col, span: span, text: parts.length ? '' : labelOf(text), parts: parts };
        if (tagOf(node) === 'TH') cell.th = true;
        return cell;
    }

    function spanOfAttr(node, name) {
        var value = parseInt(attrOf(node, name), 10);
        return value >= 1 ? value : 1;
    }

    function cellsOfRow(row, carry) {
        var out = [];
        var kids = row.children || [];
        var occupied = {};
        for (var k = 0; k < carry.length; k++) {
            if (carry[k] > 0) {
                occupied[k] = true;
                carry[k] = carry[k] - 1;
            }
        }
        var col = 0;
        for (var i = 0; i < kids.length; i++) {
            var tag = tagOf(kids[i]);
            if (tag !== 'TD' && tag !== 'TH') continue;
            while (occupied[col]) col++;
            var span = spanOfAttr(kids[i], 'colspan');
            var rowspan = spanOfAttr(kids[i], 'rowspan');
            out.push(cellOf(kids[i], col, span));
            if (rowspan > 1) {
                for (var s = 0; s < span; s++) carry[col + s] = rowspan - 1;
            }
            col += span;
        }
        return out;
    }

    function scheduleGrid(table) {
        var out = [];
        var width = 0;
        var trs = table.rows || table.getElementsByTagName('tr');
        var carry = [];
        for (var r = 0; r < trs.length; r++) {
            var cells = cellsOfRow(trs[r], carry);
            for (var w = 0; w < cells.length; w++) {
                if (cells[w].col + cells[w].span > width) width = cells[w].col + cells[w].span;
            }
            var keep = false;
            for (var c = 0; c < cells.length; c++) {
                if (cells[c].text || cells[c].parts.length) {
                    keep = true;
                    break;
                }
            }
            if (keep) out.push(cells);
        }
        return { cols: width, rows: out };
    }

    function extractThBlocks(table) {
        var out = [];
        var trs = table.rows || table.getElementsByTagName('tr');
        for (var r = 0; r < trs.length; r++) {
            if (hiddenChain(trs[r], 'TABLE')) continue;
            var ths = trs[r].getElementsByTagName('th');
            for (var i = 0; i < ths.length; i++) {
                var th = ths[i];
                if (hiddenChain(th, 'TABLE')) continue;
                var rawSpan = attrOf(th, 'rowspan');
                if (!rawSpan) continue;
                var text = clean(visibleText(th));
                var m = /(\d{1,2}):(\d{2})\s*[-~～]\s*(\d{1,2}):(\d{2})/.exec(text);
                if (!m) continue;
                out.push({
                    rowspan: spanOfAttr(th, 'rowspan'),
                    text: clean(m[0]).replace(/～/g, '~')
                });
            }
        }
        return out;
    }

    function hasCourseDetail(node) {
        var divs = node.getElementsByTagName('div');
        for (var i = 0; i < divs.length; i++) {
            if (hasClass(divs[i], 'kbcontent')) return true;
        }
        return false;
    }

    function remarksOf(table) {
        if (!table) return '';
        var trs = table.rows || table.getElementsByTagName('tr');
        for (var r = 0; r < trs.length; r++) {
            var cells = trs[r].cells || [];
            for (var c = 0; c < cells.length; c++) {
                if (hiddenChain(cells[c], 'TABLE') || hasCourseDetail(cells[c])) continue;
                var text = clean(visibleText(cells[c]));
                var at = text.indexOf('备注');
                if (at < 0) continue;
                var rest = clean(text.substring(at + 2).replace(/^[:：]/, ''));
                if (rest) return limited(rest, REMARK_LIMIT);
                if (c + 1 < cells.length) {
                    var next = clean(visibleText(cells[c + 1]));
                    if (next) return limited(next, REMARK_LIMIT);
                }
                return '';
            }
        }
        return '';
    }

    function isTermCode(value) {
        return /^[0-9A-Za-z][0-9A-Za-z_-]{3,23}$/.test(value);
    }

    function readTerm(doc) {
        var code = null;
        var name = null;
        if (!doc || !doc.getElementsByTagName) return { code: null, name: null };
        var select = doc.getElementById ? doc.getElementById('xnxq01id') : null;
        var list = select ? [select] : [];
        var selects = doc.getElementsByTagName('select');
        for (var k = 0; k < selects.length; k++) {
            if (selects[k] !== select) list.push(selects[k]);
        }
        for (var i = 0; i < list.length && !code; i++) {
            var identity = String(list[i].id || '') + ' ' + String(list[i].name || '');
            if (list[i] !== select && identity.indexOf('xnxq') < 0) continue;
            var options = list[i].options || [];
            var firstCode = null;
            var firstName = null;
            for (var j = 0; j < options.length; j++) {
                var value = clean(options[j].value);
                if (!isTermCode(value)) continue;
                if (firstCode === null) {
                    firstCode = value;
                    firstName = limited(options[j].text, TEXT_LIMIT);
                }
                if (options[j].selected || (options[j].hasAttribute && options[j].hasAttribute('selected'))) {
                    code = value;
                    name = limited(options[j].text, TEXT_LIMIT);
                }
            }
            if (!code && firstCode) {
                code = firstCode;
                name = firstName;
            }
        }
        return { code: code, name: name };
    }

    function courseCells(rows) {
        var count = 0;
        for (var r = 0; r < rows.length; r++) {
            for (var c = 0; c < rows[r].length; c++) {
                if (rows[r][c].parts.length) count++;
            }
        }
        return count;
    }

    function tryDocTable(doc) {
        if (!doc || !doc.getElementById) return null;
        try {
            var table = doc.getElementById('kbtable');
            if (table && !hiddenChain(table, 'BODY')) return { doc: doc, table: table };
        } catch (e) {
            return null;
        }
        return null;
    }

    function walkFramesForTable(doc, depth, visited) {
        if (!doc || depth > 5) return null;
        for (var v = 0; v < visited.length; v++) {
            if (visited[v] === doc) return null;
        }
        visited.push(doc);
        var hit = tryDocTable(doc);
        if (hit) return hit;
        var frames = doc.querySelectorAll ? doc.querySelectorAll('iframe, frame') : [];
        for (var i = 0; i < frames.length; i++) {
            try {
                var childDoc = frames[i].contentDocument || (frames[i].contentWindow && frames[i].contentWindow.document);
                var found = walkFramesForTable(childDoc, depth + 1, visited);
                if (found) return found;
            } catch (e) { /* 跨域框架无法访问，跳过 */ }
        }
        return null;
    }

    function findScheduleContext() {
        var direct = tryDocTable(document);
        if (direct) return direct;

        var selectors = ['iframe[name="Frame1"]', 'frame[name="Frame1"]'];
        for (var s = 0; s < selectors.length; s++) {
            var frameEl = document.querySelector ? document.querySelector(selectors[s]) : null;
            if (!frameEl) continue;
            try {
                var fDoc = frameEl.contentDocument || (frameEl.contentWindow && frameEl.contentWindow.document);
                var fHit = tryDocTable(fDoc);
                if (fHit) return fHit;
            } catch (e) { /* 跨域框架无法访问，跳过 */ }
        }

        try {
            var namedFrame = window.frames && window.frames['Frame1'];
            if (namedFrame && namedFrame.document) {
                var nHit = tryDocTable(namedFrame.document);
                if (nHit) return nHit;
            }
        } catch (e) { /* 跨域命名框架无法访问，跳过 */ }

        return walkFramesForTable(document, 0, []);
    }

    var proto = String((window.location && window.location.protocol) || '').toLowerCase();
    var host = String((window.location && window.location.hostname) || '').toLowerCase();
    if ((proto !== 'http:' && proto !== 'https:') || host !== JW_HOST) {
        if (host.indexOf('authserver') >= 0 || host.indexOf('cas') >= 0) throw new Error(ON_LOGIN);
        throw new Error(NOT_JW);
    }
    if (onLoginPage()) throw new Error(ON_LOGIN);

    var ctx = findScheduleContext();
    if (!ctx) {
        throw new Error('未在当前页面找到课程表，请先打开「学期理论课表」页面，确认课表已加载后再点「提取课表」');
    }

    var term = readTerm(ctx.doc);
    if (!term.code && ctx.doc !== document) term = readTerm(document);

    var thBlocks = extractThBlocks(ctx.table);
    var grid = scheduleGrid(ctx.table);
    if (courseCells(grid.rows) === 0) {
        throw new Error('当前课表是空的：可能本学期还没排课，请确认课表内容已加载后再试');
    }

    return JSON.stringify({
        now: todayIso(),
        term: term,
        thBlocks: thBlocks,
        cols: grid.cols,
        remarks: remarksOf(ctx.table),
        rows: grid.rows
    });
})()
