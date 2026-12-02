(function () {
    // 佛山大学教务适配器 —— 强智教务系统（#kbtable 纯 DOM 提取）。
    // 移植自 shiguang_warehouse 的 FOSU/fosu_01.js
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，上游作者 e7g）
    // 上游 resources/FOSU/adapters.yaml：FOSU_01「佛山大学强智教务系统」，maintainer「e7g」，
    //   import_url = https://100.fosu.edu.cn/
    // 上游快照 30a1a15（2026-12-01），本校脚本提交 1fe584c（2026-08-23）。参照模板：mysy 与 cqjtu（批次四十一）。
    //
    // 取数方式（纯 DOM 提取，零网络请求，无人工等待）：
    //   1. 严格检查协议（http: 与 https:）与主机（精确匹配 100.fosu.edu.cn，禁通配）、pathname（不扫 query，放行 ?loginFrom=portal）
    //      与 SPA hash 路由是否含登录路径，以及当前页及可见同源 iframe/frame 是否含可见密码框或可见登录表单，命中即零请求报错；
    //   2. 递归查找 document 及可见同源 iframe/frame 中可见的 table#kbtable（同时支持 tbody > tr 与直属 table > tr）
    //      与 select#xnxq01id（readSelectOption 仅查 defaultSelected 与 hasAttribute('selected')，不依赖 el.selected 吞掉首项标记）；
    //   3. 收集行标签与 7 列格数据：对 td 及其祖先链、div.kbcontent 内部子节点与语义 hidden/aria-hidden 查隐藏；
    //      严格排除 div.kbcontent1（仅取含 kbcontent 且不含 kbcontent1 的 div），对 div.kbcontent 本身优先取非内联 display:none 块，
    //      若该格全部 div.kbcontent 均内联 display:none 则回落读取（绝不误丢整表）；
    //   4. parts 白名单收集顶层文本（含 ----- 分隔线）、<br/>、无 title <font> 与 title 含 老师/教师/周次/节次/教室/地点/课程 的 <font>。
    //
    // 移植改动（逐条对应 AUDIT.md）：
    //   1. 新增协议/精确主机 100.fosu.edu.cn、登录路径与可见密码框/登录表单守卫（含可见同源框架），零请求报错；
    //   2. 改为递归遍历可见同源 iframe/frame，同时支持 tbody > tr 与直属 table > tr，并改进 select 读取不依赖 el.selected；
    //   3. 严格过滤隐藏祖先、隐藏子节点、kbcontent1 与非白名单标签，并兼容全部 div.kbcontent 内联 display:none 的强智详表回落；
    //   4. 去掉上游 showAlert / showToast / saveImportedCourses / savePresetTimeSlots / saveCourseConfig / notifyTaskCompletion；
    //   5. 全部使用严格 ES5 语法，零控制字节；周次、节次覆盖剥离、pendingCourse 衔接与悬空提醒、合并及推算全部下移至 parse.js。
    //
    // 本适配器不发起任何网络请求，不读取密码值、cookie 或本地存储，不修改页面节点，不外发任何数据。详见 AUDIT.md。
    var JW_HOST = '100.fosu.edu.cn';
    var TEXT_LIMIT = 40;
    var REMARK_LIMIT = 60;
    var NODE_LIMIT = 100;
    var FONT_KEYS = ['周次', '节次', '教师', '老师', '教室', '地点', '课程'];
    var LOGIN_HINT = '请先登录佛山大学教务系统并打开「学期理论课表」页面后再点「提取课表」';
    var NOT_JW = '当前页面不是佛山大学教务系统页面。' + LOGIN_HINT;
    var ON_LOGIN = '当前是教务系统的登录页。请先登录，打开「学期理论课表」页面后再点「提取课表」';
    var NO_TABLE = '未在当前页面找到课程表。' + LOGIN_HINT;
    var EMPTY_TABLE = '当前课表是空的：可能本学期还没排课，请确认页面上能看到课表后再点「提取课表」';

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

    function isAttrHidden(node) {
        if (!node || node.nodeType !== 1) return false;
        return !!(node.hasAttribute && (node.hasAttribute('hidden') || attrOf(node, 'aria-hidden').toLowerCase() === 'true'));
    }

    function isStyleHidden(node) {
        if (!node || node.nodeType !== 1) return false;
        return /(^|;)\s*(display\s*:\s*none|visibility\s*:\s*hidden)/i.test(attrOf(node, 'style'));
    }

    function isHidden(node) {
        return isAttrHidden(node) || isStyleHidden(node);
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

    // 只检查 pathname 与 SPA hash 路由部分，不扫 query（放行 ?loginFrom=portal）
    function isLoginPath(pathStr) {
        var path = String(pathStr || '').split('?')[0].toLowerCase();
        return /(^|\/)(sso\.jsp|login(\.[a-z0-9]+)?|logintoxk|authserver|cas)(\/|$)/.test(path);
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
        if (hash.charAt(0) === '#' && hash.indexOf('/') >= 0) {
            if (isLoginPath(hash.substring(1))) return true;
        }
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

    // 课程明细按白名单重拼：顶层文本（含 ----- 分隔线）、<br/>、无 title <font>、白名单 title <font>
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

    // 严格排除 kbcontent1；对 td 祖先链与内部子节点查隐藏；对 div.kbcontent 本身优先取非内联 display:none 块，
    // 若该 td 下全部 div.kbcontent 均内联 display:none 则回落读取它们（绝不误丢整表）。
    function partsOf(cell) {
        var divs = cell.getElementsByTagName('div');
        var visible = [];
        var hiddenFallback = [];
        for (var i = 0; i < divs.length; i++) {
            if (!hasClass(divs[i], 'kbcontent') || hasClass(divs[i], 'kbcontent1')) continue;
            if (hiddenChain(divs[i].parentNode, 'TABLE')) continue;
            if (isAttrHidden(divs[i])) continue;
            var html = safeHtmlOf(divs[i]).trim();
            if (!html || !clean(html.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' '))) continue;
            if (isStyleHidden(divs[i])) hiddenFallback.push(html);
            else visible.push(html);
        }
        return visible.length ? visible : hiddenFallback;
    }

    // th 与表头标签白名单：保留星期标签、第[一-七1-7]大节、X-Y节与纯周/节序号
    function labelOf(text) {
        var one = clean(text);
        if (!one) return '';
        var out = [];
        var found = /(星期|周|礼拜)\s*[一二三四五六日天1-7]/.exec(one);
        if (found) out.push(found[0]);
        found = /第?\s*[一二三四五六七八九十1-7]+\s*大节/.exec(one);
        if (found) out.push(found[0]);
        found = /\d+\s*[~～\-—]\s*\d+\s*小?节/.exec(one);
        if (found) out.push(found[0]);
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

    function hasCourseDetail(node) {
        var divs = node.getElementsByTagName('div');
        for (var i = 0; i < divs.length; i++) {
            if (hasClass(divs[i], 'kbcontent') || hasClass(divs[i], 'kbcontent1')) return true;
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

    function isTermCode(value) {
        return /^[0-9A-Za-z][0-9A-Za-z_-]{3,23}$/.test(value);
    }

    // 读 select 选中项：检查 defaultSelected 与 hasAttribute('selected')，不在兜底循环查 el.selected
    function readSelectOption(select) {
        if (!select || tagOf(select) !== 'SELECT') return null;
        var opts = select.options || [];
        var items = [];
        var anyDefault = false;
        var i;
        for (i = 0; i < opts.length; i++) {
            var opt = opts[i];
            if (opt.defaultSelected || (opt.hasAttribute && opt.hasAttribute('selected'))) {
                anyDefault = true;
            }
            var val = clean(opt.value);
            if (!isTermCode(val)) continue;
            items.push({
                el: opt,
                code: val,
                name: limited(opt.text, TEXT_LIMIT) || val,
                isFirst: i === 0
            });
        }
        if (!items.length) return null;
        for (i = 0; i < items.length; i++) {
            var switched = anyDefault
                ? (items[i].el.selected && !items[i].el.defaultSelected)
                : (items[i].el.selected && !items[i].isFirst);
            if (switched) {
                return { code: items[i].code, name: items[i].name, source: 'page', count: items.length };
            }
        }
        for (i = 0; i < items.length; i++) {
            if (items[i].el.defaultSelected || (items[i].el.hasAttribute && items[i].el.hasAttribute('selected'))) {
                return { code: items[i].code, name: items[i].name, source: 'selected', count: items.length };
            }
        }
        return { code: items[0].code, name: items[0].name, source: 'first', count: items.length };
    }

    function readTerm(doc) {
        if (!doc) return null;
        var byId = doc.getElementById ? doc.getElementById('xnxq01id') : null;
        if (byId) {
            var got = readSelectOption(byId);
            if (got && got.code) return got;
        }
        var selects = doc.getElementsByTagName ? doc.getElementsByTagName('select') : [];
        for (var i = 0; i < selects.length; i++) {
            var identity = String(selects[i].id || '') + ' ' + String(selects[i].name || '');
            if (identity.indexOf('xnxq') < 0) continue;
            var got2 = readSelectOption(selects[i]);
            if (got2 && got2.code) return got2;
        }
        return null;
    }

    function findInFrames(doc, win, picker, depth, visited) {
        if (!doc || depth > 5) return null;
        for (var v = 0; v < visited.length; v++) {
            if (visited[v] === doc) return null;
        }
        visited.push(doc);
        var direct = picker(doc, win);
        if (direct) return direct;
        if (!doc.querySelectorAll) return null;
        var frames = doc.querySelectorAll('iframe, frame');
        for (var i = 0; i < frames.length; i++) {
            if (!isContainerVisible(frames[i], win)) continue;
            try {
                var subDoc = frames[i].contentDocument || (frames[i].contentWindow && frames[i].contentWindow.document);
                var subWin = frames[i].contentWindow || win;
                var found = findInFrames(subDoc, subWin, picker, depth + 1, visited);
                if (found) return found;
            } catch (e) { /* 跨域框架无法访问，跳过 */ }
        }
        return null;
    }

    function findScheduleInFrames(doc, win) {
        return findInFrames(doc, win, function (d, w) {
            var table = d.getElementById ? d.getElementById('kbtable') : null;
            if (!table || !isContainerVisible(table, w)) return null;
            return { doc: d, table: table };
        }, 0, []);
    }

    function findTermInFrames(doc, win) {
        return findInFrames(doc, win, function (d) {
            return readTerm(d);
        }, 0, []);
    }

    var loc = window.location || {};
    var protocol = String(loc.protocol || '').toLowerCase();
    var host = String(loc.hostname || '').toLowerCase();
    if ((protocol !== 'http:' && protocol !== 'https:') || host !== JW_HOST) {
        if (host.indexOf('authserver') >= 0 || host.indexOf('cas') >= 0) throw new Error(ON_LOGIN);
        throw new Error(NOT_JW);
    }
    if (onLoginPage()) throw new Error(ON_LOGIN);

    var found = findScheduleInFrames(window.document, window);
    if (!found) throw new Error(NO_TABLE);

    var grid = scheduleGrid(found.table);
    if (courseCells(grid.rows) === 0) throw new Error(EMPTY_TABLE);

    var term = readTerm(found.doc);
    if (!term || !term.code) {
        term = findTermInFrames(window.document, window) || { code: null, name: null };
    }

    return JSON.stringify({
        now: todayIso(),
        term: term,
        cols: grid.cols,
        remarks: remarksOf(found.table),
        rows: grid.rows
    });
})()
