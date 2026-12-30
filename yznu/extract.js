(function () {
    // 长江师范学院 教务适配器 —— 强智科技「教务管理系统」学生端理论课表（/jsxsd/）。
    // 移植自 shiguang_warehouse 的 YZNU/yznu_01.js（MIT，上游作者 RunRunxka）
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse
    // 上游快照 6e802a4（2026-12-28），脚本提交 6ece9ae。
    //
    // 取数流程（只读，不弹窗、不保存、不写页面）：
    //   ① 当前页（含看得见的同源子框架）就是课表页时直接读它：学期按服务端标了 selected 的那一项；
    //      否则 GET 课表页（不带查询串），登录页或找不到学期则报错；
    //   ② 页面停在某一周（周次下拉框不是「全部」），或学期、周次没有标出选中项时，按上游参数 POST 重新查整学期
    //      （xnxq01id、zc=、sfFD=1、kbjcmsid；页面上读不到 kbjcmsid 就不带它）；
    //   ③ POST 教学周历（取不到不致命：parse.js 兜底并提醒）。
    // 单请求 8 秒超时，整个脚本 20 秒内。
    //
    // 移植改动（逐条对得上 AUDIT.md）：
    //   ① 不弹窗选学期（上游 showSingleSelection）：学期取页面当前选中的那一学期；
    //   ② 去掉上游的 showToast、saveCourseConfig、savePresetTimeSlots、saveImportedCourses、notifyTaskCompletion；
    //   ③ 课表只交原始结构（每格的星期列与内容片段），课名、周次、节次、教师、地点的解释全在 parse.js；
    //   ④ 隐藏的行、格子与片段不读取（上游不判隐藏）；
    //   ⑤ 单请求 8 秒超时、整体 20 秒上限（上游没有）；
    //   ⑥ 页面地址不交（查询串可能带学号）；
    //   ⑦ 学分、考试不移植。
    var ORIGIN = 'https://jwxt.yznu.edu.cn';
    var HOST = 'jwxt.yznu.edu.cn';
    var SCHEDULE_PATH = '/jsxsd/xskb/xskb_list.do';
    var CALENDAR_PATH = '/jsxsd/jxzl/jxzl_query';
    var LOGIN_TEXT = '请登录长江师范学院教务系统后重新导入。';
    var BUDGET_MS = 20000;
    var REQUEST_MS = 8000;
    var DASH_LINE = /^-{21}$/;
    var startedAt = Date.now();

    function left() {
        return BUDGET_MS - (Date.now() - startedAt);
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

    function clean(value) {
        return String(value === null || value === undefined ? '' : value).replace(/\s+/g, ' ').trim();
    }

    function hasClass(node, name) {
        var classes = ' ' + attrOf(node, 'class').replace(/\s+/g, ' ') + ' ';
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

    // 隐藏只看标记：hidden 属性、aria-hidden="true"、内联 display:none / visibility:hidden。抓到的是离线文档，没有布局可查。
    function isHidden(el) {
        if (el.hasAttribute('hidden') || attrOf(el, 'aria-hidden') === 'true') return true;
        return /display\s*:\s*none|visibility\s*:\s*hidden/i.test(attrOf(el, 'style'));
    }

    // 节点自己或祖先（到 stop 为止，不含 stop）里有隐藏标记
    function hiddenChain(node, stop) {
        var at = node;
        while (at && at !== stop && at.nodeType === 1) {
            if (isHidden(at)) return true;
            at = at.parentNode;
        }
        return false;
    }

    // 下拉框的选中项：有服务端写的 selected 属性的那一项（用户改了下拉框没点查询时 el.value 已是新值，页面课表仍是旧的）；
    // 一项都没标时才看当前选中项，并告诉 parse.js 这是猜的
    function optionOf(sel) {
        var opts = sel.getElementsByTagName('option');
        // 几项都带 selected 时浏览器认最后一项；option.value 在没写 value 属性时就是它的文字
        for (var i = opts.length - 1; i >= 0; i--) {
            if (opts[i].hasAttribute('selected')) return { value: String(opts[i].value), source: 'selected' };
        }
        return opts.length ? { value: String(sel.value || ''), source: 'guessed' } : null;
    }

    // 下拉框或隐藏输入框的值与来源；页面上没有返回 null
    function fieldOf(doc, name) {
        var el = doc.querySelector('[name="' + name + '"]');
        if (!el) return null;
        return tagOf(el) === 'SELECT' ? optionOf(el) : { value: attrOf(el, 'value'), source: 'selected' };
    }

    // 只有看得见的密码框才算登录页（隐藏的「修改密码」弹窗不算）；只判断有没有，不读它的值
    function visiblePassword(doc) {
        var inputs = doc.getElementsByTagName('input');
        for (var i = 0; i < inputs.length; i++) {
            if (attrOf(inputs[i], 'type').toLowerCase() === 'password' && !hiddenChain(inputs[i], null)) return true;
        }
        return false;
    }

    // 当前页面或看得见的同源子框架里的课表页；没有返回 null。教学周历页没有周次下拉框，不会认错
    function findPage(doc, depth) {
        if (doc.getElementById('kbtable') && doc.querySelector('[name="xnxq01id"]') &&
            doc.querySelector('[name="zc"]')) return doc;
        var frames = depth < 3 ? doc.querySelectorAll('iframe, frame') : [];
        for (var i = 0; i < frames.length; i++) {
            if (!frames[i].getClientRects().length) continue;
            var inner = null;
            try {
                inner = frames[i].contentDocument;
            } catch (e) {
                inner = null;
            }
            var found = inner && inner.documentElement ? findPage(inner, depth + 1) : null;
            if (found) return found;
        }
        return null;
    }

    // 一个请求：8 秒超时（连正文一起算），且不超过整体 20 秒的剩余时间。redirect:'error' 让跳去别处的请求直接失败
    function request(path, body) {
        var ms = Math.min(REQUEST_MS, left());
        if (ms <= 0) return Promise.reject(new Error('教务响应超过 20 秒仍未完成，未导入，请稍后重试。'));
        var controller = typeof AbortController === 'function' ? new AbortController() : null;
        var options = { method: body ? 'POST' : 'GET', mode: 'same-origin', redirect: 'error', credentials: 'same-origin' };
        if (body) {
            options.headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
            options.body = body;
        }
        if (controller) options.signal = controller.signal;
        // 定时器同时管放弃等待和取消请求：没有 AbortController 时也能按时放弃
        return new Promise(function (resolve, reject) {
            var timer = setTimeout(function () {
                if (controller) controller.abort();
                reject(new Error('教务请求超过 8 秒没有响应，未导入，请稍后重试。'));
            }, ms);
            fetch(ORIGIN + path, options).then(function (response) {
                return response.text().then(function (text) {
                    return { status: response.status, text: text };
                });
            }).then(function (res) {
                clearTimeout(timer);
                resolve(res);
            }, function () {
                clearTimeout(timer);
                reject(new Error('教务请求失败，请检查网络和登录状态。'));
            });
        }).then(function (res) {
            if (res.status === 504) throw new Error('教务网关超时，未导入，请稍后重试。');
            if (res.status === 401 || res.status === 403) throw new Error('教务系统拒绝访问（' + res.status + '）。' + LOGIN_TEXT);
            if (res.status < 200 || res.status >= 300) throw new Error('教务系统返回错误（代码 ' + res.status + '），请稍后重试。');
            return new DOMParser().parseFromString(res.text, 'text/html');
        });
    }

    // 教学周历：只交标题、周号、表头的星期和日期格子里匹配到的日期，别的文字一概不带出。取不到返回 null，由 parse.js 兜底并提醒
    function readCalendar(doc) {
        var table = doc.getElementById('kbtable');
        if (!table) return null;
        var font = doc.querySelector('center font');
        var heading = font ? clean(font.textContent).replace(/\s/g, '') : '';
        var rows = [];
        var trs = table.getElementsByTagName('tr');
        for (var r = 0; r < trs.length; r++) {
            var kids = childElements(trs[r]);
            if (!kids.length) continue;
            var first = clean(kids[0].textContent);
            // 周号认「18」「第18周」「18(考试)」「17考试」，只交数字
            var num = /^第?(\d{1,2})周?(?:[(（][^()（）]*[)）]|(?![月日年节])[\u4e00-\u9fa5]{0,6})?$/.exec(first.replace(/\s/g, ''));
            var cells = [{ text: num ? num[1] : (/^(周号|周次)$/.test(first) ? first : ''), title: '' }];
            for (var k = 1; k < kids.length && k <= 7; k++) {
                var day = r === 0 ? /^星期[一二三四五六日天]$/.exec(clean(kids[k].textContent)) : null;
                var date = /\d{4}年\d{1,2}月\d{1,2}日?/.exec(attrOf(kids[k], 'title'));
                cells.push({ text: day ? day[0] : '', title: date ? date[0] : '' });
            }
            rows.push(cells);
        }
        return { heading: /教学周历$/.test(heading) ? heading : '', rows: rows };
    }

    function calendarOf(term) {
        if (left() <= 0) return Promise.resolve(null);
        return request(CALENDAR_PATH, 'xnxq01id=' + encodeURIComponent(term)).then(readCalendar, function () {
            return null;
        });
    }

    // 版面上不占位置：hidden 属性与内联 display:none。visibility:hidden、aria-hidden 的行和格子仍占位置
    function outOfLayout(node, stop) {
        for (var at = node; at && at !== stop && at.nodeType === 1; at = at.parentNode) {
            if (at.hasAttribute('hidden') || /display:none/.test(attrOf(at, 'style').replace(/\s+/g, '').toLowerCase())) return true;
        }
        return false;
    }

    // 表头格写的是星期几：认得出唯一一个星期名就算（「星期日 Sun」「周一 6日」「周日（星期日）」）；「周日程」不算。认不出返回 0
    function namedDay(text) {
        var re = /(?:星期|礼拜|周)([一二三四五六日天])(?!程)/g;
        var found = 0;
        var m;
        while ((m = re.exec(text)) !== null) {
            var day = '一二三四五六日'.indexOf(m[1] === '天' ? '日' : m[1]) + 1;
            if (found && found !== day) return 0;
            found = day;
        }
        return found;
    }

    // 一行是不是星期表头：至少两个不同的星期名；只写「一」「二」的要整行有五个以上才认。返回 {列号: 星期几} 或 null
    function headerOf(row) {
        var named = {};
        var bare = {};
        var names = 0;
        var bares = 0;
        var seen = {};
        for (var i = 0; i < row.length; i++) {
            if (row[i].cell.querySelector('.kbcontent') || isHidden(row[i].cell)) continue;
            var text = clean(row[i].cell.textContent).replace(/\s/g, '');
            var one = /^[一二三四五六日天]$/.test(text) ? '一二三四五六日'.indexOf(text === '天' ? '日' : text) + 1 : 0;
            var day = namedDay(text) || one;
            if (!day) continue;
            if (!seen[day]) {
                seen[day] = true;
                if (one) bares++;
                else names++;
            }
            for (var k = 0; k < row[i].across; k++) (one ? bare : named)[row[i].col + k] = day;
        }
        if (names >= 2) {
            for (var col in bare) named[col] = named[col] || bare[col];
            return named;
        }
        return bares >= 5 ? bare : null;
    }

    // 按浏览器排版排出每个格子占的列（rowspan 不出所在的行组，rowspan="0" 跨到组末尾），星期几以表头所在的列为准。
    // 表头认不全时按从左到右排，并记 guessed，由 parse.js 提醒核对。返回 { cells: [td], days: [星期几], guessed }
    function gridOf(table) {
        var rows = [];
        for (var r = 0; r < table.rows.length; r++) {
            if (!outOfLayout(table.rows[r], table)) rows.push(table.rows[r]);
        }
        var taken = [];
        var cells = [];
        var cols = [];
        var header = null;
        var width = 0;
        for (var line = 0; line < rows.length; line++) {
            var below = 0;
            while (line + below + 1 < rows.length && rows[line + below + 1].parentNode === rows[line].parentNode) below++;
            var col = 0;
            var row = [];
            for (var c = 0; c < rows[line].cells.length; c++) {
                var cell = rows[line].cells[c];
                if (outOfLayout(cell, rows[line])) continue;
                while (taken[line] && taken[line][col]) col++;
                var across = parseInt(attrOf(cell, 'colspan'), 10) || 1;
                var span = parseInt(attrOf(cell, 'rowspan'), 10);
                var down = span === 0 ? below : Math.min((span || 1) - 1, below);
                for (var y = 1; y <= down; y++) {
                    taken[line + y] = taken[line + y] || [];
                    for (var x = 0; x < across; x++) taken[line + y][col + x] = true;
                }
                row.push({ cell: cell, col: col, across: across });
                cells.push(cell);
                cols.push(col);
                col += across;
                width = Math.max(width, col);
            }
            header = header || headerOf(row);
        }
        var known = !!header;
        for (var i = 0; i < cells.length; i++) {
            if (known && cells[i].querySelector('.kbcontent') && !header[cols[i]]) known = false;
        }
        var lead = Math.max(0, width - 8);
        var days = cols.map(function (at) { return known ? (header[at] || -1) : at - lead; });
        return { cells: cells, days: days, guessed: !known };
    }

    // 课程卡片里的 span：没有属性，后代只能是不带 title、也不隐藏的 font，才当作普通课名文字
    function isPlainSpan(span) {
        if (span.attributes.length) return false;
        var inner = span.getElementsByTagName('*');
        for (var i = 0; i < inner.length; i++) {
            if (tagOf(inner[i]) !== 'FONT' || inner[i].hasAttribute('title') || isHidden(inner[i])) return false;
        }
        return true;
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

    // 只删课名前面的学号一类数字，汉字一个不连带删；课名后面的数字全部保留：
    //   单独成段的纯数字（合计 6 位以上，可分段写；几段都是年份的不算，「2026」「2026-2027」这种）：排在最前，或夹在「姓名」和课名之间时删掉；
    //   整张卡片只有数字时也删。一段开头的「学号 课名」「姓名 学号 课名」只删数字
    function withoutIds(card) {
        var texts = card.filter(function (token) { return token.t === 't'; });
        function pure(text) {
            return /^[0-9０-９][0-9０-９\s\-]*$/.test(text);
        }
        // 像课名开头：两个以上汉字或字母起头，不是「实验班」一类的班名
        function title(text) {
            return /^(?![^\s]*班)[\u4e00-\u9fa5A-Za-z]{2}/.test(text);
        }
        var words = texts.some(function (token) { return !pure(token.v); });
        var run = [];
        var gone = [];
        texts.forEach(function (token, index) {
            if (pure(token.v)) {
                run.push(token);
                if (index + 1 < texts.length && pure(texts[index + 1].v)) return;
                var digits = run.map(function (t) { return t.v.replace(/[\s\-]/g, ''); }).join('');
                var years = run.every(function (t) { return /^20\d\d(\s*-\s*20\d\d)?$/.test(t.v); });
                var start = index - run.length + 1;
                var after = texts[index + 1];
                var before = texts.slice(0, start).every(function (t) { return /^[\u4e00-\u9fa5·]{2,4}$/.test(t.v); });
                if (digits.length >= 6 && !years && (!words || (after && (start === 0 || (before && title(after.v)))))) {
                    gone = gone.concat(run);
                }
                run = [];
            }
        });
        return card.filter(function (token) {
            if (token.t !== 't') return true;
            if (gone.indexOf(token) >= 0) return false;
            if (pure(token.v)) return true;
            var next = texts[texts.indexOf(token) + 1];
            token.v = token.v.replace(/^[0-9０-９]{6,}\s+(?!班)/, '')
                .replace(/^([\u4e00-\u9fa5·]{2,4}\s+)[0-9０-９]{6,}\s+(?=(?![^\s]*班)[\u4e00-\u9fa5A-Za-z]{2})/, '$1');
            // 「姓名 学号」单独一段、下一段才是课名
            if (next && title(next.v)) token.v = token.v.replace(/^([\u4e00-\u9fa5·]{2,4})\s+[0-9０-９]{8,}$/, '$1');
            return !!token.v;
        });
    }

    // 一格里的内容按顺序交成片段：t 课名文字、s 分隔线、f 老师 / 周次(节次) / 教室、b 认不出的内容（不带出它的文字）、
    // n 一张没有上课时间的卡片（整张只交这个记号）。课名同上游：只取裸文本和无属性 span 里的文字；
    // 没有 title 的 font 不并进课名。字段后面的裸文本按认不出处理。隐藏的元素直接不交。
    function tokensOf(block) {
        var out = [];
        var card = [];
        var hasField = false;
        var hasTime = false;
        function finish() {
            if (card.length) out = out.concat(hasTime ? withoutIds(card) : [{ t: 'n' }]);
            card = [];
            hasField = false;
            hasTime = false;
        }
        function name(text) {
            card.push(hasField ? { t: 'b' } : { t: 't', v: text });
        }
        var kids = block.childNodes;
        for (var i = 0; i < kids.length; i++) {
            var node = kids[i];
            if (node.nodeType === 8 || tagOf(node) === 'BR') continue;
            if (node.nodeType === 3) {
                var text = String(node.nodeValue).trim();
                if (DASH_LINE.test(text)) {
                    finish();
                    out.push({ t: 's' });
                } else if (text) name(text);
                continue;
            }
            if (node.nodeType !== 1 || isHidden(node)) continue;
            var title = attrOf(node, 'title');
            if (tagOf(node) === 'FONT' && /^(老师|周次\(节次\)|教室)$/.test(title)) {
                var time = title === '周次(节次)';
                card.push({ t: 'f', title: title, v: fieldText(node, time) });
                hasField = true;
                if (time) hasTime = true;
            } else if (tagOf(node) === 'SPAN' && isPlainSpan(node)) {
                if (clean(node.textContent)) name(clean(node.textContent));
            } else if (clean(node.textContent)) {
                card.push({ t: 'b' });
            }
        }
        finish();
        return out;
    }

    // 课表格子（同上游：class 为 kbcontent 且有文字）。祖先（行、格子）隐藏则整块不读；容器自身隐藏的照读
    // （强智的 kbcontent 默认就是 display:none）。cell 是所在格子的序号，parse.js 只在同一格里合并两份内容。
    function readLessons(doc) {
        var table = doc.getElementById('kbtable');
        if (!table) return null;
        var grid = gridOf(table);
        var all = table.getElementsByTagName('*');
        var blocks = [];
        var seen = {};
        for (var i = 0; i < all.length; i++) {
            var block = all[i];
            if (!hasClass(block, 'kbcontent') || !clean(block.textContent)) continue;
            if (hiddenChain(block.parentNode, table)) continue;
            var cell = block.parentNode;
            while (cell && grid.cells.indexOf(cell) < 0) cell = cell.parentNode;
            var at = grid.cells.indexOf(cell);
            var item = { day: at < 0 ? -1 : grid.days[at], cell: at, tokens: tokensOf(block) };
            var key = at + JSON.stringify(item.tokens);
            if (seen[key]) continue;
            seen[key] = true;
            blocks.push(item);
        }
        return { blocks: blocks, dayGuessed: grid.guessed };
    }

    function run() {
        if (String(window.location.host).toLowerCase() !== HOST) {
            return Promise.reject(new Error('请在长江师范学院教务系统中执行导入。' + LOGIN_TEXT));
        }
        var live = findPage(window.document, 0);
        var source = live ? Promise.resolve(live) : request(SCHEDULE_PATH).then(function (doc) {
            // 已经有学期下拉框和课表就是课表页，页面上再有密码框也不算登录页
            if (!doc.querySelector('[name="xnxq01id"]') || (!doc.getElementById('kbtable') && visiblePassword(doc))) {
                throw new Error('当前页面不是课表，' + LOGIN_TEXT);
            }
            return doc;
        });
        return source.then(function (first) {
            var term = fieldOf(first, 'xnxq01id');
            if (!term || !term.value) throw new Error('没有找到学期选项，请先在教务页面里打开课表再导入。');
            var week = fieldOf(first, 'zc');
            var whole;
            // 学期或周次是猜的时候，眼前的表格不一定对得上，也重新查
            if (term.source === 'selected' && week && week.source === 'selected' && week.value === '') {
                whole = Promise.resolve(first);
            } else {
                var mode = fieldOf(first, 'kbjcmsid');
                whole = request(SCHEDULE_PATH, 'xnxq01id=' + encodeURIComponent(term.value) + '&zc=&sfFD=1' +
                    (mode && mode.value ? '&kbjcmsid=' + encodeURIComponent(mode.value) : ''));
            }
            return whole.then(function (page) {
                var got = fieldOf(page, 'xnxq01id');
                var gotWeek = fieldOf(page, 'zc');
                // 返回页没标选中学期时比浏览器当前项；只有原学期本身就是猜的才放过（parse.js 会提醒）
                var unchecked = got && got.source === 'guessed' && term.source === 'guessed';
                if (!got || (!unchecked && got.value !== term.value) || !gotWeek || gotWeek.value !== '') {
                    throw new Error('未取得所选学期的全部周次，请检查登录状态后重试。');
                }
                return calendarOf(term.value).then(function (calendar) {
                    var lessons = readLessons(page);
                    if (!lessons) throw new Error('没有找到课表表格，未导入。');
                    return JSON.stringify({
                        source: 'yznu-jsxsd',
                        now: todayIso(),
                        term: term.value,
                        termSource: term.source,
                        blocks: lessons.blocks,
                        dayGuessed: lessons.dayGuessed,
                        calendar: calendar
                    });
                });
            });
        });
    }

    return run();
})()
