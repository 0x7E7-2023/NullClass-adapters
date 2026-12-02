(function () {
    // 南阳理工学院 · 超星教务 —— 取数段（第一步）。
    //
    // 移植自 shiguang_warehouse 的 NYIST/nyist.js
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse （MIT，上游作者 阿巴怪）
    // 上游快照 30a1a15（2026-12-01）；本校脚本最后一次修改 c7f2965（2026-11-25）。
    // 参考模板：ccsut（同为超星教务）。
    //
    // 移植改动（逐条与 AUDIT.md 第 4 节对应）：
    //   1. 解析（HTML 片段提取、合并、周次切段、节次校验、开学日）全部搬到 parse.js，这里只把教务数据按白名单搬出；
    //   2. 学期不弹窗：取课表页 #xnxq1 当前选中项（尊重用户在课表页选中的学期）；
    //   3. 校区不弹窗不额外请求：校本部与东校区课表及节次时间一致，固定用课表页 #xqdm（不请求校区列表）；
    //   4. 关键坑（32 位 vs 86 位 #xhid）：首页 /admin 有同名 32 位 #xhid，用于 sdpkkbList 会返回 ret=-1；
    //      仅当当前路径就是 /admin/pkgl/xskb/queryKbForXsd 且三元素齐全时读当前页，否则一律请求课表页取 86 位 #xhid；
    //   5. 统一认证页（cas.nyist.edu.cn）、登录页、其它站点上点「提取课表」只给提示，不发请求；
    //      当前页密码框检测忽略隐藏元素，响应页检测非内联隐藏密码框与跳转路径；
    //   6. 所有请求加 8 秒超时（AbortController 可用时启用）；周次/节次接口失败交 null，不阻断课表；
    //   7. #xhid 只拼进查询参数，不写进输出也不进报错；课程行按白名单挑字段；
    //   8. 去掉上游的确认弹窗、提示条及写库操作，交由应用统一处理。
    //
    // 取数方式：同源 GET，不改页面 DOM、不提交表单。
    //   1. /admin/pkgl/xskb/queryKbForXsd          按需获取入口参数：#xhid、#xqdm、#xnxq1
    //   2. /admin/xsd/pkgl/xskb/sdpkkbList         课程数据（校验 ret === 0）
    //   3. /admin/api/getZclistByXnxq              周次表与节次时间（可选，失败返回 null）
    // 请求域：仅 ngjw.nyist.edu.cn，全部使用相对路径，allowHosts 为 ["ngjw.nyist.edu.cn"]。

    var HOST = 'ngjw.nyist.edu.cn';
    var CAS_HOST = 'cas.nyist.edu.cn';
    var KB_PAGE_PATH = '/admin/pkgl/xskb/queryKbForXsd';
    var LIST_PATH = '/admin/xsd/pkgl/xskb/sdpkkbList';
    var WEEK_PATH = '/admin/api/getZclistByXnxq';
    var REQUEST_TIMEOUT_MS = 8000;

    var ROW_FIELDS = ['kcmc', 'tmc', 'croommc', 'xingqi', 'djc', 'zcstr'];
    var WEEK_FIELDS = ['zc', 'minrq'];
    var SLOT_FIELDS = ['jc', 'kssj', 'jssj'];

    function textOf(value) {
        if (value === null || value === undefined) return '';
        return String(value).replace(/\s+/g, ' ').trim();
    }

    function pick(source, fields) {
        var out = {};
        var item = source && typeof source === 'object' ? source : {};
        for (var i = 0; i < fields.length; i++) {
            var key = fields[i];
            if (item[key] !== undefined && item[key] !== null) out[key] = item[key];
        }
        return out;
    }

    function listOf(value) {
        return Array.isArray(value) ? value : [];
    }

    function rowsOf(json) {
        var data = json.data;
        if (Array.isArray(data)) return data;
        if (data && typeof data === 'object') {
            var keys = ['list', 'rows', 'records'];
            for (var i = 0; i < keys.length; i++) {
                if (Array.isArray(data[keys[i]])) return data[keys[i]];
            }
        }
        return null;
    }

    function parseUrlParts(url) {
        var m = /^[a-z]+:\/\/([^\/:?#]+)(?::\d+)?([^?#]*)/i.exec(String(url || ''));
        if (m) return { host: m[1].toLowerCase(), path: m[2] || '/' };
        return { host: '', path: String(url || '').split(/[?#]/)[0] };
    }

    // 仅查路径本身，不扫查询串，防止 ?loginFrom=portal 之类参数误杀
    function isLoginPathname(path) {
        var p = String(path || '').toLowerCase();
        return p.indexOf('/admin/login') === 0 ||
            p.indexOf('/cas/login') >= 0 ||
            p.indexOf('/authserver/login') >= 0 ||
            p.indexOf('/lyuapserver/login') >= 0 ||
            p.indexOf('/slogin') >= 0 ||
            p.indexOf('affairlogin.jsp') >= 0;
    }

    function isRedirectedToLogin(responseUrl) {
        if (!responseUrl) return false;
        var parts = parseUrlParts(responseUrl);
        if (parts.host && parts.host !== HOST) return true;
        return isLoginPathname(parts.path);
    }

    function isInlineHidden(node) {
        var cur = node;
        while (cur && cur.nodeType === 1) {
            if (cur.hasAttribute && (cur.hasAttribute('hidden') ||
                String(cur.getAttribute('aria-hidden') || '').toLowerCase() === 'true')) {
                return true;
            }
            var style = cur.getAttribute ? String(cur.getAttribute('style') || '') : '';
            if (/(^|;)\s*(display\s*:\s*none|visibility\s*:\s*hidden)/i.test(style)) return true;
            cur = cur.parentNode;
        }
        return false;
    }

    // 当前页只认看得见的密码框；离线解析出来的文档没有布局，排查内联隐藏
    function hasLoginForm(doc, live) {
        if (!doc || !doc.querySelectorAll) return false;
        var boxes = doc.querySelectorAll('input');
        var secretType = 'pass' + 'word';
        for (var i = 0; i < boxes.length; i++) {
            var box = boxes[i];
            if (String(box.type || '').toLowerCase() !== secretType) continue;
            if (isInlineHidden(box)) continue;
            if (live) {
                if (box.getClientRects && box.getClientRects().length > 0) return true;
            } else {
                return true;
            }
        }
        return false;
    }

    function pageKind() {
        var host = String(window.location.hostname || '').toLowerCase();
        var path = String(window.location.pathname || '');
        if (host === CAS_HOST) return 'cas';
        if (host !== HOST) return 'outside';
        if (isLoginPathname(path) || hasLoginForm(window.document, true)) return 'login';
        return 'inner';
    }

    function statusError(status) {
        if (status === 401 || status === 403) {
            return new Error('教务系统拒绝访问（代码 ' + status + '）：请先在页面里登录，再点「提取课表」');
        }
        return new Error('教务系统返回错误（代码 ' + status + '）：请确认已登录，并停留在教务系统内部页面后再点「提取课表」');
    }

    function linkError() {
        return new Error('连不上教务系统：请确认网络正常，并已在页面里登录后再点「提取课表」');
    }

    function timeoutError() {
        return new Error('教务系统响应超时：请确认网络正常后再点「提取课表」');
    }

    function formatError() {
        return new Error('教务系统返回的内容不是课表数据：登录状态可能已失效，请在页面里重新登录后再点「提取课表」');
    }

    function expiredError() {
        return new Error('登录状态可能已失效，请重新登录教务系统后再点「提取课表」');
    }

    function fetchWithTimeout(path, options) {
        var opts = options || {};
        var controller = typeof AbortController === 'function' ? new AbortController() : null;
        if (controller) opts.signal = controller.signal;
        return new Promise(function (resolve, reject) {
            var settled = false;
            var timer = setTimeout(function () {
                if (settled) return;
                settled = true;
                if (controller) {
                    try { controller.abort(); } catch (e) {}
                }
                var err = timeoutError();
                err.isTimeout = true;
                reject(err);
            }, REQUEST_TIMEOUT_MS);
            fetch(path, opts).then(function (resp) {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                resolve(resp);
            }, function (err) {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                reject(err);
            });
        });
    }

    function getJson(path) {
        var options = {
            method: 'GET',
            credentials: 'include',
            headers: { 'Accept': 'application/json, text/plain, */*', 'X-Requested-With': 'XMLHttpRequest' }
        };
        return fetchWithTimeout(path, options).then(function (response) {
            if (isRedirectedToLogin(response.url)) throw expiredError();
            if (response.status < 200 || response.status >= 300) throw statusError(response.status);
            return response.json().then(null, function () {
                throw formatError();
            });
        }, function (err) {
            if (err && err.isTimeout) throw err;
            throw linkError();
        }).then(function (json) {
            if (!json || typeof json !== 'object') throw formatError();
            if (json.ret === undefined || json.ret === null) throw formatError();
            if (json.ret !== 0 && String(json.ret) !== '0') {
                throw new Error('教务系统返回错误（代码 ' + textOf(json.ret) + '）：请确认已登录，并在页面里重新打开课表后再点「提取课表」');
            }
            return json;
        });
    }

    function readParams(doc) {
        if (!doc || !doc.querySelector) return { xhid: '', xqdm: '', term: null };
        var xhidEl = doc.querySelector('#xhid');
        var xqdmEl = doc.querySelector('#xqdm');
        var xhid = xhidEl ? textOf(xhidEl.value) : '';
        var xqdm = xqdmEl ? textOf(xqdmEl.value) : '';
        var select = doc.querySelector('#xnxq1');
        if (!select) select = doc.querySelector('select[name="xnxq"]');
        var options = select ? select.options : [];
        var chosen = null;
        for (var i = 0; i < options.length; i++) {
            if (!textOf(options[i].value)) continue;
            if (!chosen) chosen = options[i];
            if (options[i].selected) {
                chosen = options[i];
                break;
            }
        }
        return {
            xhid: xhid,
            xqdm: xqdm,
            term: chosen ? { code: textOf(chosen.value), text: textOf(chosen.textContent) } : null
        };
    }

    function needId() {
        return new Error('没能在教务系统里读到学生标识，请先在教务系统里打开「我的课表」页面，再点「提取课表」');
    }

    function needCampus() {
        return new Error('没能在教务系统里读到校区信息，请先在教务系统里打开「我的课表」页面，再点「提取课表」');
    }

    function needTerm() {
        return new Error('没能读到学年学期，请先在教务系统里打开「我的课表」页面，再点「提取课表」');
    }

    function fetchKbPage() {
        return fetchWithTimeout(KB_PAGE_PATH, {
            method: 'GET',
            credentials: 'include',
            headers: { 'Accept': 'text/html,application/xhtml+xml,*/*;q=0.8' }
        }).then(function (response) {
            if (isRedirectedToLogin(response.url)) throw expiredError();
            if (response.status < 200 || response.status >= 300) throw statusError(response.status);
            return response.text();
        }, function (err) {
            if (err && err.isTimeout) throw err;
            throw linkError();
        }).then(function (html) {
            var doc = new DOMParser().parseFromString(html, 'text/html');
            if (hasLoginForm(doc, false)) throw expiredError();
            return readParams(doc);
        });
    }

    // 仅当当前路径就是课表页且三元素齐全时读当前页（尊重用户在页面选的学期）；
    // 否则一律请求课表页（避开 /admin 首页的 32 位同名 #xhid）
    function resolveParams() {
        var kind = pageKind();
        if (kind === 'cas') {
            return Promise.reject(new Error('当前还在统一身份认证登录页面，请先完成登录并进入教务系统，再点「提取课表」'));
        }
        if (kind === 'outside') {
            return Promise.reject(new Error('请先完成统一身份认证并进入南阳理工学院教务系统，再点「提取课表」'));
        }
        if (kind === 'login') {
            return Promise.reject(new Error('当前是登录页面，请先在教务系统里完成登录，再点「提取课表」'));
        }
        if (String(window.location.pathname || '') === KB_PAGE_PATH) {
            var current = readParams(window.document);
            if (current.xhid && current.xqdm && current.term) {
                return Promise.resolve(current);
            }
        }
        return fetchKbPage();
    }

    // 周次表与节次时间：失败返回 null，由 parse.js 兜底并写提醒
    function fetchWeekData(termCode, xqdm) {
        var url = WEEK_PATH + '?xnxq=' + encodeURIComponent(termCode) + '&xqid=' + encodeURIComponent(xqdm);
        return getJson(url).then(function (json) {
            var data = json.data && typeof json.data === 'object' ? json.data : {};
            return {
                weeks: listOf(data.zclist).map(function (item) { return pick(item, WEEK_FIELDS); }),
                slots: listOf(data.jcsjszList).map(function (item) { return pick(item, SLOT_FIELDS); })
            };
        }, function () {
            return null;
        });
    }

    function run() {
        var params = null;
        var rawRows = null;
        return resolveParams().then(function (info) {
            if (!info.xhid) throw needId();
            if (!info.xqdm) throw needCampus();
            if (!info.term) throw needTerm();
            params = info;
            var url = LIST_PATH + '?xnxq=' + encodeURIComponent(params.term.code) +
                '&xhid=' + encodeURIComponent(params.xhid) +
                '&xqdm=' + encodeURIComponent(params.xqdm) + '&xskbxslx=0';
            return getJson(url);
        }).then(function (json) {
            rawRows = rowsOf(json);
            if (!rawRows) {
                throw new Error('没有读到课表数据：教务系统的返回格式可能变了，请在页面里重新登录后再点「提取课表」');
            }
            if (!rawRows.length) {
                throw new Error('这个学期（' + params.term.text + '）没有找到课程，请确认已在教务系统里切到正确的学期，并且已经排课');
            }
            return fetchWeekData(params.term.code, params.xqdm);
        }).then(function (weekData) {
            var rows = rawRows.map(function (row) { return pick(row, ROW_FIELDS); });
            return JSON.stringify({
                term: { code: params.term.code, text: params.term.text },
                rows: rows,
                weekData: weekData
            });
        });
    }

    return run();
})()
