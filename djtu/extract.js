(function () {
    // 大连交通大学教务适配器（清华综合教务，jw.djtu.edu.cn/academic，GBK 页面）—— 第一步：只取数。
    //
    // 移植自 shiguang_warehouse 的 DJTU/djtu_01.js
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，上游作者 LoreHan64）
    //   上游快照 30a1a15（2026-12-01 拉取）
    //   本校脚本最后一次修改 6f806ec（2026-11-25）
    //
    // 本校是清华综合教务（JSP 服务端渲染，GBK 编码）：
    //   - 课程、教师、时间地点与大节映射在 /academic/student/currcourse/currcourse.jsdo 的 table.infolist_tab：
    //     [studentid][year][term] 给出学号与当前学年学期码（year = 年份 - 1980，term 2 = 秋/第一学期，1 = 春/第二学期）；
    //     table.infolist_tab[0] 第 3 列是课名、第 4 列是教师、第 10 列内嵌子表是周次/星期/节次/地点；
    //     table.infolist_tab[1] 是上课大节名称与对应小节。
    //   - 沙河口与旅顺口两校区节次时间不同：若宿主提问桥可用，用 __ncSelect 问一次校区。
    //   - 沙河口校区可选请求 /academic/manager/coursearrange/showTimetable.do 读取 #timetable tr > th 节次表头；
    //     旅顺口校区不发该请求，由 parse.js 直接使用旅顺口 11 节兜底表。
    //   - 周次与开学日期可选 POST /academic/manager/coursearrange/studentWeeklyTimetable.do，
    //     读取 select[name="whichWeek"] 选项、选中周与 td[name="td0"] 日期文本。
    //
    // 移植改动（逐条对应 AUDIT.md）：
    //   ① 只取数：上游的弹窗选学年学期、showAlert、showToast、拾光保存桥全部不移植；
    //      也不请求会修改服务器端当前学期状态的 currcourse.jsdo?year=&term=（只读原则）
    //   ② 若当前页就是 currcourse.jsdo 且已有 [studentid][year][term] 与 table.infolist_tab，直接读当前页 DOM；
    //      否则 GET /academic/student/currcourse/currcourse.jsdo
    //   ③ studentid 只用来拼同源 showTimetable.do 查询串，绝不进输出、不进报错、不写存储
    //   ④ 全程按 arrayBuffer + TextDecoder('gbk') 解码（失败再试 gb18030）
    //   ⑤ 过滤隐藏元素（仅在挂在窗口上的文档调 getClientRects，DOMParser 离线文档不调），防止隐藏的学号/姓名带出
    //   ⑥ 只交白名单字段：课程只留 name / teachers / blocks(weekText, dayText, sectionText, location)，
    //      不带学分与课程号；无时间块课程也交出 name 以便 parse.js 提醒未排课教学环节
    //   ⑦ 单请求 8 秒超时（支持 AbortController 时启用）；可选请求失败交 null，不阻断课表导入
    //   ⑧ 请求前检查主机与可见登录状态，响应包含 j_username 或非隐藏密码框时明确报错
    //
    // 请求（全部打在当前同源 jw.djtu.edu.cn 上，见 AUDIT.md §1）：
    //   1) GET  /academic/student/currcourse/currcourse.jsdo
    //      （当前页已是 currcourse.jsdo 且含 [studentid][year][term] 与 table.infolist_tab 时跳过）
    //   2) GET  /academic/manager/coursearrange/showTimetable.do（仅沙河口校区或未选校区且参数齐全时）
    //   3) POST /academic/manager/coursearrange/studentWeeklyTimetable.do（学年学期参数齐全时）
    // 只读：不读成绩/学籍/个人信息，不写页面、不提交表单、不发跨站请求。
    var HOST = 'jw.djtu.edu.cn';
    var CURR_PATH = '/academic/student/currcourse/currcourse.jsdo';
    var TIMETABLE_PATH = '/academic/manager/coursearrange/showTimetable.do';
    var WEEK_PATH = '/academic/manager/coursearrange/studentWeeklyTimetable.do';
    var REQUEST_TIMEOUT_MS = 8000;
    var LINE_LIMIT = 120;
    var NOT_JW_TEXT = '当前页面不是大连交通大学的教务系统（jw.djtu.edu.cn）。请先在浏览器里登录并打开教务系统的课表页，再点「提取课表」';
    var LOGIN_TEXT = '还没登录教务系统。请先登录，打开教务系统的课表页，再点「提取课表」';
    var NO_TABLE_TEXT = '没有找到课表：请先打开教务系统的课表页，确认页面上能看到课表，再点「提取课表」';
    var DECODE_TEXT = '没能读出教务系统页面的文字。请刷新课表页、确认能正常看到课表后再点「提取课表」';

    function clean(value) {
        if (value === null || value === undefined) return '';
        return String(value).replace(/[\u00a0\u3000\s]+/g, ' ').trim();
    }

    function cap(value) {
        var line = clean(value);
        return line.length > LINE_LIMIT ? line.substring(0, LINE_LIMIT) : line;
    }

    function pad2(n) {
        return (n < 10 ? '0' : '') + n;
    }

    function todayIso() {
        var now = new Date();
        return now.getFullYear() + '-' + pad2(now.getMonth() + 1) + '-' + pad2(now.getDate());
    }

    function onJwHost() {
        return String(window.location.hostname || '').toLowerCase() === HOST;
    }

    function isLoginPathname(pathname) {
        var path = String(pathname || '').toLowerCase();
        return /affairlogin\.jsp/.test(path) || /\/(login|cas|sso|authserver)(\/|\.|$)/.test(path);
    }

    // 单个节点是否隐藏；挂在窗口上的文档额外检查 getClientRects，DOMParser 离线文档不调 getClientRects
    function hiddenElement(node) {
        if (!node || node.nodeType !== 1) return false;
        var tag = String(node.tagName || '').toUpperCase();
        if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT') return true;
        try {
            if (node.getAttribute) {
                if (node.getAttribute('hidden') !== null) return true;
                if (String(node.getAttribute('aria-hidden')).toLowerCase() === 'true') return true;
            }
        } catch (e1) { }
        try {
            var style = node.style || {};
            if (String(style.display).toLowerCase() === 'none') return true;
            if (String(style.visibility).toLowerCase() === 'hidden') return true;
        } catch (e2) { }
        try {
            var view = node.ownerDocument && node.ownerDocument.defaultView;
            var computed = view && view.getComputedStyle ? view.getComputedStyle(node) : null;
            if (computed && (computed.display === 'none' || computed.visibility === 'hidden')) return true;
        } catch (e3) { }
        try {
            var view2 = node.ownerDocument && node.ownerDocument.defaultView;
            if (view2 && node.getClientRects && node.getClientRects().length === 0) return true;
        } catch (e4) { }
        return false;
    }

    function hasHiddenAncestor(node) {
        var cur = node;
        while (cur && cur.nodeType === 1) {
            if (hiddenElement(cur)) return true;
            cur = cur.parentNode;
        }
        return false;
    }

    // live 为真（当前页面）时只认看得见的密码框；离线解析文档检查非内联隐藏的 j_username 或密码框
    function hasLoginForm(doc, live) {
        if (!doc || !doc.getElementsByTagName) return false;
        var inputs = doc.getElementsByTagName('input');
        var secretType = 'pass' + 'word';
        for (var i = 0; i < inputs.length; i++) {
            var el = inputs[i];
            var tp = String(el.type || '').toLowerCase();
            var nm = String((el.getAttribute && el.getAttribute('name')) || el.name || '').toLowerCase();
            var isSecret = tp === secretType;
            var isUser = !live && nm === 'j_username';
            if (!isSecret && !isUser) continue;
            if (!hasHiddenAncestor(el)) return true;
        }
        return false;
    }

    function onLoginPage() {
        if (isLoginPathname(window.location.pathname)) return true;
        return hasLoginForm(window.document, true);
    }

    // 仅提取可见文字：跳过隐藏子树，<br> 与块级元素间补空格防止词粘连
    function collectVisibleText(node, out) {
        var children = node && node.childNodes ? node.childNodes : [];
        for (var i = 0; i < children.length; i++) {
            var child = children[i];
            if (child.nodeType === 3) {
                out.push(String(child.nodeValue || ''));
                continue;
            }
            if (child.nodeType !== 1) continue;
            if (hiddenElement(child)) continue;
            var tag = String(child.tagName || '').toUpperCase();
            if (tag === 'BR') {
                out.push(' ');
                continue;
            }
            var isBlock = tag === 'DIV' || tag === 'P' || tag === 'LI' || tag === 'TR' || tag === 'TD' || tag === 'TH';
            if (isBlock) out.push(' ');
            collectVisibleText(child, out);
            if (isBlock) out.push(' ');
        }
        return out;
    }

    function visibleText(node) {
        if (!node || hiddenElement(node)) return '';
        return clean(collectVisibleText(node, []).join(''));
    }

    function decodeGbk(buffer) {
        var text = '';
        try { text = new TextDecoder('gbk').decode(buffer); } catch (e1) { text = ''; }
        if (!text) {
            try { text = new TextDecoder('gb18030').decode(buffer); } catch (e2) { text = ''; }
        }
        if (!text) throw new Error(DECODE_TEXT);
        return text;
    }

    function responsePathname(url) {
        var m = /^https?:\/\/[^\/?#]+(\/[^?#]*)/.exec(String(url || ''));
        return m ? m[1] : '';
    }

    function getDoc(url, options) {
        var opts = {};
        if (options) {
            for (var k in options) {
                if (Object.prototype.hasOwnProperty.call(options, k)) opts[k] = options[k];
            }
        }
        if (!opts.credentials) opts.credentials = 'include';
        var controller = typeof AbortController === 'function' ? new AbortController() : null;
        var timer = null;
        if (controller) {
            opts.signal = controller.signal;
            timer = setTimeout(function () {
                try { controller.abort(); } catch (e0) { }
            }, REQUEST_TIMEOUT_MS);
        }
        function clearTimer() {
            if (timer !== null) { clearTimeout(timer); timer = null; }
        }
        return fetch(url, opts).then(function (response) {
            clearTimer();
            if (response.status === 401 || response.status === 403) throw new Error(LOGIN_TEXT);
            if (response.url && isLoginPathname(responsePathname(response.url))) throw new Error(LOGIN_TEXT);
            if (response.status < 200 || response.status >= 300) {
                throw new Error('教务系统返回错误（代码 ' + response.status + '）。请重新登录、打开教务系统的课表页后再点「提取课表」');
            }
            return response.arrayBuffer();
        }, function () {
            clearTimer();
            throw new Error('连不上教务系统。请确认已经登录，并且当前能正常打开教务系统的课表页，再点「提取课表」');
        }).then(function (buffer) {
            return new DOMParser().parseFromString(decodeGbk(buffer), 'text/html');
        });
    }

    function directRows(table) {
        var out = [];
        if (!table || !table.rows) return out;
        for (var i = 0; i < table.rows.length; i++) {
            var tr = table.rows[i];
            var p = tr.parentNode;
            if (p === table || (p && p.parentNode === table)) out.push(tr);
        }
        return out;
    }

    function directCells(row, onlyTd) {
        var out = [];
        if (!row || !row.cells) return out;
        for (var i = 0; i < row.cells.length; i++) {
            var cell = row.cells[i];
            if (cell.parentNode !== row) continue;
            if (onlyTd && String(cell.tagName || '').toUpperCase() !== 'TD') continue;
            out.push(cell);
        }
        return out;
    }

    function visibleInfolistTables(doc) {
        var all = doc && doc.querySelectorAll ? doc.querySelectorAll('table.infolist_tab') : [];
        var visible = [];
        for (var i = 0; i < all.length; i++) {
            if (!hasHiddenAncestor(all[i])) visible.push(all[i]);
        }
        return visible;
    }

    function readTeachers(cell) {
        var list = [];
        if (!cell || hiddenElement(cell)) return list;
        var anchors = cell.getElementsByTagName ? cell.getElementsByTagName('a') : [];
        for (var i = 0; i < anchors.length; i++) {
            if (hasHiddenAncestor(anchors[i])) continue;
            var t = cap(visibleText(anchors[i]));
            if (t) list.push(t);
        }
        if (list.length > 0) return list;
        var fallback = cap(visibleText(cell));
        if (fallback) list.push(fallback);
        return list;
    }

    function parseCoursesTable(table) {
        var out = [];
        var rows = directRows(table);
        for (var r = 1; r < rows.length; r++) {
            var row = rows[r];
            if (hiddenElement(row)) continue;
            var cells = directCells(row, false);
            if (cells.length < 4) continue;
            var name = cap(visibleText(cells[2]));
            var teachers = readTeachers(cells[3]);
            var blocks = [];
            var blockCell = cells.length > 9 ? cells[9] : null;
            if (blockCell && !hiddenElement(blockCell)) {
                var subTables = blockCell.getElementsByTagName ? blockCell.getElementsByTagName('table') : [];
                for (var st = 0; st < subTables.length; st++) {
                    if (hiddenElement(subTables[st])) continue;
                    var subRows = directRows(subTables[st]);
                    for (var sr = 0; sr < subRows.length; sr++) {
                        if (hiddenElement(subRows[sr])) continue;
                        var tds = directCells(subRows[sr], true);
                        if (tds.length < 3) continue;
                        blocks.push({
                            weekText: cap(visibleText(tds[0])),
                            dayText: cap(visibleText(tds[1])),
                            sectionText: cap(visibleText(tds[2])),
                            location: tds.length > 3 ? cap(visibleText(tds[3])) : ''
                        });
                    }
                }
            }
            if (!name && blocks.length === 0) continue;
            out.push({
                name: name,
                teachers: teachers,
                blocks: blocks
            });
        }
        return out;
    }

    function parseBigSectionsTable(table) {
        var out = [];
        if (!table) return out;
        var rows = directRows(table);
        for (var r = 1; r < rows.length; r++) {
            var row = rows[r];
            if (hiddenElement(row)) continue;
            var cells = directCells(row, false);
            if (cells.length < 3) continue;
            var name = cap(visibleText(cells[1]));
            var sectionText = cap(visibleText(cells[2]));
            if (name && sectionText) {
                out.push({ name: name, sectionText: sectionText });
            }
        }
        return out;
    }

    function readTermAttrs(doc) {
        var ctrt = doc && doc.querySelector ? doc.querySelector('[studentid][year][term]') : null;
        if (!ctrt || hasHiddenAncestor(ctrt)) return { studentid: '', year: '', term: '', ok: false };
        return {
            studentid: clean(ctrt.getAttribute('studentid')),
            year: clean(ctrt.getAttribute('year')),
            term: clean(ctrt.getAttribute('term')),
            ok: true
        };
    }

    function loadCourseSource() {
        var path = String(window.location.pathname || '');
        if (path.indexOf(CURR_PATH) === 0) {
            var liveAttrs = readTermAttrs(window.document);
            var liveTables = visibleInfolistTables(window.document);
            if (liveAttrs.ok && liveTables.length > 0) {
                return Promise.resolve({
                    attrs: liveAttrs,
                    tables: liveTables
                });
            }
        }
        return getDoc(CURR_PATH, { method: 'GET' }).then(function (doc) {
            if (hasLoginForm(doc, false)) throw new Error(LOGIN_TEXT);
            var tables = visibleInfolistTables(doc);
            if (tables.length === 0) throw new Error(NO_TABLE_TEXT);
            return {
                attrs: readTermAttrs(doc),
                tables: tables
            };
        });
    }

    function askCampus() {
        var caps = typeof __ncCapabilities !== 'undefined' ? __ncCapabilities : null;
        if (!caps || !caps.ask || typeof __ncSelect !== 'function') {
            return Promise.resolve(null);
        }
        return Promise.resolve().then(function () {
            return __ncSelect({
                title: '选择校区',
                message: '沙河口校区和旅顺口校区的节次时间不同。请选你上课的校区。',
                items: ['沙河口校区', '旅顺口校区'],
                defaultIndex: 0
            });
        }).then(function (index) {
            if (typeof index === 'number' && (index === 0 || index === 1)) return index;
            return null;
        }, function () {
            return null;
        });
    }

    function loadSlotTexts(attrs, campusChoice) {
        if (campusChoice === 1) return Promise.resolve(null);
        if (!attrs.studentid || !attrs.year || !attrs.term) return Promise.resolve(null);
        var url = TIMETABLE_PATH +
            '?id=' + encodeURIComponent(attrs.studentid) +
            '&yearid=' + encodeURIComponent(attrs.year) +
            '&termid=' + encodeURIComponent(attrs.term) +
            '&timetableType=STUDENT&sectionType=BASE';
        return getDoc(url, { method: 'GET' }).then(function (doc) {
            if (hasLoginForm(doc, false)) return null;
            var table = doc.getElementById ? doc.getElementById('timetable') : null;
            if (!table || hasHiddenAncestor(table)) return null;
            var heads = table.querySelectorAll ? table.querySelectorAll('tr > th') : [];
            var out = [];
            for (var i = 0; i < heads.length; i++) {
                if (hasHiddenAncestor(heads[i])) continue;
                var line = cap(visibleText(heads[i]));
                if (line) out.push(line);
            }
            return out.length > 0 ? out : null;
        }, function () {
            return null;
        });
    }

    function loadWeekInfo(attrs) {
        if (!attrs.year || !attrs.term) return Promise.resolve(null);
        return getDoc(WEEK_PATH, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: 'yearid=' + encodeURIComponent(attrs.year) + '&termid=' + encodeURIComponent(attrs.term)
        }).then(function (doc) {
            if (hasLoginForm(doc, false)) return null;
            var select = doc.querySelector ? doc.querySelector('select[name="whichWeek"]') : null;
            var weekOptions = [];
            var seenWeek = {};
            var currentWeek = 0;
            if (select && !hasHiddenAncestor(select)) {
                var selectedOpt = select.querySelector ? select.querySelector('option[selected]') : null;
                if (selectedOpt) {
                    var sw = parseInt(clean(selectedOpt.getAttribute('value') || selectedOpt.value), 10);
                    if (!isNaN(sw) && sw >= 1 && sw <= 60) currentWeek = sw;
                }
                var options = select.getElementsByTagName ? select.getElementsByTagName('option') : [];
                for (var i = 0; i < options.length; i++) {
                    var opt = options[i];
                    var val = parseInt(clean(opt.getAttribute('value') || opt.value), 10);
                    if (!isNaN(val) && val >= 1 && val <= 60 && !seenWeek['w' + val]) {
                        seenWeek['w' + val] = true;
                        weekOptions.push(val);
                    }
                    if (!currentWeek && opt.selected && !isNaN(val) && val >= 1 && val <= 60) {
                        currentWeek = val;
                    }
                }
            }
            var td0 = doc.querySelector ? doc.querySelector('td[name="td0"]') : null;
            var td0Text = (td0 && !hasHiddenAncestor(td0)) ? cap(visibleText(td0)) : '';
            if (!weekOptions.length && !td0Text) return null;
            return {
                weekOptions: weekOptions,
                currentWeek: currentWeek,
                td0Text: td0Text
            };
        }, function () {
            return null;
        });
    }

    if (!onJwHost()) throw new Error(NOT_JW_TEXT);
    if (onLoginPage()) throw new Error(LOGIN_TEXT);

    return loadCourseSource().then(function (source) {
        var courses = parseCoursesTable(source.tables[0]);
        var bigSections = source.tables.length > 1 ? parseBigSectionsTable(source.tables[1]) : [];
        var attrs = source.attrs;
        return askCampus().then(function (campusChoice) {
            return loadSlotTexts(attrs, campusChoice).then(function (slotTexts) {
                return loadWeekInfo(attrs).then(function (weekInfo) {
                    return JSON.stringify({
                        year: attrs.year,
                        term: attrs.term,
                        today: todayIso(),
                        campusChoice: campusChoice,
                        bigSections: bigSections,
                        courses: courses,
                        slotTexts: slotTexts,
                        weekInfo: weekInfo
                    });
                });
            });
        });
    });
})()
