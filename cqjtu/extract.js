(function () {
    // 重庆交通大学教务适配器 —— 强智科技「综合教务管理系统」（学生端 /jsxsd/）。
    // 移植自 shiguang_warehouse 的 CQJTU/cqjtu.js
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，上游作者 烛谛）
    // 上游 resources/CQJTU/adapters.yaml：CQJTU「重庆交通大学教务」，maintainer「烛谛」，
    //   import_url = https://jwgln.cqjtu.edu.cn/jsxsd/sso.jsp
    // 上游快照 30a1a15（2026-12-01），本校脚本最后一次修改 1fe584c（2026-08-23）。模板：ylnu（批次三十九）与 fspt（批次三十八）。
    //
    // 取数方式（纯 DOM 提取，零额外网络请求）：
    //   1. 严格检查协议（http/https）与主机（jwgln.cqjtu.edu.cn），检查 pathname（不扫 query，放行 ?loginFrom=portal）
    //      是否为登录路径（/sso.jsp、/login、/LoginToXk、/authserver），以及当前页与可见同源 frame 是否有可见密码框或可见登录表单；
    //      命中任一条件则零请求报错；
    //   2. 彻底删除上游 .userInfo span:last-child 与 getUserName()，绝不读取、存储或输出学生姓名；
    //   3. 递归查找 document 及同源 iframe/frame 中的 #timetable，统一支持 tbody > tr 与直接 table > tr，
    //      并在同文档或同源 frame 中查找 #xnxq01id 下拉框选中项（无时置空）；
    //   4. 提取每行 th 可见标签（含 (1,2小节) 与 HH:mm-HH:mm）以及各列 td 的课程明细：
    //      对 td 及其祖先链与 div.kbcontent 内部子节点做隐藏过滤；对 div.kbcontent 本身优先取非 display:none 块，
    //      若整格全部 div.kbcontent 都带 display:none 则回落读取（兼容强智默认隐藏详表块）；
    //   5. parts 白名单保留 <font onmouseover="kbtc(this)" ...>（标记 data-kbtc="1"）、无 title <font>、
    //      <font title="教师|老师|周次(节次)|教室|地点|课程">、顶层文本（含 ----- 分隔符）与 <br/>。
    //
    // 移植改动（逐条对应 AUDIT.md）：
    //   1. 彻底删去上游 checkLogin 中的 .userInfo 学生姓名读取与 getUserName()，改用主机、路径与可见登录控件守卫；
    //   2. 递归遍历多层同源 iframe/frame 查找 #timetable 与 #xnxq01id，统一解析 tbody > tr 与无 tbody 的 table > tr；
    //   3. 保留 th 中的 (1,2小节) 与 HH:mm-HH:mm 可见标签，交由 parse.js 按上游公式推导节次时间并校验；
    //   4. 对 div.kbcontent 优先取可见块、全 display:none 时回落读取，绝不因详表默认隐藏丢光整张课表，同时过滤隐藏祖先与隐藏子节点；
    //   5. 去掉上游的 showToast / saveCourses / saveTimeSlots / saveConfig / notifyTaskCompletion；全部使用 ES5 语法。
    //
    // 不发任何网络请求，不读账号密码、不修改页面节点、不外发任何数据。详见 AUDIT.md。
    var JW_HOST = 'jwgln.cqjtu.edu.cn';
    var TEXT_LIMIT = 40;
    var REMARK_LIMIT = 60;
    var NODE_LIMIT = 100;
    var LOGIN_HINT = '请先登录教务系统并打开「学期理论课表」页面后再点「提取课表」';
    var NOT_JW = '当前页面不是重庆交通大学教务系统页面。' + LOGIN_HINT;
    var ON_LOGIN = '当前是统一身份认证或教务系统登录页。请先登录，进入「学期理论课表」页面后再点「提取课表」';
    var NO_TABLE = '当前页面没有找到课表。' + LOGIN_HINT;
    var EMPTY_TABLE = '当前课表是空的：可能本学期还没排课，请确认页面上能看到课表后再点「提取课表」';
    var FONT_KEYS = ['周次', '节次', '教师', '老师', '教室', '地点', '课程'];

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

    // 实时页面判断元素是否可见：排除隐藏祖先、计算样式隐藏与零尺寸隐藏弹窗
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

    function isContainerVisible(node, win) {
        if (!node || node.nodeType !== 1) return false;
        var cur = node;
        while (cur && cur.nodeType === 1) {
            if (isHidden(cur)) return false;
            if (win && typeof win.getComputedStyle === 'function') {
                try {
                    var cs = win.getComputedStyle(cur);
                    if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) return false;
                } catch (e) { /* 忽略样式读取异常 */ }
            }
            cur = cur.parentNode;
        }
        return true;
    }

    function keptTitle(node) {
        var title = clean(attrOf(node, 'title'));
        for (var i = 0; i < FONT_KEYS.length; i++) {
            if (title.indexOf(FONT_KEYS[i]) >= 0) return title.length > 20 ? title.substring(0, 20) : title;
        }
        return null;
    }

    function isKbtcFont(node) {
        var over = attrOf(node, 'onmouseover').toLowerCase();
        return over.indexOf('kbtc') >= 0;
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

    // 课程明细按白名单重拼：
    //   1. 顶层可见文本节点（含 ----- 分隔符）原样保留；<br/> 保留；
    //   2. <font onmouseover="kbtc(this)" ...> 标记为 <font data-kbtc="1">…</font>；
    //   3. 白名单 title（周次/节次/教师/老师/教室/地点/课程）的 <font> 保留可见文本与 title；
    //   4. 无 title 的可见 <font> 保留为 <font>…</font>；其它标签与隐藏节点一律过滤。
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
                    var inner = visibleText(kid);
                    var plainInner = clean(inner);
                    if (isKbtcFont(kid)) {
                        if (plainInner) html += '<font data-kbtc="1">' + escapeText(plainInner) + '</font>';
                    } else {
                        var title = keptTitle(kid);
                        if (title !== null) {
                            html += '<font title="' + title.replace(/"/g, '') + '">' + escapeText(inner) + '</font>';
                        } else if (!clean(attrOf(kid, 'title'))) {
                            if (plainInner) html += '<font>' + escapeText(plainInner) + '</font>';
                        }
                    }
                }
            }
        }
        return html;
    }

    // 隐藏过滤：对 td 祖先链与内部子节点查隐藏；对 div.kbcontent 本身优先取非隐藏块，
    // 若该格全部 div.kbcontent 都带 display:none（强智默认隐藏详表模式），则回落读取它们。
    function partsOf(cell) {
        var divs = cell.getElementsByTagName('div');
        var visible = [];
        var hiddenFallback = [];
        for (var i = 0; i < divs.length; i++) {
            if (!hasClass(divs[i], 'kbcontent') || hiddenChain(divs[i].parentNode, 'TABLE')) continue;
            var html = safeHtmlOf(divs[i]).trim();
            if (!html || !clean(html.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' '))) continue;
            if (isHidden(divs[i])) hiddenFallback.push(html);
            else visible.push(html);
        }
        return visible.length ? visible : hiddenFallback;
    }

    // th 与表头标签白名单：保留星期标签、(1,2小节)、1-2节、HH:mm-HH:mm 与纯周/节序号
    function labelOf(text) {
        var one = clean(text);
        if (!one) return '';
        var out = [];
        var found = /(星期|周|礼拜)\s*[一二三四五六日天1-7]/.exec(one);
        if (found) out.push(found[0]);
        found = /[（(]\s*[\d,]+\s*小?节\s*[）)]/.exec(one);
        if (found) {
            out.push(found[0]);
        } else {
            found = /\d+\s*[~～\-—]\s*\d+\s*小?节/.exec(one);
            if (found) out.push(found[0]);
        }
        found = /\d{1,2}:\d{2}\s*[-~～]\s*\d{1,2}:\d{2}/.exec(one);
        if (found) out.push(clean(found[0]));
        if (out.length) return out.join(' ');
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

    // 统一收集 table > tbody/thead/tfoot > tr 与直接 table > tr，跳过隐藏 tbody 且不误扫嵌套表
    function collectTableRows(table) {
        var out = [];
        var kids = table.children || [];
        var i, j, tag, sub;
        for (i = 0; i < kids.length; i++) {
            tag = tagOf(kids[i]);
            if (tag === 'TR') {
                out.push(kids[i]);
            } else if (tag === 'TBODY' || tag === 'THEAD' || tag === 'TFOOT') {
                if (isHidden(kids[i])) continue;
                sub = kids[i].children || [];
                for (j = 0; j < sub.length; j++) {
                    if (tagOf(sub[j]) === 'TR') out.push(sub[j]);
                }
            }
        }
        if (!out.length) {
            var all = table.rows || table.getElementsByTagName('tr');
            for (i = 0; i < all.length; i++) out.push(all[i]);
        }
        return out;
    }

    function scheduleGrid(table) {
        var out = [];
        var width = 0;
        var trs = collectTableRows(table);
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

    function courseCells(rows) {
        var count = 0;
        for (var r = 0; r < rows.length; r++) {
            for (var c = 0; c < rows[r].length; c++) {
                if (rows[r][c].parts.length) count++;
            }
        }
        return count;
    }

    function isTermCode(value) {
        return /^[0-9A-Za-z][0-9A-Za-z_-]{3,23}$/.test(value);
    }

    function readTermFromSelect(select) {
        if (!select || tagOf(select) !== 'SELECT') return { code: null, name: null };
        var options = select.options || [];
        var code = null;
        var name = null;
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
        return { code: code, name: name };
    }

    function readTerm(doc) {
        if (!doc) return { code: null, name: null };
        var byId = doc.getElementById ? doc.getElementById('xnxq01id') : null;
        if (byId) {
            var got = readTermFromSelect(byId);
            if (got.code) return got;
        }
        var selects = doc.getElementsByTagName ? doc.getElementsByTagName('select') : [];
        for (var i = 0; i < selects.length; i++) {
            var identity = String(selects[i].id || '') + ' ' + String(selects[i].name || '');
            if (identity.indexOf('xnxq') < 0) continue;
            var got2 = readTermFromSelect(selects[i]);
            if (got2.code) return got2;
        }
        return { code: null, name: null };
    }

    function selectValue(doc, key) {
        if (!doc) return null;
        var select = doc.getElementById ? doc.getElementById(key) : null;
        if (!select && doc.getElementsByName) {
            var named = doc.getElementsByName(key);
            for (var n = 0; n < named.length && !select; n++) {
                if (tagOf(named[n]) === 'SELECT') select = named[n];
            }
        }
        if (!select || tagOf(select) !== 'SELECT') return null;
        var options = select.options || [];
        for (var i = 0; i < options.length; i++) {
            if (options[i].selected) return clean(options[i].value);
        }
        return options.length ? clean(options[0].value) : '';
    }

    function weekFiltered(doc) {
        var value = selectValue(doc, 'zc');
        return value !== null && /^[0-9]+$/.test(value) && parseInt(value, 10) > 0;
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
        var trs = collectTableRows(table);
        for (var r = 0; r < trs.length; r++) {
            var cells = trs[r].cells || [];
            for (var c = 0; c < cells.length; c++) {
                if (hiddenChain(cells[c], 'TABLE') || hasCourseDetail(cells[c])) continue;
                var text = clean(visibleText(cells[c]));
                var at = text.indexOf('备注');
                if (at < 0) continue;
                var rest = clean(text.substring(at + 2).replace(/^[:：]/, ''));
                if (rest) return limited(rest, REMARK_LIMIT);
                if (c + 1 < cells.length && !hiddenChain(cells[c + 1], 'TABLE') && !hasCourseDetail(cells[c + 1])) {
                    var next = clean(visibleText(cells[c + 1]));
                    if (next) return limited(next, REMARK_LIMIT);
                }
                return '';
            }
        }
        return '';
    }

    function findInFrames(doc, win, picker) {
        if (!doc) return null;
        var direct = picker(doc, win);
        if (direct) return direct;
        if (!doc.querySelectorAll) return null;
        var frames = doc.querySelectorAll('iframe, frame');
        for (var i = 0; i < frames.length; i++) {
            if (!isContainerVisible(frames[i], win)) continue;
            try {
                var subDoc = frames[i].contentDocument;
                var subWin = frames[i].contentWindow;
                var found = findInFrames(subDoc, subWin, picker);
                if (found) return found;
            } catch (e) { /* 跨域框架跳过 */ }
        }
        return null;
    }

    function findScheduleInFrames(doc, win) {
        return findInFrames(doc, win, function (d, w) {
            var table = d.getElementById ? d.getElementById('timetable') : null;
            if (!table || !isContainerVisible(table, w)) return null;
            return { doc: d, table: table };
        });
    }

    function findTermInFrames(doc, win) {
        return findInFrames(doc, win, function (d) {
            var got = readTerm(d);
            return got.code ? got : null;
        });
    }

    // 只检查 pathname 与 SPA hash 路由部分，不扫 query（放行 ?loginFrom=portal）
    function isLoginPath(pathStr) {
        var path = String(pathStr || '').split('?')[0].toLowerCase();
        return /(^|\/)(sso\.jsp|login(\.[a-z0-9]+)?|logintoxk|authserver)(\/|$)/.test(path);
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
        var forms = doc.querySelectorAll('form[action*="login"], form[action*="Login"], form[action*="authserver"], form[action*="sso"], form[action*="SSO"]');
        for (var i = 0; i < forms.length; i++) {
            if (isVisibleLive(forms[i], win)) return true;
        }
        return false;
    }

    function pageLooksLikeLogin(doc, win) {
        if (!doc || !doc.getElementsByTagName) return false;
        try {
            if (hasPasswordInput(doc, win)) return true;
            if (hasLoginFormTag(doc, win)) return true;
        } catch (e) {
            return false;
        }
        if (doc.querySelectorAll) {
            var frames = doc.querySelectorAll('iframe, frame');
            for (var i = 0; i < frames.length; i++) {
                if (!isVisibleLive(frames[i], win)) continue;
                try {
                    if (pageLooksLikeLogin(frames[i].contentDocument, frames[i].contentWindow)) return true;
                } catch (e) { /* 跨域框架跳过 */ }
            }
        }
        return false;
    }

    function onLoginPage() {
        var path = String(window.location.pathname || '');
        if (isLoginPath(path)) return true;
        var hash = String(window.location.hash || '');
        if (hash.charAt(0) === '#' && hash.indexOf('/') >= 0) {
            if (isLoginPath(hash.substring(1))) return true;
        }
        return pageLooksLikeLogin(window.document, window);
    }

    var loc = window.location || {};
    var protocol = String(loc.protocol || '').toLowerCase();
    var host = String(loc.hostname || '').toLowerCase();
    if ((protocol !== 'http:' && protocol !== 'https:') || host !== JW_HOST) {
        if (host.indexOf('authserver') >= 0) throw new Error(ON_LOGIN);
        throw new Error(NOT_JW);
    }
    if (onLoginPage()) throw new Error(ON_LOGIN);

    var found = findScheduleInFrames(window.document, window);
    if (!found) throw new Error(NO_TABLE);

    var grid = scheduleGrid(found.table);
    if (courseCells(grid.rows) === 0) throw new Error(EMPTY_TABLE);

    var term = readTerm(found.doc);
    if (!term.code) {
        term = findTermInFrames(window.document, window) || { code: null, name: null };
    }

    return JSON.stringify({
        now: todayIso(),
        term: term,
        filtered: weekFiltered(found.doc),
        cols: grid.cols,
        remarks: remarksOf(found.table),
        rows: grid.rows
    });
})()
