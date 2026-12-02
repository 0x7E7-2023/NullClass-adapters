(function () {
    // 广东药科大学教务适配器（正方教务，jwglxt 根路径，支持校园网直连与学校 WebVPN 访问）—— 第一步：只取数，把教务的原始数据原样交出去。
    //
    // 移植自 shiguang_warehouse 的 GDPU/gdpu_01.js
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，作者 星河欲转、morangsu）
    //   上游快照 30a1a15（2026-12-01 拉取）
    //   本校脚本最近修改 095ab63（2026-11-26）、f2ad7fd（2026-11-29）
    // 移植改动（逐条对得上 AUDIT.md）：
    //   ① ES6 -> ES5（异步写法改成 then 链，去掉模板串、箭头函数与块级声明关键字）
    //   ② 不弹窗问学年、不问学期：上游用 showSingleSelection 弹窗让用户选学年/学期；
    //      这里直接读课表页上的 #xnm / #xqm（被 selected 标的那项优先，没有就第一项）；页面上读不到才去取一次课表首页 HTML
    //   ③ 地址兼容三种形态：校园网直连 jwsys.gdpu.edu.cn（/kbcx/、/xtgl/ 或已登录非登录页取 origin）、
    //      WebVPN 哈希（/http/<token>、/https/<token>、/https-443/<token>）、WebVPN 拼接（/https://jwsys.gdpu.edu.cn 或 /http://jwsys.gdpu.edu.cn）；
    //      只放行 jwsys.gdpu.edu.cn 与 webvpn.gdpu.edu.cn，在 cas.gdpu.edu.cn、其他主机、登录路径或有可见密码框时零请求报错；
    //      WebVPN 下查询串沿用当前地址里的 vpn-… 片段，找不到才用上游旧值 vpn-12-o1-jwsys.gdpu.edu.cn
    //   ④ 只取数：排课行（kbList）、集中实践课（sjkList）、校区作息、学期周次校历交出去；周次、节次、课程合并全部挪到 parse.js
    //   ⑤ 不再带出学生信息：排课行只带 kcmc / xm / cdmc / xqj / jcs / zcd / xqh_id / xqmc，实践课只带 kcmc，
    //      作息只带 jcmc / jc / qssj / jssj，校历只带 zs / zsmc / zrq / zcrq / rq / ksrq；
    //      课表响应里夹带的 xsxx（学号、姓名、学院等）一律不带出，也不进 fixture
    //   ⑥ 多校区作息请求：从 kbList 收集去重后的 (xqh_id, xqmc) 列表；单校区直接带该 xqh_id 调 cxRjc，
    //      多校区且提问桥可用时先问一次校区（取消或无桥时回落首个 xqh_id）再调 cxRjc；取不到时再走兜底校区提问（广州、云浮 / 中山）
    //   ⑦ 上游 config 里的 defaultClassDuration / defaultBreakDuration / firstDayOfWeek 及保存桥全部不移植
    //   ⑧ 请求头与请求体：课表请求体补齐 kclxdm=（xnm / xqm / kzlx=ck / xsdm= / kclbdm= / kclxdm=），
    //      校历按上游实测改走 GET <base>/kbcx/xskbcxZccx_cxZcByXnxq.html?[vpn&]gnmkdm=N2154&xnm=...&xqm=...
    //
    // 取数方式：同源请求，最多四个，全部打在当前教务页面所在的主机上（地址由 window.location 拼出来，不写死外域）：
    //   ① GET  <base>/kbcx/xskbcx_cxXskbcxIndex.html?[vpn&]gnmkdm=N2151&layout=default   读当前学年学期（页面上已有就跳过）
    //   ② POST <base>/kbcx/xskbcx_cxXsgrkb.html?[vpn&]gnmkdm=N2151                       取课表（JSON）
    //   ③ POST <base>/kbcx/xskbcx_cxRjc.html?[vpn&]gnmkdm=N2151                          取校区作息（取不到就 null）
    //   ④ GET  <base>/kbcx/xskbcxZccx_cxZcByXnxq.html?[vpn&]gnmkdm=N2154&xnm=…&xqm=…    取学期周次校历（取不到就 null）
    //   [vpn&] 只在经 WebVPN 打开时带上。
    // 登录全程由用户在 WebView 里手工完成，本脚本不读、不存、不上报任何账号信息。

    var GNMKDM = 'N2151';
    var CALENDAR_MENU = 'N2154';
    var ALLOWED_HOSTS = { 'jwsys.gdpu.edu.cn': true, 'webvpn.gdpu.edu.cn': true };
    // 上游原版 WebVPN 查询串片段；WebVPN 地址里找不到 vpn-… 片段时用它
    var VPN_FALLBACK = 'vpn-12-o1-jwsys.gdpu.edu.cn';
    var CAMPUS_ITEMS = ['广州、云浮校区', '中山校区'];
    var REQUEST_TIMEOUT_MS = 8000;

    function hostOf() {
        return String((window.location && window.location.hostname) || '').toLowerCase();
    }

    function originOf() {
        var loc = window.location;
        if (loc.origin) return loc.origin;
        return loc.protocol + '//' + loc.host;
    }

    // 经 WebVPN 打开时带上 vpn- 查询参数；校园网直连时不带
    function viaWebVpn() {
        if (hostOf() === 'webvpn.gdpu.edu.cn') return true;
        var path = String((window.location && window.location.pathname) || '');
        return /^\/(?:https?:\/\/|(?:http|https|https-443)\/)/i.test(path);
    }

    // WebVPN 查询串片段：从当前地址的查询串里找形如 vpn-数字-o数字-…（到 & 或结尾）的那一段，找不到用兜底值
    function vpnQuery() {
        var search = String((window.location && window.location.search) || '');
        var match = /(^|[?&])(vpn-[0-9]+-o[0-9]+-[^&]+)/.exec(search);
        return match ? match[2] : VPN_FALLBACK;
    }

    // 教务的 base，兼容三种入口形态：
    //   ① 校园网直连 jwsys.gdpu.edu.cn（/kbcx/、/xtgl/ 或停在已登录非登录页时取 origin）
    //   ② WebVPN 哈希 /http/<token>、/https/<token>、/https-443/<token>
    //   ③ WebVPN 拼接 /https://jwsys.gdpu.edu.cn 或 /http://jwsys.gdpu.edu.cn
    // WebVPN 根路径 / 无反代前缀或非放行主机时抛大白话提示，不发请求
    function jwBase() {
        var host = hostOf();
        if (!ALLOWED_HOSTS[host]) {
            throw new Error('请先进入广东药科大学教务系统后再点「提取课表」');
        }
        var path = String((window.location && window.location.pathname) || '');
        var cut = -1;
        var marks = ['/kbcx/', '/xtgl/'];
        for (var i = 0; i < marks.length; i++) {
            var at = path.indexOf(marks[i]);
            if (at >= 0 && (cut < 0 || at < cut)) cut = at;
        }
        if (cut >= 0) {
            var prefixInCut = path.substring(0, cut);
            var splicedInCut = /^\/https?:\/\/([^/]+)/i.exec(prefixInCut);
            if (splicedInCut && splicedInCut[1].toLowerCase() !== 'jwsys.gdpu.edu.cn') {
                throw new Error('请先进入广东药科大学教务系统、打开课表页后再点「提取课表」');
            }
            return originOf() + prefixInCut;
        }
        var spliced = /^\/https?:\/\/([^/]+)/i.exec(path);
        if (spliced) {
            if (spliced[1].toLowerCase() !== 'jwsys.gdpu.edu.cn') {
                throw new Error('请先进入广东药科大学教务系统、打开课表页后再点「提取课表」');
            }
            return originOf() + spliced[0];
        }
        var hashed = /^\/(?:http|https|https-443)\/[^/]+/i.exec(path);
        if (hashed) {
            return originOf() + hashed[0];
        }
        if (host === 'jwsys.gdpu.edu.cn') {
            return originOf();
        }
        throw new Error('请先进入教务系统、打开课表页后再点「提取课表」');
    }

    // 拼教务地址：路径、菜单号、附加参数；经 WebVPN 时把 vpn 片段放在最前面
    function kbcxUrl(page, menu, extra) {
        var query = [];
        if (viaWebVpn()) query.push(vpnQuery());
        query.push('gnmkdm=' + menu);
        if (extra) query.push(extra);
        return jwBase() + '/kbcx/' + page + '?' + query.join('&');
    }

    // 判断元素自身与祖先是否可见，过滤门户页里隐藏的修改密码弹窗
    function isElementVisible(el) {
        if (!el) return false;
        var cur = el;
        while (cur && cur.nodeType === 1) {
            if (cur.hasAttribute && cur.hasAttribute('hidden')) return false;
            if (cur.style && (cur.style.display === 'none' || cur.style.visibility === 'hidden')) return false;
            if (typeof window.getComputedStyle === 'function') {
                var cs = window.getComputedStyle(cur);
                if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) return false;
            }
            cur = cur.parentNode;
        }
        if (typeof el.getClientRects === 'function' && window.document && window.document.documentElement) {
            var rects = el.getClientRects();
            if (!rects || rects.length === 0) return false;
        }
        return true;
    }

    function hasVisiblePasswordInput(doc) {
        if (!doc || !doc.querySelectorAll) return false;
        var inputs = doc.querySelectorAll('input[type="password"]');
        for (var i = 0; i < inputs.length; i++) {
            if (isElementVisible(inputs[i])) return true;
        }
        return false;
    }

    // 离线 DOMParser 文档没有布局，只检查内联隐藏属性与样式
    function hasParsedPasswordInput(doc) {
        if (!doc || !doc.querySelectorAll) return false;
        var inputs = doc.querySelectorAll('input[type="password"]');
        for (var i = 0; i < inputs.length; i++) {
            var cur = inputs[i];
            var hidden = false;
            while (cur && cur.nodeType === 1) {
                if (cur.hasAttribute && cur.hasAttribute('hidden')) { hidden = true; break; }
                if (cur.style && (cur.style.display === 'none' || cur.style.visibility === 'hidden')) { hidden = true; break; }
                cur = cur.parentNode;
            }
            if (!hidden) return true;
        }
        return false;
    }

    // 登录页判断：只查主机名、pathname 与当前页可见密码框，不扫整个 href（避免查询串里的回调参数误判）
    function onLoginPage() {
        var host = hostOf();
        var path = String((window.location && window.location.pathname) || '');
        if (host === 'cas.gdpu.edu.cn') return true;
        if (path.indexOf('lyuapServer/login') >= 0 || path.indexOf('login_slogin.html') >= 0) return true;
        return hasVisiblePasswordInput(window.document);
    }

    function request(url, method, body) {
        var headers = {
            'X-Requested-With': 'XMLHttpRequest',
            'Accept': '*/*'
        };
        var options = {
            method: method,
            credentials: 'include',
            headers: headers
        };
        if (typeof body === 'string') {
            headers['Content-Type'] = 'application/x-www-form-urlencoded;charset=UTF-8';
            options.body = body;
        }
        var controller = null;
        var timer = null;
        if (typeof AbortController === 'function') {
            controller = new AbortController();
            options.signal = controller.signal;
            timer = setTimeout(function () { controller.abort(); }, REQUEST_TIMEOUT_MS);
        }
        function clearTimer() {
            if (timer !== null) { clearTimeout(timer); timer = null; }
        }
        return fetch(url, options).then(function (response) {
            clearTimer();
            if (response.status < 200 || response.status >= 300) {
                throw new Error(
                    '教务系统返回错误（代码 ' + response.status + '）' +
                    '：登录状态可能已失效，请重新登录后再点「提取课表」'
                );
            }
            return response.text();
        }, function (error) {
            clearTimer();
            var isAbort = error && error.name === 'AbortError';
            var detail = isAbort ? '（请求超时）' : (error && error.message ? '（' + error.message + '）' : '');
            throw new Error('连不上教务系统' + detail + '：请确认已登录，再点「提取课表」');
        });
    }

    function get(url) {
        return request(url, 'GET', null);
    }

    function post(url, body) {
        return request(url, 'POST', body);
    }

    function jsonOf(text) {
        try {
            return JSON.parse(String(text));
        } catch (e) {
            return null;
        }
    }

    // 读一个学年学期选项：正常是下拉框（跳过 value 为空的占位项，被 selected 标记的那项优先，没标记就取第一项）；
    // 万一页面把它放在隐藏输入框里，就直接读 value
    function readSelect(selectEl) {
        if (!selectEl) return null;
        var options = selectEl.options;
        if (!options && selectEl.querySelectorAll) options = selectEl.querySelectorAll('option');
        if (!options || !options.length) {
            var raw = String(selectEl.value === null || selectEl.value === undefined ? '' : selectEl.value)
                .replace(/\s+/g, '');
            return raw ? { value: raw, text: '' } : null;
        }
        var list = [];
        var picked = -1;
        var i;
        for (i = 0; i < options.length; i++) {
            var option = options[i];
            var value = String(option.value === null || option.value === undefined ? '' : option.value)
                .replace(/\s+/g, '');
            if (!value) continue;
            var label = String(option.textContent === null || option.textContent === undefined ? '' : option.textContent)
                .replace(/\s+/g, ' ').trim();
            if (option.selected && picked < 0) picked = list.length;
            list.push({ value: value, text: label });
        }
        if (!list.length) return null;
        if (picked < 0) picked = 0;
        return { value: list[picked].value, text: list[picked].text };
    }

    function readTermFromDoc(doc) {
        if (!doc || !doc.querySelector) return null;
        var year = readSelect(doc.querySelector('#xnm'));
        var season = readSelect(doc.querySelector('#xqm'));
        if (!year || !season) return null;
        return { xnm: year.value, xqm: season.value, xnmText: year.text, xqmText: season.text };
    }

    function currentTerm() {
        var onPage = readTermFromDoc(window.document);
        if (onPage) return Promise.resolve(onPage);
        if (typeof DOMParser === 'undefined') {
            throw new Error(
                '这个页面里读不到学年学期：请先在教务系统里打开「信息查询 - 学生课表查询」，再点「提取课表」'
            );
        }
        return get(kbcxUrl('xskbcx_cxXskbcxIndex.html', GNMKDM, 'layout=default'))
            .then(function (html) {
                var doc = new DOMParser().parseFromString(String(html), 'text/html');
                if (hasParsedPasswordInput(doc)) {
                    throw new Error('登录状态已失效，请重新登录教务系统后再点「提取课表」');
                }
                var found = readTermFromDoc(doc);
                if (!found) {
                    throw new Error(
                        '没读到学年学期：登录状态可能已失效，或教务系统改了课表页。' +
                        '请重新登录并打开「信息查询 - 学生课表查询」后再点「提取课表」'
                    );
                }
                return found;
            });
    }

    // 课表接口（正方：POST 表单，xnm 学年 + xqm 学期代号，参数照上游 GDPU 脚本原样，带 kclbdm= 与 kclxdm=）。
    function fetchTimetable(term) {
        var body = 'xnm=' + encodeURIComponent(term.xnm) +
            '&xqm=' + encodeURIComponent(term.xqm) +
            '&kzlx=ck&xsdm=&kclbdm=&kclxdm=';
        return post(kbcxUrl('xskbcx_cxXsgrkb.html', GNMKDM), body)
            .then(function (text) {
                var json = jsonOf(text);
                if (!json || typeof json !== 'object' || !(json.kbList instanceof Array)) {
                    throw new Error(
                        '教务系统没有返回课表数据（返回的内容格式不对）：' +
                        '登录状态可能已失效，请重新登录后再点「提取课表」'
                    );
                }
                return json;
            });
    }

    // 附加接口（校区作息 / 学期周次校历）：失败一律交 null，
    // 让 parse.js 回落到校区节次时间表 / 推算开学日并在 warnings 里说明 —— 绝不因为附加接口挂掉就导不进课表
    function optionalJson(url, body) {
        var req = typeof body === 'string' ? post(url, body) : get(url);
        return req.then(function (text) {
            return jsonOf(text);
        }, function () {
            return null;
        });
    }

    // 作息接口的返回：非空数组，或套了一层信封的非空数组（具体校验留给 parse.js，这里只判断「有没有东西」）
    function hasPeriodRows(json) {
        if (json instanceof Array) return json.length > 0;
        if (!json || typeof json !== 'object') return false;
        var keys = ENVELOPE_KEYS; // 与下面 slimRows 同一份口径（与 parse.js 一致）
        for (var i = 0; i < keys.length; i++) {
            if (json[keys[i]] instanceof Array && json[keys[i]].length > 0) return true;
        }
        return false;
    }

    // 多校区课表且可提问时，先选用于查节次时间的校区；取消或无提问能力时回落首个 xqh_id
    function chooseCampusId(campuses) {
        if (!campuses.length) return Promise.resolve('');
        if (campuses.length === 1) return Promise.resolve(campuses[0].id);
        var capable = typeof __ncCapabilities !== 'undefined' && __ncCapabilities && __ncCapabilities.ask;
        if (!capable || typeof __ncSelect !== 'function') return Promise.resolve(campuses[0].id);
        var items = [];
        for (var i = 0; i < campuses.length; i++) items.push(campuses[i].name);
        return Promise.resolve().then(function () {
            return __ncSelect({
                title: '选择校区',
                message: '课表里包含多个校区的课程，选一个校区来获取对应节次时间',
                items: items,
                defaultIndex: 0
            });
        }).then(function (index) {
            return typeof index === 'number' && index >= 0 && index < campuses.length
                ? campuses[index].id
                : campuses[0].id;
        }, function () {
            return campuses[0].id;
        });
    }

    // 教务没给节次时间时问一次校区（宿主不能提问、用户取消、报错，都交 null，不让整次提取失败）
    function askCampus() {
        var capable = typeof __ncCapabilities !== 'undefined' && __ncCapabilities && __ncCapabilities.ask;
        if (!capable || typeof __ncSelect !== 'function') return Promise.resolve(null);
        return Promise.resolve().then(function () {
            return __ncSelect({
                title: '选择校区',
                message: '教务系统没有给出节次时间，选你上课的校区，用来设置每节课的上下课时间',
                items: CAMPUS_ITEMS,
                defaultIndex: 0
            });
        }).then(function (index) {
            return typeof index === 'number' && index >= 0 && index < CAMPUS_ITEMS.length ? index : null;
        }, function () {
            return null;
        });
    }

    function totalOf(json) {
        var keys = ['total', 'totalResult', 'totalCount', 'count'];
        for (var i = 0; i < keys.length; i++) {
            var value = json[keys[i]];
            if (typeof value === 'number' && isFinite(value) && value >= 0) return value;
            if (typeof value === 'string' && /^[0-9]+$/.test(value)) return parseInt(value, 10);
        }
        return null;
    }

    function textOf(value) {
        if (value === null || value === undefined) return '';
        return String(value).replace(/\s+/g, ' ').trim();
    }

    function localTodayIso() {
        var now = new Date();
        var month = now.getMonth() + 1;
        var day = now.getDate();
        return now.getFullYear() + '-' + (month < 10 ? '0' : '') + month + '-' + (day < 10 ? '0' : '') + day;
    }

    // 行字段白名单：parse.js 只读课表行基础字段；xqh_id / xqmc 仅用于多校区作息选择，不含个人信息；
    // 响应里其它字段（学生信息 xsxx 之类）一律不带出
    var KB_FIELDS = ['kcmc', 'xm', 'cdmc', 'xqj', 'jcs', 'zcd', 'xqh_id', 'xqmc'];
    var PRACTICE_FIELDS = ['kcmc'];

    function pickFields(list, fields) {
        var out = [];
        for (var i = 0; i < list.length; i++) {
            var row = list[i] || {};
            var kept = {};
            for (var j = 0; j < fields.length; j++) {
                if (row[fields[j]] !== undefined) kept[fields[j]] = row[fields[j]];
            }
            out.push(kept);
        }
        return out;
    }

    // 作息与校历也只交 parse.js 读的字段（裸数组，或套一层信封的数组）；其它一律不带出
    var PERIOD_FIELDS = ['jcmc', 'jc', 'qssj', 'jssj'];
    var CALENDAR_FIELDS = ['zs', 'zsmc', 'zrq', 'zcrq', 'rq', 'ksrq'];
    var ENVELOPE_KEYS = ['rows', 'datas', 'data', 'list', 'items', 'kbList'];

    function slimRows(value, fields) {
        if (value instanceof Array) return pickFields(value, fields);
        if (!value || typeof value !== 'object') return null;
        for (var i = 0; i < ENVELOPE_KEYS.length; i++) {
            var list = value[ENVELOPE_KEYS[i]];
            if (list instanceof Array) {
                var wrapped = {};
                wrapped[ENVELOPE_KEYS[i]] = pickFields(list, fields);
                return wrapped;
            }
        }
        return null;
    }

    function collectCampuses(rawRows) {
        var campuses = [];
        var seen = {};
        for (var i = 0; i < rawRows.length; i++) {
            var rawRow = rawRows[i] || {};
            var id = textOf(rawRow.xqh_id).replace(/\s+/g, '');
            if (!id || seen[id]) continue;
            seen[id] = true;
            var name = textOf(rawRow.xqmc);
            campuses.push({ id: id, name: name || ('校区 ' + id) });
        }
        return campuses;
    }

    if (onLoginPage()) {
        throw new Error(
            '当前打开的是教务登录页。请先登录教务系统，再打开「信息查询 - 学生课表查询」，然后点「提取课表」'
        );
    }
    // 非放行主机或停在 WebVPN 首页（无反代前缀）就在这里抛出提示，不发任何请求
    jwBase();

    return currentTerm().then(function (term) {
        return fetchTimetable(term).then(function (json) {
            // 只交出白名单字段；响应里夹带的学生信息（xsxx 等）一律不带出
            var rawRows = json.kbList;
            var campuses = collectCampuses(rawRows);
            var rows = pickFields(rawRows, KB_FIELDS);
            var practice = pickFields(json.sjkList instanceof Array ? json.sjkList : [], PRACTICE_FIELDS);
            var termQuery = 'xnm=' + encodeURIComponent(term.xnm) + '&xqm=' + encodeURIComponent(term.xqm);
            var calendarPromise = optionalJson(
                kbcxUrl('xskbcxZccx_cxZcByXnxq.html', CALENDAR_MENU, termQuery),
                null
            );
            return chooseCampusId(campuses).then(function (campusId) {
                var periodPromise = optionalJson(
                    kbcxUrl('xskbcx_cxRjc.html', GNMKDM),
                    termQuery + '&xqh_id=' + encodeURIComponent(campusId)
                );
                return Promise.all([periodPromise, calendarPromise]).then(function (extras) {
                    var periodTimes = extras[0];
                    var asked = hasPeriodRows(periodTimes) ? Promise.resolve(null) : askCampus();
                    return asked.then(function (campusChoice) {
                        return JSON.stringify({
                            term: {
                                xnm: term.xnm,
                                xqm: term.xqm,
                                xnmText: term.xnmText,
                                xqmText: term.xqmText
                            },
                            today: localTodayIso(),
                            campusId: campusId,
                            raw: { kbList: rows, sjkList: practice },
                            total: totalOf(json),
                            periodTimes: slimRows(periodTimes, PERIOD_FIELDS),
                            campusChoice: campusChoice,
                            calendar: slimRows(extras[1], CALENDAR_FIELDS)
                        });
                    });
                });
            });
        });
    });
})()
