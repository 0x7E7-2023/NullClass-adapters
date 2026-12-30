(function () {
    // 江西水利电力大学 教务适配器 —— 强智科技「教务管理系统」新版界面（学生端 /jsxsd/）。
    // 移植自 shiguang_warehouse 的 JUWP/juwp.js（MIT，上游作者 江西水利电力大学校学生会）
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse
    // 上游 resources/JUWP/adapters.yaml：JUWP_01「江西水利电力大学教务系统」（统一身份认证入口 https://jiaowu.juwp.edu.cn:81/sso.jsp），
    //   JUWP_02「江西水利电力大学教务系统(直连登录)」（http://jiaowu.juwp.edu.cn:8080/jsxsd/），两条都是同一份 juwp.js。
    // 上游快照 6e802a4（2026-12-28）；juwp.js 最后一次修改 d871ad1。
    //
    // 平台判据按脚本**实际请求的接口路径**（与上游 URL_SEMESTER / URL_COURSE 一致），不按注释：
    //   GET  /jsxsd/xskb/xskb_list.do?viweType=0                    课表页（默认学期；上游 fetchSemesterList 的首选来源）
    //   GET  /jsxsd/xskb/xskb_list.do?viweType=0&xnxq01id=<学期>     指定学期的课表页（table.qz-weeklyTable，课程详情在 tooltip 里）
    //   GET  /jsxsd/jxzl/jxzl_query                                  教学周历页（学期下拉框兜底来源）
    //   POST /jsxsd/jxzl/jxzl_query   请求体只有 xnxq01id=<学期>       教学周历（开学日期与周数，表 #dataTable）
    //
    // 取数流程：
    //   ① 学期：当前页（或同源可见 iframe）是课表页 / 教学周历页、且它的学年学期下拉框有合法选中项时，就用这一项；
    //      否则 GET 课表页（不带学期）取下拉框选中项，不行再 GET 教学周历页。不弹窗问学期；
    //   ② GET 课表页（带学期）；
    //   ③ POST 教学周历；取不到不算致命，parse.js 兜底并提醒。
    //   全程总时长 20 秒，单请求 8 秒超时（计时到正文读完为止）。
    //   学期取服务端标了 selected 属性的那一项；一项都没标才用浏览器当前显示的一项，并带 guessed 让 parse.js 提醒。
    //
    // 只读：不读账号和密码，只判断登录表单是否存在（不读它的值）；不写页面、不提交表单、不外发任何数据。
    // 页面地址只交协议、主机与路径，不交查询串。详见 AUDIT.md。
    //
    // 移植改动（逐条对得上 AUDIT.md）：
    //   ① 不弹窗让用户从学期列表里选（上游 showSingleSelection）：学期取页面当前选中项；
    //   ② 去掉上游的 showAlert、showToast、notifyTaskCompletion、saveAppConfig、saveAppTimeSlots、saveImportedCourses
    //      等界面与保存调用（脚本对页面只读；保存由应用负责）；
    //   ③ 上游的请求地址按端口写死（:8080 直连、:81 统一认证）：本件只认 jiaowu.juwp.edu.cn 的 81 / 8080 / 默认端口，请求一律页面同源相对路径；
    //   ④ 课表只交原始结构（表头、每行每格的跨行跨列数、是否节次标签、课程详情里老师 / 地点 / 时间三项的文字），
    //      星期、节次、周次、课名的解释与合并全在 parse.js；课程详情按字段白名单挑，其余文字不交；
    //   ⑤ 教学周历只交周号标签与每格的日期文字（上游在这里就地算出开学日与总周数，现在交给 parse.js 算）；
    //   ⑥ 上游的学分、考试、成绩相关页面不读，只读课表；
    //   ⑦ 页面地址只交协议、主机与路径，不交查询串。
    var HOST_NAME = 'jiaowu.juwp.edu.cn';
    var ALLOWED_PORTS = { '': true, '81': true, '8080': true };
    var SCHEDULE_PATH = '/jsxsd/xskb/xskb_list.do';
    var CALENDAR_PATH = '/jsxsd/jxzl/jxzl_query';
    var LOGIN_HINT = '请先在页面里登录教务系统并打开「课表查询」，确认能看到课表再点提取';
    var SLOW_TEXT = '教务系统响应太慢，已放弃等待，请稍后再点提取';
    var TERM_CODE = /^\d{4}-\d{4}-\d$/;
    var DETAIL_PREFIX = /^(老师|地点|时间)\s*[:：]/;
    var LOGIN_PATH = /\/(login|cas)(\/|\.|$)/i;
    var LOGIN_HASH = /^#\/?login/i;
    var DATE_TEXT = /(?:\d{4}\s*年\s*)?\d{1,2}\s*月\s*\d{1,2}\s*日?|^\d{1,2}日?$/;
    var REQUEST_MS = 8000;
    var BUDGET_MS = 20000;
    var DEADLINE = 0;

    function clean(value) {
        if (value === null || value === undefined) return '';
        return String(value).replace(/\s+/g, ' ').trim();
    }

    function clip(text, max) {
        var one = String(text);
        return one.length > max ? one.substring(0, max) : one;
    }

    // 只取认得出的那一小段，认不出交空串
    function onlyOf(value, pattern) {
        var m = pattern.exec(clean(value));
        return m ? m[0] : '';
    }

    function pad2(n) {
        return (n < 10 ? '0' : '') + n;
    }

    // 提取时刻（本地日期）。教务给不出开学日时由 parse.js 用它推算。
    // 不能用 toISOString：北京时间早上 8 点前它会退到前一天。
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
        var classes = ' ' + String(node.className || '').replace(/\s+/g, ' ') + ' ';
        return classes.indexOf(' ' + name + ' ') >= 0;
    }

    function childElements(node) {
        var out = [];
        var kids = node.childNodes || [];
        for (var i = 0; i < kids.length; i++) {
            if (kids[i].nodeType === 1) out.push(kids[i]);
        }
        return out;
    }

    function cellChildren(tr) {
        var out = [];
        var kids = childElements(tr);
        for (var i = 0; i < kids.length; i++) {
            var tag = tagOf(kids[i]);
            if (tag === 'TD' || tag === 'TH') out.push(kids[i]);
        }
        return out;
    }

    // 跨行跨列数：没有或不是数字时为 1，0 原样交出（由 parse.js 报错）
    function spanOf(node, name) {
        var value = parseInt(attrOf(node, name), 10);
        return isNaN(value) ? 1 : value;
    }

    // 只看元素自己的隐藏属性与内联样式（请求回来的离线页面没有布局信息）
    function hiddenNode(node) {
        if (node.hasAttribute('hidden') || attrOf(node, 'aria-hidden') === 'true') return true;
        return /display:none|visibility:hidden/.test(String(attrOf(node, 'style')).replace(/\s+/g, '').toLowerCase());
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

    // 版面上不占位置的元素（display:none 与 hidden）。visibility:hidden 仍占位置
    function outOfLayout(node) {
        return node.hasAttribute('hidden') || /display:none/.test(String(attrOf(node, 'style')).replace(/\s+/g, '').toLowerCase());
    }

    // 一个详情项的文字。「时间」里换行按逗号处理，前缀整理成「时间：」；课名与时间的可见文字为空时退回取全部文字（不比上游少读）
    function detailText(node) {
        var plain = hiddenNode(node) ? '' : fieldText(node);
        var all = clean(node.textContent);
        if ((plain || all).indexOf('时间') !== 0) return plain;
        var prefix = /^时间[\s,，]*[:：][\s,，]*/;
        var text = plain ? fieldText(node, true).replace(prefix, '时间：') : '';
        return text.replace(prefix, '') ? text : all;
    }

    // 课程详情：上游只读 .qz-tooltip li.qz-toolitiplists 里的课名 .qz-tooltipContent-title
    // 与 .qz-tooltipContent-detailitem（「老师：…」「地点：…」「时间：…」）。其余详情文字不交。
    function cardsOf(cell) {
        var items = cell.querySelectorAll('.qz-tooltip li.qz-toolitiplists');
        var out = [];
        for (var i = 0; i < items.length; i++) {
            var title = items[i].querySelector('.qz-tooltipContent-title');
            var details = [];
            var nodes = items[i].querySelectorAll('.qz-tooltipContent-detailitem');
            for (var k = 0; k < nodes.length; k++) {
                var text = detailText(nodes[k]);
                if (DETAIL_PREFIX.test(text)) details.push(text);
            }
            var name = title && !hiddenNode(title) ? fieldText(title) : '';
            out.push({ title: name || (title ? clean(title.textContent) : ''), details: details });
        }
        return out;
    }

    // 上游判据：name="timeTd" 或带类 qz-weeklyTable-label 的格子是节次标签
    function isLabel(td) {
        return attrOf(td, 'name') === 'timeTd' || hasClass(td, 'qz-weeklyTable-label');
    }

    function cellOf(td) {
        var label = isLabel(td);
        return {
            label: label,
            rowSpan: spanOf(td, 'rowspan'),
            colSpan: spanOf(td, 'colspan'),
            // 格子里有没有可见文字（只交有无，不交文字：tooltip 里还有学号、班级等不在白名单里的内容）
            hasText: !label && clean(td.textContent) !== '',
            cards: label ? [] : cardsOf(td)
        };
    }

    // 课表：表头（上游读 thead 里所有 th / td）与所有 tbody 的行。上游取页面里第一张 table.qz-weeklyTable，
    // 这里全部交出，由 parse.js 挑表头认得出星期的那一张。
    // 表头格是星期几：认出一个（同一个写几遍也算一个）就交「周X」。「本周日程」「周次」「周数」不算星期；一格里有两个不同星期不算
    function dayText(text) {
        var rest = text.replace(/(?:星期|周)\s*日\s*[程期]|周次|周数/g, ' ');
        var pattern = /(?:星期|礼拜|周)\s*([一二三四五六日天])/g;
        var found = '';
        var m;
        while ((m = pattern.exec(rest)) !== null) {
            var day = m[1] === '天' ? '日' : m[1];
            if (found && found !== day) return '';
            found = day;
        }
        return found ? '周' + found : '';
    }

    // 整行只写「日 一 二 …」：至少三个、不重复，从第一个单字起后面的格子也都是单字（备注除外）才算
    function singleDays(line, texts) {
        var days = [];
        var seen = {};
        for (var i = 0; i < line.length; i++) {
            var one = texts[i].replace(/\s+/g, '').replace('天', '日');
            if (/^[一二三四五六日]$/.test(one) && !seen[one]) {
                seen[one] = true;
                days.push([line[i], one]);
            } else if (days.length && one && one !== '备注') {
                return;
            }
        }
        if (days.length < 3) return;
        for (var d = 0; d < days.length; d++) days[d][0].text = '周' + days[d][1];
    }

    function visibleOnly(nodes) {
        var out = [];
        for (var i = 0; i < nodes.length; i++) {
            if (!outOfLayout(nodes[i])) out.push(nodes[i]);
        }
        return out;
    }

    function tableOf(table) {
        // 表头按行交，每格带还原了跨行跨列之后的实际列号；只交认出的星期和「这格有没有字」
        var head = [];
        var texts = [];
        var taken = [];
        var any = false;
        var headRows = visibleOnly(table.querySelectorAll('thead tr'));
        // thead 里没有星期、星期行写在正文第一行（没有课、至少三个星期名）时，把那一行当表头
        var inBody = null;
        var first = visibleOnly(table.querySelectorAll('tbody tr'))[0];
        var named = function (cell) { return dayText(fieldText(cell)) !== ''; };
        if (first && !headRows.some(function (row) { return cellChildren(row).some(named); }) &&
            !first.querySelector('li.qz-toolitiplists') && visibleOnly(cellChildren(first)).filter(named).length >= 3) {
            inBody = first;
            headRows = headRows.concat(first);
        }
        for (var h = 0; h < headRows.length; h++) {
            var line = [];
            var raw = [];
            var headCells = visibleOnly(cellChildren(headRows[h]));
            var column = 0;
            taken[h] = taken[h] || [];
            for (var i = 0; i < headCells.length; i++) {
                while (taken[h][column]) column++;
                var wide = Math.min(Math.max(spanOf(headCells[i], 'colspan'), 1), 20);
                var tall = Math.min(Math.max(spanOf(headCells[i], 'rowspan'), 1), headRows.length - h);
                for (var rr = h; rr < h + tall; rr++) {
                    taken[rr] = taken[rr] || [];
                    for (var cc = column; cc < column + wide; cc++) taken[rr][cc] = true;
                }
                var shown = fieldText(headCells[i]);
                // 跨 5 列以上的是标题行
                var day = wide < 5 ? dayText(shown) : '';
                if (day) any = true;
                line.push({ text: day, col: column, colSpan: wide, filled: shown !== '' });
                raw.push(shown);
                column += wide;
            }
            head.push(line);
            texts.push(raw);
        }
        for (var s = 0; !any && s < head.length; s++) singleDays(head[s], texts[s]);
        // 正文按 tbody 逐段取：跨行格在本段末尾截断（与浏览器一致），隐藏的行和格子不占位置
        var body = [];
        var groups = visibleOnly(table.tBodies);
        for (var g = 0; g < groups.length; g++) {
            var trs = visibleOnly(groups[g].rows).filter(function (row) { return row !== inBody; });
            for (var t = 0; t < trs.length; t++) {
                var cells = [];
                var tds = visibleOnly(cellChildren(trs[t]));
                for (var k = 0; k < tds.length; k++) {
                    var cell = cellOf(tds[k]);
                    var left = trs.length - t;
                    cell.rowSpan = cell.rowSpan === 0 ? left : Math.min(cell.rowSpan, left);
                    cells.push(cell);
                }
                body.push(cells);
            }
        }
        return { head: head, body: body };
    }

    function tablesOf(doc) {
        var all = doc.querySelectorAll('table.qz-weeklyTable');
        var out = [];
        for (var i = 0; i < all.length; i++) out.push(tableOf(all[i]));
        return out;
    }

    // 教学周历（上游 fetchSemesterInfo）：表 #dataTable，每个周一行；节次标签格 td.qz-weeklyTable-label 写「第N周」，
    // 其余格子是当周每天的日期（「09月07日」，没有年份）。只交每行的周号标签与各格的文字 / title，不做任何计算。
    function calendarOf(doc) {
        var table = doc.getElementById('dataTable');
        if (!table) return null;
        var rows = [];
        var trs = table.querySelectorAll('tbody tr');
        for (var t = 0; t < trs.length; t++) {
            var tds = cellChildren(trs[t]);
            if (!tds.length) continue;
            var label = '';
            var cells = [];
            for (var k = 0; k < tds.length; k++) {
                if (hasClass(tds[k], 'qz-weeklyTable-label')) {
                    if (!label) label = onlyOf(tds[k].textContent, /第\s*[0-9一二三四五六七八九十]+\s*周|^[0-9]+$/);
                    continue;
                }
                // 上游只数 normalDay 格，开学日靠格子下标反推，别的格子混进来下标就错了
                if (!hasClass(tds[k], 'qz-weeklyTable-normalDay')) continue;
                cells.push({
                    text: onlyOf(tds[k].textContent, DATE_TEXT),
                    title: onlyOf(attrOf(tds[k], 'title'), DATE_TEXT)
                });
            }
            rows.push({ label: label, cells: cells });
        }
        return { term: statedTerms(doc), rows: rows };
    }

    // 周历页写明的学期：只认「整段文字就是学期加教学周历 / 校历」的标题，只交学期代码。公告句子、往年链接列表、
    // 隐藏元素、「当前教学周」「今天是」之类都不算；拿不准就不认（parse.js 还会按第 1 周的日期核对）。
    // 不看学期下拉框（固定显示当前学期，与查的是哪一学期无关）。
    function statedTerms(doc) {
        var year = '(\\d{4})\\s*(?:[-—–－~～/／])\\s*(\\d{4})';
        var term = year + '\\s*(?:[-—–－~～]\\s*([123])|(?:学年度?)?\\s*(?:第\\s*([一二三123])\\s*学期|([上下])\\s*学期))';
        var kind = '(?:教学)?(?:周历|校历|日历)(?:表|查询)?';
        var school = '(?:[\\u4e00-\\u9fa5]{2,12}(?:大学|学院))?';
        var forms = [
            new RegExp('^' + school + '\\s*' + term + '\\s*[(（]?\\s*' + kind + '\\s*[)）]?$'),
            new RegExp('^' + school + '\\s*' + kind + '\\s*[(（:：\\-—]?\\s*' + term + '\\s*[)）]?$')
        ];
        var codes = [];
        function read(value) {
            var text = clean(value);
            for (var f = 0; f < forms.length; f++) {
                var m = forms[f].exec(text);
                if (!m) continue;
                var n = m[3] || m[4];
                var number = m[5] ? (m[5] === '上' ? 1 : 2) : ('一二三'.indexOf(n) >= 0 ? '一二三'.indexOf(n) + 1 : n);
                var code = m[1] + '-' + m[2] + '-' + number;
                if (codes.indexOf(code) < 0) codes.push(code);
            }
        }
        read(titleOf(doc));
        var nodes = doc.querySelectorAll('h1, h2, h3, h4, h5, h6, caption, center, font, div, th, td, span, p, b, strong');
        for (var i = 0; i < nodes.length; i++) {
            var skip = false;
            for (var up = nodes[i]; up && up.nodeType === 1; up = up.parentNode) {
                if (hiddenNode(up) || /^(A|LI|UL|OL|SELECT|OPTION)$/.test(tagOf(up))) skip = true;
            }
            if (skip) continue;
            read(fieldText(nodes[i]));
            var own = '';
            var kids = nodes[i].childNodes;
            for (var k = 0; k < kids.length; k++) {
                if (kids[k].nodeType === 3) own += kids[k].nodeValue;
            }
            read(own);
        }
        return codes.join(',');
    }

    function titleOf(doc) {
        var titles = doc.getElementsByTagName('title');
        return titles.length ? clean(titles[0].textContent) : '';
    }

    // 登录表单：只看元素是否存在且看得见，不读它们的值。
    // 直接读的实时页面用布局信息（getClientRects）；我们请求回来的离线页面只看隐藏属性与内联样式。
    // 门户页常带隐藏的「修改密码」弹窗，隐藏的不算。
    function shownIn(node, live) {
        if (!node) return false;
        if (live) return node.getClientRects().length > 0;
        for (var n = node; n && n.nodeType === 1; n = n.parentNode) {
            if (hiddenNode(n)) return false;
        }
        return true;
    }

    function hasLoginForm(doc, live) {
        var account = doc.getElementById('userAccount');
        var password = doc.getElementById('userPassword');
        return (shownIn(account, live) || shownIn(password, live));
    }

    // 页面标题很短且带「登录」：登录页（正常课表页的标题不会这么短）
    function loginTitle(doc) {
        var title = titleOf(doc);
        return title.length > 0 && title.length <= 12 && /登录/.test(title);
    }

    // 当前页（live）还要看同源可见 iframe 里的登录框：统一认证有时放在 iframe 里
    function loginInFrames() {
        var frames = document.getElementsByTagName('iframe');
        for (var i = 0; i < frames.length; i++) {
            try {
                var inner = frames[i].contentDocument;
                if (inner && shownIn(frames[i], true) && hasLoginForm(inner, true)) return true;
            } catch (e) {
                // 跨源 iframe 读不了，跳过
            }
        }
        return false;
    }

    function loginLike(doc, live) {
        if (live && (LOGIN_PATH.test(String(window.location.pathname || '')) || LOGIN_HASH.test(String(window.location.hash || '')))) {
            return true;
        }
        if (hasLoginForm(doc, live) || loginTitle(doc)) return true;
        return live ? loginInFrames() : false;
    }

    // 学年学期下拉框：课表是按服务端标了 selected 属性的那一项查出来的。不用 el.value / selectedIndex 覆盖它：
    // 用户改了下拉框没点查询时它们是新值。一项都没标时只能用浏览器当前选中项，带 guessed 由 parse.js 提醒。
    // 「请选择」这类值不是「2025-2026-2」写法的项先滤掉；仍没有标记时取浏览器当前项，当前项不是学期就取第一个学期。
    function termOfSelect(doc) {
        var select = doc.getElementById('xnxq01id');
        if (!select || !select.options) return null;
        var marked = null;
        var shown = null;
        var first = null;
        for (var i = 0; i < select.options.length; i++) {
            var item = select.options[i];
            if (!TERM_CODE.test(clean(item.value))) continue;
            if (item.hasAttribute('selected')) marked = item;
            if (i === select.selectedIndex) shown = item;
            if (!first) first = item;
        }
        var option = marked || shown || first;
        if (!option) return null;
        return { code: clean(option.value), label: clip(clean(option.textContent), 40), guessed: !marked };
    }

    // 只有课表页和教学周历页（路径在 /jsxsd/xskb/ 或 /jsxsd/jxzl/ 下）的下拉框才是「当前学期」。
    // 顶层不是这两页时，看同源可见 iframe 里开着的课表页 / 周历页（课表优先）。
    function pageTerm() {
        var path = String(window.location.pathname || '');
        if (path.indexOf('/jsxsd/xskb/') === 0 || path.indexOf('/jsxsd/jxzl/') === 0) return termOfSelect(document);
        var frames = document.getElementsByTagName('iframe');
        var prefixes = ['/jsxsd/xskb/', '/jsxsd/jxzl/'];
        for (var p = 0; p < prefixes.length; p++) {
            for (var i = 0; i < frames.length; i++) {
                try {
                    if (!shownIn(frames[i], true)) continue;
                    if (String(frames[i].contentWindow.location.pathname).indexOf(prefixes[p]) !== 0) continue;
                    var term = termOfSelect(frames[i].contentDocument);
                    if (term) return term;
                } catch (e) {
                    // 跨源 iframe 读不了，跳过
                }
            }
        }
        return null;
    }

    // 主机名 + 端口（response.url 或页面 location.host）：只认上游用到的主机，端口只认 81 / 8080 / 默认
    function allowedHost(hostPort) {
        var m = /^([^:]+)(?::(\d+))?$/.exec(String(hostPort || '').toLowerCase());
        if (!m) return false;
        return m[1] === HOST_NAME && ALLOWED_PORTS[m[2] || ''] === true;
    }

    function readPage(response) {
        if (response.status === 401 || response.status === 403) {
            throw new Error('教务系统拒绝访问（代码 ' + response.status + '）：' + LOGIN_HINT);
        }
        if (response.status < 200 || response.status >= 300) {
            throw new Error('教务系统返回错误（代码 ' + response.status + '）：' + LOGIN_HINT);
        }
        // 被重定向到别的主机（一般是统一身份认证页）：登录已经失效
        var landed = response.url ? hostOf(response.url) : window.location.host;
        if (!allowedHost(landed)) {
            throw new Error('登录已失效，请重新登录。' + LOGIN_HINT);
        }
        return response.text().then(function (html) {
            return new DOMParser().parseFromString(html, 'text/html');
        }, offline);
    }

    function hostOf(url) {
        var m = /^https?:\/\/([^\/?#]+)/i.exec(String(url || ''));
        return m ? m[1].toLowerCase() : String(window.location.host).toLowerCase();
    }

    function offline() {
        throw new Error('连不上教务系统：可能是登录已失效，或没连校园网 / VPN。' + LOGIN_HINT);
    }

    // 单个请求：8 秒超时，且不超过全局 20 秒预算。计时覆盖到正文读完为止，收到响应头不算完。
    // 不支持 AbortController 的环境只靠 Promise.race 兜底。readPage 自己抛的状态码 / 登录错误原样透出。
    function request(path, init) {
        var left = DEADLINE - Date.now();
        if (left <= 0) return Promise.reject(new Error(SLOW_TEXT));
        var controller = typeof AbortController === 'function' ? new AbortController() : null;
        if (controller) init.signal = controller.signal;
        var timer = null;
        var limit = new Promise(function (resolve, reject) {
            timer = setTimeout(function () {
                reject(new Error(SLOW_TEXT));
                if (controller) controller.abort();
            }, Math.min(REQUEST_MS, left));
        });
        var work = fetch(path, init).then(readPage, offline);
        return Promise.race([work, limit]).then(function (doc) {
            clearTimeout(timer);
            return doc;
        }, function (error) {
            clearTimeout(timer);
            throw error;
        });
    }

    function getPage(path) {
        return request(path, { method: 'GET', credentials: 'same-origin' });
    }

    // 教学周历取不到不致命：返回 null，parse.js 用兜底口径并提醒
    function postCalendar(code) {
        return request(CALENDAR_PATH, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: 'xnxq01id=' + encodeURIComponent(code),
            credentials: 'same-origin'
        }).then(calendarOf).then(null, function () {
            return null;
        });
    }

    // 页面地址只交协议、主机与路径（查询串里可能带学号，「;jsessionid=…」是会话标识）
    function pageUrlOf() {
        var loc = window.location;
        return String(loc.protocol) + '//' + String(loc.host) + String(loc.pathname).split(';')[0];
    }

    function payloadOf(doc, term, calendar) {
        return {
            source: 'qz-jsxsd-juwp',
            pageUrl: pageUrlOf(),
            now: todayIso(),
            loginTitle: loginTitle(doc),
            loginForm: hasLoginForm(doc, false),
            term: term,
            tables: tablesOf(doc),
            calendar: calendar
        };
    }

    function currentTerm() {
        var onPage = pageTerm();
        if (onPage) return Promise.resolve(onPage);
        // 先取课表页不带学期的那次（上游 fetchSemesterList 的首选），它的下拉框带着默认学期
        return getPage(SCHEDULE_PATH + '?viweType=0').then(function (page) {
            if (loginLike(page, false)) throw new Error('登录已失效，请重新登录。' + LOGIN_HINT);
            var term = termOfSelect(page);
            if (term) return term;
            return getPage(CALENDAR_PATH).then(function (cal) {
                if (loginLike(cal, false)) throw new Error('登录已失效，请重新登录。' + LOGIN_HINT);
                return termOfSelect(cal);
            });
        });
    }

    function run() {
        DEADLINE = Date.now() + BUDGET_MS;
        if (!allowedHost(window.location.host)) {
            return Promise.reject(new Error('请在江西水利电力大学教务系统中执行导入。' + LOGIN_HINT));
        }
        if (loginLike(document, true)) {
            return Promise.reject(new Error('当前页面不是课表，' + LOGIN_HINT));
        }
        return currentTerm().then(function (term) {
            if (!term) throw new Error('找不到学年学期的选项，' + LOGIN_HINT);
            // 上游 requestCoursePage：viweType=0（拼写照抄）与 xnxq01id
            var path = SCHEDULE_PATH + '?viweType=0&xnxq01id=' + encodeURIComponent(term.code);
            return getPage(path).then(function (page) {
                if (loginLike(page, false)) throw new Error('登录已失效，请重新登录。' + LOGIN_HINT);
                return postCalendar(term.code).then(function (calendar) {
                    return JSON.stringify(payloadOf(page, term, calendar));
                });
            });
        });
    }

    return run();
})()
