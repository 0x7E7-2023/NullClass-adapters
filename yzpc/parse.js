(function () {
    // 扬州职业技术大学教务适配器（树维 EAMS 平台）—— 第二步：教务原始数据 → 空课课表载荷。
    //
    // 移植自 shiguang_warehouse 的 YZPC/yzpc.js
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，上游 maintainer LunaShiori）
    //   上游快照 6e802a4（2026-12-28），上游脚本提交 8320ab7
    //
    // 上游这一段的核心（原样保留的骨架）：
    //   ① powerSplit 按顶层逗号切 TaskActivity 的参数；② 教师取该活动之前最近的 actTeachers 姓名；
    //   ③ index = 星期 * unitCount + 节次（两个数都从 0 起算）；④ 按「课名|教师|地点|星期」合并连续节次。
    //
    // 移植改动：
    //   ① ES6 → ES5；合并用普通对象与数组下标；复合键用 String.fromCharCode(0) 分隔
    //   ② 周次位图：下标即周次（下标 0 是占位）；超过 30 周的部分丢弃并提醒（上游允许到 60 周）
    //   ③ 周次拆成 ALL / ODD / EVEN 极大段，一个节次段可对应多个 block（分段规则见 segmentsOf）
    //   ④ 课程按「课名 + 教师」归并，同课不同教师分开；占位词（未知、暂无、待定……）一律当作没有
    //   ⑤ 校区由 extract.js 决定（按教室名或让用户选），这里只套校区节次表；表外节次用内置 12 节表或顺推补齐
    //   ⑥ 停课记录跳过并提醒；崇思楼第 3-5 节实际时间合成一条提醒（空课不能单独给一门课设时间）
    //   ⑦ 学期日历（中文与英文日期两种）在这里解析；第 1 周从起始日期所在周的周一开始，取不到就按学期推算并必定提醒
    //   ⑧ 提醒里的动态原文（课名、学期名）先截到 20 字；同类跳过合成一条、最多举 3 门课名（条数固定，到不了 20 条上限）
    //   ⑨ 只留一个学期，不带学号与姓名；纯函数，不发请求、不碰页面、不调用桥（CI 用 Rhino 实跑的就是这一段）
    //
    // 所有未知的写法都要进提醒，不许悄悄丢课：读不出的上课安排计入「数据不完整」，超出范围的上课时间计入「超出范围」。

    var input = JSON.parse(typeof __ncInput === 'undefined' ? '{}' : __ncInput);

    var MAX_WEEK = 30;
    var FALLBACK_WEEKS = 20;
    var MAX_NAME = 20;
    var DEFAULT_UNIT_COUNT = 12;
    var DAY_END = 23 * 60 + 59;
    var SEP = String.fromCharCode(0);
    var BACKSLASH = String.fromCharCode(92);

    // 校区节次表（数据来源：学校《作息时间安排》通知，2026-10-08 起执行；与上游 yzpc.js 的 CAMPUSES 相同）
    var CAMPUS = {
        SXH: {
            name: '瘦西湖校区',
            slots: [['07:50', '08:35'], ['08:45', '09:30'], ['09:50', '10:35'], ['10:45', '11:30'],
                ['14:00', '14:45'], ['14:55', '15:40'], ['15:55', '16:40'], ['16:50', '17:35'],
                ['18:30', '19:15'], ['19:25', '20:10'], ['20:20', '21:05']]
        },
        GYH: {
            name: '高邮湖校区',
            slots: [['08:30', '09:15'], ['09:25', '10:10'], ['10:25', '11:10'], ['11:20', '12:05'],
                ['14:00', '14:45'], ['14:55', '15:40'], ['15:55', '16:40'], ['16:50', '17:35'],
                ['19:00', '19:45'], ['19:55', '20:40']]
        }
    };

    // 崇思楼（瘦西湖）第 3-5 节的真实时间：第 3 节 10:00-10:45，第 4、5 节依次顺延 10 分钟（上游 CHONGSI_OVERRIDE）
    var CHONGSI = {
        3: { start: '10:00', end: '10:45' },
        4: { start: '10:55', end: '11:40' },
        5: { start: '11:50', end: '12:35' }
    };

    // 空课内置 12 节表（DefaultPeriodTimes）：校区表不够用时先看它同号节次能不能接上
    var BUILTIN = [
        ['08:00', '08:45'], ['08:55', '09:40'], ['10:00', '10:45'], ['10:55', '11:40'],
        ['14:00', '14:45'], ['14:55', '15:40'], ['16:00', '16:45'], ['16:55', '17:40'],
        ['18:30', '19:15'], ['19:25', '20:10'], ['20:20', '21:05'], ['21:15', '22:00']
    ];

    // ---------- 小工具 ----------

    function textOf(v) {
        return v === null || v === undefined ? '' : String(v);
    }

    function tidy(v) {
        return textOf(v).replace(/\s+/g, ' ').replace(/^ | $/g, '');
    }

    function shortName(v) {
        var t = tidy(v);
        return t.length > MAX_NAME ? t.substring(0, MAX_NAME - 1) + '…' : t;
    }

    function isPlaceholder(s) {
        return /^(未知|待定|暂无|无|未指定|未安排|空|<待定>)$/.test(s) || /^(未知|暂无|待定)(教师|老师|地点|教室)$/.test(s);
    }

    function pad2(n) {
        return (n < 10 ? '0' : '') + n;
    }

    function minutesOf(hhmm) {
        var p = hhmm.split(':');
        return parseInt(p[0], 10) * 60 + parseInt(p[1], 10);
    }

    function hhmmOf(min) {
        return pad2(Math.floor(min / 60)) + ':' + pad2(min % 60);
    }

    function cnDate(iso) {
        var p = iso.split('-');
        return parseInt(p[0], 10) + ' 年 ' + parseInt(p[1], 10) + ' 月 ' + parseInt(p[2], 10) + ' 日';
    }

    // 日期用「天数」表示（自 1970-01-01 起的天数）；非法日期返回 null
    function epochOf(y, m, d) {
        if (m < 1 || m > 12 || d < 1 || d > 31) return null;
        var ms = Date.UTC(y, m - 1, d);
        var dt = new Date(ms);
        if (dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
        return ms / 86400000;
    }

    function isoOfEpoch(e) {
        var dt = new Date(e * 86400000);
        return dt.getUTCFullYear() + '-' + pad2(dt.getUTCMonth() + 1) + '-' + pad2(dt.getUTCDate());
    }

    // 所在周的周一（1970-01-01 是周四，周一记为 0）
    function mondayOf(e) {
        return e - ((((e + 3) % 7) + 7) % 7);
    }

    // ---------- 学期日历（中文或英文日期） ----------

    function calendarOf(raw) {
        var text = textOf(raw).replace(/<[^>]*>/g, ' ').replace(/&nbsp;|&#160;/gi, ' ');
        text = text.split(String.fromCharCode(160)).join(' ');
        if (!/开始\s*\/\s*结束日期/.test(text)) return null;
        var zh = /开始\s*\/\s*结束日期\s*[：:]?\s*(\d{4})\s*-\s*(\d{1,2})\s*-\s*(\d{1,2})\s*~\s*(\d{4})\s*-\s*(\d{1,2})\s*-\s*(\d{1,2})(?:\s*\(\s*(\d*)\s*\))?/.exec(text);
        var en = /([A-Z][a-z]{2})\s+(\d{1,2}),\s*(\d{4})\s*~\s*([A-Z][a-z]{2})\s+(\d{1,2}),\s*(\d{4})(?:\s*\(\s*(\d*)\s*\))?/.exec(text);
        var months = { Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6, Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12 };
        var y;
        var m;
        var d;
        var w;
        if (zh) {
            y = parseInt(zh[1], 10);
            m = parseInt(zh[2], 10);
            d = parseInt(zh[3], 10);
            w = zh[7];
        } else if (en && months[en[1]]) {
            y = parseInt(en[3], 10);
            m = months[en[1]];
            d = parseInt(en[2], 10);
            w = en[7];
        } else {
            return null;
        }
        var e = epochOf(y, m, d);
        if (e === null) return null;
        var weeks = parseInt(w, 10);
        return { start: e, weeks: weeks >= 1 ? weeks : null };
    }

    // ---------- 课程名、教室、教师 ----------

    // 去掉课程名末尾的课程号，例如「中华优秀传统文化1(00A10030.36)」→「中华优秀传统文化1」；「大学英语（1）」等保留
    function stripCourseNo(raw) {
        var n = tidy(raw);
        var s = n.replace(/\s*[(（][0-9A-Za-z]{3,}\.[0-9A-Za-z]{1,4}[)）]\s*$/, '').replace(/^ | $/g, '');
        return s || n;
    }

    // 教室名：去掉末尾的校区标注、开头的「(高)」，占位词当作没有
    function cleanPosition(raw) {
        var s = tidy(raw).replace(/\s*[(（]\s*(高邮湖|瘦西湖)校区\s*[)）]\s*$/, '').replace(/^[(（]\s*高\s*[)）]\s*/, '');
        s = tidy(s);
        return isPlaceholder(s) ? '' : s;
    }

    // 教师：先用 actTeachers 的姓名（去占位词），拿不到再用 TaskActivity 第 2 个参数（写成表达式的不认）
    function teacherOf(names, inline) {
        var t = tidy(names);
        if (isPlaceholder(t)) t = '';
        if (!t) {
            var alt = tidy(inline);
            if (alt && alt.indexOf('.join') < 0 && !/^\d+$/.test(alt) && !isPlaceholder(alt)) t = alt;
        }
        return t;
    }

    // ---------- TaskActivity 解析（上游骨架） ----------

    function cleanArg(v) {
        var t = String(v).replace(/^\s+|\s+$/g, '');
        if (t === 'null' || t === 'undefined') return null;
        return t.replace(/^["']|["']$/g, '');
    }

    // 按顶层逗号切参数，忽略引号与括号内的逗号（如 actTeacherName.join(',')）
    function powerSplit(raw) {
        var args = [];
        var cur = '';
        var depth = 0;
        var inQuote = false;
        var quoteChar = '';
        for (var i = 0; i < raw.length; i++) {
            var ch = raw.charAt(i);
            if (ch === BACKSLASH) {
                cur += ch + raw.charAt(i + 1);
                i++;
                continue;
            }
            if (ch === '"' || ch === "'") {
                if (!inQuote) {
                    inQuote = true;
                    quoteChar = ch;
                } else if (ch === quoteChar) {
                    inQuote = false;
                }
            }
            if (!inQuote) {
                if ('([{'.indexOf(ch) >= 0) depth++;
                if (')]}'.indexOf(ch) >= 0) depth--;
            }
            if (ch === ',' && depth === 0 && !inQuote) {
                args.push(cleanArg(cur));
                cur = '';
            } else {
                cur += ch;
            }
        }
        args.push(cleanArg(cur));
        return args;
    }

    // 周次位图：下标 0 是占位，第 i 位为 1 表示第 i 周有课
    function weeksOf(bitmap) {
        var s = textOf(bitmap);
        var out = [];
        for (var w = 1; w < s.length; w++) {
            if (s.charAt(w) === '1') out.push(w);
        }
        return out;
    }

    // 课表里的上课安排：index = 星期 * unitCount + 节次（从 0 起算）
    function parseRows(html, unitCount, state) {
        var rows = [];

        var teachers = [];
        var teacherRe = /actTeachers\s*=\s*(\[(?:[^\]"';]|"(?:[^"\\;]|\\.)*"|'(?:[^'\\;]|\\.)*')*\]|\[[^\]]*\])/g;
        var tm;
        while ((tm = teacherRe.exec(html)) !== null) {
            var names = [];
            var nameRe = /[{,]\s*name\s*:\s*"((?:[^"\\]|\\[\s\S])*)"/g;
            var nm;
            while ((nm = nameRe.exec(tm[1])) !== null) {
                var one = nm[1].replace(/\\([\s\S])/g, '$1');
                if (one && names.indexOf(one) < 0) names.push(one);
            }
            teachers.push({ pos: tm.index, names: names.join(',') });
        }

        var actRe = /activity\s*=\s*new\s+TaskActivity\s*\(([\s\S]*?)\)\s*;/g;
        var acts = [];
        var am;
        while ((am = actRe.exec(html)) !== null) {
            acts.push({ argsRaw: am[1], start: am.index, end: actRe.lastIndex });
        }

        var indexRe = new RegExp('index\\s*=\\s*(\\d+)\\s*\\*\\s*(?:unitCount|' + unitCount + ')\\s*\\+\\s*(\\d+)\\s*;', 'g');

        for (var i = 0; i < acts.length; i++) {
            var act = acts[i];
            var args = powerSplit(act.argsRaw);
            var name = args.length > 3 ? stripCourseNo(args[3]) : '';
            var weeksAll = args.length >= 7 ? weeksOf(args[6]) : [];
            if (!name || weeksAll.length === 0) {
                state.malformed.push(name);
                continue;
            }

            if (tidy(args[5]).indexOf('停课') >= 0) {
                state.stopped.push(name);
                continue;
            }

            var weeks = [];
            weeksAll.forEach(function (w) {
                if (w <= MAX_WEEK) weeks.push(w);
            });
            if (weeks.length === 0) {
                state.allOver.push(name);
                continue;
            }
            if (weeks.length < weeksAll.length) state.overWeek.push(name);

            var teacherNames = '';
            for (var k = teachers.length - 1; k >= 0; k--) {
                if (teachers[k].pos < act.start) {
                    teacherNames = teachers[k].names;
                    break;
                }
            }
            var teacher = teacherOf(teacherNames, args[1]);
            var position = cleanPosition(args[5]);

            var scope = html.slice(act.end, i + 1 < acts.length ? acts[i + 1].start : html.length);
            indexRe.lastIndex = 0;
            var found = 0;
            var im;
            while ((im = indexRe.exec(scope)) !== null) {
                found++;
                var day = parseInt(im[1], 10);
                var sec = parseInt(im[2], 10);
                if (day > 6 || sec >= unitCount) {
                    state.stray.push(name);
                    continue;
                }
                rows.push({
                    name: name,
                    teacher: teacher,
                    position: position,
                    day: day + 1,
                    startSection: sec + 1,
                    endSection: sec + 1,
                    weeks: weeks
                });
            }
            if (found === 0) state.malformed.push(name);
        }
        return rows;
    }

    // ---------- 合并连续节次（上游 mergeContinuousLessons 的 ES5 写法） ----------

    function addBlock(blocks, keys, s, e, w) {
        var k = s + '-' + e;
        if (!blocks[k]) {
            blocks[k] = { s: s, e: e, weeks: [] };
            keys.push(k);
        }
        blocks[k].weeks.push(w);
    }

    function mergeLessons(rows, unitCount) {
        var groups = {};
        var order = [];
        rows.forEach(function (r) {
            var key = r.name + SEP + r.teacher + SEP + r.position + SEP + r.day;
            if (!groups[key]) {
                groups[key] = { name: r.name, teacher: r.teacher, position: r.position, day: r.day, cells: [] };
                order.push(key);
            }
            var g = groups[key];
            r.weeks.forEach(function (w) {
                if (!g.cells[w]) g.cells[w] = [];
                for (var s = r.startSection; s <= r.endSection; s++) g.cells[w][s] = true;
            });
        });

        var merged = [];
        order.forEach(function (key) {
            var g = groups[key];
            var blocks = {};
            var blockKeys = [];
            for (var w = 1; w <= MAX_WEEK; w++) {
                var cells = g.cells[w];
                if (!cells) continue;
                var start = 0;
                var prev = 0;
                for (var s = 1; s <= unitCount; s++) {
                    if (!cells[s]) continue;
                    if (start === 0) {
                        start = s;
                        prev = s;
                    } else if (s === prev + 1) {
                        prev = s;
                    } else {
                        addBlock(blocks, blockKeys, start, prev, w);
                        start = s;
                        prev = s;
                    }
                }
                if (start !== 0) addBlock(blocks, blockKeys, start, prev, w);
            }
            blockKeys.forEach(function (bk) {
                merged.push({
                    name: g.name,
                    teacher: g.teacher,
                    position: g.position,
                    day: g.day,
                    startSection: blocks[bk].s,
                    endSection: blocks[bk].e,
                    weeks: blocks[bk].weeks
                });
            });
        });

        merged.sort(function (a, b) {
            if (a.day !== b.day) return a.day - b.day;
            if (a.startSection !== b.startSection) return a.startSection - b.startSection;
            if (a.name !== b.name) return a.name < b.name ? -1 : 1;
            if (a.teacher !== b.teacher) return a.teacher < b.teacher ? -1 : 1;
            return a.position < b.position ? -1 : (a.position > b.position ? 1 : 0);
        });
        return merged;
    }

    // 周次数组 → 极大段。连续（步长 1）记 ALL；隔周且同奇偶记 ODD / EVEN；其余取连续段
    function segmentsOf(weeks) {
        var out = [];
        var i = 0;
        while (i < weeks.length) {
            var j = i;
            while (j + 1 < weeks.length && weeks[j + 1] === weeks[j] + 1) j++;
            var k = i;
            while (k + 1 < weeks.length && weeks[k + 1] === weeks[k] + 2) k++;
            if (k - i > j - i) {
                out.push({ startWeek: weeks[i], endWeek: weeks[k], weekType: weeks[i] % 2 === 1 ? 'ODD' : 'EVEN' });
                i = k + 1;
            } else {
                out.push({ startWeek: weeks[i], endWeek: weeks[j], weekType: 'ALL' });
                i = j + 1;
            }
        }
        return out;
    }

    // 学期序号：第一、二、三学期 → 1、2、3，认不出 0（与 extract.js 同一条规则）
    function termNoOf(rawName) {
        var m = /^第?\s*(1|2|3|一|二|三)\s*(?:学期)?$/.exec(rawName);
        if (!m) return 0;
        return { '1': 1, '一': 1, '2': 2, '二': 2, '3': 3, '三': 3 }[m[1]];
    }

    // 同类跳过合成一条时举的课名：去重，默认最多 3 门、每门 20 字
    function namesOf(list, max, size) {
        var seen = [];
        list.forEach(function (name) {
            if (name && seen.indexOf(name) < 0) seen.push(name);
        });
        var shown = seen.slice(0, max || 3).map(function (name) {
            var t = shortName(name);
            return '「' + (size && t.length > size ? t.substring(0, size - 1) + '…' : t) + '」';
        }).join('');
        return seen.length > (max || 3) ? shown + '等 ' + seen.length + ' 门' : shown;
    }

    function withNames(list, max, size) {
        var names = namesOf(list, max, size);
        return names ? '（' + names + '）' : '';
    }

    // ---------- 主流程 ----------

    var sem = input.semester;
    var rawName = tidy(sem.rawName);
    var label = /^第.*学期$/.test(rawName) ? rawName : '第' + rawName + '学期';
    var termName = (tidy(sem.schoolYear) + ' ' + label).replace(/^ /, '');
    var SOURCES = {
        page: '教务页面的当前学期',
        list: '教务系统标记的当前学期',
        date: '按今天日期选的学期（页面上没有标出当前学期）',
        latest: '学期列表里最近的学期（页面上没有标出当前学期）'
    };
    var semSource = SOURCES[sem.source] || SOURCES.page;
    if (sem.pageMissing) {
        semSource = semSource.replace(/（.*）$/, '') + '（页面标出的学期不在学期列表里）';
    }

    var campus = input.campus && input.campus.key === 'GYH' ? CAMPUS.GYH : CAMPUS.SXH;
    var campusKey = campus === CAMPUS.GYH ? 'GYH' : 'SXH';
    var campusSource = input.campus ? input.campus.source : 'default';

    var html = textOf(input.courseTable);
    var unitMatch = /unitCount\s*=\s*(\d+)/.exec(html);
    var unitCount = unitMatch ? parseInt(unitMatch[1], 10) : DEFAULT_UNIT_COUNT;

    var state = { malformed: [], stray: [], stopped: [], overWeek: [], allOver: [] };
    var merged = mergeLessons(parseRows(html, unitCount, state), unitCount);
    if (merged.length === 0) {
        // 报错限 200 字：放不下就少举、截短课名，末尾的处理办法不能丢
        var message;
        [[3, 20], [3, 10], [2, 8], [1, 8], [1, 5]].some(function (limit) {
            var reasons = [];
            var add = function (list, text) {
                if (list.length) reasons.push(list.length + text + withNames(list, limit[0], limit[1]));
            };
            add(state.allOver, ' 条安排的周次全在第 30 周之后');
            add(state.stopped, ' 条是停课记录');
            add(state.malformed, ' 条数据不完整');
            add(state.stray, ' 处上课时间超出一周范围');
            message = shortName(termName) + '没有可以导入的课程' +
                (reasons.length ? '：' + reasons.join('；') : '') + '。请核对学期，或把情况反馈给我们';
            return message.length <= 200;
        });
        throw new Error(message);
    }

    // 开学日：教务给的起始日期所在周的周一；取不到就按学期推算（第一学期 9 月 1 日、第二学期 2 月 20 日、第三学期 7 月 1 日所在周的周一）
    var cal = calendarOf(input.calendar);
    var firstEpoch;
    if (cal) {
        firstEpoch = mondayOf(cal.start);
    } else {
        var year = parseInt(tidy(sem.schoolYear).substring(0, 4), 10);
        if (isNaN(year)) year = parseInt(textOf(input.today).substring(0, 4), 10);
        var termNo = termNoOf(rawName);
        firstEpoch = mondayOf(termNo === 3 ? epochOf(year + 1, 7, 1) :
            (termNo === 2 ? epochOf(year + 1, 2, 20) : epochOf(year, 9, 1)));
    }
    var firstDay = isoOfEpoch(firstEpoch);

    // 节次时间：校区表 → 不够时内置表同号节次能接上就用，接不上按课间 5 分钟、每节 45 分钟顺推，超出当天 23:59 停止
    var periods = [];
    var n;
    for (n = 1; n <= campus.slots.length; n++) {
        periods.push({ periodIndex: n, start: campus.slots[n - 1][0], end: campus.slots[n - 1][1] });
    }
    var maxSection = 0;
    merged.forEach(function (m) {
        if (m.endSection > maxSection) maxSection = m.endSection;
    });
    var stopAt = 0;
    for (n = campus.slots.length + 1; n <= maxSection; n++) {
        var prevEnd = minutesOf(periods[periods.length - 1].end);
        var built = BUILTIN[n - 1];
        if (built && minutesOf(built[0]) >= prevEnd) {
            periods.push({ periodIndex: n, start: built[0], end: built[1] });
            continue;
        }
        var s0 = prevEnd + 5;
        if (s0 + 45 > DAY_END) {
            stopAt = n;
            break;
        }
        periods.push({ periodIndex: n, start: hhmmOf(s0), end: hhmmOf(s0 + 45) });
    }

    // 课程与 block
    var courseMap = {};
    var courses = [];
    var chongsi = [];
    var maxWeek = 0;
    merged.forEach(function (m) {
        var ck = m.name + SEP + m.teacher;
        if (!courseMap[ck]) {
            courseMap[ck] = { name: m.name, teacher: m.teacher || null, note: null, blocks: [] };
            courses.push(courseMap[ck]);
        }
        segmentsOf(m.weeks).forEach(function (seg) {
            courseMap[ck].blocks.push({
                dayOfWeek: m.day,
                startPeriod: m.startSection,
                endPeriod: m.endSection,
                startWeek: seg.startWeek,
                endWeek: seg.endWeek,
                weekType: seg.weekType,
                location: m.position || null
            });
        });
        m.weeks.forEach(function (w) {
            if (w > maxWeek) maxWeek = w;
        });

        // 崇思楼第 3-5 节：空课里不能单独给一门课设时间，只能提醒实际上下课时间
        if (campusKey === 'SXH' && m.position.indexOf('崇思') >= 0 && m.startSection <= 5 && m.endSection >= 3) {
            chongsi.push(m.name);
        }
    });

    // 提醒（顺序固定：学期与校区 → 开学日 → 周数 → 节次 → 没导入的 → 崇思楼）
    var warnings = [];
    warnings.push('本次导入的是' + semSource + '：' + shortName(termName) + '，请核对是不是要导入的学期。');

    if (campusSource === 'auto') {
        warnings.push('已按教室名判断为' + campus.name + '，使用它的节次时间（共 ' + campus.slots.length + ' 节）。');
    } else if (campusSource === 'user') {
        warnings.push('已按你的选择使用' + campus.name + '的节次时间（共 ' + campus.slots.length + ' 节）。');
    } else {
        warnings.push('没能判断校区，已先按' + campus.name + '的节次时间导入（共 ' + campus.slots.length + ' 节），如与学校实际不符请在学期管理里改。');
    }

    if (cal) {
        warnings.push('第 1 周从 ' + cnDate(firstDay) + '开始，依据是教务给出的学期开始日期，请在学期管理里核对成学校实际开学日。');
    } else if (termNoOf(rawName) === 3) {
        warnings.push('教务没有给出这个学期的开始日期，第三学期一般在 6~8 月，已按 7 月 1 日所在周推算第 1 周从 ' + cnDate(firstDay) + '开始，请在学期管理里核对成学校实际开学日。');
    } else {
        warnings.push('教务没有给出这个学期的开始日期，已推算第 1 周从 ' + cnDate(firstDay) + '开始，请在学期管理里核对成学校实际开学日。');
    }

    var baseWeeks = cal && cal.weeks ? Math.min(cal.weeks, MAX_WEEK) : FALLBACK_WEEKS;
    var totalWeeks = Math.max(baseWeeks, maxWeek);
    var weeksText = cal && cal.weeks ? '教务给出的学期周数为 ' + cal.weeks + ' 周' : '教务没有给出学期周数，总周数暂按 20 周计算';
    if (cal && cal.weeks > MAX_WEEK) {
        warnings.push(weeksText + '，超过了 30 周，已按 30 周导入，请在学期管理里核对。');
    } else if (maxWeek > baseWeeks) {
        warnings.push(weeksText + '，但课表里有第 ' + maxWeek + ' 周的课，已按 ' + maxWeek + ' 周导入（否则那几周的课放不下），如与实际不符请在学期管理里改。');
    } else {
        warnings.push(weeksText + '，如与实际不符请在学期管理里改。');
    }

    var slotCount = campus.slots.length;
    if (periods.length > slotCount) {
        var extra = periods.length === slotCount + 1
            ? '第 ' + periods.length + ' 节' : '第 ' + (slotCount + 1) + '~' + periods.length + ' 节';
        warnings.push('课表用到第 ' + maxSection + ' 节，学校只公布到第 ' + slotCount + ' 节，' + extra + '的时间是补上的，请在学期管理里核对。');
    }
    if (stopAt > 0) {
        warnings.push('第 ' + stopAt + ' 节及以后没有节次时间（再往后会超出当天 23:59），这些课请在学期管理里补上节次时间。');
    }
    if (state.stopped.length) {
        warnings.push('有 ' + state.stopped.length + ' 条停课记录（当周取消的课）没有导入' + withNames(state.stopped) + '。');
    }
    if (state.allOver.length) {
        warnings.push('有 ' + state.allOver.length + ' 条上课安排的周次全在第 30 周之后，整条没有导入' + withNames(state.allOver) + '，请核对。');
    }
    if (state.overWeek.length) {
        warnings.push('有 ' + state.overWeek.length + ' 个上课安排的部分周次超过第 30 周，超出的周次已丢弃' + withNames(state.overWeek) + '，请核对。');
    }
    if (state.malformed.length) {
        warnings.push('有 ' + state.malformed.length + ' 个上课安排的数据不完整（缺课程名、周次或上课时间），没有导入' + withNames(state.malformed) + '，请反馈。');
    }
    if (state.stray.length) {
        warnings.push('有 ' + state.stray.length + ' 处上课时间超出一周的范围（星期或节次不对），没有导入' + withNames(state.stray) + '，请反馈。');
    }
    if (chongsi.length) {
        warnings.push('崇思楼第 3、4、5 节的实际上课时间是 ' + CHONGSI[3].start + '~' + CHONGSI[3].end + '、' +
            CHONGSI[4].start + '~' + CHONGSI[4].end + '、' + CHONGSI[5].start + '~' + CHONGSI[5].end +
            '，空课只能按节次显示，请留意' + withNames(chongsi) + '。');
    }

    return JSON.stringify({
        specVersion: 1,
        kind: 'schedule',
        ocrAssisted: false,
        warnings: warnings,
        terms: [
            {
                name: termName,
                firstDay: firstDay,
                totalWeeks: totalWeeks,
                periodTimes: periods,
                courses: courses
            }
        ]
    });
})()
