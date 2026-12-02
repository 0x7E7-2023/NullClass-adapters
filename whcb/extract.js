(function () {
    // 武汉船舶职业技术学院教务适配器（金智 EMAP jwapp 课表页面提取）—— 第一步：只取数。
    //
    // 移植自 shiguang_warehouse 的 WHCB/WHCB.js
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，作者 一丝不旺）
    //   上游快照 30a1a15（2026-12-01），本校脚本最后一次修改 1fe584c（2026-08-23）。
    //
    // 移植改动：
    //   1. 改为 ES5 纯数据提取；去掉上游前置确认框、提示条、保存桥与控制流。
    //   2. 入口守卫零请求拦截：仅允许 jw.wspc.edu.cn（拒绝 authserver.wspc.edu.cn 与外校），
    //      检查 pathname 与 SPA hash 登录路由（不扫 query，放行 ?loginFrom=portal），
    //      检查当前页及可见同源 iframe 内的可见密码框与可见登录表单（过滤隐藏修改密码弹窗）。
    //   3. 递归从 document 及可见同源 iframe/frame 提取可见 td[data-role="item"] 内的 .mtt_arrange_item，
    //      读取 data-week/data-begin-unit/data-end-unit、课名首文本（含子节点回落）、教师与地点混合原文；
    //      仅从可见标题或下拉框按学年格式匹配学期名，绝不读取或外带个人身份信息。
    //   4. 全部课程解析、周次展开、节次回落与合并移交 parse.js 处理。
    var HOST = 'jw.wspc.edu.cn';
    var LOGIN_HOST = 'authserver.wspc.edu.cn';
    var LOGIN_MESSAGE = '当前打开的是登录页。请先登录武汉船舶职业技术学院教务系统，再点「提取课表」';
    var WRONG_SITE_MESSAGE = '请在武汉船舶职业技术学院教务系统里登录后再提取课表';
    var NO_TABLE_MESSAGE = '当前页面没有找到课表内容：请先登录武汉船舶职业技术学院教务系统并进入「我的课表」页面后再试';
    var TERM_PATTERN = /20[0-9]{2}\s*-\s*20[0-9]{2}(?:\s*学年)?(?:\s*第\s*[一二三123]\s*学期|\s*-[123])?/;

    function clean(value) {
        if (value === null || value === undefined) return '';
        return String(value).replace(/\s+/g, ' ').replace(/^\s+|\s+$/g, '');
    }

    function pad2(n) {
        return (n < 10 ? '0' : '') + n;
    }

    function localTodayIso() {
        var now = new Date();
        return now.getFullYear() + '-' + pad2(now.getMonth() + 1) + '-' + pad2(now.getDate());
    }

    function hasClass(el, name) {
        var classes = ' ' + String((el && el.className) || '').replace(/\s+/g, ' ') + ' ';
        return classes.indexOf(' ' + name + ' ') >= 0;
    }

    function isElementVisible(el, win) {
        if (!el || el.nodeType !== 1) return false;
        if (!el.getClientRects || el.getClientRects().length === 0) return false;
        var view = win || window;
        var cur = el;
        while (cur && cur.nodeType === 1) {
            if (cur.hasAttribute && (cur.hasAttribute('hidden') || String(cur.getAttribute('aria-hidden') || '').toLowerCase() === 'true')) {
                return false;
            }
            if (view && typeof view.getComputedStyle === 'function') {
                try {
                    var style = view.getComputedStyle(cur);
                    if (style && (style.display === 'none' || style.visibility === 'hidden')) {
                        return false;
                    }
                } catch (e) { /* 忽略样式读取异常 */ }
            } else if (cur.style && (cur.style.display === 'none' || cur.style.visibility === 'hidden')) {
                return false;
            }
            cur = cur.parentNode;
        }
        return true;
    }

    function hasVisibleLogin(doc, win) {
        if (!doc || !doc.getElementsByTagName) return false;
        var inputs = doc.getElementsByTagName('input');
        for (var i = 0; i < inputs.length; i++) {
            if (String(inputs[i].type || '').toLowerCase() !== 'password') continue;
            if (isElementVisible(inputs[i], win)) return true;
        }
        if (doc.querySelectorAll) {
            var forms = doc.querySelectorAll('form[action*="login"], form[action*="Login"], form[action*="authserver"]');
            for (var j = 0; j < forms.length; j++) {
                if (isElementVisible(forms[j], win)) return true;
            }
            var frames = doc.querySelectorAll('iframe, frame');
            for (var k = 0; k < frames.length; k++) {
                if (!isElementVisible(frames[k], win)) continue;
                try {
                    if (hasVisibleLogin(frames[k].contentDocument, frames[k].contentWindow)) return true;
                } catch (e) { /* 跨域框架跳过 */ }
            }
        }
        return false;
    }

    function isLoginRoute(pathname, hash) {
        var p = String(pathname || '').toLowerCase();
        var h = String(hash || '').toLowerCase().split('?')[0];
        return /\/authserver(?:\/|$)/.test(p) || /(?:^|\/)login(?:\/|$|\.)/.test(p) ||
            /\/authserver(?:\/|$)/.test(h) || /(?:^|\/)login(?:\/|$|\.)/.test(h);
    }

    function readText(el) {
        if (!el) return '';
        var raw = el.innerText !== undefined ? el.innerText : el.textContent;
        return clean(raw);
    }

    function extractCourseName(detailDiv, win) {
        if (!detailDiv) return '';
        var first = detailDiv.firstChild;
        if (first && first.nodeType === 3) {
            var direct0 = clean(first.nodeValue);
            if (direct0) return direct0;
        }
        var kids = detailDiv.childNodes || [];
        var textParts = [];
        var i;
        for (i = 0; i < kids.length; i++) {
            if (kids[i].nodeType === 3) {
                var part = clean(kids[i].nodeValue);
                if (part) textParts.push(part);
            }
        }
        if (textParts.length) return clean(textParts.join(' '));
        for (i = 0; i < kids.length; i++) {
            var node = kids[i];
            if (node.nodeType !== 1) continue;
            if (hasClass(node, 'mtt_item_jxbmc') || hasClass(node, 'mtt_item_room')) continue;
            if (!isElementVisible(node, win)) continue;
            var sub = readText(node);
            if (sub) return sub;
        }
        return '';
    }

    function attr(el, name) {
        if (!el || !el.getAttribute) return '';
        return clean(el.getAttribute(name));
    }

    function collectFromDoc(doc, win, items, state) {
        if (!doc || !doc.querySelectorAll) return;
        var cells = doc.querySelectorAll('td[data-role="item"]');
        for (var i = 0; i < cells.length; i++) {
            var cell = cells[i];
            if (!isElementVisible(cell, win)) continue;
            state.cellCount++;
            var day = attr(cell, 'data-week');
            var beginUnit = attr(cell, 'data-begin-unit');
            var endUnit = attr(cell, 'data-end-unit');
            var divs = cell.querySelectorAll('.mtt_arrange_item');
            for (var j = 0; j < divs.length; j++) {
                var courseDiv = divs[j];
                if (!isElementVisible(courseDiv, win)) continue;
                var detailDiv = courseDiv.querySelector('.mtt_item_kcmc');
                var rawName = detailDiv ? extractCourseName(detailDiv, win) : '';
                var teacherEl = (detailDiv && detailDiv.querySelector('.mtt_item_jxbmc')) || courseDiv.querySelector('.mtt_item_jxbmc');
                var teacher = (teacherEl && isElementVisible(teacherEl, win)) ? readText(teacherEl) : '';
                var roomEl = (detailDiv && detailDiv.querySelector('.mtt_item_room')) || courseDiv.querySelector('.mtt_item_room');
                var rawRoom = (roomEl && isElementVisible(roomEl, win)) ? readText(roomEl) : '';
                items.push({
                    rawName: rawName,
                    teacher: teacher,
                    rawRoom: rawRoom,
                    day: day,
                    beginUnit: beginUnit,
                    endUnit: endUnit
                });
            }
        }
        var frames = doc.querySelectorAll('iframe, frame');
        for (var k = 0; k < frames.length; k++) {
            if (!isElementVisible(frames[k], win)) continue;
            try {
                collectFromDoc(frames[k].contentDocument, frames[k].contentWindow, items, state);
            } catch (e) { /* 跨域框架跳过 */ }
        }
    }

    function matchTermLabel(value) {
        var s = clean(value);
        if (!s) return '';
        var m = TERM_PATTERN.exec(s);
        return m ? clean(m[0]) : '';
    }

    function extractTermFromDoc(doc, win) {
        if (!doc || !doc.querySelectorAll) return '';
        var selects = doc.getElementsByTagName('select');
        var i;
        for (i = 0; i < selects.length; i++) {
            if (!isElementVisible(selects[i], win)) continue;
            var opts = selects[i].options || [];
            for (var j = 0; j < opts.length; j++) {
                if (!opts[j].selected) continue;
                var picked = matchTermLabel(opts[j].text) || matchTermLabel(opts[j].value);
                if (picked) return picked;
            }
        }
        var labels = doc.querySelectorAll('h1, h2, h3, .mtt_title, .wdkb_xnxq, [class*="xnxq"], [id*="xnxq"], [role="combobox"], .jqx-dropdownlist-content');
        for (i = 0; i < labels.length; i++) {
            if (!isElementVisible(labels[i], win)) continue;
            var hit = matchTermLabel(readText(labels[i]));
            if (hit) return hit;
        }
        var byTitle = matchTermLabel(doc.title);
        if (byTitle) return byTitle;
        var frames = doc.querySelectorAll('iframe, frame');
        for (i = 0; i < frames.length; i++) {
            if (!isElementVisible(frames[i], win)) continue;
            try {
                var sub = extractTermFromDoc(frames[i].contentDocument, frames[i].contentWindow);
                if (sub) return sub;
            } catch (e) { /* 跨域框架跳过 */ }
        }
        return '';
    }

    var loc = window.location || {};
    var host = String(loc.hostname || '').toLowerCase();
    if (host === LOGIN_HOST || host.indexOf('authserver') >= 0) {
        throw new Error(LOGIN_MESSAGE);
    }
    if (host !== HOST) {
        throw new Error(WRONG_SITE_MESSAGE);
    }
    if (isLoginRoute(loc.pathname, loc.hash) || hasVisibleLogin(window.document, window)) {
        throw new Error(LOGIN_MESSAGE);
    }

    var items = [];
    var state = { cellCount: 0 };
    collectFromDoc(window.document, window, items, state);
    if (state.cellCount === 0) {
        throw new Error(NO_TABLE_MESSAGE);
    }

    var termName = extractTermFromDoc(window.document, window);

    return JSON.stringify({
        today: localTodayIso(),
        termName: termName,
        items: items
    });
})()
