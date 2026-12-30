(function () {
    // 广东松山职业技术学院 教务适配器 —— 强智教务系统（学生端 /jsxsd/）。
    // 移植自 shiguang_warehouse 的 GDSSPT/gdsspt.js（MIT，上游作者 mikabuka114514）
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse
    // 上游快照 6e802a4（2026-12-28）；本校脚本提交 ea2a8fd。表格摆放与拆课程块的代码沿用已审计的 gzpyp。
    //
    // 请求（全部本校主机的相对路径）：
    //   GET  /jsxsd/xskb/xskb_list.do   当前页找不到学期下拉框时用（教务默认学期）
    //   POST /jsxsd/xskb/xskb_list.do   xnxq01id=…&zc=（空），整学期课表；kbjcmsid 有值才带
    //   POST /jsxsd/jxzl/jxzl_query     xnxq01id=…，教学周历
    //
    // 移植改动（逐条对得上 AUDIT.md）：
    //   ① 不弹窗选学期；学期取服务端渲染的选中项（滤掉空值占位项）；
    //   ② 课表只交拆好的课程字段（课名、教师、周次节次原文、教室、教学楼、行首节次、星期），不交单元格原文；
    //   ③ 课名取第一个没有 title、name 为空的 font；没有才取直接文字和链接文字；
    //   ④ 二维码框不读；每格只取一个课程明细；明细带星期编号时以它为准；
    //   ⑤ 整学期请求失败时退回手上那张课表并提醒；回来的页面仍停在某一周时提醒；
    //   ⑥ 不保存、不跳转、不提示框；页面只读。
    var JW_HOST = 'jwc.gdsspt.edu.cn';
    var SCHEDULE_PATH = '/jsxsd/xskb/xskb_list.do';
    var CALENDAR_PATH = '/jsxsd/jxzl/jxzl_query';
    var LOGIN_HINT = '请先通过统一身份认证登录教务系统，打开「课表查询」，确认能看到课表再点提取';
    var REQUEST_MS = 8000;
    var TOTAL_MS = 20000;
    var TERM_CODE = /^\d{4}-\d{4}-\d$/;
    var TEACHER_TITLES = ['老师', '教师', '任课教师'];
    var ROOM_TITLES = ['教室', '上课地点'];
    var WEEK_TITLES = ['周次(节次)', '周次', '节次'];
    var FIELD_TITLES = ['老师', '教师', '任课教师', '周次(节次)', '周次', '节次', '教室', '上课地点', '教学楼',
        '校区', '学分', '学时', '课程属性', '考核方式'];
    var MODE_TAG = /^(线上|线下|混合)教学$/;
    var LINK_ACTION = /^[\[【(（]?(查看|详情|评教|更多|课程大纲|大纲|查看详情|课程详情)[\]】)）]?$/;
    // 整个括起来的说明（(必修) 之类）不能单独当课名
    var BRACKETED = /^[（(][^（）()]*[）)]$/;
    var WEEKDAY_NAME = /^(星期|周|礼拜)?([一二三四五六日天])$/;

    function clean(value) {
        if (value === null || value === undefined) return '';
        return String(value).replace(/\s+/g, ' ').trim();
    }

    function pad2(n) {
        return (n < 10 ? '0' : '') + n;
    }

    // 提取时刻（本地日期）。不能用 toISOString：北京时间早上 8 点前它会退到前一天。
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
        return (' ' + String(node.className || '').replace(/\s+/g, ' ') + ' ').indexOf(' ' + name + ' ') >= 0;
    }

    function htmlDoc(html) {
        return new DOMParser().parseFromString(html, 'text/html');
    }

    function tableById(doc, ids) {
        for (var i = 0; i < ids.length; i++) {
            var t = doc.getElementById(ids[i]);
            if (t) return t;
        }
        return null;
    }

    function directCells(tr) {
        var out = [];
        var kids = tr.children || [];
        for (var i = 0; i < kids.length; i++) {
            var tag = tagOf(kids[i]);
            if (tag === 'TD' || tag === 'TH') out.push(kids[i]);
        }
        return out;
    }

    // 隐藏判断：属性或内联样式隐藏；有布局的页面（当前页、同源 iframe）再看渲染结果
    function hiddenByAttr(el) {
        for (var node = el; node && node.nodeType === 1; node = node.parentNode) {
            if (node.hasAttribute('hidden') || attrOf(node, 'aria-hidden') === 'true') return true;
            var style = attrOf(node, 'style').replace(/\s+/g, '').toLowerCase();
            if (style.indexOf('display:none') >= 0 || style.indexOf('visibility:hidden') >= 0) return true;
        }
        return false;
    }

    function visibleEl(el) {
        if (hiddenByAttr(el)) return false;
        var view = el.ownerDocument && el.ownerDocument.defaultView;
        if (view && (el.getClientRects().length === 0 || view.getComputedStyle(el).visibility === 'hidden')) return false;
        return true;
    }

    function visiblePassword(doc) {
        var inputs = doc.getElementsByTagName('input');
        for (var i = 0; i < inputs.length; i++) {
            if (String(inputs[i].type || '').toLowerCase() === 'password' && visibleEl(inputs[i])) return true;
        }
        return false;
    }

    // 当前页 + 可见的同源 iframe / frame（最多 3 层；只收本校主机的文档，跨域读不到就跳过）
    function liveDocs() {
        var out = [];
        function walk(doc, depth) {
            out.push(doc);
            if (depth >= 3) return;
            var frames = doc.querySelectorAll('iframe, frame');
            for (var i = 0; i < frames.length; i++) {
                if (!visibleEl(frames[i])) continue;
                try {
                    var d = frames[i].contentDocument;
                    if (d && d.location && String(d.location.hostname).toLowerCase() === JW_HOST) walk(d, depth + 1);
                } catch (e) {
                    // 跨域框架：不读
                }
            }
        }
        walk(document, 0);
        return out;
    }

    // 本校统一身份认证登录后落在 '/'，所以不按路径拦，只认看得见的密码框（隐藏的改密弹窗不算）
    function loginHint(docs) {
        if (String(window.location.hostname || '').toLowerCase() !== JW_HOST) {
            return '当前打开的不是广东松山职业技术学院教务系统。请先通过统一身份认证登录，进入教务主页后再点提取';
        }
        for (var i = 0; i < docs.length; i++) {
            if (visiblePassword(docs[i])) return '当前页面有登录框，像是登录页。' + LOGIN_HINT;
        }
        return '';
    }

    function selectedOption(select) {
        var opts = select.getElementsByTagName('option');
        for (var i = 0; i < opts.length; i++) {
            if (opts[i].hasAttribute('selected')) return opts[i];
        }
        return null;
    }

    // 学年学期：服务端渲染的选中项（selected 属性）；没有时用浏览器当前选中项并标记让人核对。空值占位项不算
    function readTerm(doc) {
        var select = doc.getElementById('xnxq01id');
        if (!select) return null;
        var all = select.getElementsByTagName('option');
        var opts = [];
        for (var i = 0; i < all.length; i++) {
            if (clean(all[i].value)) opts.push(all[i]);
        }
        var marked = null;
        for (i = 0; i < opts.length && !marked; i++) {
            if (opts[i].hasAttribute('selected')) marked = opts[i];
        }
        var shown = select.options[select.selectedIndex];
        var opt = marked || (shown && clean(shown.value) ? shown : opts[0]);
        var code = clean(opt && opt.value);
        if (!TERM_CODE.test(code)) throw new Error('找不到当前学期。' + LOGIN_HINT);
        var term = { code: code, label: clean(opt.textContent) };
        if (!marked) term.guessed = true;
        return term;
    }

    // 页面停在某一周时返回周次，整学期返回 0
    function weekOf(doc) {
        var select = doc.getElementById('zc');
        var opt = select ? selectedOption(select) : null;
        var n = parseInt(opt ? opt.value : '', 10);
        return n > 0 ? n : 0;
    }

    function readMode(doc) {
        var select = doc.getElementById('kbjcmsid');
        if (!select) return '';
        var opt = selectedOption(select);
        return clean(opt ? opt.value : select.value);
    }

    // 眼前带课表表格的页面优先；只有学期下拉框也用它，不改导默认学期
    function findTermDoc(docs) {
        var marks = ['timetable', 'kbjcmsid', 'xnxq01id'];
        for (var m = 0; m < marks.length; m++) {
            for (var i = 0; i < docs.length; i++) {
                if (docs[i].getElementById('xnxq01id') && docs[i].getElementById(marks[m])) return docs[i];
            }
        }
        return null;
    }

    // 带 8 秒超时；超时计时一直管到正文读完（response.text() 也在计时内）
    function request(method, path, body, deadline) {
        var left = deadline - new Date().getTime();
        if (left <= 0) return Promise.reject(new Error('教务系统响应太慢，超过 20 秒仍未完成，请稍后重试'));
        var ms = Math.min(REQUEST_MS, left);
        var controller = typeof AbortController === 'function' ? new AbortController() : null;
        var init = { method: method, credentials: 'same-origin' };
        if (body !== null) {
            init.headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
            init.body = body;
        }
        if (controller) init.signal = controller.signal;
        return new Promise(function (resolve, reject) {
            var timer = setTimeout(function () {
                if (controller) controller.abort();
                reject(new Error(ms < REQUEST_MS ? '教务系统响应太慢，超过 20 秒仍未完成，请稍后重试' :
                    '教务系统响应超时（超过 8 秒）：' + LOGIN_HINT));
            }, ms);
            fetch(path, init).then(function (response) {
                if (response.status === 401 || response.status === 403) {
                    throw new Error('教务系统拒绝访问（' + response.status + '）：' + LOGIN_HINT);
                }
                if (response.status < 200 || response.status >= 300) {
                    throw new Error('教务系统返回错误（代码 ' + response.status + '）：' + LOGIN_HINT);
                }
                return response.text().then(null, function () {
                    throw new Error('教务系统的页面没有传完就断开了，请检查校园网 / VPN 后重试');
                });
            }, function () {
                throw new Error('连不上教务系统：可能是登录已失效，或没连校园网 / VPN。' + LOGIN_HINT);
            }).then(function (text) {
                clearTimeout(timer);
                resolve(text);
            }, function (err) {
                clearTimeout(timer);
                reject(err);
            });
        });
    }

    // ==== 字段取文字（批次四十六统一实现，各件逐字相同；改动请改 .test/port-batch46/field-text.js 后同步）====
    // fieldText(node, true)：周次、节次，换行算逗号；断在标点、连接号、方括号旁或「周」「节」「(单)」前面时直接接上
    // fieldText(node)：课名、老师、教室，换行算空格
    // 字段内部的隐藏元素不取；字段自己隐藏不隐藏由调用方决定
    function fieldText(node, isTime) {
        function hidden(el) {
            if (/^(?:SCRIPT|STYLE|TEMPLATE)$/i.test(el.tagName) || el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') return true;
            return /display:none|visibility:hidden/.test(String(el.getAttribute('style') || '').replace(/\s+/g, '').toLowerCase());
        }
        function walk(el) {
            var out = '';
            var kids = el.childNodes;
            for (var i = 0; i < kids.length; i++) {
                if (kids[i].nodeType === 3) out += String(kids[i].nodeValue).replace(/\s+/g, ' ');
                else if (kids[i].nodeType === 1 && !hidden(kids[i])) out += /^BR$/i.test(kids[i].tagName) ? '\n' : walk(kids[i]);
            }
            return out;
        }
        var text = walk(node).replace(/\u00A0/g, ' ').replace(/ *\n[ \n]*/g, '\n').replace(/^[ \n]+|[ \n]+$/g, '');
        if (isTime) {
            text = text.replace(/([(\uFF08])\n/g, '$1').replace(/([(\uFF08] *[单双]?周?)\n(?= *[单双周)\uFF09])/g, '$1').replace(/([:\uFF1A\[\u3010\uFF3B(\uFF08,\uFF0C\u3001;\uFF1B\-~\uFF5E\u2010-\u2015\u2212\uFF0D第至到])\n/g, '$1')
                .replace(/\n(?=[\]\u3011\uFF3D)\uFF09,\uFF0C\u3001;\uFF1B\-~\uFF5E\u2010-\u2015\u2212\uFF0D至到节]|周(?![一二三四五六日天])|[(\uFF08] *(?:周|[单双]周? *[)\uFF09](?! *第? *[0-9])))/g, '')
                .replace(/([\]\u3011\uFF3D])\n/g, '$1 ')
                .replace(/\n/g, ',');
        }
        return text.replace(/\s+/g, ' ').replace(/^ | $/g, '');
    }
    // ==== 字段取文字结束 ====

    // 把课程块按文档顺序铺开再分块：任何文本节点里出现 5 个以上短横线就另起一块。注释、脚本、二维码框不读。
    // 课名候选分三类：font（本校上游：首个没有 title、name 为空的 font）、直接文字、链接文字，按这个先后取
    function unitsOf(root) {
        var units = [];
        var cur = null;
        var open = false;
        function next() {
            cur = { names: [], texts: [], links: [], fonts: [] };
            units.push(cur);
            open = false;
        }
        // into：'' 直接层；'font' / 'a' 在某个课名候选里面；'off' 里面什么都不算课名
        function visit(node, direct, into) {
            var kids = node.childNodes;
            for (var i = 0; i < kids.length; i++) {
                var k = kids[i];
                if (k.nodeType === 3) {
                    var parts = String(k.nodeValue || '').split(/-{5,}/);
                    for (var p = 0; p < parts.length; p++) {
                        if (p > 0) next();
                        if (direct && clean(parts[p])) cur.texts.push(clean(parts[p]));
                        if ((into === 'font' || into === 'a') && (open || clean(parts[p]))) {
                            var list = into === 'font' ? cur.names : cur.links;
                            if (!open) list.push('');
                            list[list.length - 1] += parts[p];
                            open = true;
                        }
                    }
                } else if (k.nodeType === 1) {
                    var tag = tagOf(k);
                    var title = tag === 'FONT' ? clean(attrOf(k, 'title')) : '';
                    var text = clean(k.textContent);
                    if (tag === 'SCRIPT' || tag === 'STYLE' || hasClass(k, 'item-box')) continue;
                    // 操作链接和「线上教学」一类标签整个略过，不打断两边的课名文字
                    if (!title && ((tag === 'A' && LINK_ACTION.test(text)) || (/^(A|FONT|SPAN)$/.test(tag) && MODE_TAG.test(text)))) continue;
                    if (FIELD_TITLES.indexOf(title) >= 0) {
                        cur.fonts.push({ title: title, text: fieldText(k, WEEK_TITLES.indexOf(title) >= 0) });
                        open = false;
                    } else if (tag === 'FONT' && (title || attrOf(k, 'name'))) {
                        visit(k, false, 'off');
                    } else if ((tag === 'FONT' && into !== 'font' && into !== 'off') || (tag === 'A' && !into)) {
                        open = false;
                        visit(k, false, tag === 'FONT' ? 'font' : 'a');
                        open = false;
                    } else {
                        visit(k, false, into);
                    }
                }
            }
        }
        next();
        visit(root, true, '');
        return units;
    }

    function fieldTexts(fonts, titles) {
        var out = [];
        for (var i = 0; i < fonts.length; i++) {
            if (titles.indexOf(fonts[i].title) >= 0 && fonts[i].text) out.push(fonts[i].text);
        }
        return out;
    }

    function nameOf(unit) {
        var all = unit.names.concat(unit.texts, unit.links).map(clean);
        for (var i = 0; i < all.length; i++) {
            if (all[i] && !BRACKETED.test(all[i])) return all[i];
        }
        return '';
    }

    function blockOf(unit, day, label) {
        var name = nameOf(unit);
        var teachers = fieldTexts(unit.fonts, TEACHER_TITLES).map(function (t) {
            return t.replace(/^(任课教师|授课教师|教师|老师)\s*[:：]\s*/, '');
        });
        var rooms = fieldTexts(unit.fonts, ROOM_TITLES);
        var weeks = fieldTexts(unit.fonts, WEEK_TITLES);
        if (!name && !weeks.length) return null;
        return {
            day: day,
            name: name,
            teachers: teachers,
            weekText: weeks.length ? weeks[0] : '',
            rooms: rooms,
            buildings: fieldTexts(unit.fonts, ['教学楼']),
            label: label
        };
    }

    function dayOfId(el) {
        var m = /-([1-7])-2$/.exec(attrOf(el, 'id'));
        return m ? Number(m[1]) : 0;
    }

    // 一格只取一个课程明细（本校上游）：带星期编号的优先，其次第一个有文字的。
    // 没有 kbcontent 时，只有出现周次字段才把整格当一块（学号姓名等普通格子不读）
    function courseRoots(cell) {
        var roots = [];
        var divs = cell.getElementsByTagName('div');
        for (var i = 0; i < divs.length; i++) {
            if (hasClass(divs[i], 'kbcontent')) roots.push(divs[i]);
        }
        if (roots.length > 1) {
            var numbered = roots.filter(dayOfId);
            var written = roots.filter(function (el) { return clean(el.textContent) !== ''; });
            return [numbered[0] || written[0] || roots[0]];
        }
        var fonts = cell.getElementsByTagName('font');
        for (var f = 0; !roots.length && f < fonts.length; f++) {
            if (WEEK_TITLES.indexOf(clean(attrOf(fonts[f], 'title'))) >= 0) roots.push(cell);
        }
        return roots;
    }

    function blocksOfCell(cell, day, label, out) {
        var roots = courseRoots(cell);
        for (var r = 0; r < roots.length; r++) {
            var units = unitsOf(roots[r]);
            for (var u = 0; u < units.length; u++) {
                var b = blockOf(units[u], day, label);
                if (b) out.push(b);
            }
        }
    }

    // 行头里的「第 x 节」（第1-2节、第1节-第4节、第1-4,7-8节）
    function labelOf(cells) {
        for (var i = 0; i < cells.length; i++) {
            var m = /第\d{1,4}节?(?:[-–—－~～至到,，、]第?\d{1,4}节?)*/.exec(clean(cells[i].el.textContent).replace(/ /g, ''));
            if (m && /节/.test(m[0])) return m[0];
        }
        return '';
    }

    // 这一行 / 格在页面上不显示：hidden 属性或内联 display:none（只查到表格为止，整张表藏在页签里不算）
    function notShown(el, table) {
        for (var node = el; node && node !== table; node = node.parentNode) {
            if (node.hasAttribute('hidden') || /display:none/.test(attrOf(node, 'style').replace(/\s+/g, '').toLowerCase())) return true;
        }
        return false;
    }

    // 把表格按页面显示摆成网格：每个格子记下起始列号与跨列数；跨行的格子记进下面几行被它占住的列；width 是该行总列数
    function gridOf(table) {
        var rows = [];
        var taken = [];
        var all = table.getElementsByTagName('tr');
        var trs = [];
        for (var t = 0; t < all.length; t++) {
            var owner = all[t].parentNode;
            while (owner && tagOf(owner) !== 'TABLE') owner = owner.parentNode;
            if (owner === table && !notShown(all[t], table)) trs.push(all[t]);
        }
        for (var y = 0; y < trs.length; y++) {
            var cells = directCells(trs[y]).filter(function (cell) { return !notShown(cell, table); });
            // 跨行不出所在行组；rowspan="0" 跨到行组末尾
            var below = 0;
            while (y + below + 1 < trs.length && trs[y + below + 1].parentNode === trs[y].parentNode) below++;
            var row = { cells: [], carried: taken[y] || [], width: 0 };
            row.carried.forEach(function () { row.width++; });
            var col = 0;
            for (var i = 0; i < cells.length; i++) {
                while (row.carried[col]) col++;
                var item = { el: cells[i], col: col, wide: cells[i].colSpan || 1, head: false };
                row.cells.push(item);
                row.width += item.wide;
                var down = parseInt(attrOf(cells[i], 'rowspan'), 10) === 0 ? below : Math.min((cells[i].rowSpan || 1) - 1, below);
                for (var d = 1; d <= down; d++) {
                    if (!taken[y + d]) taken[y + d] = [];
                    for (var w = 0; w < item.wide; w++) taken[y + d][col + w] = item;
                }
                col += item.wide;
            }
            rows.push(row);
        }
        return rows;
    }

    // 行头：不带课程内容，并且是 th、写着字（星期格子只会是空的或课程），或落在行头位置上的空格子
    function isHeadCell(cell, inMargin) {
        if (courseRoots(cell).length) return false;
        return tagOf(cell) === 'TH' || inMargin || clean(cell.textContent) !== '';
    }

    // 星期表头：至少 5 天的那一行。map 是列号 → 星期几（跨几列就登记几列），first / end 是星期区域的起止列
    function weekdayColumns(rows) {
        for (var r = 0; r < rows.length; r++) {
            var map = {};
            var remarks = {};
            var days = [];
            var first = -1;
            var end = 0;
            var bare = false;
            var other = false;
            rows[r].cells.forEach(function (c) {
                // 去掉括号说明、日期、「第N周」后，整格剩下星期名才算
                var text = fieldText(c.el).replace(/[（(\[【][^（）()\[\]【】]*[）)\]】]/g, '')
                    .replace(/(\d{4}\s*[-\/.年]\s*)?\d{1,2}\s*[-\/.月]\s*\d{1,2}\s*日?/g, '')
                    .replace(/第\s*\d{1,2}\s*周/g, '').replace(/[\s,，]/g, '');
                var m = courseRoots(c.el).length ? null : WEEKDAY_NAME.exec(text);
                if (!m) {
                    for (var n = 0; /^备注/.test(text) && n < c.wide; n++) remarks[c.col + n] = true;
                    if (text && !/^(节次|时间|节|备注|午别|时段|课节|周次|星期)/.test(text)) other = true;
                    return;
                }
                if (!m[1]) bare = true;
                var day = Math.min('一二三四五六日天'.indexOf(m[2]) + 1, 7);
                for (var w = 0; w < c.wide; w++) map[c.col + w] = day;
                if (days.indexOf(day) < 0) days.push(day);
                if (first < 0) first = c.col;
                end = c.col + c.wide;
            });
            // 只写一个字（「一」「日」）时，整行都得像表头才认
            if (days.length >= 5 && !(bare && other)) return { map: map, remarks: remarks, first: first, end: end, width: rows[r].width };
        }
        return null;
    }

    // 课表：rows 每行 { blocks: [...] }（行头不交出去）；unsure 表示有行认不准星期从哪一格开始；
    // outside 是算不出星期几的课名（不在备注列、备注行里的同时记 unsure），floating 是一格横跨 5 天及以上（没有固定星期）的课名，spanned 是横跨多天的课名
    function scheduleRows(table) {
        var rows = gridOf(table);
        var header = weekdayColumns(rows);
        // 开头的空格子算不算行头：按行宽算行头占几列（行宽减星期列数，没有表头按七天）。
        // 超出表头行头宽度的部分，要求末格确实是课才认，否则分不清多出来的是行头还是行末空列
        function inMargin(row, col) {
            var base = header ? header.first : 0;
            var spare = row.width - (header ? header.width - base : 7);
            var last = row.cells[row.cells.length - 1];
            return col < spare && (col < (base || 1) || courseRoots(last.el).length > 0);
        }
        // 行不比表头宽时，星期一那一列起的格子就是星期格，里面写着别的字也不当行头
        function inDays(row, c) {
            return header && header.first > 0 && c.col >= header.first && row.width <= header.width && tagOf(c.el) !== 'TH';
        }
        var out = [];
        var unsure = false;
        var outside = [];
        var spanned = [];
        var floating = [];
        var daysWide = header ? header.end - header.first : 7;
        rows.forEach(function (row) {
            var left = 0;
            var i = 0;
            function skipCarried() {
                while (row.carried[left] && row.carried[left].head) left++;
            }
            skipCarried();
            while (i < row.cells.length && !inDays(row, row.cells[i]) && isHeadCell(row.cells[i].el, inMargin(row, row.cells[i].col))) {
                row.cells[i].head = true;
                left = row.cells[i].col + row.cells[i].wide;
                i++;
                skipCarried();
            }
            var rest = row.cells.slice(i);
            var label = labelOf(row.cells.slice(0, i).concat(row.carried.filter(function (c) { return c && c.head; })));
            var last = -1;
            rest.forEach(function (c) {
                if (courseRoots(c.el).length) last = c.col;
            });
            if (last < 0) return;
            // shift：表头列号与本行列号之差；null 表示对不上表头，从 left 起依次当周一到周日
            var shift = null;
            var sure = false;
            // 没有星期表头时无从核对，一律提醒
            if (header) {
                // 表头缺左上角时，行比表头宽几列，行头就占几列
                var pad = header.first ? 0 : row.width - header.width;
                // 行比表头宽说明多出了行头格或空列，列号对不上
                sure = left === header.first + pad && row.width - pad <= header.width;
                if (sure) shift = pad;
            }
            // 「备注」行里的内容不属于任何一天
            var remarkRow = /^备注/.test(clean(row.cells[0].el.textContent));
            // 明细自带星期编号的格子不靠列号；只有还有靠列号的课时才提醒核对
            var guessing = rest.some(function (c) {
                var roots = courseRoots(c.el);
                return roots.length > 0 && !dayOfId(roots[0]) && clean(roots[0].textContent) !== '';
            });
            if (!sure && !remarkRow) {
                if (guessing) unsure = true;
                // 有课落到星期日右边，说明行头少认了一格；右移会把前面的课挤出去时就不是这种情况
                var moved = last - Math.max(7, daysWide) + 1;
                if (moved > left && !rest.some(function (c) { return c.col < moved && courseRoots(c.el).length; })) left = moved;
            }
            // 某一列是星期几；0 表示不在星期列里
            function dayAt(col) {
                if (remarkRow) return 0;
                if (shift !== null) return header.map[col - shift] || 0;
                // 认不准的行从起点依次排：有表头按表头的星期顺序，超出表头或没有表头按周一起
                var day = (header && header.map[header.first + col - left]) || col - left + 1;
                return day >= 1 && day <= 7 ? day : 0;
            }
            var blocks = [];
            rest.forEach(function (c) {
                if (!courseRoots(c.el).length) return;
                var days = [];
                var own = dayOfId(courseRoots(c.el)[0]);
                if (own) days.push(own);
                for (var w = 0; !own && w < c.wide; w++) {
                    var day = dayAt(c.col + w);
                    if (day && days.indexOf(day) < 0) days.push(day);
                }
                var found = [];
                blocksOfCell(c.el, days[0] || 0, label, found);
                found.forEach(function (b) {
                    if (!days.length) {
                        outside.push(b.name);
                        if (!remarkRow && !(shift !== null && header.remarks[c.col - shift])) unsure = true;
                        return;
                    }
                    if (days.length >= 5) { floating.push(b.name); return; }
                    if (days.length > 1) spanned.push(b.name);
                    days.forEach(function (d) {
                        blocks.push({ day: d, name: b.name, teachers: b.teachers, weekText: b.weekText, rooms: b.rooms, buildings: b.buildings, label: b.label });
                    });
                });
            });
            if (blocks.length) out.push({ blocks: blocks });
        });
        return { rows: out, unsure: unsure, outside: outside, floating: floating, spanned: spanned };
    }

    // 元素里的文字，链接、导航、下拉框、多行输入框和隐藏内容除外
    function plainText(el) {
        var out = '';
        var kids = el.childNodes;
        for (var i = 0; i < kids.length; i++) {
            var k = kids[i];
            if (k.nodeType === 3) out += k.nodeValue;
            else if (k.nodeType === 1 && !/^(A|NAV|SELECT|TEXTAREA|SCRIPT|STYLE)$/.test(tagOf(k)) && !hiddenByAttr(k)) out += plainText(k);
        }
        return out;
    }

    function skippedTitle(el) {
        for (var node = el; node && node.nodeType === 1; node = node.parentNode) {
            if (/^(A|NAV|SELECT|TEXTAREA)$/.test(tagOf(node))) return true;
        }
        return hiddenByAttr(el);
    }

    // 周历标题写明的学期代码（可能不止一处）：只看页面标题、标题标签、表格的 caption、
    // 紧挨表格前面的居中元素。逐个元素单独匹配，要同时写着「周历」一类字样和学期
    function titleTerms(doc, table) {
        var texts = [doc.title];
        var els = Array.prototype.slice.call(doc.querySelectorAll('h1, h2, h3, h4, h5, h6'));
        if (table.caption) els.push(table.caption);
        var prev = table.previousElementSibling;
        if (prev && /^(CENTER|FONT|STRONG|B)$/.test(tagOf(prev))) {
            var inner = Array.prototype.slice.call(prev.querySelectorAll('font, strong, b'));
            els = els.concat(inner);
            // 里面并排着几个元素时，不把它们的文字拼起来认
            var parts = Array.prototype.filter.call(prev.children, function (c) { return tagOf(c) !== 'BR'; });
            if (parts.length <= 1) els.push(prev);
        }
        for (var i = 0; i < els.length; i++) {
            if (!skippedTitle(els[i])) texts.push(plainText(els[i]));
        }
        var out = [];
        for (var t = 0; t < texts.length; t++) {
            var text = String(texts[t]).replace(/\s+/g, '');
            if (!/周历|校历|教学历|教学进程表/.test(text)) continue;
            var re = /(\d{4})[-－–—](\d{4})(?:学年第?(?:([123一二三])|([上下]))学期|[-－–—]([123])(?!\d))/g;
            var m = re.exec(text);
            while (m) {
                var no = m[5] || (m[4] ? (m[4] === '上' ? 1 : 2) : '一二三'.indexOf(m[3]) + 1 || m[3]);
                out.push(m[1] + '-' + m[2] + '-' + no);
                m = re.exec(text);
            }
        }
        return out;
    }

    // 首列周次：「1」「第18周」「19(考试)」「1 九月」「第一周」→ 数字文字；不是周次交空
    function weekNoOf(text) {
        var m = /^(?:第\s*)?(\d{1,2})(?![\d年月日.:：\/\-—])/.exec(text);
        if (m) return m[1];
        var cn = /^第\s*([一二三四五六七八九]?)(十?)([一二三四五六七八九]?)\s*周/.exec(text);
        if (!cn || !(cn[1] || cn[2] || cn[3])) return '';
        var digit = function (c) { return c ? '一二三四五六七八九'.indexOf(c) + 1 : 0; };
        return String(cn[2] ? (digit(cn[1]) || 1) * 10 + digit(cn[3]) : digit(cn[1] || cn[3]));
    }

    // 教学周历：每行只交首列的周次数字与各格 title 里匹配到的日期；认不出表格返回 null
    function calendarRowsOf(doc) {
        var table = tableById(doc, ['kbtable', 'timetable']);
        if (!table) return null;
        var rows = [];
        var trs = table.getElementsByTagName('tr');
        for (var r = 0; r < trs.length; r++) {
            var cells = directCells(trs[r]);
            if (!cells.length) continue;
            var dates = [];
            for (var c = 0; c < cells.length; c++) {
                var m = /\d{4}年\d{1,2}月\d{1,2}日?|^\d{4}-\d{1,2}-\d{1,2}$/.exec(clean(attrOf(cells[c], 'title')));
                if (m) dates.push(m[0]);
            }
            rows.push({ first: weekNoOf(clean(cells[0].textContent)), dates: dates });
        }
        var result = { rows: rows };
        var terms = titleTerms(doc, table);
        if (terms.length) result.terms = terms;
        return result;
    }

    function calendarOf(term, deadline) {
        return request('POST', CALENDAR_PATH, 'xnxq01id=' + encodeURIComponent(term.code), deadline).then(function (text) {
            return calendarRowsOf(htmlDoc(text));
        }, function () {
            return null;
        });
    }

    function pageUrlOf() {
        var loc = window.location;
        return String(loc.protocol) + '//' + String(loc.host) + String(loc.pathname).split(';')[0];
    }

    // 整学期请求失败时，手上这张课表里有课就用它（可能只是一周），没有才把错误抛出去
    function fallback(doc, error) {
        var table = tableById(doc, ['timetable', 'kbtable']);
        var found = table ? scheduleRows(table) : null;
        if (!found || !found.rows.length) throw error;
        return { found: found, week: weekOf(doc) || -1 };
    }

    function run() {
        var docs = liveDocs();
        var hint = loginHint(docs);
        if (hint) return Promise.reject(new Error(hint));

        var deadline = new Date().getTime() + TOTAL_MS;
        var found = findTermDoc(docs);
        var ready = found ? Promise.resolve(found) : request('GET', SCHEDULE_PATH, null, deadline).then(function (html) {
            return htmlDoc(html);
        });
        return ready.then(function (doc) {
            var term = readTerm(doc);
            if (!term) throw new Error('找不到学年学期：课表页没有「学年学期」下拉框。' + LOGIN_HINT);
            var mode = readMode(doc);
            var body = 'xnxq01id=' + encodeURIComponent(term.code) + '&zc=' +
                (mode ? '&kbjcmsid=' + encodeURIComponent(mode) : '');
            return request('POST', SCHEDULE_PATH, body, deadline).then(function (html) {
                var page = htmlDoc(html);
                var table = tableById(page, ['timetable', 'kbtable']);
                if (!table) throw new Error('没认出课表表格：可能登录状态已失效，或课表页结构已更新。' + LOGIN_HINT);
                return { found: scheduleRows(table), week: weekOf(page) };
            }).then(null, function (error) {
                return fallback(doc, error);
            }).then(function (got) {
                var found = got.found;
                if (found.rows.length === 0 && found.outside.length === 0 && found.floating.length === 0) {
                    throw new Error('「' + term.label + '」没有课表：这个学期没有排课，或学期选择不对。请在课表页确认学期后重试');
                }
                return calendarOf(term, deadline).then(function (calendar) {
                    var result = {
                        source: 'qz-jsxsd',
                        pageUrl: pageUrlOf(),
                        now: todayIso(),
                        term: term,
                        rows: found.rows,
                        calendar: calendar
                    };
                    if (got.week) result.weekOnly = got.week;
                    if (found.unsure) result.dayUnsure = true;
                    if (found.outside.length) result.outside = found.outside;
                    if (found.floating.length) result.floating = found.floating;
                    if (found.spanned.length) result.spanned = found.spanned;
                    return JSON.stringify(result);
                });
            });
        });
    }

    return run();
})()
