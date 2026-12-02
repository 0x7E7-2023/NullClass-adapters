(function () {
    // 伊犁师范大学教务适配器 —— 强智科技「综合教务管理系统」（学生端 /jsxsd/）。
    // 移植自 shiguang_warehouse 的 YLNU/ylnu_01.js
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，上游作者 RunRunxka）
    // 上游 resources/YLNU/adapters.yaml：YLNU_01「伊犁师范大学强智教务」，maintainer「RunRunxka」，
    //   import_url = https://authserver.ylnu.edu.cn/authserver/login?service=https%3A%2F%2Fjwgl.ylnu.edu.cn%2Fjsxsd%2F
    // 上游快照 30a1a15（2026-12-01），本校脚本最后一次修改 eccf4e5（2026-12-01）。模板：fspt（批次三十八）与 wit（批次三十七）。
    //
    // 平台判据按脚本实际请求的接口路径：
    //   GET  /jsxsd/jxzl/jxzl_query            教学周历（读「学年学期」下拉框 #xnxq01id；若选中项匹配且 #kbtable 完整则一并复用）
    //   POST /jsxsd/xskb/xskb_list.do          整学期课表（服务端渲染的网页；课程在 table#timetable 的 div.kbcontent 里）
    //   GET  /jsxsd/xskb/xskb_list.do          兜底读学期或 POST 失败/空表时带 xnxq01id 退回 GET
    //   POST /jsxsd/jxzl/jxzl_query            教学周历（第 1 周起的日期与周号）
    //
    // 取数方式：
    //   1. 严格检查主机（须为 jwgl.ylnu.edu.cn）、登录路径（/authserver、/login、/LoginToXk）及当前页可见密码框：
    //      命中任一条件则零请求报错；
    //   2. 当前页面是 xskb_list.do 且无周次筛选、且 table#timetable 已有课程明细时直接使用屏幕上的课表；
    //      否则先确定学年学期（当前页是 xskb_list.do 且有 #xnxq01id 时直接读，否则 GET jxzl_query 读 #xnxq01id），
    //      再 POST /jsxsd/xskb/xskb_list.do（体 jx0404id=&cj0701id=&zc=&demo=&xnxq01id=<学期>），失败或空表退回 GET；
    //   3. 教学周历若已在 GET jxzl_query 中拿到同一学期且 #kbtable 至少 3 行则直接复用，否则 POST /jsxsd/jxzl/jxzl_query；
    //      周历取不到不是致命错误，交由 parse.js 推算并给出提醒。
    //
    // 移植改动（逐条对应 AUDIT.md）：
    //   1. 不弹窗让用户选择学期（上游 showSingleSelection，默认项就是页面选中项）：学期取页面或周历下拉框选中项（兜底首项）；
    //   2. 上游 fetchSemesterList / fetchSemesterInfo 的周历整理逻辑移至 parse.js；extract.js 只交跳过首行表头日期与页脚的周历网格；
    //   3. 定位 table#timetable（不误抓其它表），每格优先取含「周次(节次)」或「教师」的 div.kbcontent，绝不因缺少教师丢课，
    //      且严禁检查 div.kbcontent 自身的 display:none（真实页面详表块默认隐藏），只检查父级祖先及内部子节点；
    //   4. 未带 title 的 <font> 课程名直接保留为 <font>…</font>，避免同一格多门课经长横线分段后丢失后续课程名；
    //   5. 去掉上游的 showAlert / showToast / saveCourseConfig / savePresetTimeSlots / saveImportedCourses / notifyTaskCompletion；
    //   6. 单请求加 8 秒超时，响应重定向到 authserver 或包含登录表单时立即报登录失效错误。
    //
    // 只请求当前页面同源的教务服务器：不读账号密码值、不修改页面节点、不外发任何数据。详见 AUDIT.md。
    var JW_HOST = 'jwgl.ylnu.edu.cn';
    var CONTEXT = '/jsxsd/';
    var SCHEDULE_PATH = '/jsxsd/xskb/xskb_list.do';
    var CALENDAR_PATH = '/jsxsd/jxzl/jxzl_query';
    var REQUEST_TIMEOUT_MS = 8000;
    var TEXT_LIMIT = 40;
    var REMARK_LIMIT = 60;
    var LOGIN_HINT = '请先登录教务系统并打开「学期理论课表」或教务首页后再点「提取课表」';
    var NOT_JW = '当前页面不是伊犁师范大学教务系统页面。' + LOGIN_HINT;
    var ON_LOGIN = '当前是统一身份认证或教务系统登录页。请先登录，进入教务系统后再点「提取课表」';
    var LOGIN_EXPIRED = '登录状态已失效，请重新登录教务系统后再点「提取课表」';
    var CN_DATE = /\d{4}\s*[-年]\s*\d{1,2}\s*[-月]\s*\d{1,2}/;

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

    function jwBase() {
        var path = String(window.location.pathname || '');
        var at = path.indexOf(CONTEXT);
        var loc = window.location;
        var origin = loc.origin ? loc.origin : (loc.protocol + '//' + loc.host);
        return origin + (at < 0 ? '' : path.substring(0, at));
    }

    var FONT_KEYS = ['周次', '节次', '教师', '老师', '教室', '地点', '课程'];
    var NODE_LIMIT = 100;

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

    // 实时页面判断元素是否可见：排除隐藏祖先、计算样式隐藏与零尺寸隐藏弹窗（如隐藏修改密码框）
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

    function keptTitle(node) {
        var title = clean(attrOf(node, 'title'));
        for (var i = 0; i < FONT_KEYS.length; i++) {
            if (title.indexOf(FONT_KEYS[i]) >= 0) return title.length > 20 ? title.substring(0, 20) : title;
        }
        return null;
    }

    function visibleText(node) {
        var out = '';
        var kids = node.childNodes || [];
        for (var i = 0; i < kids.length; i++) {
            var kid = kids[i];
            if (kid.nodeType === 3) {
                out += kid.nodeValue;
            } else if (kid.nodeType === 1) {
                var tag = tagOf(kid);
                if (tag === 'BR') out += ' ';
                else if (tag !== 'SCRIPT' && tag !== 'STYLE' && !isHidden(kid)) out += visibleText(kid);
            }
        }
        return out;
    }

    function escapeText(value) {
        return limited(value, NODE_LIMIT).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }

    // 课程明细按白名单重拼：
    //   1. 最外层可见文本节点原样保留；<br> 保留；
    //   2. 白名单 title（周次/节次/教师/老师/教室/地点/课程）的 <font> 保留可见文本与 title；
    //   3. 无 title 的可见 <font> 就地保留为 <font>…</font>（伊犁师大课名位于不带 title 的 <font>，
    //      同一格多段长横线分隔时必须每段各自保留）。
    function safeHtmlOf(root) {
        var html = '';
        var kids = root.childNodes || [];
        for (var i = 0; i < kids.length; i++) {
            var kid = kids[i];
            if (kid.nodeType === 3) {
                var text = limited(kid.nodeValue, NODE_LIMIT);
                if (text) html += escapeText(text);
            } else if (kid.nodeType === 1) {
                var tag = tagOf(kid);
                if (isHidden(kid)) continue;
                if (tag === 'BR') {
                    html += '<br/>';
                } else if (tag === 'FONT') {
                    var title = keptTitle(kid);
                    var inner = visibleText(kid);
                    if (title !== null) {
                        html += '<font title="' + title.replace(/"/g, '') + '">' + escapeText(inner) + '</font>';
                    } else if (!clean(attrOf(kid, 'title'))) {
                        var plain = clean(inner);
                        if (plain) html += '<font>' + escapeText(plain) + '</font>';
                    }
                }
            }
        }
        return html;
    }

    function isDetailedBlock(div) {
        var fonts = div.getElementsByTagName('font');
        for (var i = 0; i < fonts.length; i++) {
            var title = clean(attrOf(fonts[i], 'title'));
            if (title.indexOf('周次') >= 0 || title.indexOf('节次') >= 0 ||
                title.indexOf('教师') >= 0 || title.indexOf('老师') >= 0) {
                return true;
            }
        }
        return false;
    }

    function partsOf(cell) {
        var divs = cell.getElementsByTagName('div');
        var detailed = [];
        var other = [];
        for (var i = 0; i < divs.length; i++) {
            // 严禁检查 div.kbcontent 自身的 display:none（真实强智详表块默认就是 display:none），只查父级祖先
            if (!hasClass(divs[i], 'kbcontent') || hiddenChain(divs[i].parentNode, 'TABLE')) continue;
            var html = safeHtmlOf(divs[i]).trim();
            if (!html || !clean(html.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' '))) continue;
            if (isDetailedBlock(divs[i])) detailed.push(html);
            else other.push(html);
        }
        return detailed.length ? detailed : other;
    }

    function labelOf(text) {
        var one = clean(text);
        var out = [];
        var found = /(星期|周|礼拜)\s*[一二三四五六日天1-7]/.exec(one);
        if (found) out.push(found[0]);
        found = /\d+\s*[~～\-—]\s*\d+\s*小?节/.exec(one);
        if (found) out.push(found[0]);
        found = CN_DATE.exec(one);
        if (found) out.push(clean(found[0]));
        if (out.length) return out.join(' ');
        if (/^第?\s*\d{1,3}\s*[周节]?$/.test(one) || /^[一二三四五六日天]$/.test(one)) return one;
        return '';
    }

    function cellOf(node, col, span, withNode) {
        var hidden = hiddenChain(node, 'TABLE');
        var parts = hidden ? [] : partsOf(node);
        var text = hidden ? '' : (node.textContent !== undefined ? node.textContent : node.innerText);
        var cell = { col: col, span: span, text: parts.length ? '' : labelOf(text), parts: parts };
        if (tagOf(node) === 'TH') cell.th = true;
        if (withNode) cell.node = node;
        return cell;
    }

    function spanOfAttr(node, name) {
        var value = parseInt(attrOf(node, name), 10);
        return value >= 1 ? value : 1;
    }

    function cellsOfRow(row, carry, withNode) {
        var out = [];
        var kids = row.children || [];
        var occupied = {};
        for (var k = 0; k < carry.length; k++) {
            if (carry[k] > 0) {
                occupied[k] = true;
                carry[k] = carry[k] - 1;
            }
        }
        var col = 0;
        for (var i = 0; i < kids.length; i++) {
            var tag = tagOf(kids[i]);
            if (tag !== 'TD' && tag !== 'TH') continue;
            while (occupied[col]) col++;
            var span = spanOfAttr(kids[i], 'colspan');
            var rowspan = spanOfAttr(kids[i], 'rowspan');
            out.push(cellOf(kids[i], col, span, withNode));
            if (rowspan > 1) {
                for (var s = 0; s < span; s++) carry[col + s] = rowspan - 1;
            }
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

    // 定位 table#timetable（伊犁师大理论课表容器）；兜底找含 .kbcontent 格子的表或 #kbtable
    function findScheduleTable(doc) {
        var timetable = doc.getElementById('timetable');
        if (timetable) return timetable;
        var cell = doc.querySelector ? doc.querySelector('.kbcontent') : null;
        if (cell) return closestTable(cell);
        return doc.getElementById('kbtable');
    }

    function scheduleGrid(table) {
        var out = [];
        var width = 0;
        var trs = table.rows || table.getElementsByTagName('tr');
        var carry = [];
        for (var r = 0; r < trs.length; r++) {
            var cells = cellsOfRow(trs[r], carry, false);
            for (var w = 0; w < cells.length; w++) {
                if (cells[w].col + cells[w].span > width) width = cells[w].col + cells[w].span;
            }
            var keep = false;
            for (var c = 0; c < cells.length; c++) {
                if (cells[c].text || cells[c].parts.length) {
                    keep = true;
                    break;
                }
            }
            if (keep) out.push(cells);
        }
        return { cols: width, rows: out };
    }

    function findCalendarTable(doc) {
        var byId = doc.getElementById('kbtable');
        if (byId) return byId;
        var dated = doc.querySelectorAll ? doc.querySelectorAll('td [title], td[title]') : [];
        for (var i = 0; i < dated.length; i++) {
            if (CN_DATE.test(attrOf(dated[i], 'title'))) return closestTable(dated[i]);
        }
        var tables = doc.getElementsByTagName('table');
        return tables.length ? tables[0] : null;
    }

    function calendarCellTitleDate(node) {
        if (!node || hiddenChain(node, 'TABLE')) return null;
        var direct = CN_DATE.exec(attrOf(node, 'title'));
        if (direct) return clean(direct[0]);
        var titled = node.querySelectorAll ? node.querySelectorAll('[title]') : [];
        for (var i = 0; i < titled.length; i++) {
            if (hiddenChain(titled[i], 'TD')) continue;
            var hit = CN_DATE.exec(attrOf(titled[i], 'title'));
            if (hit) return clean(hit[0]);
        }
        return null;
    }

    // 提取周历：表头第 0 行只保留星期标签（不取 title 日期，防残留其它学期日期）；跳过末尾「周历编制」页脚行
    function calendarGrid(table) {
        var out = [];
        var trs = table.rows || table.getElementsByTagName('tr');
        var carry = [];
        for (var r = 0; r < trs.length; r++) {
            var rowText = clean(visibleText(trs[r]));
            if (r > 0 && rowText.indexOf('周历编制') >= 0) continue;
            var cells = cellsOfRow(trs[r], carry, true);
            var keep = [];
            for (var c = 0; c < cells.length; c++) {
                var item = { col: cells[c].col };
                if (cells[c].text) item.text = cells[c].text;
                if (r > 0) {
                    var dated = calendarCellTitleDate(cells[c].node);
                    if (dated) item.title = dated;
                }
                if (item.text || item.title) keep.push(item);
            }
            if (keep.length) out.push(keep);
        }
        return out;
    }

    function courseCells(rows) {
        var count = 0;
        for (var r = 0; r < rows.length; r++) {
            for (var c = 0; c < rows[r].length; c++) {
                if (rows[r][c].parts.length) count++;
            }
        }
        return count;
    }

    function isTermCode(value) {
        return /^[0-9A-Za-z][0-9A-Za-z_-]{3,23}$/.test(value);
    }

    function readTerm(doc) {
        var code = null;
        var name = null;
        var selects = doc.getElementsByTagName('select');
        for (var i = 0; i < selects.length && !code; i++) {
            var identity = String(selects[i].id || '') + ' ' + String(selects[i].name || '');
            if (identity.indexOf('xnxq') < 0) continue;
            var options = selects[i].options || [];
            var firstCode = null;
            var firstName = null;
            for (var j = 0; j < options.length; j++) {
                var value = clean(options[j].value);
                if (!isTermCode(value)) continue;
                if (firstCode === null) {
                    firstCode = value;
                    firstName = limited(options[j].text, TEXT_LIMIT);
                }
                if (options[j].selected || (options[j].hasAttribute && options[j].hasAttribute('selected'))) {
                    code = value;
                    name = limited(options[j].text, TEXT_LIMIT);
                }
            }
            if (!code && firstCode) {
                code = firstCode;
                name = firstName;
            }
        }
        return { code: code, name: name };
    }

    function selectValue(doc, key) {
        var select = doc.getElementById(key);
        if (!select && doc.getElementsByName) {
            var named = doc.getElementsByName(key);
            for (var n = 0; n < named.length && !select; n++) {
                if (tagOf(named[n]) === 'SELECT') select = named[n];
            }
        }
        if (!select || tagOf(select) !== 'SELECT') return null;
        var options = select.options || [];
        for (var i = 0; i < options.length; i++) {
            if (options[i].selected) return clean(options[i].value);
        }
        return options.length ? clean(options[0].value) : '';
    }

    function weekFiltered(doc) {
        var value = selectValue(doc, 'zc');
        return value !== null && /^[0-9]+$/.test(value) && parseInt(value, 10) > 0;
    }

    function hasCourseDetail(node) {
        var divs = node.getElementsByTagName('div');
        for (var i = 0; i < divs.length; i++) {
            if (hasClass(divs[i], 'kbcontent')) return true;
        }
        return false;
    }

    function remarksOf(table) {
        if (!table) return '';
        var trs = table.rows || table.getElementsByTagName('tr');
        for (var r = 0; r < trs.length; r++) {
            var cells = trs[r].cells || [];
            for (var c = 0; c < cells.length; c++) {
                if (hiddenChain(cells[c], 'TABLE') || hasCourseDetail(cells[c])) continue;
                var text = clean(visibleText(cells[c]));
                var at = text.indexOf('备注');
                if (at < 0) continue;
                var rest = clean(text.substring(at + 2).replace(/^[:：]/, ''));
                if (rest) return limited(rest, REMARK_LIMIT);
                if (c + 1 < cells.length) {
                    var next = clean(visibleText(cells[c + 1]));
                    if (next) return limited(next, REMARK_LIMIT);
                }
                return '';
            }
        }
        return '';
    }

    function harvestPage(doc) {
        var table = findScheduleTable(doc);
        var grid = table ? scheduleGrid(table) : { cols: 0, rows: [] };
        return {
            term: readTerm(doc),
            filtered: weekFiltered(doc),
            remarks: table ? remarksOf(table) : '',
            cols: grid.cols,
            rows: grid.rows
        };
    }

    function htmlDoc(html) {
        return new DOMParser().parseFromString(html, 'text/html');
    }

    function isLoginPath(pathStr) {
        var path = String(pathStr || '').toLowerCase();
        return path.indexOf('/authserver') >= 0 ||
            path.indexOf('/login') >= 0 ||
            path.indexOf('/logintoxk') >= 0;
    }

    function hasPasswordInput(doc, live, win) {
        var inputs = doc.getElementsByTagName('input');
        for (var i = 0; i < inputs.length; i++) {
            if (String(inputs[i].type || '').toLowerCase() !== 'password') continue;
            if (live) {
                if (isVisibleLive(inputs[i], win)) return true;
            } else {
                if (!hiddenChain(inputs[i], 'BODY')) return true;
            }
        }
        return false;
    }

    function hasLoginFormTag(doc, live, win) {
        if (!doc || !doc.querySelectorAll) return false;
        var forms = doc.querySelectorAll('form[action*="login"], form[action*="Login"], form[action*="authserver"]');
        for (var i = 0; i < forms.length; i++) {
            if (live) {
                if (isVisibleLive(forms[i], win)) return true;
            } else {
                if (!hiddenChain(forms[i], 'BODY')) return true;
            }
        }
        return false;
    }

    function pageLooksLikeLogin(doc, live, win) {
        if (!doc || !doc.getElementsByTagName) return false;
        try {
            if (hasPasswordInput(doc, live, win)) return true;
            if (hasLoginFormTag(doc, live, win)) return true;
        } catch (e) {
            return false;
        }
        if (live && doc.querySelectorAll) {
            var frames = doc.querySelectorAll('iframe, frame');
            for (var i = 0; i < frames.length; i++) {
                try {
                    if (pageLooksLikeLogin(frames[i].contentDocument, true, frames[i].contentWindow)) return true;
                } catch (e) { /* 跨域框架读不到，跳过 */ }
            }
        }
        return false;
    }

    function onLoginPage() {
        var path = String(window.location.pathname || '');
        if (isLoginPath(path)) return true;
        return pageLooksLikeLogin(window.document, true, window);
    }

    function responseRedirectedToLogin(responseUrl) {
        if (!responseUrl) return false;
        var m = /^https?:\/\/([^\/:?#]+)(?::\d+)?(\/[^?#]*)?/i.exec(String(responseUrl));
        if (!m) return String(responseUrl).toLowerCase().indexOf('authserver') >= 0;
        var host = m[1].toLowerCase();
        var path = m[2] || '/';
        if (host !== JW_HOST || host.indexOf('authserver') >= 0) return true;
        return isLoginPath(path);
    }

    function requestText(method, url, body) {
        var init = { method: method, credentials: 'same-origin', redirect: 'manual' };
        if (body !== null) {
            init.headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
            init.body = body;
        }
        var controller = typeof AbortController === 'function' ? new AbortController() : null;
        var timer = controller ? setTimeout(function () { controller.abort(); }, REQUEST_TIMEOUT_MS) : null;
        if (controller) init.signal = controller.signal;
        function clearTimer() {
            if (timer !== null) {
                clearTimeout(timer);
                timer = null;
            }
        }
        return fetch(url, init).then(function (response) {
            clearTimer();
            if (response.type === 'opaqueredirect' || response.status === 401 || response.status === 403 ||
                responseRedirectedToLogin(response.url)) {
                throw new Error(LOGIN_EXPIRED);
            }
            if (response.status < 200 || response.status >= 300) {
                throw new Error('教务系统返回错误（代码 ' + response.status + '）：' + LOGIN_HINT);
            }
            return response.text();
        }, function () {
            clearTimer();
            throw new Error('连不上教务系统：登录状态可能已失效。' + LOGIN_HINT);
        });
    }

    function scheduleBody(code) {
        return 'jx0404id=&cj0701id=&zc=&demo=&xnxq01id=' + encodeURIComponent(code);
    }

    function calendarBody(code) {
        return 'xnxq01id=' + encodeURIComponent(code);
    }

    function buildCalendarFromDoc(doc, code) {
        var shown = readTerm(doc).code;
        if (shown && shown !== code) return { found: false, rows: [] };
        var table = findCalendarTable(doc);
        if (!table) return { found: false, rows: [] };
        var trs = table.rows || table.getElementsByTagName('tr');
        if (trs.length < 3) return { found: false, rows: [] };
        var rows = calendarGrid(table);
        return { found: rows.length > 0, rows: rows };
    }

    function fetchCalendar(base, code) {
        if (!code) return Promise.resolve({ found: false, rows: [] });
        return requestText('POST', base + CALENDAR_PATH, calendarBody(code)).then(function (html) {
            var doc = htmlDoc(html);
            if (pageLooksLikeLogin(doc, false, null)) return { found: false, rows: [] };
            return buildCalendarFromDoc(doc, code);
        }, function () {
            return { found: false, rows: [] };
        });
    }

    // 优先 GET /jsxsd/jxzl/jxzl_query 读 #xnxq01id；若选中项一致且 #kbtable 已有至少 3 行则一并复用周历
    function fetchTermAndMaybeCalendar(base) {
        return requestText('GET', base + CALENDAR_PATH, null).then(function (html) {
            var doc = htmlDoc(html);
            if (pageLooksLikeLogin(doc, false, null)) {
                throw new Error(LOGIN_EXPIRED);
            }
            var term = readTerm(doc);
            if (!term.code) return null;
            var cal = buildCalendarFromDoc(doc, term.code);
            return { term: term, calendar: cal.found ? cal : null };
        }, function (err) {
            if (err && err.message === LOGIN_EXPIRED) throw err;
            return null;
        }).then(function (got) {
            if (got) return got;
            return requestText('GET', base + SCHEDULE_PATH, null).then(function (html) {
                var doc = htmlDoc(html);
                if (pageLooksLikeLogin(doc, false, null)) {
                    throw new Error(LOGIN_EXPIRED);
                }
                return { term: readTerm(doc), calendar: null };
            });
        });
    }

    function fetchSchedule(base, code) {
        var postError = null;
        function judge(html) {
            var doc = htmlDoc(html);
            if (pageLooksLikeLogin(doc, false, null)) {
                throw new Error(LOGIN_EXPIRED);
            }
            var got = harvestPage(doc);
            if (got.term.code && got.term.code !== code) {
                throw new Error('教务系统返回的课表不是所选学期（' + code + '）的，请在课表页选好学期后重试');
            }
            if (courseCells(got.rows) === 0) return null;
            return got;
        }
        return requestText('POST', base + SCHEDULE_PATH, scheduleBody(code)).then(function (html) {
            return judge(html);
        }, function (error) {
            if (error && error.message === LOGIN_EXPIRED) throw error;
            if (error && error.message && error.message.indexOf('不是所选学期') >= 0) throw error;
            postError = error;
            return null;
        }).then(function (got) {
            if (got) return got;
            return requestText('GET', base + SCHEDULE_PATH + '?xnxq01id=' + encodeURIComponent(code), null).then(function (html) {
                return judge(html);
            }, function (error) {
                throw postError || error;
            });
        }).then(function (got) {
            if (got) return got;
            throw new Error('教务返回的课表是空的：可能本学期还没排课，或者登录状态已失效。' + LOGIN_HINT);
        });
    }

    function payloadOf(flight, calendar) {
        return JSON.stringify({
            now: todayIso(),
            term: flight.term,
            screenTermMissing: flight.screenTermMissing === true,
            cols: flight.cols,
            remarks: flight.remarks || '',
            calendar: calendar,
            rows: flight.rows
        });
    }

    var host = String((window.location && window.location.hostname) || '').toLowerCase();
    if (host !== JW_HOST) {
        if (host.indexOf('authserver') >= 0) throw new Error(ON_LOGIN);
        throw new Error(NOT_JW);
    }
    if (onLoginPage()) throw new Error(ON_LOGIN);

    var base = jwBase();
    var onSchedulePath = String(window.location.pathname || '').toLowerCase().indexOf('xskb_list.do') >= 0;
    var live = harvestPage(document);
    var onScreen = onSchedulePath && courseCells(live.rows) > 0 && !live.filtered;

    if (onScreen) {
        var screenTermStep = live.term.code
            ? Promise.resolve({ term: live.term, calendar: null })
            : fetchTermAndMaybeCalendar(base).then(function (res) {
                return res || { term: { code: null, name: null }, calendar: null };
            }, function () {
                return { term: { code: null, name: null }, calendar: null };
            });
        return screenTermStep.then(function (ctx) {
            var calStep = ctx.calendar ? Promise.resolve(ctx.calendar) : fetchCalendar(base, ctx.term.code);
            return calStep.then(function (calendar) {
                return payloadOf({
                    term: ctx.term,
                    cols: live.cols,
                    rows: live.rows,
                    remarks: live.remarks,
                    screenTermMissing: !live.term.code
                }, calendar);
            });
        });
    }

    var termStep = (onSchedulePath && live.term.code)
        ? Promise.resolve({ term: live.term, calendar: null })
        : fetchTermAndMaybeCalendar(base);

    return termStep.then(function (ctx) {
        if (!ctx || !ctx.term || !ctx.term.code) {
            throw new Error('教务页面里没找到「学年学期」选项：' + LOGIN_HINT);
        }
        return fetchSchedule(base, ctx.term.code).then(function (got) {
            var calStep = ctx.calendar ? Promise.resolve(ctx.calendar) : fetchCalendar(base, ctx.term.code);
            return calStep.then(function (calendar) {
                return payloadOf({
                    term: ctx.term,
                    cols: got.cols,
                    rows: got.rows,
                    remarks: got.remarks
                }, calendar);
            });
        });
    });
})()
