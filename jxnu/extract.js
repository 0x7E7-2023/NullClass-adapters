(function () {
    // 江西师范大学教务适配器 —— table.rows 零请求纯 DOM 提取。
    // 移植自 shiguang_warehouse 的 JXNU/JXNU.js（500 行）
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，上游作者 glxgo）
    // 上游 resources/JXNU/adapters.yaml：JXNU「江西师大教务系统」，maintainer「glxgo」，
    //   import_url = https://jwc.jxnu.edu.cn/
    // 上游快照 30a1a15（2026-12-01），本校脚本提交 1fe584c（2026-08-23）。参照模板：fjnu、fafu。
    //
    // 取数方式（纯 DOM 提取，绝对零网络请求，无弹窗）：
    //   1. 严格校验协议（http: 与 https:）、主机（jwc.jxnu.edu.cn）与标准端口（''/'80'/'443'），
    //      检查 pathname 与去 ? 后的 SPA hash 是否含登录路径（/cas、/login、/authserver、/sso、/oauth、/pass，放行 ?loginFrom=portal），
    //      以及当前页与可见同源 iframe/frame 是否存在可见密码框或可见登录表单（忽略隐藏改密弹窗）；命中任一条件零请求报错；
    //   2. 递归搜索当前文档与可见同源 iframe/frame，定位可见 table（前 3 行中存在含「星期一」且 >= 7 列的表头行，且排除外层布局表）；
    //      定位 firstDayCol 与 periodLabelCol = firstDayCol - 1，映射 7 列星期；
    //   3. 使用 column-pass rowspanActive（同时处理 colSpan）完整扫过表头全部列，跳过隐藏行与隐藏单元格：
    //      读取 periodLabelCol 可见文本（保留换行以支持「1\n2」），并提供方案 C 同行短节次候选；
    //      每个星期格（排除空格与 上午/下午/晚上/中午/午休/节次）提取可见 .title font / .title、可见 p font 数组与格内可见 rawText；
    //   4. 可选读取可见学期下拉框（#ddlXN/#ddlXQ/#xnxq 等，仅用 readSelectOption）作学期线索，加本地日期 now；
    //      零读取表外学号/姓名等个人信息，不导出页面源码，不调用 showAlert / showPrompt / shiguangBridge。
    //
    // 移植改动（逐条对应 AUDIT.md）：
    //   1. 增加协议/主机/端口校验、pathname 与去 query 后 SPA hash 登录路径守卫及可见密码框/登录表单守卫（含同源可见框架）；
    //   2. 彻底去掉上游 showAlert / showPrompt（总周数弹窗）、shiguangBridge 调用与整页 outerHTML 导出；
    //   3. 完善 column-pass 算法（同时追踪 rowSpan 与 colSpan）及递归嵌套同源可见 iframe/frame 查找，全程跳过隐藏节点防止隐私外带；
    //   4. 保留 periodLabelCol 换行文本并补充方案 C 同行候选、.title font/.title 与 p font 数组及 rawText；增加学期下拉框安全读取；
    //   5. 将节次标签解析、非连续节次拆段、.title/p font 与纯文本双分支解析、占位词过滤、分组合并与 H3 节次时间全部移入 parse.js；全部 ES5 语法。
    //
    // 本适配器不发起任何网络请求，不读取密码值、cookie 与本地存储，不修改页面节点，不外发任何数据。详见 AUDIT.md。

    var JW_HOST = 'jwc.jxnu.edu.cn';
    var TEXT_LIMIT = 40;
    var TITLE_LIMIT = 100;
    var VALUE_LIMIT = 150;
    var LOGIN_HINT = '请先登录江西师范大学教务系统，进入课表查询页面并点击查询后再点「提取课表」';
    var NOT_JW = '当前页面不是江西师范大学教务系统页面。' + LOGIN_HINT;
    var ON_LOGIN = '当前是统一身份认证或教务系统登录页。请先登录，进入课表查询页面后再点「提取课表」';
    var NO_TABLE = '当前页面没有找到课表。' + LOGIN_HINT;
    var EMPTY_TABLE = '当前课表是空的：可能本学期还没排课，或尚未在页面上点击查询，请确认页面上能看到课程后再点「提取课表」';

    var SKIP_CELL_WORDS = {
        '上午': 1, '下午': 1, '晚上': 1, '中午': 1, '午休': 1, '节次': 1
    };

    function clean(value) {
        if (value === null || value === undefined) return '';
        return String(value)
            .replace(/[\u200B-\u200D\uFEFF]/g, '')
            .replace(/\u00a0/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
    }

    function cleanMultiline(value) {
        if (value === null || value === undefined) return '';
        var lines = String(value)
            .replace(/[\u200B-\u200D\uFEFF]/g, '')
            .replace(/\u00a0/g, ' ')
            .replace(/\r\n?/g, '\n')
            .split('\n');
        var out = [];
        for (var i = 0; i < lines.length; i++) {
            var ln = lines[i].replace(/[ \t\f\v]+/g, ' ').trim();
            if (ln) out.push(ln);
        }
        return out.join('\n');
    }

    function limited(value, max) {
        var text = clean(value);
        return text.length > max ? text.substring(0, max) : text;
    }

    function limitedMultiline(value, max) {
        var text = cleanMultiline(value);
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

    function isContainerVisible(node, win, stopNode) {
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
                if (tag === 'BR') out += ' ';
                else if (tag !== 'SCRIPT' && tag !== 'STYLE' && tag !== 'NOSCRIPT' && isContainerVisible(kid, win, kid)) {
                    out += visibleText(kid, win);
                }
            }
        }
        return out;
    }

    function visibleTextPreserveLines(node, win) {
        if (!node) return '';
        var out = '';
        var kids = node.childNodes || [];
        for (var i = 0; i < kids.length; i++) {
            var kid = kids[i];
            if (kid.nodeType === 3) {
                out += kid.nodeValue;
            } else if (kid.nodeType === 1) {
                var tag = tagOf(kid);
                if (tag === 'BR') out += '\n';
                else if (tag !== 'SCRIPT' && tag !== 'STYLE' && tag !== 'NOSCRIPT' && isContainerVisible(kid, win, kid)) {
                    var isBlock = tag === 'DIV' || tag === 'P' || tag === 'LI';
                    if (isBlock && out && out.charAt(out.length - 1) !== '\n') out += '\n';
                    out += visibleTextPreserveLines(kid, win);
                    if (isBlock && out && out.charAt(out.length - 1) !== '\n') out += '\n';
                }
            }
        }
        return out;
    }

    function isLoginPath(pathStr) {
        var path = String(pathStr || '').split('?')[0].toLowerCase();
        return /(^|\/)(cas(\.[a-z0-9]+)?|login(\.[a-z0-9]+)?|authserver|sso(\.[a-z0-9]+)?|oauth|pass)(\/|$)/.test(path);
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
        var forms = doc.querySelectorAll('form[action*="login"], form[action*="Login"], form[action*="cas"], form[action*="authserver"], form[action*="sso"], form[action*="oauth"]');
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
            } catch (e) { /* 跨域框架跳过 */ }
        }
        return null;
    }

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

    function findHeaderInfo(table, win) {
        var allTrs = collectTableRows(table);
        var visibleTrs = [];
        var r;
        for (r = 0; r < allTrs.length; r++) {
            if (hiddenChain(allTrs[r], 'TABLE') || !isContainerVisible(allTrs[r], win, table)) continue;
            if (directCellsOfRow(allTrs[r]).length > 0) visibleTrs.push(allTrs[r]);
        }
        if (visibleTrs.length < 2) return null;

        var checkRows = visibleTrs.length < 3 ? visibleTrs.length : 3;
        for (r = 0; r < checkRows; r++) {
            var cells = directCellsOfRow(visibleTrs[r]);
            var totalCols = 0;
            var firstDayCol = -1;
            var headers = [];
            for (var c = 0; c < cells.length; c++) {
                var cell = cells[c];
                if (hiddenChain(cell, 'TABLE') || !isContainerVisible(cell, win, table)) continue;
                var cs = parseInt(attrOf(cell, 'colspan') || '1', 10);
                if (isNaN(cs) || cs < 1) cs = 1;
                var hText = clean(visibleText(cell, win)).replace(/\s+/g, '');
                if (hText.indexOf('星期一') >= 0 && firstDayCol < 0) {
                    firstDayCol = totalCols;
                }
                for (var k = 0; k < cs; k++) {
                    headers.push(limited(hText, TEXT_LIMIT));
                }
                totalCols += cs;
            }
            if (totalCols >= 7 && firstDayCol >= 0) {
                return {
                    visibleTrs: visibleTrs,
                    headerRowIdx: r,
                    totalCols: totalCols,
                    firstDayCol: firstDayCol,
                    headers: headers
                };
            }
        }
        return null;
    }

    function hasNestedScheduleTable(table, win) {
        if (!table.querySelectorAll) return false;
        var nested = table.querySelectorAll('table');
        for (var i = 0; i < nested.length; i++) {
            if (!isContainerVisible(nested[i], win, table)) continue;
            if (findHeaderInfo(nested[i], win)) return true;
        }
        return false;
    }

    function findScheduleInFrames(doc, win) {
        return findInFrames(doc, win, function (d, w) {
            if (!d.querySelectorAll) return null;
            var tables = d.querySelectorAll('table');
            for (var i = 0; i < tables.length; i++) {
                var tbl = tables[i];
                if (hiddenChain(tbl, 'BODY') || !isContainerVisible(tbl, w)) continue;
                var info = findHeaderInfo(tbl, w);
                if (!info) continue;
                if (hasNestedScheduleTable(tbl, w)) continue;
                return { doc: d, win: w, table: tbl, info: info };
            }
            return null;
        }, 0, []);
    }

    function isPeriodCandidate(text) {
        var t = cleanMultiline(text);
        if (!t || t.length > 20) return false;
        if (t.indexOf('晚') >= 0 && (t.indexOf('上') >= 0 || t.indexOf('自') >= 0)) return true;
        return /^[0-9第节\s\-–—~～,，、至]+$/.test(t) && /[0-9]/.test(t);
    }

    function readCellCourseData(cell, win) {
        var rawText = limited(visibleText(cell, win), VALUE_LIMIT);
        var compact = rawText.replace(/\s+/g, '');
        if (!compact || SKIP_CELL_WORDS[compact] === 1) return null;

        var titleText = '';
        if (cell.querySelectorAll) {
            var titleFonts = cell.querySelectorAll('.title font');
            var i;
            for (i = 0; i < titleFonts.length; i++) {
                if (isContainerVisible(titleFonts[i], win, cell)) {
                    titleText = limited(visibleText(titleFonts[i], win), TITLE_LIMIT);
                    break;
                }
            }
            if (!titleText) {
                var titles = cell.querySelectorAll('.title');
                for (i = 0; i < titles.length; i++) {
                    if (isContainerVisible(titles[i], win, cell)) {
                        titleText = limited(visibleText(titles[i], win), TITLE_LIMIT);
                        break;
                    }
                }
            }
        }

        var pFonts = [];
        if (cell.querySelectorAll) {
            var pNodes = cell.querySelectorAll('p font');
            for (var pi = 0; pi < pNodes.length; pi++) {
                if (!isContainerVisible(pNodes[pi], win, cell)) continue;
                pFonts.push(limited(visibleText(pNodes[pi], win), TITLE_LIMIT));
            }
        }

        return {
            title: titleText,
            pFonts: pFonts,
            rawText: rawText
        };
    }

    function extractTable(table, win, info) {
        var visibleTrs = info.visibleTrs;
        var headerRowIdx = info.headerRowIdx;
        var totalCols = info.totalCols;
        var firstDayCol = info.firstDayCol;
        var periodLabelCol = firstDayCol - 1;

        var dayColMap = {};
        for (var dc = firstDayCol; dc < totalCols && (dc - firstDayCol) < 7; dc++) {
            dayColMap[dc] = dc - firstDayCol + 1;
        }

        var rowspanActive = [];
        for (var i = 0; i < totalCols; i++) rowspanActive.push(0);

        var rows = [];
        var totalCourseCells = 0;

        for (var r = headerRowIdx + 1; r < visibleTrs.length; r++) {
            var rowCells = directCellsOfRow(visibleTrs[r]);
            var periodText = '';
            var fallbackTexts = [];
            var outCells = [];
            var cellIdx = 0;
            var col = 0;

            while (col < totalCols) {
                if (rowspanActive[col] > 0) {
                    rowspanActive[col]--;
                    col++;
                    continue;
                }
                if (cellIdx >= rowCells.length) {
                    col++;
                    continue;
                }
                var cell = rowCells[cellIdx++];
                var rSpan = parseInt(attrOf(cell, 'rowspan') || '1', 10);
                var cSpan = parseInt(attrOf(cell, 'colspan') || '1', 10);
                if (isNaN(rSpan) || rSpan < 1) rSpan = 1;
                if (isNaN(cSpan) || cSpan < 1) cSpan = 1;
                for (var cs = 0; cs < cSpan && (col + cs) < totalCols; cs++) {
                    if (rowspanActive[col + cs] > 0) {
                        rowspanActive[col + cs]--;
                    } else if (rSpan > 1) {
                        rowspanActive[col + cs] = rSpan - 1;
                    }
                }

                var cellVisible = !hiddenChain(cell, 'TABLE') && isContainerVisible(cell, win, table);
                if (cellVisible) {
                    var multi = limitedMultiline(visibleTextPreserveLines(cell, win), TEXT_LIMIT);
                    if (col === periodLabelCol && multi) {
                        periodText = multi;
                    }
                    if (!dayColMap[col] && isPeriodCandidate(multi)) {
                        fallbackTexts.push(multi);
                    }
                    if (dayColMap[col]) {
                        var cellData = readCellCourseData(cell, win);
                        if (cellData) {
                            totalCourseCells++;
                            outCells.push({
                                day: dayColMap[col],
                                title: cellData.title,
                                pFonts: cellData.pFonts,
                                rawText: cellData.rawText
                            });
                        }
                    }
                }

                col += cSpan;
            }

            rows.push({
                periodText: periodText,
                fallbackTexts: fallbackTexts,
                cells: outCells
            });
        }

        return {
            headers: info.headers,
            rows: rows,
            totalCourseCells: totalCourseCells
        };
    }

    // ---------- 学期下拉框（只读可见，不依赖默认 selected 属性） ----------

    function findVisibleSelect(doc, win, selectors) {
        if (!doc || !doc.querySelectorAll) return null;
        for (var i = 0; i < selectors.length; i++) {
            var els = doc.querySelectorAll(selectors[i]);
            for (var j = 0; j < els.length; j++) {
                if (isContainerVisible(els[j], win, null)) return els[j];
            }
        }
        return null;
    }

    function readSelectOption(select) {
        if (!select || !select.querySelectorAll) return null;
        var opts = select.querySelectorAll('option');
        var items = [];
        var anyDefault = false;
        var i;
        for (i = 0; i < opts.length; i++) {
            var opt = opts[i];
            if (opt.defaultSelected || (opt.hasAttribute && opt.hasAttribute('selected'))) {
                anyDefault = true;
            }
            var val = clean(opt.value);
            var txt = clean(opt.textContent);
            if (!val && !txt) continue;
            items.push({
                el: opt,
                value: val || txt,
                text: txt || val,
                isFirst: i === 0
            });
        }
        if (!items.length) return null;

        for (i = 0; i < items.length; i++) {
            var switched = anyDefault
                ? (items[i].el.selected && !items[i].el.defaultSelected)
                : (items[i].el.selected && !items[i].isFirst);
            if (switched) {
                return { value: items[i].value, text: items[i].text, source: 'page' };
            }
        }
        for (i = 0; i < items.length; i++) {
            if (items[i].el.defaultSelected || (items[i].el.hasAttribute && items[i].el.hasAttribute('selected'))) {
                return { value: items[i].value, text: items[i].text, source: 'selected' };
            }
        }
        return { value: items[0].value, text: items[0].text, source: 'first' };
    }

    function readTermFromDoc(doc, win) {
        var xnSel = findVisibleSelect(doc, win, ['#ddlXN', '#xnd', 'select[name="ddlXN"]', 'select[name*="xnd"]', 'select[id*="ddlXN"]']);
        var xqSel = findVisibleSelect(doc, win, ['#ddlXQ', '#xqd', 'select[name="ddlXQ"]', 'select[name*="xqd"]', 'select[id*="ddlXQ"]']);
        var xnOpt = readSelectOption(xnSel);
        var xqOpt = readSelectOption(xqSel);
        if (xnOpt || xqOpt) {
            var yearMatch = xnOpt ? /([0-9]{4})/.exec(xnOpt.value + ' ' + xnOpt.text) : null;
            var xn = yearMatch ? yearMatch[1] : '';
            var xqMatch = xqOpt ? /^([123])$/.exec(xqOpt.value) : null;
            if (!xqMatch && xqOpt) {
                if (/第一|一|秋/.test(xqOpt.text)) xqMatch = ['', '1'];
                else if (/第二|二|春/.test(xqOpt.text)) xqMatch = ['', '2'];
                else if (/第三|三|夏/.test(xqOpt.text)) xqMatch = ['', '3'];
            }
            var xq = xqMatch ? xqMatch[1] : '';
            var src = 'selected';
            if ((xnOpt && xnOpt.source === 'page') || (xqOpt && xqOpt.source === 'page')) src = 'page';
            else if ((xnOpt && xnOpt.source === 'first') || (xqOpt && xqOpt.source === 'first')) src = 'first';

            var name = '';
            if (xn && (xq === '1' || xq === '2' || xq === '3')) {
                var span = xnOpt && /^[0-9]{4}-[0-9]{4}$/.test(xnOpt.text) ? xnOpt.text : (xn + '-' + (parseInt(xn, 10) + 1));
                var cn = xq === '1' ? '一' : (xq === '2' ? '二' : '三');
                name = span + ' 学年第' + cn + '学期';
            } else if (xnOpt && xqOpt) {
                name = limited(xnOpt.text + ' ' + xqOpt.text, TEXT_LIMIT);
            }
            return { xn: xn, xq: xq, name: name, source: src };
        }

        var xnxqSel = findVisibleSelect(doc, win, ['#xnxq', '#ddlXNXQ', 'select[name*="xnxq"]', 'select[id*="xnxq"]', 'select[name*="term"]', 'select[id*="term"]']);
        var xnxqOpt = readSelectOption(xnxqSel);
        if (!xnxqOpt) return null;

        var combined = clean(xnxqOpt.value + ' ' + xnxqOpt.text);
        var cm = /([0-9]{4})-([0-9]{4})[- ]?([123])/.exec(combined);
        var cxn = '';
        var cxq = '';
        var cname = '';
        if (cm) {
            cxn = cm[1];
            cxq = cm[3];
            var ccn = cxq === '1' ? '一' : (cxq === '2' ? '二' : '三');
            cname = cm[1] + '-' + cm[2] + ' 学年第' + ccn + '学期';
        } else {
            var ym2 = /([0-9]{4})/.exec(combined);
            cxn = ym2 ? ym2[1] : '';
            if (/第一|第1|秋/.test(combined)) cxq = '1';
            else if (/第二|第2|春/.test(combined)) cxq = '2';
            else if (/第三|第3|夏/.test(combined)) cxq = '3';
            cname = limited(xnxqOpt.text || xnxqOpt.value, TEXT_LIMIT);
        }
        return { xn: cxn, xq: cxq, name: cname, source: xnxqOpt.source };
    }

    // ---------- 入口守卫与执行（零网络请求） ----------

    var loc = window.location || {};
    var protocol = String(loc.protocol || '').toLowerCase();
    var host = String(loc.hostname || '').toLowerCase();
    var port = String(loc.port || '');
    var validPort = port === '' || port === '80' || port === '443';
    if ((protocol !== 'http:' && protocol !== 'https:') || host !== JW_HOST || !validPort) {
        if (host.indexOf('authserver') >= 0 || host.indexOf('cas') >= 0) throw new Error(ON_LOGIN);
        throw new Error(NOT_JW);
    }
    if (onLoginPage()) throw new Error(ON_LOGIN);

    var found = findScheduleInFrames(window.document, window);
    if (!found) throw new Error(NO_TABLE);

    var extracted = extractTable(found.table, found.win || window, found.info);
    if (extracted.totalCourseCells === 0) {
        throw new Error(EMPTY_TABLE);
    }

    var termHint = readTermFromDoc(found.doc, found.win || window);
    if (!termHint) {
        termHint = findInFrames(window.document, window, function (d, w) {
            return readTermFromDoc(d, w);
        }, 0, []);
    }

    return JSON.stringify({
        now: todayIso(),
        term: termHint,
        headers: extracted.headers,
        rows: extracted.rows
    });
})()
