(function () {
    // 福建农林大学教务适配器（经典正方教务，jwgl.fafu.edu.cn，default2.aspx）—— 第一步：只取数，
    // 定位当前页或同源框架内的课表网格，交出学期线索与逐格可见文本行。
    //
    // 移植自 shiguang_warehouse 的 FAFU/FAFU.js（273 行）
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，作者 Haooz）
    //   上游快照 30a1a15（2026-12-01）
    //   本校脚本最后一次修改 264f154（2026-09-02）
    //
    // 上游的做法：递归收集同源 iframe/frame 文档，定位正文同时含「上午」「第1节」和「星期X」的 table，
    // 用表头 getBoundingClientRect() 计算星期列范围，按 <br> 切行并按空行切分 4 行课程块，
    // 再连同硬编码 12 节表通过拾光桥保存。
    //
    // 移植改动（逐条对应 AUDIT.md 第 4 节）：
    //   1. 只取数交 parse.js：extract.js 仅负责零请求守卫、同源框架收集、几何列与逻辑列计算、
    //      按 <br> 提取可见文本行（保留空行作课程块分隔符）及读取 #xnd/#xqd 学期线索；
    //      块切分、3 行/4 行兼容、信息行解析、周次展开、合并与 12 节表全部移入 parse.js
    //   2. 入口守卫（零请求）：主机必须是 jwgl.fafu.edu.cn（允许 http: 与 https:）；
    //      仅查 pathname 登录路径（不误判已登录的 default2.aspx 或 xs_main.aspx，不扫 query，放行 ?loginFrom=portal）；
    //      过滤隐藏改密弹窗，仅认当前页及可见同源框架内的可见密码框或登录表单
    //   3. 隐匿节点与隐私过滤：走 DOM 树按 <br> 切行，整棵跳过 hidden/aria-hidden/display:none/visibility:hidden 节点，
    //      绝不读取格内隐藏学号、姓名或页面外个人信息，每行限制 200 字
    //   4. 宽度为 0 时逻辑列回落：仅当列宽 > 0 时按矩形中心匹配 dayByRect，否则给出逻辑列 colIndex（1..7）提示
    //   5. 删除上游全部宿主桥调用（showAlert / showToast / saveImportedCourses / savePresetTimeSlots /
    //      notifyTaskCompletion）：由空课宿主统一接管导入与保存

    var JW_HOST = 'jwgl.fafu.edu.cn';
    var LINE_LIMIT = 200;
    var DAY_CHARS = '一二三四五六日';

    function textOf(value) {
        if (value === null || value === undefined) return '';
        return String(value)
            .replace(/[\u200B-\u200D\uFEFF]/g, '')
            .replace(/\u00A0/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
    }

    function pad2(n) {
        return (n < 10 ? '0' : '') + n;
    }

    function localTodayIso() {
        var now = new Date();
        return now.getFullYear() + '-' + pad2(now.getMonth() + 1) + '-' + pad2(now.getDate());
    }

    function isLoginPath(path) {
        var p = String(path || '').toLowerCase();
        return p.indexOf('/login') >= 0 ||
            p.indexOf('/cas/login') >= 0 ||
            p.indexOf('/authserver/login') >= 0 ||
            p.indexOf('/sso/login') >= 0 ||
            p.indexOf('/admin/login') >= 0 ||
            p.indexOf('/caslogin') >= 0 ||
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

    function isHiddenStyleInLive(el) {
        if (!el || el.nodeType !== 1) return false;
        if (isHiddenEl(el)) return true;
        var win = el.ownerDocument && el.ownerDocument.defaultView ? el.ownerDocument.defaultView : window;
        if (win && win.getComputedStyle) {
            try {
                var cs = win.getComputedStyle(el);
                if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) return true;
            } catch (e) {}
        }
        return false;
    }

    function isHiddenInChainLive(node, stopAt) {
        var cur = node;
        while (cur && cur.nodeType === 1) {
            if (isHiddenStyleInLive(cur)) return true;
            if (stopAt && cur === stopAt) break;
            cur = cur.parentNode;
        }
        return false;
    }

    function isVisibleInLiveDoc(el) {
        if (!el || el.nodeType !== 1) return false;
        if (el.getClientRects && el.getClientRects().length === 0) return false;
        return !isHiddenInChainLive(el, null);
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
                var innerDoc = frames[f].contentDocument || (frames[f].contentWindow ? frames[f].contentWindow.document : null);
                if (hasVisibleLoginInLiveDoc(innerDoc)) return true;
            } catch (e2) {}
        }
        return false;
    }

    function onJwHost() {
        var proto = String(window.location.protocol || '').toLowerCase();
        if (proto !== 'http:' && proto !== 'https:') return false;
        return String(window.location.hostname || '').toLowerCase() === JW_HOST;
    }

    function onLoginPage() {
        if (isLoginPath(window.location.pathname)) return true;
        return hasVisibleLoginInLiveDoc(window.document);
    }

    // ---------- 1. 递归收集同源文档并定位课表网格 ----------

    function getAllDocs() {
        var docs = [window.document];
        var seen = [window.document];
        function walk(doc) {
            if (!doc || !doc.querySelectorAll) return;
            var frames = doc.querySelectorAll('iframe, frame');
            for (var i = 0; i < frames.length; i++) {
                if (isHiddenInChainLive(frames[i], null)) continue;
                try {
                    var inner = frames[i].contentDocument || (frames[i].contentWindow ? frames[i].contentWindow.document : null);
                    if (inner && seen.indexOf(inner) < 0) {
                        seen.push(inner);
                        docs.push(inner);
                        walk(inner);
                    }
                } catch (e) {}
            }
        }
        walk(window.document);
        return docs;
    }

    function matchesScheduleGrid(tbl) {
        var txt = textOf(tbl.textContent || '');
        return txt.indexOf('上午') >= 0 && txt.indexOf('第1节') >= 0 && /星期[一二三四五六日]/.test(txt);
    }

    function hasNestedMatchingGrid(tbl) {
        if (!tbl.querySelectorAll) return false;
        var nested = tbl.querySelectorAll('table');
        for (var i = 0; i < nested.length; i++) {
            if (isHiddenInChainLive(nested[i], tbl)) continue;
            if (matchesScheduleGrid(nested[i])) return true;
        }
        return false;
    }

    function locateGridTable() {
        var docs = getAllDocs();
        for (var d = 0; d < docs.length; d++) {
            var doc = docs[d];
            if (!doc || !doc.querySelectorAll) continue;
            var tables = doc.querySelectorAll('table');
            for (var i = 0; i < tables.length; i++) {
                var tbl = tables[i];
                if (isHiddenInChainLive(tbl, null)) continue;
                if (!matchesScheduleGrid(tbl)) continue;
                if (hasNestedMatchingGrid(tbl)) continue;
                return tbl;
            }
        }
        return null;
    }

    // ---------- 2. 学期线索（#xnd / #xqd） ----------

    function findSelect(doc, selectors) {
        if (!doc || !doc.querySelector) return null;
        for (var i = 0; i < selectors.length; i++) {
            var el = doc.querySelector(selectors[i]);
            if (el) return el;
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
            var val = textOf(opt.value);
            if (!val) continue;
            items.push({
                el: opt,
                value: val,
                text: textOf(opt.textContent) || val,
                isFirst: i === 0
            });
        }
        if (!items.length) return null;

        for (i = 0; i < items.length; i++) {
            var switched = anyDefault
                ? (items[i].el.selected && !items[i].el.defaultSelected)
                : (items[i].el.selected && !items[i].isFirst);
            if (switched) {
                return { value: items[i].value, text: items[i].text, source: 'page', count: items.length };
            }
        }
        for (i = 0; i < items.length; i++) {
            if (items[i].el.defaultSelected || (items[i].el.hasAttribute && items[i].el.hasAttribute('selected'))) {
                return { value: items[i].value, text: items[i].text, source: 'selected', count: items.length };
            }
        }
        return { value: items[0].value, text: items[0].text, source: 'first', count: items.length };
    }

    function readTermHint(doc) {
        var xndSel = findSelect(doc, ['#xnd', '#ddlXN', 'select[name*="xnd"]', 'select[name*="xn"]']);
        var xqdSel = findSelect(doc, ['#xqd', '#ddlXQ', 'select[name*="xqd"]', 'select[name*="xq"]']);
        var xnd = readSelectOption(xndSel);
        var xqd = readSelectOption(xqdSel);
        if (!xnd && !xqd) return null;

        var yearMatch = xnd ? /([0-9]{4})/.exec(xnd.value + ' ' + xnd.text) : null;
        var xn = yearMatch ? yearMatch[1] : '';
        var xqMatch = xqd ? /^([123])$/.exec(xqd.value) : null;
        if (!xqMatch && xqd) {
            if (/第一|一|秋/.test(xqd.text)) xqMatch = ['', '1'];
            else if (/第二|二|春/.test(xqd.text)) xqMatch = ['', '2'];
            else if (/第三|三|短/.test(xqd.text)) xqMatch = ['', '3'];
        }
        var xq = xqMatch ? xqMatch[1] : '';
        var source = 'selected';
        if ((xnd && xnd.source === 'page') || (xqd && xqd.source === 'page')) source = 'page';
        else if ((xnd && xnd.source === 'first') || (xqd && xqd.source === 'first')) source = 'first';

        var name = '';
        if (xn && (xq === '1' || xq === '2')) {
            var yearSpan = xnd && /^[0-9]{4}-[0-9]{4}$/.test(xnd.text) ? xnd.text : (xn + '-' + (parseInt(xn, 10) + 1));
            name = yearSpan + '学年' + (xq === '2' ? '第二学期' : '第一学期');
        } else if (xnd && xqd) {
            name = (xnd.text + ' ' + xqd.text).substring(0, 40);
        }

        return {
            xn: xn,
            xq: xq,
            name: name,
            source: source
        };
    }

    // ---------- 3. 列映射与逐格文本提取 ----------

    function tableRowsOf(table) {
        if (table.rows && table.rows.length) return table.rows;
        return table.querySelectorAll ? table.querySelectorAll('tr') : [];
    }

    function rowCellsOf(tr) {
        if (tr.cells && tr.cells.length) return tr.cells;
        return tr.querySelectorAll ? tr.querySelectorAll('td, th') : [];
    }

    function buildColumnInfo(table) {
        var rows = tableRowsOf(table);
        var headerTr = null;
        for (var r = 0; r < rows.length; r++) {
            if (/星期[一二三四五六日]/.test(textOf(rows[r].textContent || ''))) {
                headerTr = rows[r];
                break;
            }
        }
        var dayCols = {};
        var logicalDays = {};
        if (!headerTr) return { headerTr: null, dayCols: dayCols, logicalDays: logicalDays };

        var cells = rowCellsOf(headerTr);
        var colCursor = 0;
        for (var i = 0; i < cells.length; i++) {
            var hc = cells[i];
            var cs = parseInt(hc.colSpan, 10) || 1;
            var m = /星期([一二三四五六日])/.exec(textOf(hc.textContent || ''));
            if (m) {
                var dayNum = DAY_CHARS.indexOf(m[1]) + 1;
                if (dayNum >= 1 && dayNum <= 7) {
                    var rect = hc.getBoundingClientRect ? hc.getBoundingClientRect() : null;
                    if (rect && rect.width > 0) {
                        dayCols[dayNum] = { left: rect.left, right: rect.right };
                    }
                    for (var c = 0; c < cs; c++) {
                        logicalDays[colCursor + c] = dayNum;
                    }
                }
            }
            colCursor += cs;
        }
        return { headerTr: headerTr, dayCols: dayCols, logicalDays: logicalDays };
    }

    function dayFromRect(td, dayCols) {
        var rect = td.getBoundingClientRect ? td.getBoundingClientRect() : null;
        if (!rect || !(rect.width > 0)) return 0;
        var cx = (rect.left + rect.right) / 2;
        for (var dayNum in dayCols) {
            if (!Object.prototype.hasOwnProperty.call(dayCols, dayNum)) continue;
            var col = dayCols[dayNum];
            if (cx >= col.left - 2 && cx <= col.right + 2) return parseInt(dayNum, 10);
        }
        return 0;
    }

    function walkCellLines(node, raw) {
        if (!node) return;
        if (node.nodeType === 3) {
            raw[raw.length - 1] += String(node.nodeValue || '');
            return;
        }
        if (node.nodeType !== 1 || isHiddenStyleInLive(node)) return;
        var tag = String(node.tagName || '').toUpperCase();
        if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT') return;
        if (tag === 'BR') {
            raw.push('');
            return;
        }
        var isBlock = tag === 'DIV' || tag === 'P' || tag === 'LI' || tag === 'TR';
        if (isBlock && raw[raw.length - 1] !== '') raw.push('');
        var kids = node.childNodes || [];
        for (var i = 0; i < kids.length; i++) {
            walkCellLines(kids[i], raw);
        }
        if (isBlock && raw[raw.length - 1] !== '') raw.push('');
    }

    function cellLines(td) {
        var raw = [''];
        walkCellLines(td, raw);
        var out = [];
        var hasText = false;
        for (var i = 0; i < raw.length; i++) {
            var line = textOf(raw[i]);
            if (line) {
                hasText = true;
                out.push(line.length > LINE_LIMIT ? line.substring(0, LINE_LIMIT) : line);
            } else if (out.length && out[out.length - 1] !== '') {
                out.push('');
            }
        }
        while (out.length && out[out.length - 1] === '') out.pop();
        return hasText ? out : [];
    }

    function isPureLabelLines(lines) {
        for (var i = 0; i < lines.length; i++) {
            var s = lines[i];
            if (!s) continue;
            if (!/^(上午|下午|晚上|早晨|中午|傍晚|时间|节次|时段|第\s*\d+\s*节|星期[一二三四五六日天]|周[一二三四五六日天])$/.test(s)) {
                return false;
            }
        }
        return true;
    }

    function parseGridCells(table) {
        var colInfo = buildColumnInfo(table);
        var rows = tableRowsOf(table);
        var occupied = [];
        var out = [];

        for (var r = 0; r < rows.length; r++) {
            var tr = rows[r];
            if (!occupied[r]) occupied[r] = {};
            if (isHiddenInChainLive(tr, table)) continue;

            var tds = rowCellsOf(tr);
            var rowSectionStart = 0;
            var i;
            for (i = 0; i < tds.length; i++) {
                if (isHiddenStyleInLive(tds[i])) continue;
                var secText = textOf(cellLines(tds[i]).join(' '));
                var secM = /^第(\d+)节$/.exec(secText);
                if (secM) {
                    rowSectionStart = parseInt(secM[1], 10);
                    break;
                }
            }

            var colCursor = 0;
            for (i = 0; i < tds.length; i++) {
                var td = tds[i];
                while (occupied[r][colCursor]) colCursor++;
                var rSpan = parseInt(td.rowSpan, 10) || 1;
                var cSpan = parseInt(td.colSpan, 10) || 1;
                if (rSpan < 1) rSpan = 1;
                if (cSpan < 1) cSpan = 1;
                for (var rr = 0; rr < rSpan; rr++) {
                    if (!occupied[r + rr]) occupied[r + rr] = {};
                    for (var cc = 0; cc < cSpan; cc++) {
                        occupied[r + rr][colCursor + cc] = true;
                    }
                }
                var logicalDay = colInfo.logicalDays[colCursor] || 0;
                colCursor += cSpan;

                if (tr === colInfo.headerTr) continue;
                if (isHiddenStyleInLive(td)) continue;

                var lines = cellLines(td);
                if (!lines.length) continue;

                var dayRect = dayFromRect(td, colInfo.dayCols);
                if (dayRect === 0 && logicalDay === 0 && isPureLabelLines(lines)) continue;

                out.push({
                    rowSectionStart: rowSectionStart,
                    rowSpan: rSpan,
                    dayByRect: dayRect,
                    colIndex: logicalDay,
                    lines: lines
                });
            }
        }
        return out;
    }

    // ---------- 入口执行（零网络请求） ----------

    if (!onJwHost()) {
        throw new Error('请先登录福建农林大学的教务系统，打开「学生个人课表」页面后再点「提取课表」');
    }
    if (onLoginPage()) {
        throw new Error('当前打开的是登录页。请先登录教务系统，打开「学生个人课表」页面后再点「提取课表」');
    }

    var table = locateGridTable();
    if (!table) {
        throw new Error('没有找到课表：请先登录教务系统，打开「学生个人课表」页面并点击「查询」显示课程后再点「提取课表」');
    }

    var doc = table.ownerDocument || window.document;
    var cells = parseGridCells(table);
    return JSON.stringify({
        now: localTodayIso(),
        term: readTermHint(doc),
        cells: cells
    });
})()
