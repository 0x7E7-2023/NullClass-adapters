(function () {
    // 扬州职业技术大学教务适配器（树维 EAMS 平台，jw.yzpc.edu.cn/eams）—— 第一步：只取数，
    // 只把解析要用的脚本片段、日历里的起止日期那一句、学期与校区的选择结果交出去。
    //
    // 移植自 shiguang_warehouse 的 YZPC/yzpc.js
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，上游 maintainer LunaShiori）
    //   上游快照 6e802a4（2026-12-28），上游脚本提交 8320ab7
    //   上游文件头写明：参照本仓库中上海电力大学（SHIEP）、郑州航空工业管理学院（ZUA）、湖南师范大学（HUNNU）等同类 EAMS 适配脚本改写
    //
    // 平台是**树维 EAMS**（/eams/，上海树维信息科技有限公司 SupWisdom），不是强智。
    //
    // 移植改动：
    //   ① ES6 → ES5：异步改成 then 链，去掉模板串、箭头函数与块级声明关键字
    //   ② 不弹窗选学期：页面当前学期（课表页 semesterCalendar 的 value）→ 学期列表返回里的 semesterId →
    //      按今天日期（9 月至次年 1 月第一学期，其余第二学期）→ 最近学年；依据交给 parse.js 写进提醒
    //   ③ 校区：只看 TaskActivity 教室名的「高邮湖校区 / 瘦西湖校区」后缀（停课记录不算）：只有一边出现就直接用，
    //      两边都有或都没有才弹一次选择（__ncSelect），取消或弹不出就用瘦西湖
    //   ④ 学期日历（version=1&semesterId=）保留：只交「开始/结束日期 … (周数)」那一句，失败交空串
    //   ⑤ 不发「保存」「跳转」「学分 / 考试」请求，不弹保存提示，不调用桥的保存与提醒接口
    //   ⑥ 时间控制：整个提取 20 秒内（TIME_BUDGET_MS），单次请求 8 秒超时（REQUEST_TIMEOUT_MS，AbortController + 定时器双保险）
    //   ⑦ 重试：上游「响应不完整就重试，最多 4 次、间隔 1 秒」保留，受 20 秒总预算约束；登录失效、连不上、401/403 不重试
    //   ⑧ 不交整份课表页：只截取 unitCount、actTeachers（只留姓名）、TaskActivity（只留教师名、课名、教室、周次位图）与 index；
    //      学号 ids、tagId 与各种内部编号都不写进输出
    //   ⑨ 登录态：当前页面不是本校教务主机、或路径是登录页，直接报错，一条请求都不发
    //
    // 取数方式：同源请求，全部打在 jw.yzpc.edu.cn 上（地址由 window.location 拼出来，前缀跟着当前地址走）：
    //   ① GET  /eams/courseTableForStd.action                          读学号 ids、学期组件 id、页面当前学期
    //   ② POST /eams/dataQuery.action                                  学期列表（tagId / dataType=semesterCalendar / value / empty=false）
    //   ③ POST /eams/courseTableForStd!courseTable.action              课表 HTML（ignoreHead=1 / setting.kind=std / semester.id / ids）
    //   ④ POST /eams/base/calendar-info.action                          学期日历（version=1 / semesterId），失败不影响课表
    // 登录全程由用户在 WebView 里手工完成，本脚本不读、不存、不上报任何账号信息。

    var startedAt = Date.now();
    var EAMS = '/eams';
    var SCHOOL_HOST = 'jw.yzpc.edu.cn';
    var MAX_RESPONSE_CHARS = 4000000;
    var MAX_ATTEMPTS = 4;
    var RETRY_DELAY_MS = 1000;
    var REQUEST_TIMEOUT_MS = 8000;
    var TIME_BUDGET_MS = 20000;
    var LOGIN_MESSAGE = '教务系统的登录已失效，请重新登录后再点「提取课表」';
    var UNREACHABLE_MESSAGE = '连不上教务系统：可能是登录已失效，或没连校园网 / VPN，请重新登录后再点「提取课表」';

    function elapsedMs() {
        return Date.now() - startedAt;
    }

    function textOf(value) {
        if (value === null || value === undefined) return '';
        return String(value);
    }

    function pad2(n) {
        return (n < 10 ? '0' : '') + n;
    }

    function todayIso() {
        var now = new Date();
        return now.getFullYear() + '-' + pad2(now.getMonth() + 1) + '-' + pad2(now.getDate());
    }

    function sleep(ms) {
        return new Promise(function (resolve) {
            setTimeout(resolve, ms);
        });
    }

    function originOf() {
        var loc = window.location;
        if (loc.origin && loc.origin !== 'null') return loc.origin;
        return loc.protocol + '//' + loc.host;
    }

    // 只许在本校教务主机上取数；前缀（门户 / 网关）跟着当前地址里 /eams/ 之前的那一段走
    function eamsBase() {
        if (window.location.hostname !== SCHOOL_HOST) {
            throw new Error('当前页面不是扬州职业技术大学教务系统（' + SCHOOL_HOST + '），请先在教务系统里登录，再点「提取课表」');
        }
        var path = textOf(window.location.pathname);
        if (/login/i.test(path)) {
            throw new Error('当前停留在登录页面，请先完成登录，再点「提取课表」');
        }
        var at = path.indexOf(EAMS + '/');
        if (at > 0) return originOf() + path.substring(0, at + EAMS.length);
        return originOf() + EAMS;
    }

    function fail(message, flag) {
        var error = new Error(message);
        if (flag) error[flag] = true;
        return error;
    }

    // 单次请求：8 秒超时一直管到正文读完（AbortController 中断 + 定时器拒绝，两道保险）
    function request(url, method, body, timeoutMs) {
        var controller = typeof AbortController === 'function' ? new AbortController() : null;
        var options = { method: method, credentials: 'include' };
        if (controller) options.signal = controller.signal;
        if (method === 'POST') {
            options.headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
            options.body = textOf(body);
        }
        var timer = null;
        var timeout = new Promise(function (resolve, reject) {
            timer = setTimeout(function () {
                reject(fail('教务系统一直没有回应', 'timeout'));
                if (controller) controller.abort();
            }, timeoutMs);
        });
        var work = fetch(url, options).then(function (response) {
            if (/\/\/cas\.yzpc\.edu\.cn[:\/]/.test(textOf(response.url))) throw fail(LOGIN_MESSAGE, 'fatal');
            var status = response.status;
            if (status === 401 || status === 403) {
                throw fail('教务系统返回错误（代码 ' + status + '）：请重新登录后再点「提取课表」', 'fatal');
            }
            if (status < 200 || status >= 300) {
                throw fail('教务系统返回错误（代码 ' + status + '），请稍后重试');
            }
            return response.text().then(null, function () {
                throw fail('读取教务系统内容时连接中断，请检查网络后重试');
            });
        }, function () {
            throw fail(UNREACHABLE_MESSAGE, 'fatal');
        }).then(function (text) {
            var value = textOf(text);
            if (value.length > MAX_RESPONSE_CHARS) {
                throw fail('教务系统返回的内容异常大，已停止导入；请确认已经登录，再点「提取课表」', 'fatal');
            }
            return value;
        });
        return Promise.race([work, timeout]).then(function (value) {
            clearTimeout(timer);
            return value;
        }, function (error) {
            clearTimeout(timer);
            throw error;
        });
    }

    function looksLikeLoginPage(html) {
        return /authserver|统一身份认证|cas\.yzpc\.edu\.cn|<input\b[^>]*\s(?:name|type)\s*=\s*["']?password\b/i.test(html);
    }

    function finalError(label, state) {
        var waited = Math.round(elapsedMs() / 1000);
        if (state.lastError && state.lastError.timeout) {
            return new Error('教务系统一直没有回应（已等了 ' + waited + ' 秒），请检查网络后重试');
        }
        if (state.lastError) return state.lastError;
        return new Error(label + '试了 ' + state.attempt + ' 次都没有读全（已等了 ' + waited + ' 秒），请稍后重试');
    }

    // 带重试的请求：只有通过 validate 的内容才算拿到；失败等 1 秒再试，最多 4 次，总预算 20 秒
    function requestValidated(url, method, body, validate, label) {
        var state = { attempt: 0, lastError: null };
        return attemptOnce(url, method, body, validate, label, state);
    }

    function attemptOnce(url, method, body, validate, label, state) {
        var left = TIME_BUDGET_MS - elapsedMs();
        if (left <= 0) return Promise.reject(finalError(label, state));
        state.attempt++;
        return request(url, method, body, Math.min(REQUEST_TIMEOUT_MS, left)).then(function (text) {
            if (validate(text)) return text;
            if (looksLikeLoginPage(text)) throw fail(LOGIN_MESSAGE, 'fatal');
            state.lastError = null;
            return retryOrGiveUp(url, method, body, validate, label, state);
        }, function (error) {
            if (error.fatal) throw error;
            state.lastError = error;
            return retryOrGiveUp(url, method, body, validate, label, state);
        });
    }

    function retryOrGiveUp(url, method, body, validate, label, state) {
        if (state.attempt >= MAX_ATTEMPTS || TIME_BUDGET_MS - elapsedMs() <= RETRY_DELAY_MS) {
            throw finalError(label, state);
        }
        return sleep(RETRY_DELAY_MS).then(function () {
            return attemptOnce(url, method, body, validate, label, state);
        });
    }

    // 课表页：学号 ids、学期组件 id、页面当前学期 id（找不到 ids 或学期组件就认为没登录）
    function paramsOf(html) {
        var idsMatch = /bg\.form\.addInput\(\s*form\s*,\s*["']ids["']\s*,\s*["'](\d+)["']\s*\)/.exec(html);
        var tagMatch = /id=["'](semesterBar\d+Semester)["']/.exec(html);
        if (!idsMatch || !tagMatch) return null;
        var currentMatch = /semesterCalendar\(\{[^}]*value\s*:\s*["']?(\d+)["']?/.exec(html);
        return {
            ids: idsMatch[1],
            tagId: tagMatch[1],
            currentSemesterId: currentMatch ? currentMatch[1] : ''
        };
    }

    // 学期列表：JS 对象字面量，键无引号；只用正则扫值，不求值
    function parseSemesterList(text) {
        var list = [];
        var pattern = /id:(\d+)\s*,\s*schoolYear:"([^"]*)"\s*,\s*name:"([^"]*)"/g;
        var m;
        while ((m = pattern.exec(text)) !== null) {
            list.push({ id: m[1], schoolYear: m[2], rawName: m[3].replace(/^\s+|\s+$/g, '') });
        }
        return list;
    }

    // 学期序号：第一、二、三学期 → 1、2、3，认不出 0（extract.js 与 parse.js 同一条规则）
    function termNoOf(rawName) {
        var m = /^第?\s*(1|2|3|一|二|三)\s*(?:学期)?$/.exec(rawName);
        if (!m) return 0;
        return { '1': 1, '一': 1, '2': 2, '二': 2, '3': 3, '三': 3 }[m[1]];
    }

    function findSemester(list, test) {
        for (var i = 0; i < list.length; i++) {
            if (test(list[i])) return list[i];
        }
        return null;
    }

    // 选学期（不问用户）：页面当前学期 → 列表返回里的 semesterId → 按今天日期 → 最近学年；返回里带上依据
    function chooseSemester(list, pageId, listId) {
        var now = new Date();
        var month = now.getMonth() + 1;
        var year = now.getFullYear() - (month >= 9 ? 0 : 1);
        var term = month >= 9 || month === 1 ? 1 : 2;
        var source = 'page';
        var found = findSemester(list, function (s) { return s.id === pageId; });
        if (!found) {
            source = 'list';
            found = findSemester(list, function (s) { return s.id === listId; });
        }
        if (!found) {
            source = 'date';
            found = findSemester(list, function (s) {
                return s.schoolYear.indexOf(year + '-') === 0 && termNoOf(s.rawName) === term;
            });
        }
        if (!found) {
            source = 'latest';
            found = list.slice().sort(function (a, b) {
                if (a.schoolYear !== b.schoolYear) return a.schoolYear < b.schoolYear ? 1 : -1;
                return (termNoOf(b.rawName) - termNoOf(a.rawName)) || (Number(b.id) - Number(a.id));
            })[0];
        }
        var semester = { id: found.id, schoolYear: found.schoolYear, rawName: found.rawName, source: source };
        if (pageId && source !== 'page') semester.pageMissing = true;
        return semester;
    }

    // TaskActivity 参数按顶层逗号切开，保留原文（与 parse.js 的 powerSplit 同一套引号、括号规则）
    function rawArgs(raw) {
        var args = [];
        var from = 0;
        var depth = 0;
        var quote = '';
        for (var i = 0; i < raw.length; i++) {
            var ch = raw.charAt(i);
            if (ch === String.fromCharCode(92)) {
                i++;
                continue;
            }
            if (ch === '"' || ch === "'") {
                if (!quote) quote = ch;
                else if (ch === quote) quote = '';
            }
            if (!quote) {
                if ('([{'.indexOf(ch) >= 0) depth++;
                if (')]}'.indexOf(ch) >= 0) depth--;
                if (ch === ',' && depth === 0) {
                    args.push(raw.substring(from, i));
                    from = i + 1;
                }
            }
        }
        args.push(raw.substring(from));
        // 引号或括号没配平就是切错了，整条不交
        return quote || depth !== 0 ? null : args;
    }

    // 整份课表页里有学号和内部编号，只按原顺序截出解析要用的片段；顺带数教室名的校区后缀
    function slimTable(html) {
        var pattern = /unitCount\s*=\s*\d+|actTeachers\s*=\s*(\[(?:[^\]"';]|"(?:[^"\\;]|\\.)*"|'(?:[^'\\;]|\\.)*')*\]|\[[^\]]*\])\s*;?|activity\s*=\s*new\s+TaskActivity\s*\(([\s\S]*?)\)\s*;|index\s*=\s*\d+\s*\*\s*(?:unitCount|\d+)\s*\+\s*\d+\s*;/g;
        var out = [];
        var campus = { gyh: 0, sxh: 0 };
        var unitMatch = /unitCount\s*=\s*(\d+)/.exec(html);
        var unitCount = unitMatch ? parseInt(unitMatch[1], 10) : 12;
        // 与 parse.js 的 cleanArg 同一套清理：null / undefined 当空，再去两端引号
        var clean = function (arg) {
            var t = textOf(arg).replace(/^\s+|\s+$/g, '');
            return t === 'null' || t === 'undefined' ? '' : t.replace(/^["']|["']$/g, '');
        };
        var pending = '';
        var m;
        while ((m = pattern.exec(html)) !== null) {
            if (m[1] !== undefined && m[1] !== '') {
                var names = [];
                var nameRe = /[{,]\s*name\s*:\s*"((?:[^"\\]|\\[\s\S])*)"/g;
                var nm;
                while ((nm = nameRe.exec(m[1])) !== null) names.push('{name:"' + nm[1] + '"}');
                out.push('actTeachers = [' + names.join(',') + '];');
            } else if (m[2] !== undefined && m[2] !== '') {
                pending = '';
                var parts = rawArgs(m[2]);
                if (!parts) {
                    // 占位保留：后面的 index 仍归这一条，parse.js 记为数据不完整
                    out.push('activity = new TaskActivity();');
                    continue;
                }
                var args = parts.map(function (arg, i) {
                    return i === 1 || i === 3 || i === 5 || i === 6 ? arg : '""';
                });
                // 只让会导入的安排参与校区判断（条件与 parse.js 一致），有合法的上课时间才计数
                var room = textOf(args[5]);
                var suffix = /(高邮湖|瘦西湖)校区\s*[)）]\s*["']?\s*$/.exec(room);
                var bits = clean(args[6]);
                var named = clean(args[3]).replace(/\s/g, '') !== '';
                if (suffix && named && room.indexOf('停课') < 0 && bits.substring(1, 31).indexOf('1') >= 0) {
                    pending = suffix[1] === '高邮湖' ? 'gyh' : 'sxh';
                }
                out.push('activity = new TaskActivity(' + args.join(',') + ');');
            } else {
                var at = /(\d+)\s*\*\s*(unitCount|\d+)\s*\+\s*(\d+)/.exec(m[0]);
                if (at && pending && (at[2] === 'unitCount' || at[2] === String(unitCount)) &&
                    Number(at[1]) <= 6 && Number(at[3]) < unitCount) {
                    campus[pending]++;
                    pending = '';
                }
                out.push(m[0]);
            }
        }
        return { text: out.join('\n'), campus: campus };
    }

    // 校区：只有一边出现就用那一边；两边都有或都没有就弹一次选择，取消或不能弹就用瘦西湖
    function chooseCampus(counts) {
        var gyh = counts.gyh;
        var sxh = counts.sxh;
        if (gyh > 0 && sxh === 0) return Promise.resolve({ key: 'GYH', source: 'auto' });
        if (sxh > 0 && gyh === 0) return Promise.resolve({ key: 'SXH', source: 'auto' });

        var fallback = { key: 'SXH', source: 'default' };
        var canAsk = typeof __ncCapabilities !== 'undefined' && __ncCapabilities && __ncCapabilities.ask;
        if (!canAsk || typeof __ncSelect !== 'function') return Promise.resolve(fallback);

        var defaultIndex = gyh > sxh ? 1 : 0;
        return __ncSelect({
            title: '确认校区作息',
            message: '没能从课表判断你所在的校区，请选择对应的节次时间。',
            items: ['瘦西湖校区（11 节）', '高邮湖校区（10 节）'],
            defaultIndex: defaultIndex
        }).then(function (index) {
            if (index === null || index === undefined) return fallback;
            return { key: index === 1 ? 'GYH' : 'SXH', source: 'user' };
        }, function () {
            return fallback;
        });
    }

    return whenReady().then(function () {
        var base = eamsBase();
        return requestValidated(
            base + '/courseTableForStd.action', 'GET', null,
            function (text) { return paramsOf(text) !== null; },
            '课表页面'
        ).then(function (entryHtml) {
            var params = paramsOf(entryHtml);
            var calendarBody = 'tagId=' + encodeURIComponent(params.tagId) + '&dataType=semesterCalendar' +
                '&value=' + encodeURIComponent(params.currentSemesterId) + '&empty=false';
            return requestValidated(
                base + '/dataQuery.action', 'POST', calendarBody,
                function (text) { return parseSemesterList(text).length > 0; },
                '学期列表'
            ).then(function (listText) {
                var listId = /\bsemesterId\s*:\s*["']?(\d+)/.exec(listText);
                var semester = chooseSemester(parseSemesterList(listText), params.currentSemesterId, listId ? listId[1] : '');
                var tableBody = 'ignoreHead=1&setting.kind=std&startWeek=' +
                    '&semester.id=' + encodeURIComponent(semester.id) +
                    '&ids=' + encodeURIComponent(params.ids);
                return requestValidated(
                    base + '/courseTableForStd!courseTable.action', 'POST', tableBody,
                    function (text) { return /new CourseTable/.test(text); },
                    '课表'
                ).then(function (courseHtml) {
                    if (!/new TaskActivity/.test(courseHtml)) {
                        var no = termNoOf(semester.rawName);
                        throw new Error(semester.schoolYear + ' ' + (no ? '第' + no + '学期' : semester.rawName) +
                            '没有课程（课表为空），请确认这个学期是否已经排课');
                    }
                    var table = slimTable(courseHtml);
                    return fetchCalendar(base, semester.id).then(function (calendarText) {
                        return chooseCampus(table.campus).then(function (campus) {
                            return JSON.stringify({
                                today: todayIso(),
                                semester: semester,
                                campus: campus,
                                calendar: calendarText,
                                courseTable: table.text
                            });
                        });
                    });
                });
            });
        });
    });

    // 学期日历：只尝试一次，只留「开始/结束日期 … (周数)」那一句；失败交空串（parse.js 推算开学日并提醒）
    function fetchCalendar(base, semesterId) {
        if (TIME_BUDGET_MS - elapsedMs() <= 0) return Promise.resolve('');
        return request(base + '/base/calendar-info.action', 'POST',
            'version=1&semesterId=' + encodeURIComponent(semesterId),
            Math.min(REQUEST_TIMEOUT_MS, TIME_BUDGET_MS - elapsedMs())
        ).then(function (html) {
            var text = html.replace(/<[^>]*>/g, ' ').replace(/&nbsp;|&#160;/gi, ' ').replace(/\s+/g, ' ');
            // 周数（括号里）可能没有，起止日期照样要交
            var line = /开始\s*\/\s*结束日期[^~]{0,40}~\s*(?:\d{4}\s*-\s*\d{1,2}\s*-\s*\d{1,2}|[A-Z][a-z]{2}\s+\d{1,2},\s*\d{4})(?:\s*\(\s*\d*\s*\))?/.exec(text);
            return line ? line[0] : '';
        }, function () {
            return '';
        });
    }

    // 页面还在加载时先等一下（课表页把学期组件写在 HTML 里，取早了会读不到）
    function whenReady() {
        return new Promise(function (resolve) {
            if (document.readyState === 'complete' || document.readyState === 'interactive') {
                resolve();
                return;
            }
            var done = false;
            var finish = function () {
                if (done) return;
                done = true;
                resolve();
            };
            if (document.addEventListener) document.addEventListener('DOMContentLoaded', finish);
            setTimeout(finish, 8000);
        });
    }
})()
