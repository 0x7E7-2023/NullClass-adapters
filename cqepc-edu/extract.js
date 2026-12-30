(function () {
    // 重庆电力高等专科学校教务适配器（正方教务，jwglxt）—— 第一步：只取数，把教务的原始数据原样交出去。
    //
    // 移植自 shiguang_warehouse 的 CQEPC/cqepc.js
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，作者 16Mu）
    //   上游快照 63a6482（任务卡）；空课本地快照 resources/CQEPC，快照提交 6e802a4（2026-12-28）
    // 移植改动：
    //   ① ES6 → ES5（then 链、var），去掉模板串、箭头函数与块级声明关键字。
    //   ② 不弹窗：上游先弹学年、学期两个选择框；这里读课表页（本页或同源可见 iframe）上 #xnm / #xqm 当前选中项
    //      （正方切学期走 AJAX、页面不刷新，所以用浏览器当前选中项）；页面上没有才取一次课表首页读同样两个下拉框。
    //      看不出选的是哪项时取第一项并标 guessed，由 parse.js 提醒核对。
    //   ③ 主机不写死：全部用当前页面的同源地址。入口守卫只认 jwxt.cqepc.edu.cn（http 与 https 都认，CAS 的 service 是 http）。
    //   ④ 只取数：排课行只带 kcmc / xm / cdmc / xqj / jcs / zcd，集中实践课只带 kcmc。学分、考试不取；弹窗、保存、跳转全部去掉。
    //   ⑤ 节次时间、周次校历是附加请求：失败或超时交空，parse.js 回落并提醒。
    //   ⑥ 单请求 8 秒超时（管到正文读完）；两条附加请求并行、另限 6 秒，且整段在 19 秒内结束。
    //
    // 取数方式：同源请求，最多四个（地址都由当前页面的 origin 与上下文路径拼出来）：
    //   ① GET  /jwglxt/kbcx/xskbcx_cxXskbcxIndex.html?gnmkdm=N2151&layout=default  读学年学期（页面上已有就跳过）
    //   ② POST /jwglxt/kbcx/xskbcx_cxXsgrkb.html?gnmkdm=N2151                     取课表（JSON）
    //   ③ POST /jwglxt/jzgl/skxxMobile_cxRsdjc.html?gnmkdm=N2154                  取节次时间
    //   ④ POST /jwglxt/kbcx/xskbcxZccx_cxZcByXnxq.html?gnmkdm=N2154              取学期周次校历
    // 登录全程由用户在页面里手工完成，本脚本不读、不存、不上报任何账号信息。

    var JWGLXT = '/jwglxt';
    var GNMKDM = 'N2151';
    var OWN_HOST = 'jwxt.cqepc.edu.cn';
    var REQUEST_TIMEOUT_MS = 8000;
    var EXTRA_TIMEOUT_MS = 6000;
    var FLOW_BUDGET_MS = 19000;
    // shortcut: 上游写死校区号 1，本校单校区沿用；多校区时要改成从课表行取 xqh_id
    var XQH_ID = '1';

    function originOf() {
        var loc = window.location;
        if (loc.origin) return loc.origin;
        return loc.protocol + '//' + loc.host;
    }

    // 正方的上下文路径是 /jwglxt；挂在前缀下（门户 / 网关）时跟着当前地址里的那一段走
    function jwBase() {
        var path = String(window.location.pathname || '');
        var at = path.indexOf(JWGLXT + '/');
        if (at > 0) return originOf() + path.substring(0, at + JWGLXT.length);
        return originOf() + JWGLXT;
    }

    // 入口守卫：协议只认 http / https，主机必须是本校教务主机
    function onOwnHost() {
        var loc = window.location;
        return (loc.protocol === 'http:' || loc.protocol === 'https:') && loc.hostname === OWN_HOST;
    }

    // 元素或它的祖先是否隐藏（display:none、visibility:hidden、hidden 属性、aria-hidden）
    function hiddenChain(el) {
        for (var n = el; n && n.nodeType === 1; n = n.parentElement) {
            var view = n.ownerDocument && n.ownerDocument.defaultView;
            var style = view && view.getComputedStyle ? view.getComputedStyle(n) : null;
            if (n.hidden || n.getAttribute('aria-hidden') === 'true') return true;
            if (style && (style.display === 'none' || style.visibility === 'hidden')) return true;
        }
        return false;
    }

    // 只认看得见的密码框：门户页常带隐藏的「修改密码」弹窗；同源可见 iframe 里的也算（只看一层）
    function hasVisiblePassword(doc, depth) {
        var boxes = doc.querySelectorAll('input[type="password"]');
        for (var i = 0; i < boxes.length; i++) {
            if (boxes[i].getClientRects().length > 0 && !hiddenChain(boxes[i])) return true;
        }
        if (depth > 0) return false;
        var frames = doc.querySelectorAll('iframe');
        for (var j = 0; j < frames.length; j++) {
            try {
                var inner = frames[j].contentDocument;
                if (inner && frames[j].getClientRects().length > 0 && !hiddenChain(frames[j]) &&
                    hasVisiblePassword(inner, 1)) return true;
            } catch (e) {
                // 跨域 iframe 读不到，跳过
            }
        }
        return false;
    }

    // 登录判断只看路径（不扫整个 href，免得 ?loginFrom=portal 误杀），再看页面上有没有可见的密码框
    function onLoginPage() {
        var path = String(window.location.pathname || '');
        if (/\/login[^\/]*$/i.test(path)) return true;
        return hasVisiblePassword(window.document, 0);
    }

    // 超时计时器到正文读完才清；没有 AbortController 时靠计时器放弃等待
    function request(url, method, body, limit) {
        var controller = typeof AbortController === 'function' ? new AbortController() : null;
        var options = {
            method: method,
            credentials: 'include',
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
                'X-Requested-With': 'XMLHttpRequest',
                'Accept': '*/*'
            }
        };
        if (controller) options.signal = controller.signal;
        if (typeof body === 'string') options.body = body;
        return new Promise(function (resolve, reject) {
            var timer = setTimeout(function () {
                reject(new Error('教务系统 ' + Math.ceil(limit / 1000) + ' 秒内没有返回完整内容，请检查网络后再点「提取课表」'));
                if (controller) controller.abort();
            }, limit);
            fetch(url, options).then(function (response) {
                if (response.status < 200 || response.status >= 300) {
                    throw new Error('教务系统返回错误（代码 ' + response.status + '）：登录状态可能已失效，请重新登录后再点「提取课表」');
                }
                return response.text().then(null, function () {
                    throw new Error('读取教务系统返回内容时连接断了，请检查网络后再点「提取课表」');
                });
            }, function () {
                throw new Error('连不上教务系统：可能是登录已失效，或没连校园网 / VPN，请确认后再点「提取课表」');
            }).then(function (value) {
                clearTimeout(timer);
                resolve(value);
            }, function (error) {
                clearTimeout(timer);
                reject(error);
            });
        });
    }

    function get(url) {
        return request(url, 'GET', null, REQUEST_TIMEOUT_MS);
    }

    function post(url, body, limit) {
        return request(url, 'POST', body, limit || REQUEST_TIMEOUT_MS);
    }

    function localTodayIso() {
        var now = new Date();
        var month = now.getMonth() + 1;
        var day = now.getDate();
        return now.getFullYear() + '-' + (month < 10 ? '0' : '') + month + '-' + (day < 10 ? '0' : '') + day;
    }

    function jsonOf(text) {
        try {
            return JSON.parse(String(text));
        } catch (e) {
            return null;
        }
    }

    // 读一个学年学期下拉框：取浏览器当前选中项。没有任何一项带 selected 属性且停在第 0 项时，
    // 那只是浏览器的默认值，算猜的
    function readSelect(selectEl) {
        if (!selectEl) return null;
        var options = selectEl.options;
        if (!options && selectEl.querySelectorAll) options = selectEl.querySelectorAll('option');
        if (!options || !options.length) {
            var raw = String(selectEl.value === null || selectEl.value === undefined ? '' : selectEl.value)
                .replace(/\s+/g, '');
            return raw ? { value: raw, text: '', guessed: false } : null;
        }
        var first = null;
        var marked = null;
        var current = null;
        var currentAt = -1;
        var hasAttribute = false;
        for (var i = 0; i < options.length; i++) {
            var option = options[i];
            if (option.hasAttribute('selected')) hasAttribute = true;
            var value = String(option.value === null || option.value === undefined ? '' : option.value)
                .replace(/\s+/g, '');
            if (!value) continue;
            var item = {
                value: value,
                text: String(option.textContent === null || option.textContent === undefined ? '' : option.textContent)
                    .replace(/\s+/g, ' ').trim()
            };
            if (!first) first = item;
            if (option.hasAttribute('selected') && !marked) marked = item;
            if (option.selected && !current) { current = item; currentAt = i; }
        }
        var picked = current || marked || first;
        if (!picked) return null;
        return { value: picked.value, text: picked.text, guessed: !current || (!hasAttribute && currentAt === 0) };
    }

    function readTermFromDoc(doc) {
        if (!doc || !doc.querySelector) return null;
        var year = readSelect(doc.querySelector('#xnm'));
        var season = readSelect(doc.querySelector('#xqm'));
        if (!year || !season) return null;
        var found = { xnm: year.value, xqm: season.value, xnmText: year.text, xqmText: season.text };
        if (year.guessed || season.guessed) found.guessed = true;
        return found;
    }

    // 本页没有就看同源的可见 iframe（门户框架页把课表页嵌在里面）
    function termOnPage() {
        var found = readTermFromDoc(window.document);
        if (found) return found;
        var frames = window.document.querySelectorAll('iframe');
        for (var i = 0; i < frames.length; i++) {
            try {
                if (frames[i].getClientRects().length === 0 || hiddenChain(frames[i])) continue;
                found = readTermFromDoc(frames[i].contentDocument);
                if (found) return found;
            } catch (e) {
                // 跨域 iframe 读不到，跳过
            }
        }
        return null;
    }

    function currentTerm() {
        var onPage = termOnPage();
        if (onPage) return Promise.resolve(onPage);
        if (typeof DOMParser === 'undefined') {
            throw new Error(
                '这个页面里读不到学年学期：请先在教务系统里打开「信息查询 - 学生课表查询」，再点「提取课表」'
            );
        }
        return get(jwBase() + '/kbcx/xskbcx_cxXskbcxIndex.html?gnmkdm=' + GNMKDM + '&layout=default')
            .then(function (html) {
                var doc = new DOMParser().parseFromString(String(html), 'text/html');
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

    // 课表：POST 表单，参数与上游逐字一致（xnm / xqm / kzlx=ck / xsdm= / kclbdm=）
    function fetchTimetable(term) {
        var body = 'xnm=' + encodeURIComponent(term.xnm) +
            '&xqm=' + encodeURIComponent(term.xqm) +
            '&kzlx=ck&xsdm=&kclbdm=';
        return post(jwBase() + '/kbcx/xskbcx_cxXsgrkb.html?gnmkdm=' + GNMKDM, body)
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

    // 附加请求（节次时间 / 周次校历）：失败、超时一律交 null，绝不因此导不进课表
    function optionalJson(url, body, limit) {
        return post(url, body, limit).then(function (text) {
            return jsonOf(text);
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

    // 行字段白名单：parse.js 只读这几个字段；响应里夹带的学生信息一律不带出
    var KB_FIELDS = ['kcmc', 'xm', 'cdmc', 'xqj', 'jcs', 'zcd'];
    var PRACTICE_FIELDS = ['kcmc'];
    var PERIOD_FIELDS = ['jcmc', 'qssj', 'jssj'];
    var CALENDAR_FIELDS = ['zs', 'zsmc', 'zrq', 'zcrq', 'rq', 'ksrq'];

    // 接口返回可能是裸数组或包一层对象，统一取出行数组（取不到就是空数组）
    function listOf(value) {
        if (value instanceof Array) return value;
        if (value && typeof value === 'object') {
            for (var key in value) {
                if (Object.prototype.hasOwnProperty.call(value, key) && value[key] instanceof Array) return value[key];
            }
        }
        return [];
    }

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

    if (!onOwnHost()) {
        throw new Error(
            '当前页面不是重庆电力高等专科学校教务系统。请先登录本校教务系统，再打开「信息查询 - 学生课表查询」，然后点「提取课表」'
        );
    }
    if (onLoginPage()) {
        throw new Error(
            '当前打开的是教务登录页。请先登录教务系统，再打开「信息查询 - 学生课表查询」，然后点「提取课表」'
        );
    }

    var began = Date.now();
    return currentTerm().then(function (term) {
        return fetchTimetable(term).then(function (json) {
            var rows = pickFields(json.kbList, KB_FIELDS);
            var practice = pickFields(json.sjkList instanceof Array ? json.sjkList : [], PRACTICE_FIELDS);
            var termBody = 'xnm=' + encodeURIComponent(term.xnm) + '&xqm=' + encodeURIComponent(term.xqm);
            var limit = Math.max(1, Math.min(EXTRA_TIMEOUT_MS, FLOW_BUDGET_MS - (Date.now() - began)));
            return Promise.all([
                optionalJson(jwBase() + '/jzgl/skxxMobile_cxRsdjc.html?gnmkdm=N2154',
                    termBody + '&xqh_id=' + encodeURIComponent(XQH_ID), limit),
                optionalJson(jwBase() + '/kbcx/xskbcxZccx_cxZcByXnxq.html?gnmkdm=N2154', termBody, limit)
            ]).then(function (extras) {
                return JSON.stringify({
                    term: term,
                    today: localTodayIso(),
                    raw: { kbList: rows, sjkList: practice },
                    total: totalOf(json),
                    periodTimes: pickFields(listOf(extras[0]), PERIOD_FIELDS),
                    calendar: pickFields(listOf(extras[1]), CALENDAR_FIELDS)
                });
            });
        });
    });
})()
