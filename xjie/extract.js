(function () {
    // 新疆工程学院教务适配器 —— 强智科技「高校综合管理教务系统」学生端（/jsxsd/）。
    // 移植自 shiguang_warehouse 的 XJIE/xjie_01.js
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，作者 星河欲转）
    // 上游 adapters.yaml 的 import_url 是 CAS 单点登录（authserver.xjie.edu.cn），登录后落到教务域
    // jwxt.xjie.edu.cn/jsxsd/；课表接口 /jsxsd/xskb/xskb_list.do 是强智学生端的路径
    // （正方新版是 /jwglxt/ + xskbcx_cxXsKb.html），与已移植的 hynu 同一条。详见 AUDIT.md。
    //
    // 取数方式：DOM 抓取（强智的课表页是服务端渲染的 HTML，不是 JSON）。
    //   ① 当前页面与所有同源框架里，先取有课的那张课表；
    //   ② 那张表停在某一周时，按它的学期 POST 取整学期；取不到就用眼前这张并交 weekOnly；
    //   ③ 页面上没有有课的课表：看到的是某个学期的空课表就 POST 那个学期，否则 GET 课表页；
    //   ④ 最后按课表学期 POST 教学周历（开学日、总周数），取不到交 calendar: null，不致命。
    //
    // 移植改动：
    //   ① 不弹窗问学年学期：取「学年学期」下拉框里服务端标了 selected 的那一项；
    //   ② 课程格用 DOM 拆成课名与带 title 的几项文字，不交 HTML；隐藏的内容只读认得的那几项；
    //      其余格子只交认出来的星期和节次；解释全在 parse.js；
    //   ③ 删掉上游的弹窗、toast 和写进页面的 window.validateYearInput；
    //   ④ 单请求 8 秒超时（管到正文读完），整次 18 秒内结束。
    //
    // 快照 6e802a4，跟进上游提交 eec4d40（1.0.1）。
    // 只请求当前页同源（jwxt.xjie.edu.cn）：不读账号密码、不写页面、不外发任何数据。
    var JW_HOST = 'jwxt.xjie.edu.cn';
    var KB_PATH = '/jsxsd/xskb/xskb_list.do';
    var CALENDAR_PATH = '/jsxsd/jxzl/jxzl_query';
    var REQUEST_TIMEOUT_MS = 8000;
    var TOTAL_BUDGET_MS = 18000;
    var DEADLINE = new Date().getTime() + TOTAL_BUDGET_MS;
    var LOGIN_HINT = '请先在统一身份认证页（https://authserver.xjie.edu.cn/authserver/login）登录，' +
        '进到教务系统的「课表查询」页再点提取';
    var onHost = String(window.location.hostname || '').toLowerCase() === JW_HOST;
    var EXPIRED = '教务系统的登录已过期，请重新登录。' + LOGIN_HINT;

    function clean(value) {
        if (value === null || value === undefined) return '';
        return String(value).replace(/\s+/g, ' ').trim();
    }

    function pad2(n) {
        return (n < 10 ? '0' : '') + n;
    }

    // 提取时刻（ISO 日期）。只用于教务页面给不出开学日时推算第 1 周 —— 见 parse.js。
    function todayIso() {
        var now = new Date();
        return now.getFullYear() + '-' + pad2(now.getMonth() + 1) + '-' + pad2(now.getDate());
    }

    function tagOf(node) {
        return String((node && node.tagName) || '').toUpperCase();
    }

    var DASHES = /-{5,}/;
    var KEPT_TITLE = /^(教师|老师|任课教师|授课教师|教师姓名|教室|上课地点|上课教室|地点|教室名称|课程|课程名称|课程名|科目)$|周次|节次/;

    function isHidden(el) {
        var style = String(el.getAttribute('style') || '').replace(/\s/g, '').toLowerCase();
        return el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true' ||
            style.indexOf('display:none') >= 0 || style.indexOf('visibility:hidden') >= 0;
    }

    var WORD = /[A-Za-z0-9\u4e00-\u9fa5]/;
    var SPEC = /周次|节次/;

    // 一项里的 <br> 不能丢、也不能让两边粘起来：周次、节次换成逗号，其他项换成空格。周次、节次只接
    // 像周次节次的行（没闭合的 <font> 会把后面无关的内容套进来）。
    function fontText(item) {
        var spec = SPEC.test(item.title);
        var text = clean(item.lines[0]);
        for (var i = 1; i < item.lines.length; i++) {
            var more = clean(item.lines[i]);
            if (!more) continue;
            if (!spec) {
                text = clean(text + ' ' + more);
                continue;
            }
            if (more.length > 60 || !(/[\[【\]】]|周|节/.test(more) || /^[\d\s,，、\-—–~～至到单双.]+$/.test(more))) break;
            // 断在连接号或「周 / 节」前面时直接接上
            var glue = !text || /[-—–~～至到\[【,，、]$/.test(text) || /^([-—–~～至到\]】,，、节周]|[（(]周[)）])/.test(more);
            text += (glue ? '' : ',') + more;
        }
        return text;
    }

    // 把一个明细 div 拆成若干课程：{ name, fonts: [{ title, text }] }。课名取第一个带 title 的 <font>
    // 之前的第一行：先取直接文字，没有才取第一个链接 / 无 title 的元素。只留 KEPT_TITLE 认得的几项；
    // 输入框、注释不读；隐藏元素里只读认得的那几项。减号分隔线开始下一门。
    function blocksOf(div) {
        var blocks = [];
        var block = null;
        var line = '';
        var wraps = [];
        function endLine() {
            if (!block.name) {
                if (WORD.test(line)) block.name = clean(line);
                for (var i = 0; i < wraps.length && !block.name; i++) {
                    if (WORD.test(wraps[i].text)) block.name = clean(wraps[i].text);
                }
            }
            line = '';
            wraps = [];
        }
        function next() {
            if (block) {
                endLine();
                if (block.name || block.seen) {
                    blocks.push({ name: block.name, fonts: block.fonts });
                }
            }
            block = { name: '', seen: false, fonts: [] };
            line = '';
            wraps = [];
        }
        // font：当前所在的带 title 的 <font>；wrap：当前所在的顶层普通元素；hidden：在隐藏元素里
        function walk(node, font, wrap, hidden) {
            var kids = node.childNodes;
            for (var i = 0; i < kids.length; i++) {
                var kid = kids[i];
                if (kid.nodeType === 3) {
                    var pieces = String(kid.nodeValue).split(DASHES);
                    for (var p = 0; p < pieces.length; p++) {
                        if (p > 0) {
                            next();
                            font = null;
                            wrap = null;
                        }
                        if (hidden) continue;
                        if (font) font.lines[font.lines.length - 1] += pieces[p];
                        else if (!block.seen) {
                            if (wrap) wrap.text += pieces[p];
                            else line += pieces[p];
                        }
                    }
                    continue;
                }
                if (kid.nodeType !== 1) continue;
                var tag = tagOf(kid);
                if (tag === 'BR') {
                    if (hidden) continue;
                    if (font) font.lines.push('');
                    else if (!block.seen) endLine();
                    continue;
                }
                if (/^(INPUT|SCRIPT|STYLE|SELECT|TEXTAREA)$/.test(tag)) continue;
                var titled = tag === 'FONT' && kid.getAttribute('title');
                var title = titled ? clean(titled) : '';
                var kept = !!titled && KEPT_TITLE.test(title);
                // 认得的那几项即使页面藏起来了也是课程信息（1.0.0 就读得到）；其余隐藏文字不读
                if (!kept && (hidden || isHidden(kid))) {
                    walk(kid, null, null, true);
                    continue;
                }
                if (titled) {
                    endLine();
                    block.seen = true;
                    var item = { title: title, lines: [''] };
                    if (kept) block.fonts.push(item);
                    walk(kid, item, null, false);
                    continue;
                }
                var inside = wrap;
                if (!font && !inside && !block.seen) {
                    inside = { text: '' };
                    wraps.push(inside);
                }
                walk(kid, font, inside, false);
            }
        }
        next();
        walk(div, null, null, false);
        next();
        for (var b = 0; b < blocks.length; b++) {
            var fonts = blocks[b].fonts;
            for (var f = 0; f < fonts.length; f++) {
                fonts[f] = { title: fonts[f].title, text: fontText(fonts[f]) };
            }
        }
        return blocks;
    }

    // 一格里的明细：class 含 kbcontent 的 div（含只有 kbcontent1 的页面）。有带 display:none 的就只看
    // 那些（旁边可见的是简写），没有就看全部；其中优先 kbcontent。只取一种，避免同一门课算两次。
    function partsOf(cell) {
        var divs = cell.getElementsByTagName('div');
        var all = [];
        var hidden = [];
        for (var i = 0; i < divs.length; i++) {
            if (String(divs[i].className || '').indexOf('kbcontent') < 0) continue;
            all.push(divs[i]);
            if (String(divs[i].getAttribute('style') || '').indexOf('none') >= 0) hidden.push(divs[i]);
        }
        var pool = hidden.length ? hidden : all;
        pool = pool.filter(isExact).concat(pool.filter(function (div) { return !isExact(div); }));
        for (var j = 0; j < pool.length; j++) {
            var parts = blocksOf(pool[j]);
            // 隐藏的有几份就都读；都可见时只读第一份有内容的
            if (hidden.length) {
                for (var k = j + 1; k < pool.length; k++) {
                    if (isExact(pool[k]) === isExact(pool[j])) parts = parts.concat(blocksOf(pool[k]));
                }
            }
            if (parts.length) return { parts: parts, more: !hidden.length && hasOther(pool, j, parts) };
        }
        return { parts: [], more: false };
    }

    // 可见的同类明细有两份且后面那份有别的课：没读它，交给 parse.js 提醒
    function hasOther(pool, j, parts) {
        var names = parts.map(function (part) { return part.name; });
        for (var k = j + 1; k < pool.length; k++) {
            if (isExact(pool[k]) !== isExact(pool[j])) continue;
            var others = blocksOf(pool[k]);
            for (var o = 0; o < others.length; o++) {
                if (others[o].name && names.indexOf(others[o].name) < 0) return true;
            }
        }
        return false;
    }

    function isExact(div) {
        return (' ' + String(div.className || '').replace(/\s+/g, ' ') + ' ').indexOf(' kbcontent ') >= 0;
    }

    // 节次标签里允许的字。7 位以上的数字串只有两位一节连着写（01020304）才留，学号、手机号不会是这样
    var PERIOD_CHARS = /[\s第节次大小0-9一二三四五六七八九十至到\-—–－~～,，、()（）:：.]/g;

    function periodLabel(text) {
        if (!text || text.length > 40 || text.replace(PERIOD_CHARS, '')) return false;
        var runs = text.match(/\d{7,}/g) || [];
        for (var i = 0; i < runs.length; i++) {
            if (runs[i].length % 2) return false;
            for (var k = 2; k < runs[i].length; k += 2) {
                if (Number(runs[i].substr(k, 2)) !== Number(runs[i].substr(k - 2, 2)) + 1) return false;
            }
        }
        return true;
    }

    // 不带课程明细的格子，只有星期表头和节次标签有用；别的文字（姓名、学号、备注）不交出去
    function cellOf(cell, col, span) {
        var found = partsOf(cell);
        var parts = found.parts;
        var label = '';
        if (!parts.length) {
            var text = clean(cell.textContent !== undefined ? cell.textContent : cell.innerText);
            var day = text.length <= 30 ? /(?:星期|周|礼拜)\s*([一二三四五六日天1-7])/.exec(text) : null;
            if (day) label = '星期' + (day[1] === '天' ? '日' : day[1]);
            else if (periodLabel(text)) label = text;
        }
        // slot：这是一个放课的格子（有明细 div，哪怕是空的）
        var out = { col: col, span: span, text: label, parts: parts };
        if (cell.querySelector('div[class*="kbcontent"]')) out.slot = true;
        if (found.more) out.more = true;
        return out;
    }

    function spanOfAttr(node, name) {
        var value = parseInt(node.getAttribute(name), 10);
        return value >= 1 && value <= 50 ? value : 1;
    }

    // 按合并单元格还原列号。carry[c] = 第 c 列还被前面的行占着几行
    function cellsOfRow(row, carry) {
        var out = [];
        var kids = row.children || [];
        var occupied = {};
        for (var k = 0; k < carry.length; k++) {
            if (carry[k] > 0) {
                occupied[k] = true;
                carry[k]--;
            }
        }
        var col = 0;
        for (var i = 0; i < kids.length; i++) {
            var tag = tagOf(kids[i]);
            if (tag !== 'TD' && tag !== 'TH') continue;
            while (occupied[col]) col++;
            var span = spanOfAttr(kids[i], 'colspan');
            var down = spanOfAttr(kids[i], 'rowspan');
            out.push(cellOf(kids[i], col, span));
            for (var s = 0; down > 1 && s < span; s++) carry[col + s] = down - 1;
            col += span;
        }
        return out;
    }

    function closestTable(el) {
        var node = el;
        while (node && node.nodeType === 1) {
            if (tagOf(node) === 'TABLE') return node;
            node = node.parentNode;
        }
        return null;
    }

    // 课表容器的 id 上游用 #timetable；同平台的其它强智学校见过 #kbtable，都没有就按
    // 「有 kbcontent 格子的那张表」找。
    function findTable(doc) {
        var byId = doc.getElementById('timetable') || doc.getElementById('kbtable');
        if (byId) return byId;
        var cell = doc.querySelector ? doc.querySelector('div[class*="kbcontent"]') : null;
        return cell ? closestTable(cell) : null;
    }

    function rowsOfTable(table) {
        var out = [];
        var trs = table.rows || table.getElementsByTagName('tr');
        var carry = [];
        for (var i = 0; i < trs.length; i++) {
            var cells = cellsOfRow(trs[i], carry);
            for (var c = 0; c < cells.length; c++) {
                if (cells[c].text || cells[c].parts.length) {
                    out.push(cells);
                    break;
                }
            }
        }
        return out;
    }

    function cnNumber(value) {
        if (value === '一') return '1';
        if (value === '二') return '2';
        if (value === '三') return '3';
        return String(value);
    }

    // 兜底用的「学期名候选文字」：只从与学期有关的结构里取，不读整页 ——
    //   ① 页面标题（document.title）：强智写成「学生课表查询」这类页面名，不是个人信息；
    //   ② 页面上每个下拉框的 option 文本：选项是学期名 / 课表类型这类固定词，不是自由文本；
    //   ③ id 或 class 里带 xnxq 的元素文字（强智对「学年学期」的命名），且只在文本很短时取
    //      —— 万一命中的是个包着整页的容器，超长的直接不当候选。
    // 取到的整串文字只在本页内存里做一次正则匹配（见 readTerm），不保留、不进载荷、不外发。
    var HINT_MAX_LENGTH = 120;

    function termTextHints(doc) {
        var hints = [];
        var title = clean(doc.title);
        if (title) hints.push(title);
        var selects = doc.getElementsByTagName('select');
        for (var i = 0; i < selects.length; i++) {
            var options = selects[i].options || [];
            for (var j = 0; j < options.length; j++) {
                var optionText = clean(options[j].text);
                if (optionText) hints.push(optionText);
            }
        }
        var labels = doc.querySelectorAll
            ? doc.querySelectorAll('[id*="xnxq"], [class*="xnxq"]')
            : [];
        for (var k = 0; k < labels.length; k++) {
            var labelText = clean(labels[k].textContent);
            if (labelText && labelText.length <= HINT_MAX_LENGTH) hints.push(labelText);
        }
        return hints;
    }

    // 学年学期：课表页的下拉框（id 或 name 含 xnxq）。课表是按服务端渲染时带 selected 属性的
    // 那一项查出来的；不用 el.selected / el.value —— 用户改了下拉框没点查询时它们是新值。
    // source：select-selected 正常；select-guessed 没有任何一项带属性，只能取浏览器当前选中项（要提醒）；
    // text 从页面文字里认出来；none 认不出来。
    function readTerm(doc) {
        var code = null;
        var name = null;
        var source = 'none';
        var selects = doc.getElementsByTagName('select');
        for (var i = 0; i < selects.length && !code; i++) {
            var identity = String(selects[i].id || '') + ' ' + String(selects[i].name || '');
            if (identity.indexOf('xnxq') < 0) continue;
            var options = selects[i].options || [];
            var shown = null;
            for (var j = 0; j < options.length; j++) {
                var value = clean(options[j].value);
                if (!/^\d{4}-\d{4}-\d$/.test(value)) continue;
                if (!shown || options[j].selected) shown = { code: value, name: clean(options[j].text) };
                if (options[j].hasAttribute('selected')) {
                    code = value;
                    name = clean(options[j].text);
                    source = 'select-selected';
                }
            }
            if (!code && shown) {
                code = shown.code;
                name = shown.name;
                source = 'select-guessed';
            }
        }
        if (!code) {
            // 下拉框认不出：在上面那几处「与学期有关」的文字里认「2026-2027学年第一学期」
            //（整串文字只做这一次匹配，只留下匹配到的那一小段当学期名）
            var hints = termTextHints(doc);
            for (var h = 0; h < hints.length && !code; h++) {
                var m = /(20\d{2})\s*-\s*(20\d{2})\s*学年\s*第?\s*([一二三123])\s*学期/.exec(hints[h]);
                if (!m) continue;
                code = m[1] + '-' + m[2] + '-' + cnNumber(m[3]);
                name = clean(m[0]);
                source = 'text';
            }
        }
        return { code: code, name: name, source: source };
    }

    // 课表页停在第几周（周次下拉框 zc 服务端选中了 1-30 的数字）；0 = 整学期
    function weekOfView(doc) {
        var selects = doc.getElementsByTagName('select');
        for (var i = 0; i < selects.length; i++) {
            if (selects[i].id !== 'zc' && selects[i].name !== 'zc') continue;
            var options = selects[i].options || [];
            for (var j = 0; j < options.length; j++) {
                var value = clean(options[j].value);
                if (options[j].hasAttribute('selected') && /^\d{1,2}$/.test(value) &&
                    Number(value) >= 1 && Number(value) <= 30) return Number(value);
            }
        }
        return 0;
    }

    function harvest(doc) {
        var table = findTable(doc);
        return {
            term: readTerm(doc),
            rows: table ? rowsOfTable(table) : [],
            // 空学期的课表也有明细 div；周历页的 #kbtable 没有，不能当课表
            isSchedule: !!(table && table.querySelector('div[class*="kbcontent"]')),
            weekOnly: weekOfView(doc),
            loginPage: !!doc.querySelector('input[type="password"]')
        };
    }

    // 有课内容的格子数：判断这一页算不算「拿到了课表」
    function courseCells(rows) {
        var count = 0;
        for (var r = 0; r < rows.length; r++) {
            for (var c = 0; c < rows[r].length; c++) {
                if (rows[r][c].parts.length) count++;
            }
        }
        return count;
    }

    // 强智的 jsxsd 是框架页：CAS 登录后先落到外壳页，课表在它的主框架里。
    // 把同源框架里的课表都收进 found（跨源读会抛异常，跳过），深度限 2 层。
    function collectFrames(win, depth, found) {
        var frames;
        try {
            frames = win.frames || [];
        } catch (e) {
            return;
        }
        for (var i = 0; i < frames.length; i++) {
            var doc = null;
            try {
                doc = frames[i].document;
            } catch (e2) {
                doc = null;
            }
            if (!doc) continue;
            var got = harvest(doc);
            if (got.isSchedule) found.push(got);
            if (depth > 1) collectFrames(frames[i], depth - 1, found);
        }
    }

    function offline() {
        throw new Error('连不上教务系统：可能是登录已过期，请重新登录；也请确认已连校园网 / VPN。' + LOGIN_HINT);
    }

    // 单请求 8 秒超时，覆盖响应头和正文；同时受整次提取的总时限约束
    function requestHtml(url, init) {
        var controller = typeof AbortController === 'function' ? new AbortController() : null;
        var left = Math.max(0, Math.min(REQUEST_TIMEOUT_MS, DEADLINE - new Date().getTime()));
        var timer = controller ? setTimeout(function () { controller.abort(); }, left) : null;
        if (controller) init.signal = controller.signal;
        init.credentials = 'same-origin';
        function done() {
            if (timer) clearTimeout(timer);
        }
        return fetch(url, init).then(function (response) {
            if (response.status === 401 || response.status === 403) {
                throw new Error('教务系统拒绝访问（代码 ' + response.status + '）：' + LOGIN_HINT);
            }
            if (response.status < 200 || response.status >= 300) {
                throw new Error('教务系统返回错误（代码 ' + response.status + '）：' + LOGIN_HINT);
            }
            return response.text().then(null, offline);
        }, offline).then(function (text) {
            done();
            return text;
        }, function (error) {
            done();
            throw error;
        });
    }

    function htmlToDoc(html) {
        return new DOMParser().parseFromString(html, 'text/html');
    }

    function postForm(url, body) {
        return requestHtml(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: body
        });
    }

    // 上游的请求体（cj0701id 是班级、zc 是周次，留空 = 全部）
    function postTerm(term) {
        return postForm(KB_PATH, 'jx0404id=&cj0701id=&zc=&demo=&xnxq01id=' + encodeURIComponent(term.code))
            .then(function (html) {
                var again = harvest(htmlToDoc(html));
                if (again.term.source === 'select-selected' && again.term.code !== term.code) {
                    throw new Error('教务系统返回的不是 ' + term.code + ' 学期的课表。请在「课表查询」页选好学期、' +
                        '点查询后再提取');
                }
                if (courseCells(again.rows) === 0) {
                    if (again.loginPage && !again.isSchedule) throw new Error(EXPIRED);
                    throw new Error('教务返回的课表是空的（' + term.code + '）：可能这个学期还没排课；' +
                        '如果登录已过期，请重新登录。' + LOGIN_HINT);
                }
                // 回来的页面没写明学期时，沿用请求用的那个
                if (again.term.source !== 'select-selected') again.term = term;
                return again;
            });
    }

    // 课表有课就用；停在某一周时先试整学期，取不到就用眼前这张（parse.js 按 weekOnly 提醒）
    function wholeTerm(flight) {
        if (!onHost || !flight.weekOnly || !flight.term.code) return Promise.resolve(flight);
        return postTerm(flight.term).then(null, function () {
            return flight;
        });
    }

    // 教学周历：只交标题写明的学期、每行首列的周次和格子 title 里的日期。取不到不致命
    function fetchCalendar(term) {
        if (!onHost || !term || !term.code) return Promise.resolve(null);
        return postForm(CALENDAR_PATH, 'xnxq01id=' + encodeURIComponent(term.code)).then(function (html) {
            var doc = htmlToDoc(html);
            var table = doc.getElementById('kbtable');
            if (!table) return null;
            // 周历页的学期下拉框固定显示当前学期，不能拿来判断；只认同一个元素自身文字里的
            // 「…学期教学周历」标题，有一个与请求的学期相符就采用
            var titles = calendarTitles(doc);
            var weeks = [];
            var trs = table.getElementsByTagName('tr');
            for (var r = 0; r < trs.length; r++) {
                var tds = trs[r].getElementsByTagName('td');
                if (!tds.length) continue;
                var week = weekNumber(clean(tds[0].textContent));
                if (!week) continue;
                var dates = [];
                for (var c = 0; c < tds.length; c++) {
                    var date = clean(tds[c].getAttribute('title'));
                    if (/^\d{4}年\d{1,2}月\d{1,2}日?$/.test(date)) dates.push(date);
                }
                weeks.push({ week: week, dates: dates });
            }
            return {
                term: titles.indexOf(term.code) >= 0 ? term.code : (titles[0] || null),
                weeks: weeks
            };
        }).then(null, function () {
            return null;
        });
    }

    function calendarTitles(doc) {
        var texts = [doc.title];
        var nodes = doc.body ? doc.body.getElementsByTagName('*') : [];
        for (var i = -1; i < nodes.length; i++) {
            var node = i < 0 ? doc.body : nodes[i];
            if (!node || /^(SELECT|OPTION|OPTGROUP|SCRIPT|STYLE)$/.test(tagOf(node))) continue;
            var own = '';
            for (var k = 0; k < node.childNodes.length; k++) {
                if (node.childNodes[k].nodeType === 3) own += node.childNodes[k].nodeValue;
            }
            texts.push(own);
        }
        var out = [];
        for (var t = 0; t < texts.length; t++) {
            var m = /(20\d{2})\s*-\s*(20\d{2})\s*学年\s*第?\s*([一二三123])\s*学期\s*(?:教学)?周历/.exec(clean(texts[t]));
            if (m) out.push(m[1] + '-' + m[2] + '-' + cnNumber(m[3]));
        }
        return out;
    }

    // 首列写法照上游 parseInt 的宽松度：「1」「1(单)」「1 九月」「第1周」「第一周」
    function weekNumber(text) {
        var m = /^第?\s*(\d{1,2})(?!\d)/.exec(text);
        if (m) return Number(m[1]);
        m = /^第\s*([一二三四五六七八九十]{1,3})/.exec(text) || /^([一二三四五六七八九十]{1,3})\s*周/.exec(text);
        if (!m) return 0;
        var digits = '一二三四五六七八九';
        var parts = m[1].split('十');
        if (parts.length === 1) return digits.indexOf(m[1]) + 1;
        return (parts[0] ? digits.indexOf(parts[0]) + 1 : 1) * 10 + (parts[1] ? digits.indexOf(parts[1]) + 1 : 0);
    }

    function finish(flight) {
        return fetchCalendar(flight.term).then(function (calendar) {
            return JSON.stringify({
                now: todayIso(),
                term: flight.term,
                weekOnly: flight.weekOnly,
                // 按域名后缀比：不是 xjie.edu.cn 或它的子域就让 parse.js 提醒核对
                offSchool: !/(^|\.)xjie\.edu\.cn$/.test(String(window.location.hostname || '').toLowerCase()),
                calendar: calendar,
                rows: flight.rows
            });
        });
    }

    var found = [];
    var live = harvest(document);
    if (live.isSchedule) found.push(live);
    collectFrames(window, 2, found);
    var i;
    for (i = 0; i < found.length; i++) {
        if (courseCells(found[i].rows) > 0) return wholeTerm(found[i]).then(finish);
    }
    // 页面上读得到课表时不看主机（经别的地址打开也能导）；要另发请求时才要求在教务主机上
    if (!onHost) {
        throw new Error('当前打开的不是新疆工程学院教务系统。' + LOGIN_HINT);
    }
    // 眼前是某个学期的空课表：只取这个学期，不改导别的学期
    for (i = 0; i < found.length; i++) {
        if (found[i].term.source === 'select-selected') return postTerm(found[i].term).then(finish);
    }

    return requestHtml(KB_PATH, { method: 'GET' }).then(function (html) {
        var got = harvest(htmlToDoc(html));
        if (courseCells(got.rows) > 0) return wholeTerm(got).then(finish);
        if (got.loginPage && !got.isSchedule) throw new Error(EXPIRED);
        if (!got.term.code) {
            throw new Error('教务页面里没找到课表和学年学期选项。' + LOGIN_HINT);
        }
        return postTerm(got.term).then(finish);
    });
})()
