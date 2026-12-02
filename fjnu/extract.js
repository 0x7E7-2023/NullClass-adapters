(function () {
    // 福建师范大学（研究生）教务适配器 —— table#table1.timeTable 纯 DOM 提取。
    // 移植自 shiguang_warehouse 的 FJNU/fjnu_01.js（191 行）
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，上游作者 Hui0069）
    // 上游 resources/FJNU/adapters.yaml：FJNU_01「福建师范大学研究生教务系统」，maintainer「Hui0069」，
    //   import_url = https://gedu.fjnu.edu.cn/cas/login?service=https%3A%2F%2Fgedu.fjnu.edu.cn%2Findex
    // 上游快照 30a1a15（2026-12-01），本校脚本提交 fffe99b（2026-09-23）。参照模板：nchu、fafu。
    //
    // 取数方式（纯 DOM 提取，绝对零网络请求，无弹窗）：
    //   1. 严格校验协议（http: 与 https:）、主机（gedu.fjnu.edu.cn）与标准端口（''/'80'/'443'），
    //      检查 pathname 与去 ? 后的 SPA hash 是否含登录路径（/cas、/login、/authserver、/sso、/oauth、/pass，放行 ?loginFrom=portal），
    //      以及当前页与可见同源 iframe/frame 是否存在可见密码框或可见登录表单；命中任一条件零请求报错；
    //   2. 检测当前页及可见同源 iframe/frame 是否存在可见 .el-loading-mask（display:none 遮罩放行），存在则报等待提示；
    //   3. 递归同源 iframe/frame 查找可见的 table#table1.timeTable（若表格内无有效行结构则报未找到课表）；
    //      采集表头单元格文本数组 headers、正文每行节次标签（/^第\d+节$/）与 .cellStyle 单元格数组
    //      （记录 isDisplayNone、rowspan、rawText 与 .tddiv 内 table 的键值对 pairs / hasTable / badRowCount），
    //      同时统计整个表格可见 .tddiv 数量 totalTddivCount 供 parse.js 核对是否有漏在 .cellStyle 之外的块；
    //   4. 可选读取对应文档（或可见同源框架）内可见 input[placeholder="学期"] 的 value（空白置 null）；
    //      全程不读取任何隐藏节点、学号、姓名等个人信息，不调用 showAlert / Bridge。
    //
    // 移植改动（逐条对应 AUDIT.md）：
    //   1. 增加协议/主机/端口校验、pathname 与去 query 后 SPA hash 登录路径守卫及可见密码框/登录表单守卫（含同源可见框架）；
    //   2. 增加可见 .el-loading-mask 检测（隐藏遮罩放行），彻底去掉上游 showAlert 弹窗与全部 shiguangBridge* 调用；
    //   3. 递归遍历多层同源可见 iframe/frame 查找 table#table1.timeTable 与 input[placeholder="学期"]，
    //      空学期输入置 null 不阻断，交由 parse.js 按当前日期推算；
    //   4. 全链路过滤隐藏行、隐藏单元格、隐藏 .tddiv 与单元格内隐藏子节点，绝不从 .displaynone 格或隐藏节点带出隐私文本；
    //   5. 将表头/节次/rowspan+.displaynone 校验、自定列跳过提醒、周次与单双交集、占位词过滤拼接、12 节表与 H3 顺推、
    //      学期与开学日推算全部移入纯函数 parse.js；全部 ES5 语法，零控制字节。
    //
    // 本适配器不发起任何网络请求，不读取密码值、cookie 与本地存储，不修改页面节点，不外发任何数据。详见 AUDIT.md。

    var JW_HOST = 'gedu.fjnu.edu.cn';
    var TEXT_LIMIT = 40;
    var VALUE_LIMIT = 100;
    var LOGIN_HINT = '请先登录福建师范大学研究生教务系统，进入「课程表」并选择目标学期后再点「提取课表」';
    var NOT_JW = '当前页面不是福建师范大学研究生教务系统页面。' + LOGIN_HINT;
    var ON_LOGIN = '当前是统一身份认证或教务系统登录页。请先登录，进入「课程表」页面后再点「提取课表」';
    var LOADING_HINT = '课表还在加载中，请等页面加载完成后再点「提取课表」';
    var NO_TABLE = '当前页面没有找到课表。' + LOGIN_HINT;
    var EMPTY_TABLE = '当前课表是空的：可能本学期还没排课，或尚未在页面上查询课表，请确认页面上能看到课程后再点「提取课表」';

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

    function hasVisibleLoadingMask(doc, win) {
        return !!findInFrames(doc, win, function (d, w) {
            if (!d.querySelectorAll) return null;
            var masks = d.querySelectorAll('.el-loading-mask');
            for (var i = 0; i < masks.length; i++) {
                if (!hiddenChain(masks[i], 'BODY') && isContainerVisible(masks[i], w)) {
                    return masks[i];
                }
            }
            return null;
        }, 0, []);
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

    function findScheduleInFrames(doc, win) {
        return findInFrames(doc, win, function (d, w) {
            if (!d.querySelectorAll) return null;
            var tables = d.querySelectorAll('table#table1.timeTable');
            for (var i = 0; i < tables.length; i++) {
                if (!isContainerVisible(tables[i], w)) continue;
                var trs = collectTableRows(tables[i]);
                if (!trs.length) continue;
                return { doc: d, win: w, table: tables[i] };
            }
            return null;
        }, 0, []);
    }

    function readSemesterName(doc, win) {
        if (!doc || !doc.querySelectorAll) return null;
        var inputs = doc.querySelectorAll('input[placeholder="学期"]');
        for (var i = 0; i < inputs.length; i++) {
            if (!isContainerVisible(inputs[i], win)) continue;
            var val = limited(inputs[i].value, TEXT_LIMIT);
            if (val) return val;
        }
        return null;
    }

    function readDetailsBlock(block, win) {
        var details = block.querySelector ? block.querySelector('table') : null;
        if (!details || !isContainerVisible(details, win, block)) {
            return { hasTable: false, badRowCount: 0, pairs: [] };
        }
        var trs = collectTableRows(details);
        var badRowCount = 0;
        var pairs = [];
        for (var r = 0; r < trs.length; r++) {
            if (hiddenChain(trs[r], 'TABLE') || !isContainerVisible(trs[r], win, details)) continue;
            var cells = directCellsOfRow(trs[r]);
            if (cells.length !== 2) {
                badRowCount++;
                continue;
            }
            if (!isContainerVisible(cells[0], win, trs[r]) || !isContainerVisible(cells[1], win, trs[r])) {
                badRowCount++;
                continue;
            }
            var k = limited(visibleText(cells[0], win), TEXT_LIMIT);
            var v = limited(visibleText(cells[1], win), VALUE_LIMIT);
            pairs.push([k, v]);
        }
        return {
            hasTable: true,
            badRowCount: badRowCount,
            pairs: pairs
        };
    }

    function extractTable(table, win) {
        var allTrs = collectTableRows(table);
        var visibleTrs = [];
        var r;
        for (r = 0; r < allTrs.length; r++) {
            if (hiddenChain(allTrs[r], 'TABLE') || !isContainerVisible(allTrs[r], win, table)) continue;
            var testCells = directCellsOfRow(allTrs[r]);
            if (testCells.length > 0) visibleTrs.push(allTrs[r]);
        }
        if (visibleTrs.length < 2) {
            return { hasStructure: false, headers: [], rows: [], totalTddivCount: 0, cellBlockTotal: 0, hasNonEmptyRawText: false };
        }

        var headerCells = directCellsOfRow(visibleTrs[0]);
        var headers = [];
        for (var hc = 1; hc < headerCells.length; hc++) {
            if (hiddenChain(headerCells[hc], 'TABLE') || !isContainerVisible(headerCells[hc], win, table)) continue;
            headers.push(limited(visibleText(headerCells[hc], win), TEXT_LIMIT));
        }

        var allTddivs = table.querySelectorAll ? table.querySelectorAll('.tddiv') : [];
        var totalTddivCount = 0;
        for (var tdIdx = 0; tdIdx < allTddivs.length; tdIdx++) {
            if (isContainerVisible(allTddivs[tdIdx], win, table)) totalTddivCount++;
        }

        var rows = [];
        var cellBlockTotal = 0;
        var hasNonEmptyRawText = false;

        for (r = 1; r < visibleTrs.length; r++) {
            var rowCells = directCellsOfRow(visibleTrs[r]);
            var sectionLabel = '';
            var c;
            for (c = 0; c < rowCells.length; c++) {
                if (hasClass(rowCells[c], 'cellStyle')) continue;
                if (hiddenChain(rowCells[c], 'TABLE') || !isContainerVisible(rowCells[c], win, table)) continue;
                var lbl = clean(visibleText(rowCells[c], win));
                if (/^第\d+节$/.test(lbl)) {
                    sectionLabel = lbl;
                    break;
                }
            }

            var outCells = [];
            for (c = 0; c < rowCells.length; c++) {
                var cell = rowCells[c];
                if (!hasClass(cell, 'cellStyle')) continue;
                var isDispNone = hasClass(cell, 'displaynone');
                var spanRaw = parseInt(attrOf(cell, 'rowspan') || '1', 10);
                var span = (!isNaN(spanRaw) && spanRaw >= 1) ? spanRaw : 1;

                if (isDispNone) {
                    var dispBlocks = cell.querySelectorAll ? cell.querySelectorAll('.tddiv') : [];
                    var dispObj = {
                        isDisplayNone: true,
                        rowspan: 1,
                        rawText: '',
                        blocks: []
                    };
                    if (dispBlocks.length > 0) dispObj.unexpectedBlockCount = dispBlocks.length;
                    outCells.push(dispObj);
                    continue;
                }

                if (hiddenChain(cell, 'TABLE') || !isContainerVisible(cell, win, table)) {
                    outCells.push({
                        isDisplayNone: false,
                        rowspan: span,
                        rawText: '',
                        blocks: []
                    });
                    continue;
                }

                var blockNodes = cell.querySelectorAll ? cell.querySelectorAll('.tddiv') : [];
                var blocks = [];
                for (var b = 0; b < blockNodes.length; b++) {
                    if (!isContainerVisible(blockNodes[b], win, cell)) continue;
                    blocks.push(readDetailsBlock(blockNodes[b], win));
                }
                cellBlockTotal += blocks.length;

                var rawText = '';
                if (blocks.length === 0) {
                    rawText = limited(visibleText(cell, win), VALUE_LIMIT);
                    if (rawText) hasNonEmptyRawText = true;
                }

                outCells.push({
                    isDisplayNone: false,
                    rowspan: span,
                    rawText: rawText,
                    blocks: blocks
                });
            }

            rows.push({
                sectionLabel: sectionLabel,
                cells: outCells
            });
        }

        return {
            hasStructure: true,
            headers: headers,
            rows: rows,
            totalTddivCount: totalTddivCount,
            cellBlockTotal: cellBlockTotal,
            hasNonEmptyRawText: hasNonEmptyRawText
        };
    }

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

    if (hasVisibleLoadingMask(window.document, window)) {
        throw new Error(LOADING_HINT);
    }

    var found = findScheduleInFrames(window.document, window);
    if (!found) throw new Error(NO_TABLE);

    var extracted = extractTable(found.table, found.win || window);
    if (!extracted.hasStructure) throw new Error(NO_TABLE);
    if (extracted.cellBlockTotal === 0 && extracted.totalTddivCount === 0 && !extracted.hasNonEmptyRawText) {
        throw new Error(EMPTY_TABLE);
    }

    var semesterName = readSemesterName(found.doc, found.win || window);
    if (!semesterName) {
        semesterName = findInFrames(window.document, window, function (d, w) {
            return readSemesterName(d, w);
        }, 0, []);
    }

    return JSON.stringify({
        now: todayIso(),
        semesterName: semesterName || null,
        headers: extracted.headers,
        totalTddivCount: extracted.totalTddivCount,
        rows: extracted.rows
    });
})()
