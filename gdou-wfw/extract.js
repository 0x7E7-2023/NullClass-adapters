(function () {
    // 广东海洋大学（校外通道）教务适配器（正方教务 V9 新版 jwglxt，经学校零信任通道 wfw.gdou.edu.cn 访问）—— 第一步：只取数，把教务的原始数据原样交出去。
    //
    // 移植自 shiguang_warehouse 的 GDOU/gdou2.js（逻辑与同目录 gdou.js 一致，本件的取数代码以 jw-adapters/gdou 1.1.0 为底）
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，作者 Mccurtain）
    //   上游快照 6e802a4（2026-12-28；1.1.2 跟进，原快照 e15c6274ac347c9642da890504651a9b4e374391）
    //   本校脚本 gdou2.js 由 3976cfa 新增（2026-10-25，PR #892，作者 Mccurtain，上游版本号 1.0；校外通道反代方案由 Yihe-ng 提供）；6e802a4 已删除 gdou2.js 并入 gdou.js，这里保留两个 key，不删除
    //   同目录的阳江校区脚本 gdouyj.js / gdouyj2.js 不在本件范围内；本校内网直连的入口见 gdou 件
    // 移植改动：
    //   ① ES6 → ES5（异步写法改成 then 链，去掉模板串、箭头函数与块级声明关键字）
    //   ② 不弹窗让用户选学年与学期：上游先弹两个选择框（选项取自课表页的 #xnm / #xqm 下拉框，读不到才用写死的学期码 3 / 12），
    //      这里直接读页面（含同源内嵌页面）上的 #xnm / #xqm（取浏览器当前选中项；一项都没选中才取第一项，并让 parse.js 提醒核对）；页面上读不到才去取一次课表首页读同样两个下拉框，
    //      取到的页面里也读不到就报错，不再用写死的学期码。要导入别的学期，用户在教务页面里切一下再点「提取课表」
    //   ③ 主机不写死：上游把 https://jw.gdou.edu.cn 写进每一条请求。这里全部由 window.location.origin 加上当前路径里
    //      /kbcx/ 或 /xtgl/ 之前的那一段前缀拼出同源地址（直连时前缀为空；经网关访问时原样保留）。
    //      当前地址里找不到这两个标志时，再认一次反代前缀（上游 getScheduleBase 的兜底）；仍认不出（门户首页、统一认证页）
    //      就不发任何请求，直接提示先进入教务系统
    //   ④ 只取数：排课行（kbList）只带 kcmc / xm / cdmc / xqj / jcs / zcd / xqmc / xqh1 八个字段（xqmc / xqh1 只用来识别湖光、海滨校区），集中实践课（sjkList）只带课名，学期周次校历照取；
    //      响应里夹带的学生信息（xsxx、学号、姓名、学院等）一律不带出；周次、节次解析与课程合并全部挪到 parse.js
    //   ⑤ 节次时间（1.1.2 跟进上游 6e802a4）：上游动态读教务节次时间接口（xskbcx_cxRjc），这里照做，只交 jcmc / qssj / jssj 三个字段；
    //      两张候选表（按课表主校区查、再用空校区查）原样交给 parse.js，由它取第一张合法的；都取不到就不交，parse.js 用本校固定表补。节次时间与校历并行取，合计 12 秒（且整次提取不超过 18 秒），超时交空，不影响课表
    //   ⑥ 请求头：每个请求统一带 Content-Type、X-Requested-With 与 Accept（上游课表请求只带 Content-Type）；
    //      课表请求体与上游逐字一致（xnm / xqm / kzlx=ck / xsdm= / kclbdm=），参数值经 encodeURIComponent，数字不变
    //   ⑦ 上游的开场弹窗、校区选择弹窗、saveImportedCourses / saveCourseConfig / savePresetTimeSlots、showToast / notifyTaskCompletion 全部不移植
    //   ⑧ 地址前缀：上游 getScheduleBase 以 /kbcx/ 为锚点、兜底识别反代前缀（拼接态 /https://jw.gdou.edu.cn、哈希态 /http/<串>），这里照搬，
    //      并多认 /xtgl/ 锚点（wfw 移动门户首页 /xtgl/index_cxAllApp.html，前缀为空，请求直接打在 wfw 主机的 /kbcx/ 上）
    //   ⑨ 上游在移动门户首页插 iframe 打开代理课表页（弹窗、改写并内联脚本、srcdoc、盖满全屏）：写页面，全部不移植。
    //      iframe 只是为了让学年学期下拉框可读；这里直接请求同一个课表页地址、离线解析（DOMParser），拿到的东西相同，也不写页面
    //   ⑩ 读不到学年学期时的提示里加一句「页面显示成手机版就切到电脑版」（上游要求登录前切电脑模式）
    //
    // 取数方式：同源请求，最多五个（课表首页、课表、节次时间两次并行、校历），每个请求 8 秒超时（计时器等正文读完才清），全部打在当前教务页面所在的主机上（地址由 window.location.origin 加上路径前缀拼出来，
    // 不写死主机名，也不写死端口）。<前缀> 直连时为空：
    //   ① GET  <前缀>/kbcx/xskbcx_cxXskbcxIndex.html?gnmkdm=N2151&layout=default  读当前学年学期
    //      （页面上已有 #xnm / #xqm 时跳过这一步）
    //   ② POST <前缀>/kbcx/xskbcx_cxXsgrkb.html?gnmkdm=N2151                     取课表（JSON）
    //   ③ POST <前缀>/kbcx/xskbcx_cxRjc.html?gnmkdm=N2151（两次：按主校区、再用空校区）  取节次时间（取不到就不交）
    //   ④ POST <前缀>/kbcx/xskbcxZccx_cxZcByXnxq.html?gnmkdm=N2154                取学期周次校历（取不到就 null）
    // 登录全程由用户在 WebView 里手工完成，本脚本不读、不存、不上报任何账号信息。

var DESKTOP_HINT = '；如果页面显示成手机版，请点右上角菜单切到电脑版后再试';
    var GNMKDM = 'N2151';
    var GNMKDM_CALENDAR = 'N2154';
    var NOT_IN_JW = '请先登录校外通道并进入教务系统，打开「学生课表查询」后再点「提取课表」；如果页面显示成手机版，请点右上角菜单切到电脑版';
    var ON_LOGIN = '当前打开的是登录页，请先登录，再进入教务系统、打开「学生课表查询」后点「提取课表」';
    function originOf() {
        var loc = window.location;
        if (loc.origin) return loc.origin;
        return loc.protocol + '//' + loc.host;
    }

    function pathOf() {
        return String(window.location.pathname || '');
    }

    // 登录页：正方自己的登录页（login_slogin.html），还没进到教务，不发请求
    function onLoginPage() {
        return pathOf().indexOf('login_slogin.html') >= 0;
    }

    // 教务的路径前缀：取当前路径里最早出现的 /kbcx/ 或 /xtgl/，前面那一段就是前缀（直连为空串，经网关访问时原样保留）。
    // 两个标志和反代前缀都没有（门户首页、统一认证页）返回 null，调用方直接报错、不发请求
    function prefixOf() {
        var path = pathOf();
        var marks = ['/kbcx/', '/xtgl/'];
        var at = -1;
        for (var i = 0; i < marks.length; i++) {
            var found = path.indexOf(marks[i]);
            if (found >= 0 && (at < 0 || found < at)) at = found;
        }
        if (at >= 0) return path.substring(0, at);
        // 兜底：停在反代的非课表页时，直接取反代前缀（拼接态 /https://jw.gdou.edu.cn，哈希态 /http/<串>）
        var proxy = path.match(/^\/(?:https?:\/\/[^\/]+|(?:http|https|https-443)\/[^\/]+)/i);
        return proxy ? proxy[0] : null;
    }

    // 拼教务地址：<前缀>/kbcx/<页面>?gnmkdm=…[附加参数]
    function jwUrl(prefix, page, menu, extra) {
        return originOf() + prefix + '/kbcx/' + page + '?gnmkdm=' + menu + (extra || '');
    }

    // 每个请求 8 秒超时，计时器等正文读完才清（只到响应头不算）；超时后中止请求
    var REQUEST_TIMEOUT_MS = 8000;
    // 附加数据（节次时间两次查询、校历）合计 12 秒，到点交 null 继续导入
    var ATTACHMENT_BUDGET_MS = 12000;
    // 整次提取的上限（宿主 30 秒）：课表本身慢时，附加数据分到的时间相应缩短
    var TOTAL_BUDGET_MS = 18000;
    var startedAt = new Date().getTime();
    var EXPIRED = {};

    function request(url, method, body) {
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
        if (typeof body === 'string') options.body = body;
        if (controller) options.signal = controller.signal;
        var timer = null;
        var timeout = new Promise(function (resolve, reject) {
            timer = setTimeout(function () {
                if (controller) controller.abort();
                reject(new Error('教务系统响应超过 8 秒没有结束：请确认网络正常后再点「提取课表」'));
            }, REQUEST_TIMEOUT_MS);
        });
        var job = fetch(url, options).then(function (response) {
            if (response.status < 200 || response.status >= 300) {
                throw new Error(
                    '教务系统返回错误（代码 ' + response.status + '）' +
                    '：登录状态可能已失效，请重新登录后再点「提取课表」'
                );
            }
            return response.text().then(null, function () {
                throw new Error('教务系统的内容没有传完就断开了：请确认网络正常后再点「提取课表」');
            });
        }, function (error) {
            var detail = error && error.message ? '（' + error.message + '）' : '';
            throw new Error('连不上教务系统' + detail + '：请确认已登录，再点「提取课表」');
        });
        return Promise.race([job, timeout]).then(function (text) {
            clearTimeout(timer);
            return text;
        }, function (error) {
            clearTimeout(timer);
            throw error;
        });
    }

    // 附加数据的共同期限：到点就给 EXPIRED，调用方换成 null
    function budgetTimer() {
        var timer = null;
        var left = Math.min(ATTACHMENT_BUDGET_MS, TOTAL_BUDGET_MS - (new Date().getTime() - startedAt));
        var promise = new Promise(function (resolve) {
            timer = setTimeout(function () { resolve(EXPIRED); }, Math.max(0, left));
        });
        return { promise: promise, clear: function () { clearTimeout(timer); } };
    }

    function within(promise, budget) {
        return Promise.race([promise, budget.promise]).then(function (value) {
            return value === EXPIRED ? null : value;
        });
    }

    function get(url) {
        return request(url, 'GET', null);
    }

    function post(url, body) {
        return request(url, 'POST', body);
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

    // 读一个学年学期字段：正常是下拉框（跳过 value 为空的占位项，取当前选中项，
    // 一项都没选中才取第一项并标 guessed）；万一页面把它放在隐藏 input 里，就直接读 value（上游也是读 value 的）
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
            // 正方切学期走 AJAX、页面不刷新，selected 属性停在默认学期，所以认当前选中项
            if (option.selected && picked < 0) picked = list.length;
            list.push({ value: value, text: label });
        }
        if (!list.length) return null;
        var guessed = picked < 0;
        if (guessed) picked = 0;
        return { value: list[picked].value, text: list[picked].text, guessed: guessed };
    }

    function readTermFromDoc(doc) {
        if (!doc || !doc.querySelector) return null;
        var year = readSelect(doc.querySelector('#xnm'));
        var season = readSelect(doc.querySelector('#xqm'));
        if (!year || !season) return null;
        return {
            xnm: year.value, xqm: season.value, xnmText: year.text, xqmText: season.text,
            guessed: !!(year.guessed || season.guessed)
        };
    }

    // 当前页读不到时，再看同源内嵌页面（跨域的读不到，跳过）
    function readTermFromPage() {
        var found = readTermFromDoc(window.document);
        var frames = window.document.querySelectorAll('iframe');
        for (var i = 0; !found && i < frames.length; i++) {
            try {
                found = readTermFromDoc(frames[i].contentDocument);
            } catch (e) {
                found = null;
            }
        }
        return found;
    }

    function currentTerm(prefix) {
        var onPage = readTermFromPage();
        if (onPage) return Promise.resolve(onPage);
        if (typeof DOMParser === 'undefined') {
            throw new Error(
                '这个页面里读不到学年学期：请先在教务系统里打开「学生课表查询」，再点「提取课表」' + DESKTOP_HINT
            );
        }
        return get(jwUrl(prefix, 'xskbcx_cxXskbcxIndex.html', GNMKDM, '&layout=default'))
            .then(function (html) {
                var doc = new DOMParser().parseFromString(String(html), 'text/html');
                var found = readTermFromDoc(doc);
                if (!found) {
                    throw new Error(
                        '没读到学年学期：登录状态可能已失效，或教务系统改了课表页。' +
                        '请重新登录并打开「学生课表查询」后再点「提取课表」' + DESKTOP_HINT
                    );
                }
                return found;
            });
    }

    // 课表接口（正方：POST 表单，xnm 学年 + xqm 学期代号，参数照上游 GDOU 脚本原样，带 kclbdm=）。
    // 这个接口一次性返回整学期的排课，没有分页参数；万一响应里带了记录总数，就一起交出去对账。
    function fetchTimetable(prefix, term) {
        var body = 'xnm=' + encodeURIComponent(term.xnm) +
            '&xqm=' + encodeURIComponent(term.xqm) +
            '&kzlx=ck&xsdm=&kclbdm=';
        return post(jwUrl(prefix, 'xskbcx_cxXsgrkb.html', GNMKDM), body)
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

    // 附加接口（学期周次校历）：不是每个部署都有这个菜单，失败一律交 null，
    // 让 parse.js 回落到推算并在 warnings 里说明 —— 绝不因为附加接口挂掉就导不进课表。
    function optionalJson(url, body) {
        return post(url, body).then(function (text) {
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

    // 行字段白名单：parse.js 只读这几个字段。响应里其它字段（学生信息 xsxx 之类）一律不带出
    // xqmc / xqh1 只用来按课识别湖光、海滨校区（连堂特殊时间提醒），不是个人信息
    var KB_FIELDS = ['kcmc', 'xm', 'cdmc', 'xqj', 'jcs', 'zcd', 'xqmc', 'xqh1'];
    var PRACTICE_FIELDS = ['kcmc'];
    // 校历一行一周：第几周（zs / zsmc）与日期（上游依次认 zrq / zcrq / rq / ksrq）
    var CALENDAR_FIELDS = ['zs', 'zsmc', 'zrq', 'zcrq', 'rq', 'ksrq'];
    // 节次时间一行一节：节次号（jcmc）与起止时间（qssj / jssj）
    var PERIOD_FIELDS = ['jcmc', 'qssj', 'jssj'];

    // 课表里出现最多的校区 ID（xqh_id），节次时间按它查；没有就传空串。票数相同取最先出现的那个（上游同款）
    function primaryCampusId(list) {
        var counts = {};
        var order = [];
        var best = '';
        var bestCount = 0;
        for (var i = 0; i < list.length; i++) {
            var row = list[i] || {};
            var id = row.xqh_id === undefined || row.xqh_id === null ? '' : String(row.xqh_id).replace(/\s+/g, '');
            if (!id) continue;
            if (!counts[id]) order.push(id);
            counts[id] = (counts[id] || 0) + 1;
        }
        for (var j = 0; j < order.length; j++) {
            if (counts[order[j]] > bestCount) { best = order[j]; bestCount = counts[order[j]]; }
        }
        return best;
    }

    // 节次时间接口（cxRjc，POST：xnm / xqm / xqh_id）：按课表出现最多的校区 ID 查一次，再用空校区查一次，两次并行发。
    // 两张表都原样交给 parse.js，由它取第一张合法的（校验只在 parse.js 做）；请求失败的那张交 null
    // 两张表各自到点各自交 null：一张卡住不能把已经取到的另一张丢掉
    function fetchPeriodCandidates(prefix, term, campusId, budget) {
        var url = jwUrl(prefix, 'xskbcx_cxRjc.html', GNMKDM);
        function ask(id) {
            var body = 'xnm=' + encodeURIComponent(term.xnm) + '&xqm=' + encodeURIComponent(term.xqm) +
                '&xqh_id=' + encodeURIComponent(id);
            return within(optionalJson(url, body), budget).then(function (json) {
                return listOf(json, PERIOD_FIELDS);
            });
        }
        var sameCampus = campusId ? ask(campusId) : Promise.resolve(null);
        return Promise.all([sameCampus, ask('')]).then(function (pair) {
            var out = [];
            if (pair[0]) out.push(pair[0]);
            if (pair[1]) out.push(pair[1]);
            return out;
        });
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

    // 行数组响应：正常是数组；个别部署套一层 data / list / rows / datas / items。
    // 外壳只在这里定义一次，交给 parse.js 的永远是只带白名单字段的数组（认不出外壳交 null）
    function listOf(value, fields) {
        var list = value instanceof Array ? value : null;
        if (!list && value && typeof value === 'object') {
            var keys = ['data', 'list', 'rows', 'datas', 'items'];
            for (var i = 0; i < keys.length; i++) {
                if (value[keys[i]] instanceof Array) { list = value[keys[i]]; break; }
            }
        }
        if (!list) return null;
        var objects = [];
        for (var j = 0; j < list.length; j++) {
            if (list[j] && typeof list[j] === 'object') objects.push(list[j]);
        }
        return pickFields(objects, fields);
    }

    function calendarRows(value) {
        return listOf(value, CALENDAR_FIELDS);
    }

    if (onLoginPage()) {
        throw new Error(ON_LOGIN);
    }
    var prefix = prefixOf();
    if (prefix === null) {
        throw new Error(NOT_IN_JW);
    }

    return currentTerm(prefix).then(function (term) {
        return fetchTimetable(prefix, term).then(function (json) {
            // 只交出白名单字段；响应里夹带的学生信息（xsxx 等）一律不带出
            var rows = pickFields(json.kbList, KB_FIELDS);
            var practice = pickFields(json.sjkList instanceof Array ? json.sjkList : [], PRACTICE_FIELDS);
            var campusId = primaryCampusId(json.kbList);
            var termBody = 'xnm=' + encodeURIComponent(term.xnm) + '&xqm=' + encodeURIComponent(term.xqm);
            // 节次时间与校历并行取，共用一个 12 秒期限；到点的那一项交 null，不影响课表
            var budget = budgetTimer();
            var periodJob = fetchPeriodCandidates(prefix, term, campusId, budget);
            var calendarJob = within(optionalJson(jwUrl(prefix, 'xskbcxZccx_cxZcByXnxq.html', GNMKDM_CALENDAR), termBody), budget);
            return Promise.all([periodJob, calendarJob]).then(function (pair) {
                budget.clear();
                var periodCandidates = pair[0];
                var calendar = pair[1];
                return JSON.stringify({
                    term: {
                        xnm: term.xnm,
                        xqm: term.xqm,
                        xnmText: term.xnmText,
                        xqmText: term.xqmText,
                        guessed: term.guessed
                    },
                    today: localTodayIso(),
                    raw: { kbList: rows, sjkList: practice },
                    periodRows: periodCandidates,
                    total: totalOf(json),
                    calendar: calendarRows(calendar)
                });
            });
        });
    });
})()
