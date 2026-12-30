(function () {
    // 中国社会科学院大学 · 本科教务 适配器（提取端）
    // 移植自 shiguang_warehouse 的 UCASS/ucass_01.js（MIT，上游作者 白舟）
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse
    // 上游快照 6e802a4（2026-12-28）；本校脚本提交 e6c6698。
    // 平台：自研 ASP.NET 列表页 /Student/CourseTimetable/MyCourseTimeTable.aspx，「上课安排」列是文字。
    // 没有同平台模板，结构参照 jw-adapters/hnust。
    //
    // 移植改动（逐条对得上 AUDIT.md）：
    //   ① 不弹窗选学期：学期取页面下拉框里服务端标记选中的那一项，不 POST 切换学期；
    //   ② 去掉上游的 showSingleSelection / showAlert / saveCourseConfig / savePresetTimeSlots /
    //      saveImportedCourses / notifyTaskCompletion，只交原始行出去，节次与周次的解释全在 parse.js；
    //   ③ 不移植学分、考试；
    //   ④ 只读「课程名」与「上课安排」两列，学号、姓名、证件号、手机号一概不读、不交出；
    //   ⑤ 当前页（含看得见的同源 iframe）已有课表就直接用，否则只 GET 一次当前学期，单请求 8 秒超时；
    //   ⑥ 登录页、外校主机、可见的密码框：不发请求，提示先连校园 VPN（aTrust）或登录后再点导入；
    //   ⑦ 页面地址只交协议、主机与路径，不交查询串。
    //
    // 只请求当前页同源的相对路径：不读账号密码、不写页面、不外发任何数据。详见 AUDIT.md。
    var JW_HOST = 'ut.ucass.edu.cn';
    var SCHEDULE_PATH = '/Student/CourseTimetable/MyCourseTimeTable.aspx';
    var TIMEOUT_MS = 8000;
    var VPN_HINT = '校外请先连接校园 VPN（aTrust）';

    function clean(value) {
        if (value === null || value === undefined) return '';
        return String(value).replace(/\s+/g, ' ').trim();
    }

    function pad2(n) {
        return (n < 10 ? '0' : '') + n;
    }

    // 提取时刻（本地日期）。parse.js 用它推算第 1 周的周一。不能用 toISOString，北京时间早上会退一天。
    function todayIso() {
        var now = new Date();
        return now.getFullYear() + '-' + pad2(now.getMonth() + 1) + '-' + pad2(now.getDate());
    }

    // 节点或其祖先是否被隐藏（属性或内联样式）。只看属性，不读页面上的任何输入内容。
    function hiddenNode(node) {
        var cur = node;
        while (cur && cur.nodeType === 1) {
            if (cur.hasAttribute && cur.hasAttribute('hidden')) return true;
            if (clean(cur.getAttribute('aria-hidden')).toLowerCase() === 'true') return true;
            var style = clean(cur.getAttribute('style')).replace(/\s+/g, '').toLowerCase();
            if (style.indexOf('display:none') >= 0 || style.indexOf('visibility:hidden') >= 0) return true;
            cur = cur.parentNode;
        }
        return false;
    }

    function visibleNode(el) {
        if (hiddenNode(el)) return false;
        if (typeof el.getClientRects === 'function') return el.getClientRects().length > 0;
        return true;
    }

    function hasVisiblePassword(doc) {
        var inputs = doc.getElementsByTagName('input');
        for (var i = 0; i < inputs.length; i++) {
            if (clean(inputs[i].type).toLowerCase() === 'password' && visibleNode(inputs[i])) return true;
        }
        return false;
    }

    // 当前页上看得见的密码框（含同源可见 iframe 内的）才算登录页；隐藏的「修改密码」弹窗不算。
    function loginFormShown() {
        if (hasVisiblePassword(document)) return true;
        var frames = document.getElementsByTagName('iframe');
        for (var i = 0; i < frames.length; i++) {
            if (!visibleNode(frames[i])) continue;
            try {
                if (frames[i].contentDocument && hasVisiblePassword(frames[i].contentDocument)) return true;
            } catch (e) {
                // 跨域 iframe 读不到，跳过
            }
        }
        return false;
    }

    function loginHint() {
        var loc = window.location;
        var host = clean(loc.hostname).toLowerCase();
        // 只认路径，不扫查询串（?loginFrom=portal 之类不算登录页）
        var path = clean(loc.pathname).toLowerCase();
        if (host !== JW_HOST) {
            return '当前不在本科教务系统。请先登录门户，进入本科教务后再点导入。' + VPN_HINT + '。';
        }
        if (isLoginPath(path) || loginFormShown()) {
            return '当前打开的是登录页。请先登录本科教务，打开课表页面后再点导入。' + VPN_HINT + '。';
        }
        return '';
    }

    function closestTable(el) {
        var node = el;
        while (node && node.nodeType === 1) {
            if (String(node.tagName).toUpperCase() === 'TABLE') return node;
            node = node.parentNode;
        }
        return null;
    }

    function findHeaderRow(doc) {
        var rows = doc.getElementsByTagName('tr');
        for (var i = 0; i < rows.length; i++) {
            var cells = rows[i].cells || [];
            for (var j = 0; j < cells.length; j++) {
                if (clean(cells[j].textContent) === '上课安排') return rows[i];
            }
        }
        return null;
    }

    var BLOCK_TAG = /^(DIV|P|LI|UL|OL|TABLE|TR|TD|H[1-6])$/;

    // 单元格文字：<br> 和块级元素换成换行（parse.js 当时段分隔），行内元素不加
    function rawText(node) {
        var out = '';
        for (var i = 0; i < node.childNodes.length; i++) {
            var child = node.childNodes[i];
            if (child.nodeType === 3) {
                out += String(child.nodeValue).replace(/\s+/g, ' ');
            } else if (child.nodeType === 1) {
                var tag = String(child.tagName).toUpperCase();
                if (hiddenNode(child)) continue;
                if (tag === 'BR') out += '\n';
                else if (BLOCK_TAG.test(tag)) out += '\n' + rawText(child) + '\n';
                else if (tag !== 'SCRIPT' && tag !== 'STYLE') out += rawText(child);
            }
        }
        return out;
    }

    function linesOf(cell) {
        if (!cell) return '';
        var lines = rawText(cell).split('\n'), out = [];
        for (var i = 0; i < lines.length; i++) {
            if (clean(lines[i])) out.push(clean(lines[i]));
        }
        return out.join('\n');
    }

    // 学期：课表是按服务端带 selected 属性的那一项查出来的。不用 value / selectedIndex：
    // 用户改了下拉框没点查询时它们是新值。一项都没带属性才看浏览器当前项，并交 guessed。
    function termOf(doc) {
        var select = doc.getElementById('ddlSemester');
        if (!select || !select.options || !select.options.length) return { code: '', name: '' };
        var idx = -1;
        for (var i = 0; i < select.options.length; i++) {
            if (select.options[i].hasAttribute('selected')) {
                idx = i;
                break;
            }
        }
        var guessed = idx < 0;
        if (guessed) idx = select.selectedIndex >= 0 ? select.selectedIndex : 0;
        var opt = select.options[idx];
        var term = { code: clean(opt.getAttribute('value')), name: clean(opt.textContent) };
        if (guessed) term.guessed = true;
        return term;
    }

    // 只读「课程名」「上课安排」两列，返回 { term, rows: [{ name, text }] }；页面上没有课表表头返回 null。
    function readSchedule(doc) {
        var header = findHeaderRow(doc);
        if (!header) return null;
        var table = closestTable(header);
        if (!table) return null;
        var columns = [];
        for (var c = 0; c < header.cells.length; c++) columns.push(clean(header.cells[c].textContent));
        var nameIndex = -1;
        for (var n = 0; n < columns.length; n++) {
            if (/^课程名(称)?$/.test(columns[n])) {
                nameIndex = n;
                break;
            }
        }
        var timeIndex = columns.indexOf('上课安排');
        if (nameIndex < 0) throw new Error('没有找到课程名那一列，请确认打开的是课表页面。');
        var out = [];
        var rows = table.rows;
        for (var r = header.rowIndex + 1; r < rows.length; r++) {
            var row = rows[r];
            // 单元格数不够的是整行备注或空行
            if (hiddenNode(row) || row.cells.length <= Math.max(nameIndex, timeIndex)) continue;
            // 课程名同样跳过隐藏内容和脚本
            var name = clean(linesOf(row.cells[nameIndex]));
            if (!name || name === columns[nameIndex]) continue;
            var text = linesOf(row.cells[timeIndex]);
            out.push({ name: name, text: text });
        }
        return { term: termOf(doc), rows: out };
    }

    // 按路径段或文件名认登录页：名字以 login 开头或结尾（UserLogin.aspx），LessonSelect.aspx 里的 sso 不算
    function isLoginPath(path) {
        var parts = path.split('/');
        for (var i = 0; i < parts.length; i++) {
            if (/^(cas|sso|logout|loginout)$|^login|login$/.test(parts[i].replace(/\.[a-z]+$/, ''))) return true;
        }
        return false;
    }

    function noTimetable(term) {
        if (term.guessed) return new Error('没有读到课表，请先在页面上选好学期并点查询。');
        return new Error('「' + (term.name || term.code || '当前学期').slice(0, 20) +
            '」这个学期没有课表。要导入别的学期，请在课表页面选好学期并查询后再点导入。');
    }

    function isTimetablePage(win) {
        return String(win.location.pathname).toLowerCase().indexOf(SCHEDULE_PATH.toLowerCase()) >= 0;
    }

    // 当前页没有课表时看一眼同源可见 iframe，学期从同一个文档取
    function readLive() {
        var views = [{ doc: document, win: window }];
        var frames = document.getElementsByTagName('iframe');
        for (var i = 0; i < frames.length; i++) {
            if (!visibleNode(frames[i])) continue;
            try {
                if (frames[i].contentDocument) views.push({ doc: frames[i].contentDocument, win: frames[i].contentWindow });
            } catch (e) {
                // 跨域 iframe 读不到，跳过
            }
        }
        var j;
        for (j = 0; j < views.length; j++) {
            var got = readSchedule(views[j].doc);
            if (got) return got;
        }
        // 已经在课表页、选了学期但没有课表：就是这学期没课，不能另取默认学期顶替
        for (j = 0; j < views.length; j++) {
            if (isTimetablePage(views[j].win) && views[j].doc.getElementById('ddlSemester')) {
                throw noTimetable(termOf(views[j].doc));
            }
        }
        return null;
    }

    function pageUrlOf() {
        var loc = window.location;
        return String(loc.protocol) + '//' + String(loc.host) + String(loc.pathname);
    }

    function payloadOf(got) {
        return JSON.stringify({
            source: 'ucass-timetable',
            pageUrl: pageUrlOf(),
            now: todayIso(),
            term: got.term,
            rows: got.rows
        });
    }

    // 只发一次 GET，单请求 8 秒超时。计时器覆盖到正文读完，收到响应头不算完成。
    function fetchSchedule() {
        var controller = typeof AbortController === 'function' ? new AbortController() : null;
        var timedOut = false;
        var timer = controller ? setTimeout(function () {
            timedOut = true;
            controller.abort();
        }, TIMEOUT_MS) : null;
        var init = { method: 'GET', credentials: 'same-origin' };
        if (controller) init.signal = controller.signal;
        function done() {
            if (timer) clearTimeout(timer);
        }
        // 超时后浏览器抛出的错误名不统一（正文读取中途被 abort 时常见 TypeError），以计时器是否触发为准
        function failOf(error) {
            done();
            if (timedOut || (error && error.name === 'AbortError')) {
                return new Error('查询超时，请检查校园网或 VPN（aTrust）。');
            }
            return new Error('连不上本科教务系统。可能是登录已失效，或没连校园网 / VPN（aTrust），请重新登录后再试。');
        }
        return fetch(SCHEDULE_PATH, init).then(function (response) {
            var path = clean(response.url).replace(/^[a-z]+:\/\/[^\/]+/i, '').split(/[?#]/)[0].toLowerCase();
            if (isLoginPath(path)) {
                done();
                throw new Error('登录状态已失效。请先登录本科教务，打开课表页面后再点导入。' + VPN_HINT + '。');
            }
            if (response.status === 401 || response.status === 403) {
                done();
                throw new Error('教务系统拒绝访问（代码 ' + response.status + '）。请先登录本科教务后再导入。');
            }
            if (response.status < 200 || response.status >= 300) {
                done();
                throw new Error('教务系统返回错误（代码 ' + response.status + '）。');
            }
            return response.text().then(function (text) {
                done();
                return text;
            }, function (error) {
                throw failOf(error);
            });
        }, function (error) {
            throw failOf(error);
        }).then(function (html) {
            return new DOMParser().parseFromString(html, 'text/html');
        });
    }

    var hint = loginHint();
    if (hint) throw new Error(hint);

    var live = readLive();
    if (live) return payloadOf(live);

    return fetchSchedule().then(function (doc) {
        var got = readSchedule(doc);
        if (!got) {
            if (doc.getElementById('ddlSemester')) throw noTimetable(termOf(doc));
            throw new Error('没有读到课表，可能是登录已失效。请重新登录本科教务，打开课表页面后再点导入。');
        }
        return payloadOf(got);
    });
})()
