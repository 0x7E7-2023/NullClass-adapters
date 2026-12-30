(function () {
    // 桂林医科大学教务适配器（Struts2 教务平台，ejwc.glmu.edu.cn，旧域名 ejwc.glmc.edu.cn）
    //
    // 移植自 shiguang_warehouse 的 GLMU/glmu.js
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，作者 xhh李）
    // 上游脚本与同平台的 HBMU/hbmu.js 是逐字克隆（diff 只有四处差异：文件头、URL 主机、
    // 第 1–5 节的作息时间、登录提示语），所以本适配器与 jw-adapters/hbmu 同源同结构；
    // 四处差异在 AUDIT.md §4 逐条核对过，作息时间用的是 GLMU 自己那张表（不是 hbmu 的）。
    // 移植改动：
    //   ① 上游用两个弹窗问「学年」「学期」；这里改成按当前日期推算学期（同平台的 GDUT 就是这么算的），
    //      只有推算出的学期一条课都取不到时，才用 __ncSelect 让用户改选一个学期 —— 不依赖弹窗，
    //      但也不至于在学期算错时让用户彻底没法导入；
    //   ② 上游在脚本里自己拼课程、自己存时间段；这里只把教务原始行交出去，转换全在 parse.js
    //      （CI 会用 Rhino 真跑那一段，塞在这里的逻辑永远没有回归）；
    //   ③ 顺手探一下同平台的排课日期接口（GDUT 用它取开学日）：拿到就把原始 JSON 交出去，
    //      拿不到就交 null，由 parse.js 推算开学日并在载荷里如实说明；
    //   ④ 每行只按白名单挑排课字段，学号 / 姓名 / 身份证号和内部编号都不带出。
    //
    //   ⑤ 分页不看总数字段也能取全：上游写的是「取到的条数 >= total 就停」，接口没回 total 时
    //      这个条件永不成立、只能靠 page > 10 兜底（等于没停）；这里改成 —— 回总数就按总数停，
    //      没回总数就按「这一页取满了吗」停（取不满即最后一页），同样最多 10 页。有没有总数、
    //      是不是翻到上限才停，都随载荷交给用户看（见 parse.js 的 warnings）。
    //
    //   ⑥ 1.0.1 跟进上游提交 44eec57（快照 6e802a4）：主机换成 ejwc.glmu.edu.cn；课表改为按周取第 1-20 周。
    //      与上游不同：分批每次 3 个、单请求 8 秒、没取到的周记下来让 parse.js 点名；
    //      按周取的地址不存在或返回的不是数据时退回旧的分页查询。
    //      先抽查第 1、2、3 周（都没课再查 5、9、13 周），全没课就直接问学期，不等 20 周取完。
    //      一轮取数 18 秒；换学期再给一轮，但除去回答提问的时间，总共不超过 27 秒。
    //
    // 取数方式（全是相对路径，打在当前打开的本校教务域，新旧域名都可以）：
    //   POST /new/student/xsgrkb/getCalendarWeekDatas   body: xnxqdm=<学年4位+学期2位>&zc=<周>
    //   POST /xsgrkbcx!getDataList.action   body: xnxqdm=...&page=N&rows=100   （仅在上一条不可用时）
    //   GET  /xsgrkbcx!getKbRq.action?xnxqdm=...&zc=1    → 第 1 周七天的日期（探测失败即放弃）
    //
    // 输出：{ term: { code, source }, today, dateInfo, total, truncated, weekly, failedWeeks, rows: [...] }
    //   total / truncated 只在分页查询时有意义；weekly 为 true 表示按周取到的；
    //   failedWeeks 是没取到的周次。每行只留排课用的字段。
    var LIST_URL = '/xsgrkbcx!getDataList.action';
    var DATE_URL = '/xsgrkbcx!getKbRq.action';
    var WEEK_URL = '/new/student/xsgrkb/getCalendarWeekDatas';
    // 只拦明显不是本校的主机：学校域名及其子域（含 WebVPN）、IP 地址都放行
    var HOST_OK = /(^|\.)(glmu|glmc)\.edu\.cn$|^\d{1,3}(\.\d{1,3}){3}$|^\[[0-9a-fA-F:.]+\]$/;
    var WEEKS = 20;               // 上游固定取第 1-20 周
    var BATCH = 3;
    var REQUEST_MS = 8000;        // 单个请求（含读完正文）
    var ROUND_MS = 18000;         // 一轮取数
    var SCRIPT_MS = 27000;        // 除去提问的总时间；宿主上限 30 秒
    var PAGE_SIZE = 100;          // 上游每页 100 条
    var MAX_PAGES = 10;           // 兜底：接口异常时最多翻 10 页，别把脚本跑飞
    var MAX_LIST_BODY = 2000000;  // 课表响应超过 2M 字符就不认（多半是登录页 HTML）
    var MAX_DATE_BODY = 200000;   // 日期接口的响应超过这个长度就不认
    var CANDIDATE_TERMS = 6;      // 学期改选时给出的候选个数
    var FIELDS = ['kcmc', 'teaxms', 'jxcdmc', 'zc', 'xq', 'ps', 'pe', 'jcdm'];
    var LOGIN_TEXT = '登录已失效：请在页面里重新登录教务系统后，再点「提取课表」';

    function pad2(value) {
        return (value < 10 ? '0' : '') + value;
    }

    function isoOf(date) {
        return date.getFullYear() + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate());
    }

    // 学期代码 = 学年起始年份 4 位 + 学期号 2 位（01 第一学期 / 02 第二学期 / 03 短学期）。
    // 这与同平台的 HBMU / GDUT 一致（上游 GLMU 的学期弹窗也是「上学期 / 下学期 / 短学期」三选一）；
    // parse.js 里有一份同样的命名（那份才是最终写进载荷的）。
    function termNameOf(code) {
        var m = /^(\d{4})(\d{2})$/.exec(String(code));
        if (!m) return String(code);
        var suffix = m[2] === '01' ? '第一学期' : (m[2] === '02' ? '第二学期' : (m[2] === '03' ? '短学期' : m[2] + ' 学期'));
        return m[1] + '-' + (parseInt(m[1], 10) + 1) + '学年' + suffix;
    }

    // 按当前日期推算学期：8 月 – 次年 1 月是秋季（<当年>01，1 月算上一学年），2 – 7 月是春季（<去年>02）。
    // 短学期（03）没有可靠的日历边界，只在用户改选时出现。
    function currentTermCode(now) {
        var year = now.getFullYear();
        var month = now.getMonth() + 1;
        if (month >= 8) return year + '01';
        if (month <= 1) return (year - 1) + '01';
        return (year - 1) + '02';
    }

    function previousTermCode(code) {
        var m = /^(\d{4})(\d{2})$/.exec(String(code));
        if (!m) return null;
        var year = parseInt(m[1], 10);
        var no = parseInt(m[2], 10);
        if (no > 1) return year + '0' + (no - 1);
        return (year - 1) + '03';
    }

    // 只挑排课用的字段，学号、姓名、内部编号一律不带出教务系统。
    function pick(row) {
        var src = row || {};
        var dst = {};
        for (var i = 0; i < FIELDS.length; i++) {
            if (src[FIELDS[i]] !== undefined && src[FIELDS[i]] !== null) dst[FIELDS[i]] = src[FIELDS[i]];
        }
        return dst;
    }

    function jsonOrNull(body, maxLength) {
        if (typeof body !== 'string' || body.length === 0 || body.length > maxLength) return null;
        try {
            return JSON.parse(body);
        } catch (e) {
            return null;
        }
    }

    // 登录页：有密码框，或用脚本跳到登录 / 统一认证地址
    function isLoginPage(body) {
        return /type\s*=\s*["']?password/i.test(body) ||
            /location(\.href)?\s*(=|\.(replace|assign)\s*\()\s*["'][^"']*(login|sso|\/cas[\/?"']|\/\/cas\.)/i.test(body);
    }

    function isLoginJson(json) {
        if (!json || typeof json !== 'object') return false;
        // 403 常是业务提示（如暂未开放），不当成登录失效
        return String(json.code) === '401' || String(json.code) === '-401' ||
            /登[录陆](?!成功)|过期/.test(String(json.message || json.msg || ''));
    }

    function hasCourse(rows) {
        for (var i = 0; i < rows.length; i++) {
            if (String((rows[i] && rows[i].kcmc) || '').trim()) return true;
        }
        return false;
    }

    // 永远不 reject：{ status, body } 或 { fail: 'timeout' | 'network' }。计时器读完正文才清。
    function request(url, options, deadline) {
        var ms = Math.min(REQUEST_MS, deadline - Date.now());
        if (ms <= 0) return Promise.resolve({ fail: 'timeout' });
        return new Promise(function (resolve) {
            var done = false;
            var controller = typeof AbortController === 'function' ? new AbortController() : null;
            if (controller) options.signal = controller.signal;
            var timer = setTimeout(function () {
                end({ fail: 'timeout' });
                if (controller) controller.abort();
            }, ms);
            function end(value) {
                if (done) return;
                done = true;
                clearTimeout(timer);
                resolve(value);
            }
            function broken() { end({ fail: 'network' }); }
            options.credentials = 'include';
            fetch(url, options).then(function (response) {
                response.text().then(function (body) { end({ status: response.status, body: body }); }, broken);
            }, broken);
        });
    }

    function post(url, body, deadline) {
        return request(url, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
                'Accept': 'application/json, text/javascript, */*; q=0.01',
                'X-Requested-With': 'XMLHttpRequest'
            },
            body: body
        }, deadline);
    }

    function failureOf(result) {
        if (result.status === 401 || result.status === 403) {
            return new Error('教务系统拒绝访问（' + result.status + '）：请先在页面里登录，再点「提取课表」');
        }
        if (result.fail === 'timeout') {
            return new Error('教务系统太久没有回应：请检查网络（校园网 / VPN），稍后再点「提取课表」');
        }
        if (result.fail) {
            return new Error('连不上教务系统：可能是登录已失效，或没连校园网 / VPN，请重新登录后再点「提取课表」');
        }
        if (result.status < 200 || result.status >= 300) {
            return new Error('教务系统返回错误（代码 ' + result.status + '）');
        }
        return null;
    }

    function fetchRows(code, deadline) {
        var collected = [];
        var total = null;      // 教务报的记录总数；没报（或报了 0 / 非数字）就是 null
        var expected = 0;      // >0 时按总数翻页，否则按「本页取满没有」翻页

        function page(pageNo) {
            var body = 'xnxqdm=' + encodeURIComponent(code) + '&page=' + pageNo + '&rows=' + PAGE_SIZE;
            return post(LIST_URL, body, deadline).then(function (result) {
                var failure = failureOf(result);
                if (failure) {
                    failure.absent = result.status === 404;
                    throw failure;
                }
                var json = jsonOrNull(result.body, MAX_LIST_BODY);
                if (!json || typeof json !== 'object') {
                    if (isLoginPage(result.body)) throw new Error(LOGIN_TEXT);
                    var odd = new Error('教务系统没有返回课表数据：登录状态可能已失效，请在页面里重新登录后再点「提取课表」');
                    odd.absent = true;
                    throw odd;
                }
                if (!(json.rows && json.rows.length) && isLoginJson(json)) throw new Error(LOGIN_TEXT);
                var rows = (json.rows && typeof json.rows.length === 'number') ? json.rows : [];
                var reported = parseInt(json.total, 10);
                if (!isNaN(reported) && reported > 0) { total = reported; expected = reported; }
                for (var i = 0; i < rows.length; i++) collected.push(pick(rows[i]));
                // 教务报了总数就按总数翻页；没报就按「这一页取满了吗」翻页。
                var more = expected > 0 ? (collected.length < expected && rows.length > 0) : (rows.length >= PAGE_SIZE);
                if (!more) return { rows: collected, total: total, truncated: false, weekly: false, failedWeeks: [] };
                if (pageNo >= MAX_PAGES) return { rows: collected, total: total, truncated: true, weekly: false, failedWeeks: [] };
                return page(pageNo + 1);
            });
        }

        return page(1);
    }

    // 上游认的几种外壳：数组、rows、data、data.rows、data.list、result、list。
    function listOf(json) {
        if (!json || typeof json !== 'object') return null;
        var data = json.data;
        var tries = [json, json.rows, data, data && data.rows, data && data.list, json.result, json.list];
        for (var i = 0; i < tries.length; i++) {
            if (Object.prototype.toString.call(tries[i]) === '[object Array]') return tries[i];
        }
        return null;
    }

    // 一周的结果：{ rows } 取到了；{ auth } 要重新登录；{ absent } 这个地址不可用；{ error } 或 {} 这周没取到。
    function fetchWeek(code, week, deadline, again) {
        // 个别周偶尔返回登录页：重取一次，仍是登录页再停
        function login() {
            return again ? { auth: new Error(LOGIN_TEXT) } : fetchWeek(code, week, deadline, true);
        }
        return post(WEEK_URL, 'xnxqdm=' + encodeURIComponent(code) + '&zc=' + week, deadline).then(function (result) {
            if (result.status === 401 || result.status === 403) return { auth: failureOf(result) };
            if (result.status === 404) return { absent: true };
            var failure = failureOf(result);
            if (failure) return { error: failure };
            var text = result.body.trim();
            if (text === '' || text === 'null') return { rows: [] };   // 没课的周
            var json = jsonOrNull(text, MAX_LIST_BODY);
            if (json === null) return isLoginPage(text) ? login() : { absent: true };
            var list = listOf(json);
            if ((!list || !list.length) && isLoginJson(json)) return login();
            if (!list && json.data === null && (json.code === undefined || String(json.code) === '0' || String(json.code) === '200')) {
                list = [];
            }
            if (!list) return {};
            var rows = [];
            for (var i = 0; i < list.length; i++) {
                var row = pick(list[i]);
                if (!row.zc || row.zc.length === 0) row.zc = String(week);
                rows.push(row);
            }
            return { rows: rows };
        });
    }

    // 只取还没取过的周，分批并发；任何一周要重新登录就整次停下。
    function fetchList(state, weeks, deadline) {
        var todo = weeks.filter(function (week) { return !state.got[week]; });
        function batch(from) {
            if (from >= todo.length) return Promise.resolve(state);
            var part = todo.slice(from, from + BATCH);
            return Promise.all(part.map(function (week) { return fetchWeek(state.code, week, deadline); })).then(function (results) {
                for (var i = 0; i < results.length; i++) {
                    if (results[i].auth) throw results[i].auth;
                    state.got[part[i]] = results[i];
                }
                return batch(from + BATCH);
            });
        }
        return batch(0);
    }

    function weekRows(state) {
        var rows = [];
        for (var week = 1; week <= WEEKS; week++) {
            var result = state.got[week];
            if (result && result.rows) rows = rows.concat(result.rows);
        }
        return rows;
    }

    // 抽查到的结果里确实没课（而不是什么都没取到）
    function isBlank(state) {
        if (state.legacy) return !hasCourse(state.legacy.rows);
        var answered = Object.keys(state.got).some(function (week) { return !!state.got[week].rows; });
        return answered && !hasCourse(weekRows(state));
    }

    // 开始取一个学期：先抽查第 1、2、3 周；第 1 周的地址不可用就改走分页查询。
    function openTerm(code, deadline) {
        var state = { code: code, got: {}, date: fetchDateInfo(code, deadline) };

        function confirm() {
            if (hasCourse(weekRows(state))) return state;
            return fetchList(state, [5, 9, 13], deadline).then(function () {
                // 抽查的周一个都没取到时没法判断有没有课：取完其余周再说
                if (Object.keys(state.got).some(function (week) { return !!state.got[week].rows; })) return state;
                var all = [];
                for (var week = 1; week <= WEEKS; week++) all.push(week);
                return fetchList(state, all, deadline);
            });
        }

        return fetchList(state, [1, 2, 3], deadline).then(function () {
            if (!state.got[1].absent) return confirm();
            return fetchRows(code, deadline).then(function (legacy) {
                // 旧地址是空表、第 2 或第 3 周却取得到：按周的地址是好的，只是缺第 1 周
                if (!hasCourse(legacy.rows) && (state.got[2].rows || state.got[3].rows)) return confirm();
                state.legacy = legacy;
                return state;
            }, function (error) {
                // 旧地址也没有：回头用其它周取到的
                if (!error.absent) throw error;
                state.legacyError = error;
                return confirm();
            });
        });
    }

    function completeTerm(state, deadline) {
        if (state.legacy) return Promise.resolve(state.legacy);
        var all = [];
        for (var week = 1; week <= WEEKS; week++) all.push(week);
        return fetchList(state, all, deadline).then(function () {
            var rows = weekRows(state);
            var failed = [];
            var lastError = null;
            for (var i = 1; i <= WEEKS; i++) {
                if (state.got[i].rows) continue;
                failed.push(i);
                lastError = state.got[i].error || lastError;
            }
            if (state.legacyError && !hasCourse(rows)) throw state.legacyError;
            if (failed.length === WEEKS) {
                throw lastError || new Error('没有取到课表：可能是登录已失效，或没连校园网 / VPN，请重新登录后再点「提取课表」');
            }
            return { rows: rows, total: null, truncated: false, weekly: true, failedWeeks: failed };
        });
    }

    // 同平台（GDUT）用这个接口取开学日。这所学校的部署上不一定有：任何失败都只返回 null。
    // 只交出各个星期一的日期，原始返回内容不带出。
    function fetchDateInfo(code, deadline) {
        var url = DATE_URL + '?xnxqdm=' + encodeURIComponent(code) + '&zc=1';
        return request(url, {
            method: 'GET',
            headers: { 'Accept': 'application/json, text/javascript, */*; q=0.01', 'X-Requested-With': 'XMLHttpRequest' }
        }, deadline).then(function (result) {
            if (failureOf(result)) return null;
            return mondaysOf(jsonOrNull(result.body, MAX_DATE_BODY));
        });
    }

    function mondaysOf(info) {
        if (!info || typeof info !== 'object') return null;
        var found = [];
        function walk(node, depth) {
            if (!node || typeof node !== 'object' || depth > 3) return;
            if (node.xqmc !== undefined && node.rq !== undefined) {
                var day = String(node.xqmc).trim();
                var date = /^\s*(\d{4}[-\/.]\d{1,2}[-\/.]\d{1,2})/.exec(String(node.rq));
                if (date && (day === '1' || day === '周一' || day === '一')) found.push({ xqmc: '1', rq: date[1] });
                return;
            }
            Object.keys(node).forEach(function (key) { walk(node[key], depth + 1); });
        }
        walk(info[1], 0);       // 第 1 周那一层优先
        walk(info, 0);
        return found.length ? { '1': found } : null;
    }

    function canAsk() {
        return typeof __ncCapabilities !== 'undefined' && !!__ncCapabilities && !!__ncCapabilities.ask &&
            typeof __ncSelect === 'function';
    }

    // 推算的学期没课时才问用户：教务里没有「当前学期」可查，这是唯一的补救途径。
    // 用户取消时 resolve null，退回推算结果。
    function askTermCode(codes) {
        var items = [];
        for (var i = 0; i < codes.length; i++) items.push(termNameOf(codes[i]));
        return __ncSelect({
            title: '选择要导入的学期',
            message: '按当前日期推算的学期里没有查到课。请选择你要导入的学期（如果这学期的课开得晚，仍选第一项）：',
            items: items,
            defaultIndex: 0
        }).then(function (index) {
            if (typeof index !== 'number' || index < 0 || index >= codes.length) return null;
            return index;
        }, function () {
            return null;
        });
    }

    function finish(result, dateInfo, source) {
        if (!hasCourse(result.rows)) {
            var missed = result.failedWeeks.length ? '（第 ' + result.failedWeeks.join('、') + ' 周没有取到）' : '';
            throw new Error(
                '教务系统里「' + termNameOf(result.code) + '」没有取到课表数据' + missed + '：可能是该学期课表还没发布，' +
                '也可能学期推算得不对。请在教务页面里确认能查到你的课表后再点「提取课表」。'
            );
        }
        return JSON.stringify({
            term: { code: result.code, source: source },
            today: isoOf(now),
            dateInfo: dateInfo,
            total: result.total,
            truncated: result.truncated === true,
            weekly: result.weekly,
            failedWeeks: result.failedWeeks,
            rows: result.rows
        });
    }

    function deliver(state, deadline, source) {
        return Promise.all([completeTerm(state, deadline), state.date]).then(function (parts) {
            parts[0].code = state.code;
            return finish(parts[0], parts[1], source);
        });
    }

    if (!HOST_OK.test(location.hostname)) {
        return Promise.reject(new Error('当前页面不是桂林医科大学教务系统：请打开教务系统并登录后，再点「提取课表」'));
    }

    var now = new Date();
    var primary = currentTermCode(now);
    var candidates = [primary];
    var walk = primary;
    for (var i = 1; i < CANDIDATE_TERMS; i++) {
        walk = previousTermCode(walk);
        if (!walk) break;
        candidates.push(walk);
    }

    var started = Date.now();
    var deadline = started + ROUND_MS;
    return openTerm(primary, deadline).then(function (first) {
        if (!canAsk() || !isBlank(first)) return deliver(first, deadline, 'auto');
        var asked = Date.now();
        return askTermCode(candidates).then(function (index) {
            var next = Math.min(Date.now() + ROUND_MS, started + (Date.now() - asked) + SCRIPT_MS);
            if (index === null) return deliver(first, next, 'auto');
            if (candidates[index] === primary) return deliver(first, next, 'user');
            return openTerm(candidates[index], next).then(function (state) { return deliver(state, next, 'user'); });
        });
    });
})()
