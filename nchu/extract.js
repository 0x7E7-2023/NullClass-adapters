(function () {
    // 南昌航空大学教务适配器 —— 强智新版（.time-table table / .item-box 纯 DOM 提取）。
    // 移植自 shiguang_warehouse 的 NCHU/nchu.js
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，上游作者 Haooz）
    // 上游 resources/NCHU/adapters.yaml：NCHU_01「南昌航空大学教务系统」，maintainer「Haooz」，
    //   import_url = http://jwc-publish2.jwc.nchu.edu.cn/
    // 上游快照 30a1a15（2026-12-01），本校脚本提交 a206a73（2026-09-03）。参照模板：cqjtu、mysy（批次四十一）。
    //
    // 取数方式（纯 DOM 提取，零网络请求，无人工等待）：
    //   1. 严格校验协议（http: 与 https:）与主机（jwc-publish2.jwc.nchu.edu.cn，禁止通配），
    //      检查 pathname（不扫 query，放行 ?loginFrom=portal）是否为登录路径（/sso、/login、/LoginToXk、/authserver、/cas），
    //      以及当前页与可见同源 iframe/frame 是否存在可见密码框或可见登录表单；命中任一条件零请求报错；
    //   2. 彻底去掉上游 2000ms setTimeout 人工延时，改为即时同步提取；
    //   3. 递归查找 document 及可见同源 iframe/frame 中可见的 .time-table table
    //      （同时支持 tbody > tr 与无 tbody 的 table > tr），可选查找学期下拉框（#xnxq01id 或含学年学期选项的 select，
    //      严格按 defaultSelected / hasAttribute('selected') 判断默认选中与用户切换，无时置 null）；
    //   4. 跳过表头行（含「星期一」等且无 .item-box）及自身或祖先隐藏的行/单元格；
    //      遍历 cells[1..Math.min(cells.length - 1, 7)] 对应 day = 1..7，扫描可见 .item-box：
    //      课程名取首个可见 <p> 文本；遍历可见 .tch-name 提取可见 <span> 数组与兜底文本；
    //      读取紧邻可见 nextElementSibling（segDiv）：取 img[src*="item3.png"] 父级可见文本作 weekText、
    //      img[src*="item1.png"] 父级可见文本作 roomText（img 缺失时按含「周」的可见 <span> 与其余可见 <span> 兜底）。
    //
    // 移植改动（逐条对应 AUDIT.md）：
    //   1. 增加协议/主机校验、pathname 登录路径守卫（放行 ?loginFrom=portal）与可见密码框/登录表单守卫（含同源可见框架）；
    //   2. 彻底删去上游 2000ms setTimeout 人工等待、console.log 与 shiguangBridge* / notifyTaskCompletion 调用；
    //   3. 递归遍历多层同源可见 iframe/frame 查找 .time-table table 与学期下拉框，统一支持 tbody > tr 与直接 table > tr；
    //   4. 对行、单元格、.item-box、<p>、.tch-name、segDiv、<span> 与 <img> 均做隐藏链路过滤，防止隐藏敏感信息泄漏；
    //   5. 将周次、节次、教师/教室占位词清洗、分组去重合并、11 节表与 H3 顺推、学期推算全部下移至纯函数 parse.js；全部 ES5 语法。
    //
    // 本适配器不发起任何网络请求，不读取密码值、cookie 与本地存储，不修改页面节点，不外发任何数据。详见 AUDIT.md。
    var JW_HOST = 'jwc-publish2.jwc.nchu.edu.cn';
    var TEXT_LIMIT = 40;
    var REMARK_LIMIT = 60;
    var NODE_LIMIT = 100;
    var LOGIN_HINT = '请先登录南昌航空大学教务系统，进入课表查询页面并点击查询全部周后再点「提取课表」';
    var NOT_JW = '当前页面不是南昌航空大学教务系统页面。' + LOGIN_HINT;
    var ON_LOGIN = '当前是统一身份认证或教务系统登录页。请先登录，进入课表查询页面后再点「提取课表」';
    var NO_TABLE = '当前页面没有找到课表。' + LOGIN_HINT;
    var EMPTY_TABLE = '当前课表是空的：可能本学期还没排课，或尚未在页面上查询全部周的课表，请确认页面上能看到课表后再点「提取课表」';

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
                else if (tag !== 'SCRIPT' && tag !== 'STYLE' && isContainerVisible(kid, win, kid)) out += visibleText(kid, win);
            }
        }
        return out;
    }

    function isLoginPath(pathStr) {
        var path = String(pathStr || '').split('?')[0].toLowerCase();
        return /(^|\/)(sso(\.[a-z0-9]+)?|login(\.[a-z0-9]+)?|logintoxk|authserver|cas)(\/|$)/.test(path);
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
                } catch (e) { /* 跨域框架跳过 */ }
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

    function findScheduleInFrames(doc, win) {
        return findInFrames(doc, win, function (d, w) {
            if (!d.querySelectorAll) return null;
            var tables = d.querySelectorAll('.time-table table');
            for (var i = 0; i < tables.length; i++) {
                if (isContainerVisible(tables[i], w)) {
                    return { doc: d, win: w, table: tables[i] };
                }
            }
            return null;
        }, 0, []);
    }

    function isValidTermOption(val, txt, requireStrongMatch) {
        if (!val || /^(请选择|全部|all)$/i.test(val) || /^(请选择|全部)$/.test(txt)) return false;
        if (/^\d{4}-\d{4}([- ]?[123])?$/.test(val) || /^\d{4}-\d{4}/.test(txt)) return true;
        if (txt.indexOf('学年') >= 0 || txt.indexOf('学期') >= 0) return /\d{4}/.test(val + ' ' + txt);
        if (requireStrongMatch) return false;
        return /^[0-9A-Za-z][0-9A-Za-z_-]{3,23}$/.test(val);
    }

    // 遵循 defaultSelected / hasAttribute('selected') 规则读取下拉框选中项，避免把无默认属性的第 0 项当已选中
    function readSelectOption(select, requireStrongMatch) {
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
            var txt = limited(opt.text !== undefined ? opt.text : opt.textContent, TEXT_LIMIT);
            if (!isValidTermOption(val, txt, requireStrongMatch)) continue;
            items.push({
                el: opt,
                code: limited(val, TEXT_LIMIT),
                name: txt || limited(val, TEXT_LIMIT),
                isFirstRaw: i === 0
            });
        }
        if (!items.length) return null;

        for (i = 0; i < items.length; i++) {
            var switched = anyDefault
                ? (items[i].el.selected && !items[i].el.defaultSelected)
                : (items[i].el.selected && !items[i].isFirstRaw);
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

    function readTerm(doc, win) {
        if (!doc) return null;
        var byId = doc.getElementById ? doc.getElementById('xnxq01id') : null;
        if (byId && isContainerVisible(byId, win)) {
            var got = readSelectOption(byId, false);
            if (got) return got;
        }
        var selects = doc.getElementsByTagName ? doc.getElementsByTagName('select') : [];
        var i;
        for (i = 0; i < selects.length; i++) {
            if (!isContainerVisible(selects[i], win)) continue;
            var identity = String(selects[i].id || '') + ' ' + String(selects[i].name || '');
            if (/(xnxq|xq|term|semester)/i.test(identity)) {
                var got2 = readSelectOption(selects[i], false);
                if (got2) return got2;
            }
        }
        for (i = 0; i < selects.length; i++) {
            if (!isContainerVisible(selects[i], win)) continue;
            var got3 = readSelectOption(selects[i], true);
            if (got3) return got3;
        }
        return null;
    }

    function findTermInFrames(doc, win) {
        return findInFrames(doc, win, function (d, w) {
            return readTerm(d, w);
        }, 0, []);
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
        var i;
        for (i = 0; i < options.length; i++) {
            if (options[i].selected) return clean(options[i].value);
        }
        return options.length ? clean(options[0].value) : '';
    }

    function weekFiltered(doc) {
        var value = selectValue(doc, 'zc');
        return value !== null && /^[0-9]+$/.test(value) && parseInt(value, 10) > 0;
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

    function hasItemBox(node) {
        if (!node || !node.querySelectorAll) return false;
        return node.querySelectorAll('.item-box').length > 0;
    }

    function dayIndexOfHeaderCell(text) {
        var m = /(?:星期|周|礼拜)\s*([一二三四五六日天1-7])/.exec(clean(text));
        if (!m) return 0;
        var chars = '一二三四五六日天';
        var at = chars.indexOf(m[1]);
        if (at >= 0) return m[1] === '天' ? 7 : at + 1;
        return parseInt(m[1], 10);
    }

    function isHeaderRow(cells, row, win) {
        if (hasItemBox(row)) return false;
        for (var i = 0; i < cells.length; i++) {
            var t = clean(visibleText(cells[i], win));
            if (dayIndexOfHeaderCell(t) > 0) return true;
        }
        return false;
    }

    function labelOf(text) {
        var one = clean(text);
        if (!one) return '';
        var m = /\d+\s*[~～\-—]\s*\d+\s*小?节/.exec(one);
        if (m) return m[0];
        m = /[（(]\s*[\d,]+\s*小?节\s*[）)]/.exec(one);
        if (m) return m[0];
        m = /第?\s*[一二三四五六七八九十0-9]+\s*大?节/.exec(one);
        if (m) return m[0];
        return limited(one, 20);
    }

    function remarksOf(table, win) {
        if (!table) return '';
        var trs = collectTableRows(table);
        for (var r = 0; r < trs.length; r++) {
            if (hiddenChain(trs[r], 'TABLE') || !isContainerVisible(trs[r], win, table)) continue;
            var cells = directCellsOfRow(trs[r]);
            for (var c = 0; c < cells.length; c++) {
                if (hiddenChain(cells[c], 'TABLE') || !isContainerVisible(cells[c], win, table) || hasItemBox(cells[c])) continue;
                var text = clean(visibleText(cells[c], win));
                var at = text.indexOf('备注');
                if (at < 0) continue;
                var rest = clean(text.substring(at + 2).replace(/^[:：]/, ''));
                if (rest) return limited(rest, REMARK_LIMIT);
                if (c + 1 < cells.length && !hiddenChain(cells[c + 1], 'TABLE') &&
                    isContainerVisible(cells[c + 1], win, table) && !hasItemBox(cells[c + 1])) {
                    var next = clean(visibleText(cells[c + 1], win));
                    if (next) return limited(next, REMARK_LIMIT);
                }
                return '';
            }
        }
        return '';
    }

    function firstVisibleCourseName(itemBox, win) {
        var ps = itemBox.getElementsByTagName('p');
        for (var i = 0; i < ps.length; i++) {
            if (!isContainerVisible(ps[i], win, itemBox)) continue;
            var text = limited(visibleText(ps[i], win), NODE_LIMIT);
            if (text) return text;
        }
        return '';
    }

    function firstVisibleImgParent(segDiv, imgPattern, win) {
        var imgs = segDiv.getElementsByTagName('img');
        for (var i = 0; i < imgs.length; i++) {
            var src = attrOf(imgs[i], 'src');
            if (src.indexOf(imgPattern) < 0) continue;
            if (!isContainerVisible(imgs[i], win, segDiv)) continue;
            var parent = imgs[i].parentElement || imgs[i].parentNode;
            if (!parent || parent === segDiv || parent.nodeType !== 1) continue;
            if (!isContainerVisible(parent, win, segDiv)) continue;
            return { el: parent, text: limited(visibleText(parent, win), NODE_LIMIT) };
        }
        return null;
    }

    function extractSegFields(segDiv, win, itemBox) {
        if (!segDiv || segDiv.nodeType !== 1 || !isContainerVisible(segDiv, win, itemBox)) {
            return null;
        }
        var weekHit = firstVisibleImgParent(segDiv, 'item3.png', win);
        var roomHit = firstVisibleImgParent(segDiv, 'item1.png', win);
        var weekText = weekHit ? weekHit.text : '';
        var roomText = roomHit ? roomHit.text : '';
        var weekEl = weekHit ? weekHit.el : null;
        var roomEl = roomHit ? roomHit.el : null;

        if (!weekText || !roomText) {
            var spans = segDiv.getElementsByTagName('span');
            var visibleSpans = [];
            var i;
            for (i = 0; i < spans.length; i++) {
                if (!isContainerVisible(spans[i], win, segDiv)) continue;
                var txt = limited(visibleText(spans[i], win), NODE_LIMIT);
                if (txt) visibleSpans.push({ el: spans[i], text: txt });
            }
            if (!weekText) {
                for (i = 0; i < visibleSpans.length; i++) {
                    if (visibleSpans[i].el === roomEl) continue;
                    if (visibleSpans[i].text.indexOf('周') >= 0) {
                        weekText = visibleSpans[i].text;
                        weekEl = visibleSpans[i].el;
                        break;
                    }
                }
            }
            if (!roomText) {
                for (i = 0; i < visibleSpans.length; i++) {
                    if (visibleSpans[i].el === weekEl || visibleSpans[i].el === roomEl) continue;
                    roomText = visibleSpans[i].text;
                    break;
                }
            }
        }
        return { weekText: weekText, roomText: roomText };
    }

    function extractItemBox(itemBox, day, rowLabel, win, outItems) {
        if (!isContainerVisible(itemBox, win, itemBox.parentNode)) return;
        var name = firstVisibleCourseName(itemBox, win);
        var tchs = itemBox.querySelectorAll ? itemBox.querySelectorAll('.tch-name') : [];
        for (var t = 0; t < tchs.length; t++) {
            var tch = tchs[t];
            if (!isContainerVisible(tch, win, itemBox)) continue;
            var seg = extractSegFields(tch.nextElementSibling, win, itemBox);
            if (!seg) continue;
            var spanEls = tch.getElementsByTagName('span');
            var tchSpans = [];
            for (var s = 0; s < spanEls.length; s++) {
                if (!isContainerVisible(spanEls[s], win, tch)) continue;
                var sText = limited(visibleText(spanEls[s], win), NODE_LIMIT);
                if (sText) tchSpans.push(sText);
            }
            var tchText = limited(visibleText(tch, win), NODE_LIMIT);
            outItems.push({
                day: day,
                rowLabel: rowLabel,
                name: name,
                tchSpans: tchSpans,
                tchText: tchText,
                weekText: seg.weekText,
                roomText: seg.roomText
            });
        }
        if (tchs.length === 0 && name) {
            outItems.push({
                day: day,
                rowLabel: rowLabel,
                name: name,
                tchSpans: [],
                tchText: '',
                weekText: '',
                roomText: ''
            });
        }
    }

    function spanOfAttr(node, name) {
        var value = parseInt(attrOf(node, name), 10);
        return value >= 1 ? value : 1;
    }

    function extractTable(table, win) {
        var trs = collectTableRows(table);
        var items = [];
        var headerDays = {};
        var headerLabels = 0;
        var mergedCells = 0;
        var unmappedCells = 0;
        var hasHeader = false;

        for (var r = 0; r < trs.length; r++) {
            if (hiddenChain(trs[r], 'TABLE') || !isContainerVisible(trs[r], win, table)) continue;
            var cells = directCellsOfRow(trs[r]);
            if (!cells.length) continue;
            if (isHeaderRow(cells, trs[r], win)) {
                hasHeader = true;
                for (var hc = 0; hc < cells.length; hc++) {
                    if (hiddenChain(cells[hc], 'TABLE') || !isContainerVisible(cells[hc], win, table)) continue;
                    var hd = dayIndexOfHeaderCell(visibleText(cells[hc], win));
                    if (hd >= 1 && hd <= 7 && !headerDays[hd]) {
                        headerDays[hd] = true;
                        headerLabels++;
                    }
                }
                continue;
            }
            if (cells.length < 2) continue;

            var rowLabel = '';
            if (!hiddenChain(cells[0], 'TABLE') && isContainerVisible(cells[0], win, table)) {
                rowLabel = labelOf(visibleText(cells[0], win));
            }

            var maxDayCol = Math.min(cells.length - 1, 7);
            var i;
            for (i = 1; i <= maxDayCol; i++) {
                var cell = cells[i];
                if (hiddenChain(cell, 'TABLE') || !isContainerVisible(cell, win, table)) continue;
                var boxes = cell.querySelectorAll ? cell.querySelectorAll('.item-box') : [];
                if (!boxes.length) continue;
                var colSpan = spanOfAttr(cell, 'colspan');
                var visibleBoxes = 0;
                for (var b = 0; b < boxes.length; b++) {
                    if (isContainerVisible(boxes[b], win, cell)) visibleBoxes++;
                }
                if (visibleBoxes > 0 && colSpan > 1) mergedCells++;
                var endDay = Math.min(i + colSpan - 1, 7);
                for (var d = i; d <= endDay; d++) {
                    for (var b2 = 0; b2 < boxes.length; b2++) {
                        extractItemBox(boxes[b2], d, rowLabel, win, items);
                    }
                }
            }
            for (i = 8; i < cells.length; i++) {
                if (hiddenChain(cells[i], 'TABLE') || !isContainerVisible(cells[i], win, table)) continue;
                var extraBoxes = cells[i].querySelectorAll ? cells[i].querySelectorAll('.item-box') : [];
                for (var eb = 0; eb < extraBoxes.length; eb++) {
                    if (isContainerVisible(extraBoxes[eb], win, cells[i])) {
                        unmappedCells++;
                        break;
                    }
                }
            }
        }
        return {
            items: items,
            headerLabels: hasHeader ? headerLabels : 0,
            mergedCells: mergedCells,
            unmappedCells: unmappedCells
        };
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

    var extracted = extractTable(found.table, found.win || window);
    if (extracted.items.length === 0) throw new Error(EMPTY_TABLE);

    var term = readTerm(found.doc, found.win || window);
    if (!term) term = findTermInFrames(window.document, window);

    return JSON.stringify({
        now: todayIso(),
        term: term,
        filtered: weekFiltered(found.doc),
        headerLabels: extracted.headerLabels,
        mergedCells: extracted.mergedCells,
        unmappedCells: extracted.unmappedCells,
        remarks: remarksOf(found.table, found.win || window),
        items: extracted.items
    });
})()
