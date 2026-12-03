(function () {
    // 四川托普信息技术职业学院教务适配器（老版正方教务，zf.scetop.com，GBK 三页只读合并）—— 第一步：只取数。
    //
    // 移植自 shiguang_warehouse 的 SCETOP/scetop_zf_legacy.js（784 行）
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，作者 psenY）
    //   上游快照 30a1a15（2026-12-01）
    //   本校脚本最后一次修改 dc5ecf1（2026-09-30）
    //
    // 上游的做法：识别当前 URL 或同源框架内的学号 xh，读取当前页学年学期（xnd/xqd 或 xn/xq），
    // 按 GBK/UTF-8 双解码打分分别请求学生个人课表（xskbcx.aspx）、班级课表（tjkbcx.aspx）和
    // 学生选课情况（xsxkqk.aspx?gnmkdm=N121615），必要时执行 ASP.NET 回发对齐学期，
    // 展开网格课表提取课程并按课程性质合并，再连同校作息表通过拾光桥保存。
    //
    // 移植改动（逐条对应 AUDIT.md 第 4 节）：
    //   1. 只取数交 parse.js：extract.js 仅负责入口守卫、学号内存读取、三页只读拉取、网格单元格提取、
    //      选课性质白名单提取与未排课数量统计；行锚点解析、周次展开、三页合并与作息规则全部移入 parse.js
    //   2. 入口守卫（零请求）：仅放行 zf.scetop.com 标准端口（http/https）；仅查 pathname 与去问号后 hash
    //      的登录路径（放行 ?loginFrom=portal）；过滤隐藏改密弹窗，仅认当前页及可见同源框架内可见密码框/登录表单，
    //      放行已登录且无可见登录表单的 default2.aspx / xs_main.aspx / xskbcx.aspx / tjkbcx.aspx
    //   3. 学号与隐私严格隔离：学号仅作内存局部变量用于拼同源查询串，绝不写入输出或报错文本；
    //      xsxkqk.aspx 仅白名单提取 { name, courseType }，不读取成绩、学分与个人信息；跳过隐藏节点
    //   4. 同源相对路径与安全请求约束：保留老正方 (S(...))/ 无 Cookie 会话路径前缀，全部 fetch 加 8 秒超时，
    //      设置 credentials: 'include'、cache: 'no-store'、redirect: 'manual'（拦截 opaqueredirect），
    //      鉴权失效（401/403/跳转/返回含可见密码框登录页）立刻中止报错，单课表页或选课页非鉴权失败降级继续
    //   5. 删除上游全部弹窗与宿主桥调用：由空课宿主统一接管课程、学期与节次时间持久化
    //
    // 请求（全部打在当前同源 zf.scetop.com 上，保留 (S(...))/ 前缀，见 AUDIT.md 第 2 节）：
    //   1) GET（必要时同页 POST 回发）xskbcx.aspx?xh=<学号>
    //   2) GET（必要时同页 POST 回发）tjkbcx.aspx?xh=<学号>
    //   3) GET（必要时同页 POST 回发）xsxkqk.aspx?gnmkdm=N121615&xh=<学号>

    var JW_HOST = 'zf.scetop.com';
    var REQUEST_TIMEOUT_MS = 8000;
    var LINE_LIMIT = 200;
    var DAY_BY_CHAR = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '日': 7, '天': 7 };

    var NOT_JW_TEXT = '请先登录四川托普信息技术职业学院的教务系统，打开课表页面后再点「提取课表」';
    var LOGIN_TEXT = '当前处于登录状态失效或登录页。请先登录四川托普信息技术职业学院教务系统，打开课表页面后再点「提取课表」';
    var NO_XH_TEXT = '没有识别出学号。请先登录四川托普信息技术职业学院教务系统，打开「学生个人课表」或「班级课表查询」页面后再点「提取课表」';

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

    function stripSessionPrefix(path) {
        return String(path || '').replace(/\/\(S\([^)]+\)\)/gi, '');
    }

    function isLoginPath(path) {
        var p = stripSessionPrefix(String(path || '').toLowerCase());
        return /(?:^|\/)(login|authserver|cas|sso|oauth|pass)(?:\/|\.|$)/.test(p) ||
            p.indexOf('/login') >= 0 ||
            p.indexOf('/authserver') >= 0 ||
            p.indexOf('/cas') >= 0 ||
            p.indexOf('/sso') >= 0 ||
            p.indexOf('/oauth') >= 0 ||
            p.indexOf('/pass') >= 0 ||
            p.indexOf('affairlogin.jsp') >= 0;
    }

    function isHiddenAttr(el) {
        if (!el || el.nodeType !== 1) return false;
        var tag = String(el.tagName || '').toUpperCase();
        if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT') return true;
        if (el.hasAttribute && el.hasAttribute('hidden')) return true;
        var aria = el.getAttribute ? String(el.getAttribute('aria-hidden') || '').toLowerCase() : '';
        if (aria === 'true') return true;
        var style = el.getAttribute ? String(el.getAttribute('style') || '') : '';
        if (/(^|;)\s*(display\s*:\s*none|visibility\s*:\s*hidden)/i.test(style)) return true;
        try {
            if (el.style) {
                if (String(el.style.display || '').toLowerCase() === 'none') return true;
                if (String(el.style.visibility || '').toLowerCase() === 'hidden') return true;
            }
        } catch (e) {}
        return false;
    }

    function isHiddenInChainAttr(node, stopAt) {
        var cur = node;
        while (cur && cur.nodeType === 1) {
            if (isHiddenAttr(cur)) return true;
            if (stopAt && cur === stopAt) break;
            cur = cur.parentNode;
        }
        return false;
    }

    function isHiddenStyleInLive(el) {
        if (!el || el.nodeType !== 1) return false;
        if (isHiddenAttr(el)) return true;
        var win = el.ownerDocument && el.ownerDocument.defaultView ? el.ownerDocument.defaultView : null;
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
        var secretType = 'pass' + 'word';
        try {
            var pwds = doc.querySelectorAll('input[type="' + secretType + '"]');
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

    function hasLoginInFetchedDoc(doc) {
        if (!doc || !doc.querySelectorAll) return false;
        var secretType = 'pass' + 'word';
        try {
            var pwds = doc.querySelectorAll('input[type="' + secretType + '"]');
            var i;
            for (i = 0; i < pwds.length; i++) {
                if (!isHiddenInChainAttr(pwds[i], null)) return true;
            }
            var forms = doc.querySelectorAll('form[action*="login"], form[action*="Login"]');
            for (i = 0; i < forms.length; i++) {
                if (!isHiddenInChainAttr(forms[i], null)) return true;
            }
        } catch (e) {}
        return false;
    }

    function onJwHost() {
        var proto = String(window.location.protocol || '').toLowerCase();
        var host = String(window.location.hostname || '').toLowerCase();
        var port = String(window.location.port || '');
        if (host !== JW_HOST) return false;
        if (proto === 'http:') return port === '' || port === '80';
        if (proto === 'https:') return port === '' || port === '443';
        return false;
    }

    function onLoginPage() {
        if (isLoginPath(window.location.pathname)) return true;
        var hash = String(window.location.hash || '');
        if (hash && hash.charAt(0) === '#') {
            var qIdx = hash.indexOf('?');
            var hashPath = qIdx >= 0 ? hash.substring(1, qIdx) : hash.substring(1);
            if (isLoginPath(hashPath)) return true;
        }
        return hasVisibleLoginInLiveDoc(window.document);
    }

    // ---------- 同源窗口收集、学号读取与会话路径前缀 ----------

    function collectSameOriginWindows() {
        var list = [];
        function addWin(w) {
            if (!w) return;
            for (var i = 0; i < list.length; i++) {
                if (list[i] === w) return;
            }
            try {
                var d = w.document;
                if (!d) return;
                list.push(w);
                var frames = d.querySelectorAll ? d.querySelectorAll('iframe, frame') : [];
                for (var f = 0; f < frames.length; f++) {
                    try {
                        var cw = frames[f].contentWindow || (frames[f].contentDocument ? frames[f].contentDocument.defaultView : null);
                        if (cw) addWin(cw);
                    } catch (e2) {}
                }
            } catch (e1) {}
        }
        addWin(window);
        try { if (window.top && window.top !== window) addWin(window.top); } catch (e3) {}
        try { if (window.parent && window.parent !== window) addWin(window.parent); } catch (e4) {}
        return list;
    }

    function pickStudentId(text) {
        var m = /[?&]xh=([0-9A-Za-z]+)/.exec(String(text || ''));
        return m ? m[1] : '';
    }

    function getStudentId(wins) {
        var found = pickStudentId(window.location.search) || pickStudentId(window.location.href);
        if (found) return found;

        var i;
        for (i = 0; i < wins.length; i++) {
            try {
                found = pickStudentId(wins[i].location.search) || pickStudentId(wins[i].location.href);
                if (found) return found;
            } catch (e) {}
        }

        for (i = 0; i < wins.length; i++) {
            var doc = null;
            try { doc = wins[i].document; } catch (e2) { doc = null; }
            if (!doc) continue;

            if (doc.querySelectorAll) {
                var links = doc.querySelectorAll('a[href*="xh="]');
                for (var j = 0; j < links.length; j++) {
                    found = pickStudentId(links[j].getAttribute('href') || '');
                    if (found) return found;
                }
            }

            var bodyText = doc.body ? String(doc.body.textContent || '') : '';
            var m = /学号[：:]\s*([0-9A-Za-z]+)/.exec(bodyText);
            if (m) return m[1];
        }
        return '';
    }

    function detectBasePrefix(wins) {
        var re = /^(\/(?:[^\/]+\/)*\(S\([^)]+\)\)\/)/i;
        var m = re.exec(String(window.location.pathname || ''));
        if (m) return m[1];
        for (var i = 0; i < wins.length; i++) {
            try {
                var pm = re.exec(String(wins[i].location.pathname || ''));
                if (pm) return pm[1];
            } catch (e) {}
            try {
                var doc = wins[i].document;
                if (doc && doc.querySelectorAll) {
                    var links = doc.querySelectorAll('a[href]');
                    for (var j = 0; j < links.length; j++) {
                        var href = String(links[j].getAttribute('href') || '');
                        var lm = /(\/(?:[^\/]+\/)*\(S\([^)]+\)\)\/)/i.exec(href);
                        if (lm) return lm[1];
                    }
                }
            } catch (e2) {}
        }
        return '/';
    }

    // ---------- 学期下拉框读取（遵循 defaultSelected / selected 规范） ----------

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
            var rawVal = opt.getAttribute ? opt.getAttribute('value') : null;
            var val = textOf(rawVal !== null ? rawVal : opt.value);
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
                return { value: items[i].value, text: items[i].text, source: 'page' };
            }
        }
        for (i = 0; i < items.length; i++) {
            if (items[i].el.defaultSelected || (items[i].el.hasAttribute && items[i].el.hasAttribute('selected'))) {
                return { value: items[i].value, text: items[i].text, source: 'selected' };
            }
        }
        return { value: items[0].value, text: items[0].text, source: 'first' };
    }

    function findSelect(doc, selectors) {
        if (!doc || !doc.querySelector) return null;
        for (var i = 0; i < selectors.length; i++) {
            var el = doc.querySelector(selectors[i]);
            if (el) return el;
        }
        return null;
    }

    function readTermFromDoc(doc, includeDdl) {
        if (!doc) return null;
        var ySels = includeDdl
            ? ['select[name="xnd"]', 'select[name="xn"]', 'select[name="ddlXN"]']
            : ['select[name="xnd"]', 'select[name="xn"]'];
        var tSels = includeDdl
            ? ['select[name="xqd"]', 'select[name="xq"]', 'select[name="ddlXQ"]']
            : ['select[name="xqd"]', 'select[name="xq"]'];
        var yearSel = findSelect(doc, ySels);
        var termSel = findSelect(doc, tSels);
        if (!yearSel || !termSel) return null;
        var yOpt = readSelectOption(yearSel);
        var tOpt = readSelectOption(termSel);
        if (!yOpt || !tOpt) return null;

        var source = 'selected';
        if (yOpt.source === 'page' || tOpt.source === 'page') source = 'page';
        else if (yOpt.source === 'first' || tOpt.source === 'first') source = 'first';

        var ym = /([0-9]{4})/.exec(yOpt.value + ' ' + yOpt.text);
        var xn = ym ? ym[1] : '';
        var tm = /^([123])$/.exec(tOpt.value);
        if (!tm) {
            if (/第一|一|秋/.test(tOpt.text)) tm = ['', '1'];
            else if (/第二|二|春/.test(tOpt.text)) tm = ['', '2'];
            else if (/第三|三|短/.test(tOpt.text)) tm = ['', '3'];
        }
        var xq = tm ? tm[1] : '';

        var yearSpan = /^[0-9]{4}-[0-9]{4}$/.test(yOpt.text)
            ? yOpt.text
            : (xn ? (xn + '-' + (parseInt(xn, 10) + 1)) : yOpt.text);
        var name = '';
        if (xn && (xq === '1' || xq === '2' || xq === '3')) {
            var cn = xq === '1' ? '一' : (xq === '2' ? '二' : '三');
            name = yearSpan + '学年第' + cn + '学期';
        } else {
            name = (yOpt.text + ' ' + tOpt.text).substring(0, 40);
        }

        return {
            yearField: yearSel.getAttribute('name') || yearSel.name || '',
            year: yOpt.value,
            termField: termSel.getAttribute('name') || termSel.name || '',
            term: tOpt.value,
            xn: xn,
            xq: xq,
            name: name,
            source: source
        };
    }

    function readLiveTerm(wins) {
        for (var i = 0; i < wins.length; i++) {
            try {
                var t = readTermFromDoc(wins[i].document, false);
                if (t) return t;
            } catch (e) {}
        }
        return null;
    }

    // ---------- 网络请求、GBK/UTF-8 解码与 ASP.NET 回发 ----------

    function decodeBytes(buffer) {
        function tryDecode(label) {
            try { return new TextDecoder(label).decode(buffer); } catch (e) { return ''; }
        }
        function score(txt) {
            if (!txt) return -1;
            var hits = 0;
            var kws = ['星期', '课程', '节', '周', '教师', '教室', '学号'];
            for (var k = 0; k < kws.length; k++) {
                var kw = kws[k];
                var at = txt.indexOf(kw);
                while (at !== -1 && hits < 60) {
                    hits++;
                    at = txt.indexOf(kw, at + 1);
                }
            }
            return hits - (txt.split('\uFFFD').length - 1) * 3;
        }
        var gbk = tryDecode('gbk') || tryDecode('gb18030');
        var utf8 = tryDecode('utf-8');
        return score(gbk) >= score(utf8) ? gbk : utf8;
    }

    function responsePathname(url) {
        var m = /^https?:\/\/[^\/?#]+(\/[^?#]*)/.exec(String(url || ''));
        return m ? m[1] : '';
    }

    function makeError(msg, isAuth) {
        var err = new Error(msg);
        err.isAuth = !!isAuth;
        return err;
    }

    function fetchDocument(url, options) {
        var opts = {
            method: (options && options.method) || 'GET',
            credentials: 'include',
            cache: 'no-store',
            redirect: 'manual'
        };
        if (options && options.headers) opts.headers = options.headers;
        if (options && options.body !== undefined) opts.body = options.body;

        var controller = typeof AbortController === 'function' ? new AbortController() : null;
        var timer = null;
        if (controller) {
            opts.signal = controller.signal;
            timer = setTimeout(function () {
                try { controller.abort(); } catch (e0) {}
            }, REQUEST_TIMEOUT_MS);
        }
        function clearTimer() {
            if (timer !== null) {
                clearTimeout(timer);
                timer = null;
            }
        }

        return fetch(url, opts).then(function (response) {
            clearTimer();
            if (!response) throw makeError('连不上教务系统，请稍后重试', false);
            if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
                throw makeError(LOGIN_TEXT, true);
            }
            if (response.status === 401 || response.status === 403) {
                throw makeError(LOGIN_TEXT, true);
            }
            if (response.url && isLoginPath(responsePathname(response.url))) {
                throw makeError(LOGIN_TEXT, true);
            }
            if (response.status < 200 || response.status >= 300) {
                throw makeError('教务系统返回错误（代码 ' + response.status + '）', false);
            }
            if (typeof response.arrayBuffer === 'function') {
                return response.arrayBuffer().then(function (buffer) {
                    return decodeBytes(buffer);
                });
            }
            return response.text();
        }, function (err) {
            clearTimer();
            if (err && err.isAuth) throw err;
            throw makeError('连不上教务系统。请确认已登录并能正常打开课表页后重试', false);
        }).then(function (html) {
            var doc = new DOMParser().parseFromString(html, 'text/html');
            if (hasLoginInFetchedDoc(doc)) {
                throw makeError(LOGIN_TEXT, true);
            }
            return doc;
        });
    }

    function repostWithTerm(doc, url, targetTerm, pageTerm) {
        var form = doc && doc.querySelector ? doc.querySelector('form') : null;
        if (!form) return Promise.resolve(null);

        var pairs = [];
        var hiddens = form.querySelectorAll('input[type="hidden"]');
        var i;
        for (i = 0; i < hiddens.length; i++) {
            var hName = hiddens[i].getAttribute('name') || hiddens[i].name;
            if (hName) {
                var hVal = hiddens[i].getAttribute('value');
                pairs.push([hName, hVal !== null ? hVal : (hiddens[i].value || '')]);
            }
        }
        var selects = form.querySelectorAll('select[name]');
        for (i = 0; i < selects.length; i++) {
            var sName = selects[i].getAttribute('name') || selects[i].name;
            if (!sName) continue;
            var selOpt = readSelectOption(selects[i]);
            pairs.push([sName, selOpt ? selOpt.value : (selects[i].value || '')]);
        }

        function setPair(key, value) {
            for (var p = 0; p < pairs.length; p++) {
                if (pairs[p][0] === key) {
                    pairs[p][1] = value;
                    return;
                }
            }
            pairs.push([key, value]);
        }

        setPair(pageTerm.yearField, targetTerm.year);
        setPair(pageTerm.termField, targetTerm.term);
        setPair('__EVENTTARGET', pageTerm.year !== targetTerm.year ? pageTerm.yearField : pageTerm.termField);
        setPair('__EVENTARGUMENT', '');

        var bodyParts = [];
        for (i = 0; i < pairs.length; i++) {
            bodyParts.push(encodeURIComponent(pairs[i][0]) + '=' + encodeURIComponent(pairs[i][1]));
        }
        return fetchDocument(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: bodyParts.join('&')
        });
    }

    // ---------- 表格解析（离线 DOMParser 文档，不调 getClientRects） ----------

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

    function directCells(row) {
        var out = [];
        if (!row || !row.cells) return out;
        for (var i = 0; i < row.cells.length; i++) {
            var cell = row.cells[i];
            if (cell.parentNode === row) out.push(cell);
        }
        return out;
    }

    function walkCellLines(node, raw) {
        if (!node) return;
        if (node.nodeType === 3) {
            raw[raw.length - 1] += String(node.nodeValue || '');
            return;
        }
        if (node.nodeType !== 1 || isHiddenAttr(node)) return;
        var tag = String(node.tagName || '').toUpperCase();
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

    function buildGrid(table) {
        var rows = directRows(table);
        var grid = [];
        var occupied = [];

        for (var r = 0; r < rows.length; r++) {
            if (!grid[r]) grid[r] = [];
            if (!occupied[r]) occupied[r] = [];
            if (isHiddenAttr(rows[r])) continue;
            var cells = directCells(rows[r]);
            var column = 0;

            for (var i = 0; i < cells.length; i++) {
                while (occupied[r][column]) column++;
                var cell = cells[i];
                var colSpan = parseInt(cell.getAttribute('colspan') || '1', 10) || 1;
                var rowSpan = parseInt(cell.getAttribute('rowspan') || '1', 10) || 1;
                if (colSpan < 1) colSpan = 1;
                if (rowSpan < 1) rowSpan = 1;

                for (var rr = r; rr < r + rowSpan; rr++) {
                    if (!occupied[rr]) occupied[rr] = [];
                    if (!grid[rr]) grid[rr] = [];
                    for (var cc = column; cc < column + colSpan; cc++) {
                        occupied[rr][cc] = true;
                        if (rr === r && cc === column) grid[rr][cc] = cell;
                    }
                }
                column += colSpan;
            }
        }
        return grid;
    }

    function findHeader(grid) {
        var limit = Math.min(grid.length, 6);
        for (var r = 0; r < limit; r++) {
            var dayByColumn = {};
            var count = 0;
            var row = grid[r] || [];
            for (var c = 0; c < row.length; c++) {
                var cell = row[c];
                if (!cell || isHiddenAttr(cell)) continue;
                var txt = cellLines(cell).join('').replace(/\s+/g, '');
                var m = /^星期([一二三四五六日天])$/.exec(txt);
                if (m) {
                    dayByColumn[c] = DAY_BY_CHAR[m[1]];
                    count++;
                }
            }
            if (count >= 5) return { row: r, dayByColumn: dayByColumn };
        }
        return null;
    }

    function findCourseTable(doc) {
        if (!doc) return null;
        var candidates = [];
        var ids = ['Table6', 'Table1'];
        var i;
        for (i = 0; i < ids.length; i++) {
            var el = doc.getElementById ? doc.getElementById(ids[i]) : null;
            if (el && el.tagName && el.tagName.toLowerCase() === 'table' && !isHiddenInChainAttr(el, null)) {
                candidates.push(el);
            }
        }
        var blacks = doc.querySelectorAll ? doc.querySelectorAll('table.blacktab') : [];
        for (i = 0; i < blacks.length; i++) {
            if (!isHiddenInChainAttr(blacks[i], null) && candidates.indexOf(blacks[i]) === -1) {
                candidates.push(blacks[i]);
            }
        }
        for (i = 0; i < candidates.length; i++) {
            var grid = buildGrid(candidates[i]);
            var header = findHeader(grid);
            if (header) return { grid: grid, header: header };
        }
        var all = doc.querySelectorAll ? doc.querySelectorAll('table') : [];
        for (i = 0; i < all.length; i++) {
            if (candidates.indexOf(all[i]) !== -1 || isHiddenInChainAttr(all[i], null)) continue;
            var g = buildGrid(all[i]);
            var h = findHeader(g);
            if (h) return { grid: g, header: h };
        }
        return null;
    }

    function extractTableCells(doc) {
        var found = findCourseTable(doc);
        if (!found) return { hasTable: false, cells: [] };
        var grid = found.grid;
        var cells = [];
        for (var r = found.header.row + 1; r < grid.length; r++) {
            var row = grid[r] || [];
            for (var c = 0; c < row.length; c++) {
                var columnDay = found.header.dayByColumn[c] || 0;
                var td = row[c];
                if (!columnDay || !td || isHiddenAttr(td)) continue;
                var lines = cellLines(td);
                if (!lines.length) continue;
                cells.push({
                    columnDay: columnDay,
                    lines: lines
                });
            }
        }
        return { hasTable: true, cells: cells };
    }

    function countUntimedInDoc(doc, liveCheck) {
        if (!doc || !doc.getElementById) return 0;
        var count = 0;
        var ids = ['DataGrid1', 'Datagrid2'];
        for (var i = 0; i < ids.length; i++) {
            var table = doc.getElementById(ids[i]);
            if (!table) continue;
            if (liveCheck ? isHiddenInChainLive(table, null) : isHiddenInChainAttr(table, null)) continue;
            var rows = directRows(table);
            for (var r = 1; r < rows.length; r++) {
                if (liveCheck ? isHiddenStyleInLive(rows[r]) : isHiddenAttr(rows[r])) continue;
                var txt = textOf(rows[r].textContent || '');
                if (txt) count++;
            }
        }
        return count;
    }

    function parseCourseTypes(doc) {
        var out = [];
        if (!doc || !doc.querySelectorAll) return out;
        var tables = doc.querySelectorAll('table');
        var table = null;
        var i;
        for (i = 0; i < tables.length; i++) {
            if (isHiddenInChainAttr(tables[i], null)) continue;
            var rows0 = directRows(tables[i]);
            if (rows0.length && /课程性质/.test(textOf(rows0[0].textContent || ''))) {
                table = tables[i];
                break;
            }
        }
        if (!table) return out;
        var rows = directRows(table);
        if (rows.length < 2) return out;

        var headCells = directCells(rows[0]);
        var nameCol = 1;
        var typeCol = 2;
        for (i = 0; i < headCells.length; i++) {
            var hTxt = textOf(headCells[i].textContent || '');
            if (/课程名称/.test(hTxt)) nameCol = i;
            else if (/课程性质/.test(hTxt)) typeCol = i;
        }

        for (var r = 1; r < rows.length; r++) {
            if (isHiddenAttr(rows[r])) continue;
            var cells = directCells(rows[r]);
            if (cells.length <= Math.max(nameCol, typeCol)) continue;
            if (isHiddenAttr(cells[nameCol]) || isHiddenAttr(cells[typeCol])) continue;
            var name = textOf(cells[nameCol].textContent || '');
            var cType = textOf(cells[typeCol].textContent || '');
            if (!name || !cType || name === '课程名称') continue;
            out.push({
                name: name.length > LINE_LIMIT ? name.substring(0, LINE_LIMIT) : name,
                courseType: cType.length > 40 ? cType.substring(0, 40) : cType
            });
        }
        return out;
    }

    // ---------- 入口守卫与三页取数 ----------

    if (!onJwHost()) throw new Error(NOT_JW_TEXT);
    if (onLoginPage()) throw new Error(LOGIN_TEXT);

    var wins = collectSameOriginWindows();
    var studentId = getStudentId(wins);
    if (!studentId) throw new Error(NO_XH_TEXT);

    var basePrefix = detectBasePrefix(wins);
    var liveTerm = readLiveTerm(wins);
    var targetTerm = liveTerm;
    var failedPages = [];
    var personalCells = [];
    var classCells = [];
    var hasPersonalTable = false;
    var hasClassTable = false;
    var personalDoc = null;

    var encXh = encodeURIComponent(studentId);
    var personalUrl = basePrefix + 'xskbcx.aspx?xh=' + encXh;
    var classUrl = basePrefix + 'tjkbcx.aspx?xh=' + encXh;
    var typeUrl = basePrefix + 'xsxkqk.aspx?gnmkdm=N121615&xh=' + encXh;

    function loadPageWithTerm(url, includeDdl) {
        return fetchDocument(url, { method: 'GET' }).then(function (doc) {
            var pageTerm = readTermFromDoc(doc, includeDdl);
            if (!targetTerm && pageTerm && !includeDdl) {
                targetTerm = pageTerm;
            }
            if (targetTerm && pageTerm && (pageTerm.year !== targetTerm.year || pageTerm.term !== targetTerm.term)) {
                return repostWithTerm(doc, url, targetTerm, pageTerm).then(function (rerendered) {
                    return rerendered || doc;
                });
            }
            return doc;
        });
    }

    return loadPageWithTerm(personalUrl, false).then(function (doc) {
        personalDoc = doc;
        var res = extractTableCells(doc);
        hasPersonalTable = res.hasTable;
        personalCells = res.cells;
    }, function (err) {
        if (err && err.isAuth) throw err;
        failedPages.push('学生个人课表');
    }).then(function () {
        return loadPageWithTerm(classUrl, false).then(function (doc) {
            var res = extractTableCells(doc);
            hasClassTable = res.hasTable;
            classCells = res.cells;
        }, function (err) {
            if (err && err.isAuth) throw err;
            failedPages.push('班级课表');
        });
    }).then(function () {
        if (failedPages.length >= 2) {
            throw new Error('学生个人课表和班级课表都未能读取，请重新登录教务系统后再点「提取课表」');
        }
        return loadPageWithTerm(typeUrl, true).then(function (doc) {
            var list = parseCourseTypes(doc);
            return { list: list, loaded: list.length > 0 };
        }, function (err) {
            if (err && err.isAuth) throw err;
            return { list: [], loaded: false };
        });
    }).then(function (typeRes) {
        var untimedCount = 0;
        if (personalDoc) {
            untimedCount = countUntimedInDoc(personalDoc, false);
        } else {
            for (var i = 0; i < wins.length; i++) {
                try {
                    untimedCount += countUntimedInDoc(wins[i].document, true);
                } catch (e) {}
            }
        }

        var termOut = targetTerm ? {
            xn: targetTerm.xn,
            xq: targetTerm.xq,
            name: targetTerm.name,
            source: targetTerm.source
        } : null;

        return JSON.stringify({
            now: localTodayIso(),
            term: termOut,
            hasTable: hasPersonalTable || hasClassTable,
            personalCells: personalCells,
            classCells: classCells,
            courseTypes: typeRes.list,
            typeLoaded: typeRes.loaded,
            failedPages: failedPages,
            untimedCount: untimedCount
        });
    });
})()
