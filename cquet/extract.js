(function () {
    // 重庆电子科技职业大学教务适配器 —— 强智教务（#kbtable 纯 DOM 提取）。
    // 移植自 shiguang_warehouse 的 CQUET/cquet_01.js（629 行）
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，上游作者 Mutx666）
    // 上游 resources/CQUET/adapters.yaml：CQUET_01「强智」，maintainer「Mutx666」，
    //   import_url = https://cquet.edu.cn/
    // 上游快照 30a1a15（2026-12-01），本校脚本提交 1fe584c（2026-08-23）。参照模板：cqjtu、fosu、fjnu（批次四十一）。
    //
    // 取数方式（纯 DOM 提取，绝对零网络请求，无人工等待）：
    //   1. 严格校验协议（http: 与 https:）、主机（cquet.edu.cn 或严格 .cquet.edu.cn 后缀子域，防 evilcquet.edu.cn）
    //      与标准端口（''/'80'/'443'），拦截登录路径（仅查 pathname 与去 ? 后的 hash，放行 ?loginFrom=portal）
    //      及当前页/可见同源 iframe/frame 内的可见密码框与可见登录表单（忽略隐藏改密弹窗）；
    //   2. 递归收集当前文档与可见同源 iframe/frame 文档，按上游权重打分（/xskb/xskb_list.do +100、
    //      学期理论课表 标题 +50 / 正文 +30、#xnxq01id +20、#zc +10、存在可见课表 +10）选最佳文档；
    //   3. 按 #kbtable -> #tab1 -> table.kb_table -> table.kbtable -> 含星期表头的 table 定位可见表格
    //      （同时支持 tbody > tr 与无 tbody 的 table > tr，跳过隐藏行与隐藏表格）；
    //   4. #xnxq01id 仅用 readSelectOption（检查 defaultSelected/hasAttribute('selected')/显式切换，绝不盲查 el.selected），
    //      #zc 提取最大正整数周次 zcMaxWeek 与是否选定单周 filtered；
    //   5. 表头行提取星期列映射；数据行首格提取 sectionHeader；每个星期格提取 <p> 块列表 pBlocks 与按 <br> 拆分的
    //      可见文本行 lines（强智 div.kbcontent 优先非隐藏块，全 display:none 时回落读取，对其余普通节点与非白名单
    //      title 的 <font> 严格跳过，绝不带出学号/姓名等隐藏信息）；零读取表外学生信息，附本地日期 now。
    //
    // 移植改动（逐条对应 AUDIT.md）：
    //   1. 去掉上游 20s 轮询 waitFor/sleep、toast/fail 弹窗及全部 shiguangBridge* 调用；
    //   2. 新增协议、cquet.edu.cn 及其子域严格后缀、标准端口、登录路径及可见密码框/登录表单守卫；
    //   3. 递归收集可见同源 iframe/frame 并按上游权重选最佳课表文档，统一处理 tbody > tr 与直属 table > tr；
    //   4. 强智 div.kbcontent 优先可见块、全 display:none 时回落读取，过滤隐藏节点与非白名单标签/title，零读取表外隐私；
    //   5. 全部使用严格 ES5 语法与零控制字节；周次、非连续节次拆分、节次时间推算、占位词与合并全移入 parse.js。
    //
    // 本适配器不发起任何网络请求，不读取密码值、cookie 或本地存储，不修改页面节点，不外发任何数据。详见 AUDIT.md。

    var BASE_DOMAIN = 'cquet.edu.cn';
    var SUB_SUFFIX = '.cquet.edu.cn';
    var TEXT_LIMIT = 40;
    var REMARK_LIMIT = 60;
    var LINE_LIMIT = 120;
    var FONT_KEYS = ['周次', '节次', '教师', '老师', '教室', '地点', '课程'];
    var LOGIN_HINT = '请先登录重庆电子科技职业大学教务系统并打开「学期理论课表」页面后再点「提取课表」';
    var NOT_JW = '当前页面不是重庆电子科技职业大学教务系统页面。' + LOGIN_HINT;
    var ON_LOGIN = '当前是统一身份认证或教务系统登录页。请先登录，进入「学期理论课表」页面后再点「提取课表」';
    var NO_TABLE = '当前页面没有找到课表。' + LOGIN_HINT;
    var EMPTY_TABLE = '当前课表是空的：可能本学期还没排课，请确认页面上能看到课表后再点「提取课表」';

    function clean(value) {
        if (value === null || value === undefined) return '';
        return String(value).replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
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

    function hiddenChainTo(node, stopNode, excludeStop) {
        var cur = node;
        while (cur && cur.nodeType === 1) {
            if (excludeStop && cur === stopNode) break;
            if (isHidden(cur)) return true;
            if (cur === stopNode) break;
            cur = cur.parentNode;
        }
        return false;
    }

    function isComputedHidden(node, win) {
        if (!win || typeof win.getComputedStyle !== 'function') return false;
        try {
            var cs = win.getComputedStyle(node);
            if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) return true;
        } catch (e) { /* 忽略样式读取异常 */ }
        return false;
    }

    function isContainerVisible(node, win, stopNode) {
        if (!node || node.nodeType !== 1) return false;
        var cur = node;
        while (cur && cur.nodeType === 1) {
            if (isHidden(cur) || isComputedHidden(cur, win)) return false;
            if (stopNode && cur === stopNode) break;
            cur = cur.parentNode;
        }
        return true;
    }

    // 实时页面判断登录控件是否可见：排除隐藏祖先、计算样式隐藏与零尺寸隐藏弹窗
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

    function isAllowedHost(host) {
        if (!host) return false;
        return host === BASE_DOMAIN || (host.length > SUB_SUFFIX.length && host.slice(-SUB_SUFFIX.length) === SUB_SUFFIX);
    }

    // 只检查 pathname 与去 ? 后的 SPA hash 路由部分，不扫 query（放行 ?loginFrom=portal）
    function isLoginPath(pathStr) {
        var path = String(pathStr || '').split('?')[0].toLowerCase();
        return /(^|\/)(sso(\.[a-z0-9]+)?|login(\.[a-z0-9]+)?|logintoxk|authserver|cas(\.[a-z0-9]+)?)(\/|$)/.test(path);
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
        var forms = doc.querySelectorAll('form[action*="login"], form[action*="Login"], form[action*="authserver"], form[action*="sso"], form[action*="SSO"], form[action*="cas"]');
        for (var i = 0; i < forms.length; i++) {
            if (isVisibleLive(forms[i], win)) return true;
        }
        return false;
    }

    function pageLooksLikeLogin(doc, win, depth, visited) {
        if (!doc || !doc.getElementsByTagName || depth > 5) return false;
        for (var v = 0; v < visited.length; v++) {
            if (visited[v] === doc) return false;
        }
        visited.push(doc);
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
                    var childDoc = frames[i].contentDocument || (frames[i].contentWindow && frames[i].contentWindow.document);
                    var childWin = frames[i].contentWindow || win;
                    if (pageLooksLikeLogin(childDoc, childWin, depth + 1, visited)) return true;
                } catch (e2) { /* 跨域框架跳过 */ }
            }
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
        return pageLooksLikeLogin(window.document, window, 0, []);
    }

    function isKbtcFont(node) {
        var over = attrOf(node, 'onmouseover').toLowerCase();
        return over.indexOf('kbtc') >= 0;
    }

    function isFontAllowed(node) {
        if (isKbtcFont(node)) return true;
        var title = clean(attrOf(node, 'title'));
        if (!title) return true;
        for (var i = 0; i < FONT_KEYS.length; i++) {
            if (title.indexOf(FONT_KEYS[i]) >= 0) return true;
        }
        return false;
    }

    function visibleText(node, win) {
        if (!node) return '';
        var out = '';
        var kids = node.childNodes || [];
        for (var i = 0; i < kids.length; i++) {
            var kid = kids[i];
            if (kid.nodeType === 3) {
                out += kid.nodeValue;
            } else if (kid.nodeType === 1) {
                var tag = tagOf(kid);
                if (tag === 'BR') {
                    out += ' ';
                } else if (tag !== 'SCRIPT' && tag !== 'STYLE' && tag !== 'NOSCRIPT' &&
                    tag !== 'INPUT' && tag !== 'BUTTON' && tag !== 'SELECT' && tag !== 'TEXTAREA' &&
                    !hasClass(kid, 'item-box') && !isHidden(kid) && !isComputedHidden(kid, win)) {
                    if (tag === 'FONT' && !isFontAllowed(kid)) continue;
                    out += visibleText(kid, win);
                }
            }
        }
        return out;
    }

    function collectLinesWalk(node, win, state) {
        var kids = node.childNodes || [];
        for (var i = 0; i < kids.length; i++) {
            var kid = kids[i];
            if (kid.nodeType === 3) {
                state.buf += String(kid.nodeValue || '').replace(/\u00a0/g, ' ');
            } else if (kid.nodeType === 1) {
                var tag = tagOf(kid);
                if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT' ||
                    tag === 'INPUT' || tag === 'BUTTON' || tag === 'SELECT' || tag === 'TEXTAREA') {
                    continue;
                }
                if (hasClass(kid, 'item-box')) continue;
                if (isHidden(kid) || isComputedHidden(kid, win)) continue;
                if (tag === 'FONT' && !isFontAllowed(kid)) continue;
                if (tag === 'BR') {
                    state.buf += '\n';
                } else if (tag === 'P' || tag === 'DIV' || tag === 'LI' || tag === 'TR') {
                    state.buf += '\n';
                    collectLinesWalk(kid, win, state);
                    state.buf += '\n';
                } else {
                    collectLinesWalk(kid, win, state);
                }
            }
        }
    }

    function extractLines(root, win) {
        var state = { buf: '' };
        collectLinesWalk(root, win, state);
        var raw = state.buf.replace(/\r/g, '\n').split('\n');
        var out = [];
        for (var i = 0; i < raw.length; i++) {
            var line = String(raw[i] || '').replace(/\u00a0/g, ' ').replace(/\t/g, ' ').trim();
            if (line.length > LINE_LIMIT) line = line.substring(0, LINE_LIMIT).trim();
            if (line) out.push(line);
        }
        return out;
    }

    // 强智 div.kbcontent 优先取非隐藏块；若整格全部 div.kbcontent 均带 display:none 则回落读取。
    // 对无 div.kbcontent 的单元格直接读取 <td>；同时收集可见 <p> 块与按 <br> 拆分的文本行。
    function extractCellContent(cell, win) {
        var divs = cell.getElementsByTagName('div');
        var visibleDivs = [];
        var hiddenDivs = [];
        var i;
        for (i = 0; i < divs.length; i++) {
            var d = divs[i];
            if (!hasClass(d, 'kbcontent') || hasClass(d, 'kbcontent1')) continue;
            if (hiddenChainTo(d.parentNode, cell)) continue;
            if (isAttrHidden(d)) continue;
            var testLines = extractLines(d, win);
            if (!testLines.length) continue;
            if (isStyleHidden(d) || isComputedHidden(d, win)) hiddenDivs.push(d);
            else visibleDivs.push(d);
        }

        var containers = visibleDivs.length ? visibleDivs : (hiddenDivs.length ? hiddenDivs : [cell]);
        var pBlocks = [];
        var allLines = [];

        for (i = 0; i < containers.length; i++) {
            var box = containers[i];
            var ps = box.getElementsByTagName ? box.getElementsByTagName('p') : [];
            for (var pi = 0; pi < ps.length; pi++) {
                var p = ps[pi];
                if (hiddenChainTo(p, box, true) || isComputedHidden(p, win)) continue;
                var pLines = extractLines(p, win);
                if (pLines.length) pBlocks.push(pLines.join('\n'));
            }
            var lines = extractLines(box, win);
            if (lines.length) {
                if (allLines.length > 0 && containers.length > 1) allLines.push('-----');
                for (var li = 0; li < lines.length; li++) allLines.push(lines[li]);
            }
        }

        return { pBlocks: pBlocks, lines: allLines };
    }

    // 表头星期标签白名单（不放行无关文字）
    function headerLabelOf(text) {
        var one = clean(text);
        if (!one) return '';
        var found = /(星期|周|礼拜)\s*[一二三四五六日天1-7]/.exec(one);
        if (found) return found[0];
        if (/^(节次|时间|周[一二三四五六日天]|星期[一二三四五六日天]|[一二三四五六日天])$/.test(one)) return one;
        return '';
    }

    // 数据行首格 sectionHeader 白名单：保留 第X大节、(1,2小节)/1-2节 与 HH:mm-HH:mm
    function sectionLabelOf(text) {
        var one = clean(text);
        if (!one) return '';
        var out = [];
        var found = /第?\s*[一二三四五六七八九十1-7]+\s*大节/.exec(one);
        if (found) out.push(clean(found[0]));
        found = /[（(]?\s*\d+(?:\s*[,，\-—~～]\s*\d+)*\s*小?节\s*[）)]?/.exec(one);
        if (found) out.push(clean(found[0]));
        found = /\d{1,2}:\d{2}\s*[-~～]\s*\d{1,2}:\d{2}/.exec(one);
        if (found) out.push(clean(found[0]));
        if (out.length) return limited(out.join(' '), TEXT_LIMIT);
        if (/^第?\s*\d{1,2}\s*小?节?$/.test(one)) return one;
        return '';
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

    function directCellsOfRow(row) {
        var out = [];
        var kids = row.children || [];
        for (var i = 0; i < kids.length; i++) {
            var tag = tagOf(kids[i]);
            if (tag === 'TD' || tag === 'TH') out.push(kids[i]);
        }
        return out;
    }

    function spanOfAttr(node, name) {
        var value = parseInt(attrOf(node, name), 10);
        return value >= 1 ? value : 1;
    }

    function countWeekdayLabelsInRow(row, win) {
        var cells = directCellsOfRow(row);
        var count = 0;
        for (var i = 0; i < cells.length; i++) {
            if (isHidden(cells[i]) || isComputedHidden(cells[i], win)) continue;
            var txt = clean(visibleText(cells[i], win));
            if (/(星期|周|礼拜)\s*[一二三四五六日天1-7]/.test(txt)) count++;
        }
        return count;
    }

    function hasWeekdayHeader(trs, win) {
        for (var i = 0; i < trs.length && i < 4; i++) {
            if (isHidden(trs[i]) || isComputedHidden(trs[i], win)) continue;
            if (countWeekdayLabelsInRow(trs[i], win) >= 4) return true;
        }
        return false;
    }

    function maxRowCols(trs, win) {
        var max = 0;
        for (var i = 0; i < trs.length; i++) {
            if (isHidden(trs[i]) || isComputedHidden(trs[i], win)) continue;
            var cells = directCellsOfRow(trs[i]);
            var spanSum = 0;
            for (var c = 0; c < cells.length; c++) spanSum += spanOfAttr(cells[c], 'colspan');
            if (spanSum > max) max = spanSum;
        }
        return max;
    }

    function isValidCourseTable(table, win, requireWeekdayHeader) {
        if (!table || !isContainerVisible(table, win)) return false;
        var trs = collectTableRows(table);
        if (trs.length < 2) return false;
        if (hasWeekdayHeader(trs, win)) return true;
        if (!requireWeekdayHeader && maxRowCols(trs, win) >= 7) return true;
        return false;
    }

    // 按 #kbtable -> #tab1 -> table.kb_table -> table.kbtable -> 含星期表头的 table 定位可见表格
    function getCourseTable(doc, win) {
        if (!doc) return null;
        var selectors = ['#kbtable', '#tab1', 'table.kb_table', 'table.kbtable'];
        var i, j, list;
        for (i = 0; i < selectors.length; i++) {
            if (doc.querySelectorAll) {
                list = doc.querySelectorAll(selectors[i]);
                for (j = 0; j < list.length; j++) {
                    if (tagOf(list[j]) === 'TABLE' && isValidCourseTable(list[j], win, false)) return list[j];
                }
            }
        }
        var tables = doc.getElementsByTagName ? doc.getElementsByTagName('table') : [];
        for (i = 0; i < tables.length; i++) {
            if (isValidCourseTable(tables[i], win, true)) return tables[i];
        }
        return null;
    }

    function collectDocs(doc, win, depth, visited, out) {
        if (!doc || depth > 5) return;
        for (var v = 0; v < visited.length; v++) {
            if (visited[v] === doc) return;
        }
        visited.push(doc);
        out.push({ doc: doc, win: win });
        if (!doc.querySelectorAll) return;
        var frames = doc.querySelectorAll('iframe, frame');
        for (var i = 0; i < frames.length; i++) {
            if (!isContainerVisible(frames[i], win)) continue;
            try {
                var subDoc = frames[i].contentDocument || (frames[i].contentWindow && frames[i].contentWindow.document);
                var subWin = frames[i].contentWindow || win;
                collectDocs(subDoc, subWin, depth + 1, visited, out);
            } catch (e) { /* 跨域框架跳过 */ }
        }
    }

    // 按上游权重打分：/xskb/xskb_list.do +100、学期理论课表 标题 +50 / 正文 +30、#xnxq01id +20、#zc +10、可见课表 +10
    function scoreDoc(doc, win, table) {
        var score = 0;
        try {
            var href = String((doc.location && doc.location.href) || '');
            var title = clean(doc.title || '');
            var bodyText = doc.body ? clean(visibleText(doc.body, win)) : '';
            if (/\/xskb\/xskb_list\.do/i.test(href)) score += 100;
            if (/学期理论课表/.test(title)) score += 50;
            if (/学期理论课表/.test(bodyText)) score += 30;
            if (doc.querySelector && doc.querySelector('#xnxq01id')) score += 20;
            if (doc.querySelector && doc.querySelector('#zc')) score += 10;
            if (table) score += 10;
        } catch (e) { /* 忽略评分异常 */ }
        return score;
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

    function readZcInfo(doc) {
        if (!doc) return null;
        var select = doc.getElementById ? doc.getElementById('zc') : null;
        if (!select && doc.getElementsByName) {
            var named = doc.getElementsByName('zc');
            for (var n = 0; n < named.length && !select; n++) {
                if (tagOf(named[n]) === 'SELECT') select = named[n];
            }
        }
        if (!select || tagOf(select) !== 'SELECT') return null;
        var opts = select.options || [];
        var maxWeek = 0;
        var anyDefault = false;
        var i, val, num;
        for (i = 0; i < opts.length; i++) {
            if (opts[i].defaultSelected || (opts[i].hasAttribute && opts[i].hasAttribute('selected'))) {
                anyDefault = true;
            }
            val = clean(opts[i].value);
            if (/^\d+$/.test(val)) {
                num = parseInt(val, 10);
                if (num > maxWeek) maxWeek = num;
            }
        }
        var selectedVal = '';
        for (i = 0; i < opts.length; i++) {
            var switched = anyDefault
                ? (opts[i].selected && !opts[i].defaultSelected)
                : (opts[i].selected && i > 0);
            if (switched) {
                selectedVal = clean(opts[i].value);
                break;
            }
        }
        if (!selectedVal && anyDefault) {
            for (i = 0; i < opts.length; i++) {
                if (opts[i].defaultSelected || (opts[i].hasAttribute && opts[i].hasAttribute('selected'))) {
                    selectedVal = clean(opts[i].value);
                    break;
                }
            }
        }
        var filtered = /^\d+$/.test(selectedVal) && parseInt(selectedVal, 10) > 0;
        return { zcMaxWeek: maxWeek > 0 ? maxWeek : null, filtered: filtered };
    }

    function hasCourseDetail(node) {
        var divs = node.getElementsByTagName('div');
        for (var i = 0; i < divs.length; i++) {
            if (hasClass(divs[i], 'kbcontent') || hasClass(divs[i], 'kbcontent1')) return true;
        }
        if (node.getElementsByTagName('p').length > 0) return true;
        return false;
    }

    function remarksOf(table, win) {
        if (!table) return '';
        var trs = collectTableRows(table);
        for (var r = 0; r < trs.length; r++) {
            if (hiddenChain(trs[r], 'TABLE') || isComputedHidden(trs[r], win)) continue;
            var cells = directCellsOfRow(trs[r]);
            for (var c = 0; c < cells.length; c++) {
                if (hiddenChain(cells[c], 'TABLE') || isComputedHidden(cells[c], win) || hasCourseDetail(cells[c])) continue;
                var text = clean(visibleText(cells[c], win));
                var at = text.indexOf('备注');
                if (at < 0) continue;
                var rest = clean(text.substring(at + 2).replace(/^[:：]/, ''));
                if (rest) return limited(rest, REMARK_LIMIT);
                if (c + 1 < cells.length && !hiddenChain(cells[c + 1], 'TABLE') &&
                    !isComputedHidden(cells[c + 1], win) && !hasCourseDetail(cells[c + 1])) {
                    var next = clean(visibleText(cells[c + 1], win));
                    if (next) return limited(next, REMARK_LIMIT);
                }
                return '';
            }
        }
        return '';
    }

    function headerHasWeekdayAt(headers, col) {
        for (var i = 0; i < headers.length; i++) {
            var h = headers[i];
            if (col >= h.col && col < h.col + h.span && /(星期|周|礼拜)\s*[一二三四五六日天1-7]/.test(h.text)) {
                return true;
            }
        }
        return false;
    }

    function looksLikeCourseLines(lines) {
        for (var i = 0; i < lines.length; i++) {
            var s = lines[i].replace(/（/g, '(').replace(/）/g, ')');
            if (/\(周\)/.test(s) || /\[\s*\d+(?:[-,，、]\d+)*\s*小?节\s*\]/.test(s)) return true;
        }
        return false;
    }

    function extractTableGrid(table, win) {
        var trs = collectTableRows(table);
        var visibleTrs = [];
        var r;
        for (r = 0; r < trs.length; r++) {
            if (hiddenChain(trs[r], 'TABLE') || isComputedHidden(trs[r], win)) continue;
            if (directCellsOfRow(trs[r]).length > 0) visibleTrs.push(trs[r]);
        }
        if (visibleTrs.length < 2) return null;

        // 找星期表头行（优先 >=4 个星期名称行，否则取首行）
        var headerRowIdx = 0;
        var bestLabels = 0;
        for (r = 0; r < visibleTrs.length && r < 4; r++) {
            var cnt = countWeekdayLabelsInRow(visibleTrs[r], win);
            if (cnt > bestLabels) {
                bestLabels = cnt;
                headerRowIdx = r;
            }
        }

        var carry = [];
        var cols = 0;
        var headers = [];
        var rows = [];
        var courseCellCount = 0;

        for (r = 0; r < visibleTrs.length; r++) {
            var tr = visibleTrs[r];
            var rawCells = directCellsOfRow(tr);
            var occupied = {};
            for (var k = 0; k < carry.length; k++) {
                if (carry[k] > 0) {
                    occupied[k] = true;
                    carry[k] = carry[k] - 1;
                }
            }
            var col = 0;
            var rowCells = [];
            for (var i = 0; i < rawCells.length; i++) {
                var td = rawCells[i];
                while (occupied[col]) col++;
                var span = spanOfAttr(td, 'colspan');
                var rowspan = spanOfAttr(td, 'rowspan');
                var cellHidden = hiddenChain(td, 'TABLE') || isComputedHidden(td, win);
                if (col + span > cols) cols = col + span;
                if (rowspan > 1) {
                    for (var s = 0; s < span; s++) carry[col + s] = rowspan - 1;
                }
                rowCells.push({ node: td, col: col, span: span, hidden: cellHidden });
                col += span;
            }

            if (r === headerRowIdx) {
                for (i = 0; i < rowCells.length; i++) {
                    var hc = rowCells[i];
                    var hText = hc.hidden ? '' : headerLabelOf(visibleText(hc.node, win));
                    headers.push({ col: hc.col, span: hc.span, text: hText });
                }
                continue;
            }

            if (r < headerRowIdx) continue;

            // 数据行：跳过整行纯备注行
            var isRemarkRow = false;
            var firstNonEmptyTxt = '';
            var rowHasDetail = false;
            for (i = 0; i < rowCells.length; i++) {
                if (rowCells[i].hidden) continue;
                if (hasCourseDetail(rowCells[i].node)) { rowHasDetail = true; break; }
                if (!firstNonEmptyTxt) firstNonEmptyTxt = clean(visibleText(rowCells[i].node, win));
            }
            if (!rowHasDetail && /^备注\s*[:：]?/.test(firstNonEmptyTxt)) isRemarkRow = true;
            if (isRemarkRow) continue;

            var col0IsWeekday = headerHasWeekdayAt(headers, 0);
            var sectionHeader = '';
            var outCells = [];
            for (i = 0; i < rowCells.length; i++) {
                var dc = rowCells[i];
                if (dc.hidden) continue;
                var content = extractCellContent(dc.node, win);
                if (dc.col === 0 && !sectionHeader && (tagOf(dc.node) === 'TH' || (!col0IsWeekday && !looksLikeCourseLines(content.lines)))) {
                    sectionHeader = sectionLabelOf(visibleText(dc.node, win));
                    continue;
                }
                if (!content.pBlocks.length && !content.lines.length) continue;
                courseCellCount++;
                outCells.push({
                    col: dc.col,
                    span: dc.span,
                    pBlocks: content.pBlocks,
                    lines: content.lines
                });
            }
            if (sectionHeader || outCells.length) {
                rows.push({ sectionHeader: sectionHeader, cells: outCells });
            }
        }

        return {
            cols: cols,
            headers: headers,
            rows: rows,
            courseCellCount: courseCellCount
        };
    }

    var loc = window.location || {};
    var protocol = String(loc.protocol || '').toLowerCase();
    var host = String(loc.hostname || '').toLowerCase();
    var port = String(loc.port || '');
    var validPort = port === '' || port === '80' || port === '443';
    if ((protocol !== 'http:' && protocol !== 'https:') || !isAllowedHost(host) || !validPort) {
        if (host.indexOf('authserver') >= 0 || host.indexOf('cas') >= 0) throw new Error(ON_LOGIN);
        throw new Error(NOT_JW);
    }
    if (onLoginPage()) throw new Error(ON_LOGIN);

    var docs = [];
    collectDocs(window.document, window, 0, [], docs);

    var best = null;
    for (var di = 0; di < docs.length; di++) {
        var candidateTable = getCourseTable(docs[di].doc, docs[di].win);
        if (!candidateTable) continue;
        var docScore = scoreDoc(docs[di].doc, docs[di].win, candidateTable);
        if (!best || docScore > best.score) {
            best = { doc: docs[di].doc, win: docs[di].win, table: candidateTable, score: docScore };
        }
    }
    if (!best) throw new Error(NO_TABLE);

    var grid = extractTableGrid(best.table, best.win);
    if (!grid) throw new Error(NO_TABLE);
    if (grid.courseCellCount === 0) throw new Error(EMPTY_TABLE);

    var term = readTerm(best.doc);
    for (di = 0; (!term || !term.code) && di < docs.length; di++) {
        term = readTerm(docs[di].doc);
    }
    if (!term) term = { code: null, name: null };

    var zcInfo = readZcInfo(best.doc);
    for (di = 0; !zcInfo && di < docs.length; di++) {
        zcInfo = readZcInfo(docs[di].doc);
    }

    return JSON.stringify({
        now: todayIso(),
        term: term,
        zcMaxWeek: zcInfo ? zcInfo.zcMaxWeek : null,
        filtered: zcInfo ? zcInfo.filtered : false,
        cols: grid.cols,
        remarks: remarksOf(best.table, best.win),
        headers: grid.headers,
        rows: grid.rows
    });
})()