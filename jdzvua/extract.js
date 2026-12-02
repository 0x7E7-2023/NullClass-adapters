(function () {
    // 景德镇艺术职业大学教务适配器（树维 #manualArrangeCourseTable 纯 DOM）—— 第一步：只取数，
    // 递归查找可见课表格子并把单元格坐标、跨节数与 title 原文交出去。
    //
    // 移植自 shiguang_warehouse 的 JDZVUA/jdzvua.js（186 行）
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，作者 Haooz）
    //   上游快照 30a1a15（2026-12-01）
    //   本校脚本最后一次修改 cd38011（2026-10-13）
    //
    // 上游的做法：弹窗提示用户先切换到目标学期后，递归遍历 document 与同源 iframe/frame
    // 查找 #manualArrangeCourseTable，遍历 td[id^="TD"] 的 id、rowspan 与 title 属性解析课程，
    // 按楼栋匹配 08:20 起（A 组）或 08:00 起（B 组）10 节表，多数写入预设、少数写入自定义时间并保存。
    //
    // 移植改动（逐条对应 AUDIT.md 第 4 节）：
    //   1. 入口守卫（零请求）：限定主机 jwc.jdzvua.edu.cn（允许 http 与 https）；
    //      仅查 pathname 与 SPA hash 路由的登录路径（放行 ?loginFrom=portal），并过滤隐藏密码框/表单
    //   2. 纯 DOM 提取、零网络请求：递归遍历主文档与可见同源 iframe/frame（跳过跨域异常），
    //      查找可见的 #manualArrangeCourseTable 并采集可见 td[id^="TD"] 的 { id, rowspan, title }
    //   3. 可选学期名白名单读取：仅从对应文档或主文档可见下拉框/标题提取「20XX-20XX 学年…」格式学期名，
    //      绝不读取学生姓名、学号、身份证号等隐私信息
    //   4. 取消弹窗与全部上游桥调用：不弹确认框、不调 showAlert/saveImportedCourses 等桥，
    //      所有解析、楼栋分组与合并交由 parse.js 在纯函数环境执行

    var JW_HOST = 'jwc.jdzvua.edu.cn';
    var TITLE_LIMIT = 4000;
    var TERM_LIMIT = 40;

    function textOf(value) {
        if (value === null || value === undefined) return '';
        return String(value).replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/\u00A0/g, ' ').replace(/\s+/g, ' ').trim();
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
            p.indexOf('/admin/login') >= 0 ||
            p.indexOf('/eams/login') >= 0 ||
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

    function isHiddenInChain(node, stopAt) {
        var cur = node;
        while (cur && cur.nodeType === 1) {
            if (isHiddenEl(cur)) return true;
            if (stopAt && cur === stopAt) break;
            cur = cur.parentNode;
        }
        return false;
    }

    function isVisibleInLiveDoc(el) {
        if (!el || el.nodeType !== 1) return false;
        if (el.getClientRects && el.getClientRects().length === 0) return false;
        var cur = el;
        var win = el.ownerDocument && el.ownerDocument.defaultView ? el.ownerDocument.defaultView : window;
        while (cur && cur.nodeType === 1) {
            if (isHiddenEl(cur)) return false;
            if (win && win.getComputedStyle) {
                try {
                    var cs = win.getComputedStyle(cur);
                    if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) return false;
                } catch (e) {}
            }
            cur = cur.parentNode;
        }
        return true;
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
                if (hasVisibleLoginInLiveDoc(frames[f].contentDocument)) return true;
            } catch (e) {}
        }
        return false;
    }

    function onJwHost() {
        var proto = String(window.location.protocol || '').toLowerCase();
        var host = String(window.location.hostname || '').toLowerCase();
        return (proto === 'http:' || proto === 'https:') && host === JW_HOST;
    }

    function onLoginPage() {
        if (isLoginPath(window.location.pathname)) return true;
        var hash = String(window.location.hash || '');
        if (hash.indexOf('#/') === 0) {
            var qIdx = hash.indexOf('?');
            var hashPath = qIdx >= 0 ? hash.substring(1, qIdx) : hash.substring(1);
            if (isLoginPath(hashPath)) return true;
        }
        return hasVisibleLoginInLiveDoc(window.document);
    }

    function findCourseTableContext(doc) {
        if (!doc || !doc.querySelectorAll) return null;
        try {
            var tables = doc.querySelectorAll('#manualArrangeCourseTable');
            for (var t = 0; t < tables.length; t++) {
                if (isVisibleInLiveDoc(tables[t])) {
                    return { doc: doc, table: tables[t] };
                }
            }
        } catch (e) {}
        var frames = doc.querySelectorAll('iframe, frame');
        for (var f = 0; f < frames.length; f++) {
            if (!isVisibleInLiveDoc(frames[f])) continue;
            try {
                var subDoc = frames[f].contentDocument;
                if (subDoc) {
                    var found = findCourseTableContext(subDoc);
                    if (found) return found;
                }
            } catch (e2) {}
        }
        return null;
    }

    var TERM_PATTERN = /(20[0-9]{2}-20[0-9]{2}(?:\s*学年)?(?:\s*第?\s*[一二三123]\s*学期|\s*[-]\s*[123])?)/;

    function matchTermText(raw) {
        var cleaned = textOf(raw);
        if (!cleaned) return '';
        var m = TERM_PATTERN.exec(cleaned);
        if (!m) return '';
        var out = textOf(m[1]);
        return out.length > TERM_LIMIT ? out.substring(0, TERM_LIMIT) : out;
    }

    function readTermNameFromDoc(doc) {
        if (!doc || !doc.querySelectorAll) return '';
        try {
            var selects = doc.querySelectorAll('select');
            var i;
            for (i = 0; i < selects.length; i++) {
                var sel = selects[i];
                if (!isVisibleInLiveDoc(sel)) continue;
                var idx = sel.selectedIndex;
                if (idx >= 0 && sel.options && sel.options[idx]) {
                    var optMatch = matchTermText(sel.options[idx].textContent);
                    if (optMatch) return optMatch;
                }
            }
            var headings = doc.querySelectorAll('h1, h2, h3, h4, caption, .semester, #semester, #semesterCalendar, [id*="semester"], [class*="semester"], a, span, div');
            for (i = 0; i < headings.length; i++) {
                var el = headings[i];
                if (!isVisibleInLiveDoc(el)) continue;
                var raw = textOf(el.textContent);
                if (!raw || raw.length > 80) continue;
                var hit = matchTermText(raw);
                if (hit) return hit;
            }
        } catch (e) {}
        return '';
    }

    function collectCells(table) {
        var tds = table.querySelectorAll('td[id^="TD"]');
        var out = [];
        for (var i = 0; i < tds.length; i++) {
            var td = tds[i];
            if (isHiddenInChain(td, table) || !isVisibleInLiveDoc(td)) continue;
            var title = textOf(td.getAttribute('title'));
            if (!title) continue;
            var span = parseInt(td.getAttribute('rowspan'), 10);
            var rowspan = (!isNaN(span) && span > 0) ? span : 1;
            out.push({
                id: String(td.id || ''),
                rowspan: rowspan,
                title: title.length > TITLE_LIMIT ? title.substring(0, TITLE_LIMIT) : title
            });
        }
        return out;
    }

    // ---------- 入口执行（零请求） ----------

    if (!onJwHost()) {
        throw new Error('请先登录景德镇艺术职业大学的教务系统，打开教务首页或课表页后再点「提取课表」');
    }
    if (onLoginPage()) {
        throw new Error('当前打开的是登录页。请先登录教务系统，再点「提取课表」');
    }

    var ctx = findCourseTableContext(window.document);
    var termName = '';
    var cells = [];
    if (ctx) {
        termName = readTermNameFromDoc(ctx.doc);
        if (!termName && ctx.doc !== window.document) {
            termName = readTermNameFromDoc(window.document);
        }
        cells = collectCells(ctx.table);
    } else {
        termName = readTermNameFromDoc(window.document);
    }

    return JSON.stringify({
        termName: termName,
        today: localTodayIso(),
        hasTable: !!ctx,
        cells: cells
    });
})()
