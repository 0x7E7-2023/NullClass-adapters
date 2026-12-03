(function () {
    // 武汉商学院教务适配器（超星综合教学管理系统，支持 API 与 DOM 回退双模式）—— 第二步：纯转换。
    //
    // 移植自 shiguang_warehouse 的 WBU/wbu_02.js
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse （MIT，作者 HJWqa）
    //   上游快照 30a1a15（2026-12-01 拉取），本校脚本提交 17fe713（2026-08-27）。
    //
    // 移植改动（逐条对应 AUDIT.md）：
    //   1. 纯函数转换，不碰页面也不发网络请求，严格 ES5 兼容 Rhino 1.8.0；
    //   2. API 模式：清洗 kcmc/tmc/croommc（tmc 多 <a> 先用「、」分隔再去标签防粘连），剥离教师名末尾 4+ 位工号，
    //      过滤「未知/待定/暂无/无/未指定/<待定>」等占位词并保序去重，空教师与空地点置 null 并在提醒中指向「编辑课程」；
    //   3. DOM 回退模式：解析 Cell{day}{start} + rowspan，优先锚文本并兜底文本行，严禁生成「未知课程」，缺课名或周次跳过并提醒；
    //      防吞并含连字符的数字教室（如 1-101、3-204）；
    //   4. 同课不同教师绝不合并；同课同师同教室同星期先按周合并相邻/重叠节次，再按节次签名归并周次并切分 ALL/ODD/EVEN；
    //   5. 周次优先 zcstr 兜底 zc，兼容区间、逗号、单双、裸单双、末尾「改」字、「共 N 周」仅剥备注、混入节次与纯数字序号剔除、
    //      整串末尾全局单双标记以及超 30 周截断/跳过提醒；
    //   6. 开学日取 zclist 最小有效 zc 的 minrq（非第 1 周按 -7 * (zc - 1) 倒推）对齐周一并校验年份，缺失或非法按 xnxq/now 推算；
    //      总周数取 zclist 最大 zc（>30 截 30），否则默认 20 周并按课表最晚周抬高；
    //   7. 节次时间优先 jcsjszList 兜底 domTimeSlots（跳过 0 号或「午休」等非编号休息行、补零 HH:mm、任一行非法整表回退）；
    //      缺失/非法且 maxPeriod <= 12 时省略 periodTimes 并提醒，> N（或省略时 > 12）按内置 12 节 + H3 顺推至 23:59 截停；
    //   8. 提醒全文遵守界面文案规范，所有动态原文截至 20 字，单条 <=200 字，满 20 条保留前 19 条、第 20 条精确写「另有 N 条…」。

    var data = JSON.parse(typeof __ncInput === 'undefined' ? '{}' : __ncInput);
    var mode = data.mode === 'dom' ? 'dom' : 'api';
    var term = data.term && typeof data.term === 'object' ? data.term : {};
    var rows = Array.isArray(data.rows) ? data.rows : [];
    var domCells = Array.isArray(data.domCells) ? data.domCells : [];
    var domTimeSlots = Array.isArray(data.domTimeSlots) ? data.domTimeSlots : [];
    var zclist = Array.isArray(data.zclist) ? data.zclist : [];
    var jcsjszList = Array.isArray(data.jcsjszList) ? data.jcsjszList : [];

    var SCHOOL_NAME = '武汉商学院';
    var MAX_WEEK = 30;
    var MIN_TOTAL_WEEKS = 20;
    var MAX_PERIOD = 20;
    var MAX_WARNINGS = 20;
    var MAX_WARNING_TEXT = 200;
    var MAX_NAME = 20;
    var EXTEND_BREAK_MINUTES = 5;
    var EXTEND_CLASS_MINUTES = 45;
    var CALENDAR_TOLERANCE_DAYS = 45;
    var KEY_SEP = String.fromCharCode(0);

    var DEFAULT_PERIOD_TIMES = [
        { periodIndex: 1, start: '08:00', end: '08:45' },
        { periodIndex: 2, start: '08:55', end: '09:40' },
        { periodIndex: 3, start: '10:00', end: '10:45' },
        { periodIndex: 4, start: '10:55', end: '11:40' },
        { periodIndex: 5, start: '14:00', end: '14:45' },
        { periodIndex: 6, start: '14:55', end: '15:40' },
        { periodIndex: 7, start: '16:00', end: '16:45' },
        { periodIndex: 8, start: '16:55', end: '17:40' },
        { periodIndex: 9, start: '18:30', end: '19:15' },
        { periodIndex: 10, start: '19:25', end: '20:10' },
        { periodIndex: 11, start: '20:20', end: '21:05' },
        { periodIndex: 12, start: '21:15', end: '22:00' }
    ];

    var PLACEHOLDERS = [
        '待定', '未知', '暂无', '无', '未指定', '未安排', '空', '<待定>',
        '未知教师', '未知老师', '暂无教师', '暂无老师', '待定教师', '待定老师', '未指定教师',
        '未知地点', '未知教室', '暂无地点', '暂无教室', '待定地点', '待定教室', '未指定地点', '未指定教室',
        '未知课程', '--', 'null', 'undefined', 'nil', 'none'
    ];

    function hasOwn(obj, key) {
        return Object.prototype.hasOwnProperty.call(obj, key);
    }

    function pad2(n) {
        return (n < 10 ? '0' : '') + n;
    }

    function textOf(value) {
        if (value === null || value === undefined) return '';
        return String(value).replace(/[\u00a0\u3000\s]+/g, ' ').replace(/^\s+|\s+$/g, '');
    }

    function shortName(value) {
        var s = textOf(value);
        if (s.length <= MAX_NAME) return s;
        var head = s.substring(0, MAX_NAME - 1);
        var last = head.charCodeAt(head.length - 1);
        if (last >= 0xD800 && last <= 0xDBFF) head = head.substring(0, head.length - 1);
        return head + '…';
    }

    var allWarnings = [];

    function warn(message) {
        var line = textOf(message);
        if (!line) return;
        if (line.length > MAX_WARNING_TEXT) {
            var head = line.substring(0, MAX_WARNING_TEXT - 1);
            var last = head.charCodeAt(head.length - 1);
            if (last >= 0xD800 && last <= 0xDBFF) head = head.substring(0, head.length - 1);
            line = head + '…';
        }
        if (allWarnings.indexOf(line) < 0) allWarnings.push(line);
    }

    function warningsOut() {
        if (allWarnings.length <= MAX_WARNINGS) return allWarnings.slice(0);
        var shown = allWarnings.slice(0, MAX_WARNINGS - 1);
        shown.push('另有 ' + (allWarnings.length - (MAX_WARNINGS - 1)) + ' 条核对提示没有显示，请到教务系统核对原课表');
        return shown;
    }

    function decodeEntities(value) {
        return String(value)
            .replace(/&nbsp;/gi, ' ')
            .replace(/&lt;/gi, '<')
            .replace(/&gt;/gi, '>')
            .replace(/&quot;/gi, '"')
            .replace(/&#39;/gi, "'")
            .replace(/&amp;/gi, '&');
    }

    function stripHtmlTags(value, anchorSep) {
        if (value === null || value === undefined) return '';
        var s = String(value);
        if (anchorSep) {
            s = s.replace(/<\/a\s*>/gi, '</a>' + anchorSep).replace(/<br\s*\/?>/gi, anchorSep);
        } else {
            s = s.replace(/<br\s*\/?>/gi, ' ');
        }
        s = s.replace(/<\/?[a-zA-Z][^>]*>/g, '');
        return textOf(decodeEntities(s));
    }

    function isPlaceholder(text) {
        var low = textOf(text).toLowerCase();
        return !low || PLACEHOLDERS.indexOf(low) >= 0;
    }

    function courseNameOf(value) {
        var s = stripHtmlTags(value, '');
        if (!s || isPlaceholder(s)) return '';
        return s;
    }

    function locationOf(value) {
        var s = stripHtmlTags(value, ' ');
        return isPlaceholder(s) ? null : s;
    }

    function teacherOf(value) {
        var raw = stripHtmlTags(value, '、');
        if (!raw) return null;
        var parts = raw.split(/[,，、;；]+/);
        var names = [];
        var seen = {};
        for (var i = 0; i < parts.length; i++) {
            var item = textOf(parts[i]);
            if (!item) continue;
            item = textOf(item.replace(/\s*[（(][0-9]{4,}[）)]$/, ''));
            if (!item || !/[A-Za-z0-9\u4e00-\u9fa5\u3400-\u4dbf]/.test(item)) continue;
            if (isPlaceholder(item)) continue;
            if (hasOwn(seen, item)) continue;
            seen[item] = true;
            names.push(item);
        }
        return names.length ? names.join('、') : null;
    }

    function intOf(value) {
        if (value === null || value === undefined) return null;
        var s = String(value).replace(/\s+/g, '');
        if (!/^[0-9]{1,3}$/.test(s)) return null;
        return parseInt(s, 10);
    }

    function timeOf(value) {
        var m = /^([0-9]{1,2}):([0-9]{2})(:[0-9]{2})?$/.exec(textOf(value));
        if (!m) return null;
        var h = parseInt(m[1], 10);
        var mi = parseInt(m[2], 10);
        if (h > 23 || mi > 59) return null;
        return pad2(h) + ':' + pad2(mi);
    }

    function minutesOf(hhmm) {
        return parseInt(hhmm.substring(0, 2), 10) * 60 + parseInt(hhmm.substring(3, 5), 10);
    }

    function hhmmOf(total) {
        return pad2(Math.floor(total / 60)) + ':' + pad2(total % 60);
    }

    function copySlots(list) {
        var out = [];
        for (var i = 0; i < list.length; i++) {
            out.push({ periodIndex: list[i].periodIndex, start: list[i].start, end: list[i].end });
        }
        return out;
    }

    function isRestRow(rawJc, startRaw, endRaw) {
        if (rawJc === '0') return true;
        if (rawJc && !/[0-9]/.test(rawJc)) return true;
        if (!rawJc && !textOf(startRaw) && !textOf(endRaw)) return true;
        return false;
    }

    function parseSlotList(list) {
        if (!Array.isArray(list) || !list.length) return { slots: null, rejected: false };
        var slots = [];
        for (var i = 0; i < list.length; i++) {
            var item = list[i] || {};
            var rawJc = textOf(item.jc);
            if (isRestRow(rawJc, item.kssj, item.jssj)) continue;
            if (!/^[0-9]{1,2}$/.test(rawJc)) return { slots: null, rejected: true };
            var number = parseInt(rawJc, 10);
            if (!(number >= 1 && number <= MAX_PERIOD)) return { slots: null, rejected: true };
            var start = timeOf(item.kssj);
            var end = timeOf(item.jssj);
            if (!start || !end) return { slots: null, rejected: true };
            slots.push({ periodIndex: number, start: start, end: end });
        }
        if (!slots.length) return { slots: null, rejected: false };
        slots.sort(function (a, b) { return a.periodIndex - b.periodIndex; });
        for (var k = 0; k < slots.length; k++) {
            var ok = slots[k].periodIndex === k + 1 &&
                minutesOf(slots[k].end) > minutesOf(slots[k].start) &&
                (k === 0 || minutesOf(slots[k].start) >= minutesOf(slots[k - 1].end));
            if (!ok) return { slots: null, rejected: true };
        }
        return { slots: slots, rejected: false };
    }

    // ---------- 周次解析 ----------

    var droppedWeeks = 0;
    var periodInWeeks = 0;
    var periodSample = '';
    var serialGroups = 0;
    var serialSample = '';
    var noteGroups = 0;
    var noteSample = '';
    var orphanMarks = 0;
    var ambiguousMarks = 0;
    var ambiguousSample = '';
    var reversedRanges = 0;

    function markInto(target, mark) {
        if (mark === '单') target.odd = true;
        else target.even = true;
        return target;
    }

    function nextNonWsIsNum(tokens, idx) {
        for (var k = idx + 1; k < tokens.length; k++) {
            if (tokens[k].kind === 'ws') continue;
            return tokens[k].kind === 'num';
        }
        return false;
    }

    function fullWidthToHalf(s) {
        return s
            .replace(/[０-９]/g, function (ch) { return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0); })
            .replace(/（/g, '(')
            .replace(/）/g, ')')
            .replace(/[，、；;]/g, ',');
    }

    function weeksOf(source) {
        var raw = String(source === null || source === undefined ? '' : source);
        if (!textOf(raw)) return [];

        raw = fullWidthToHalf(raw);
        // 1. 剥离「改」后缀、「共 N 周」备注与空括号
        raw = raw.replace(/([0-9周)单双])\s*改(?=\s|,|$)/g, '$1');
        raw = raw.replace(/改\s*$/g, '');
        raw = raw.replace(/共\s*[0-9]+\s*周?/g, '');
        raw = raw.replace(/\(\s*\)/g, '');

        // 2. 摘除混入周次的「第3-4节」「3-4节」
        raw = raw.replace(/第?\s*[0-9]+(?:\s*[-—–~～至到]\s*[0-9]+)?\s*节/g, function (whole) {
            periodInWeeks++;
            if (!periodSample) periodSample = textOf(whole);
            return ',';
        });

        // 3. 去「第」并统一连字符
        raw = raw.replace(/第\s*(?=[0-9])/g, '');
        raw = raw.replace(/\s*[-—–~～至到]\s*/g, '-');

        // 4. 括号分类：纯数字教学班序号 / 非周次备注 / 周次单双括号
        raw = raw.replace(/\(([^()]*)\)/g, function (whole, inner) {
            var body = inner.replace(/\s+/g, '');
            if (/^[0-9,\-]*$/.test(body)) {
                if (body) {
                    serialGroups++;
                    if (!serialSample) serialSample = whole;
                }
                return ',';
            }
            if (/[^0-9,\-周单双]/.test(body)) {
                noteGroups++;
                if (!noteSample) noteSample = whole;
                return ',';
            }
            return '(' + body + ')';
        });

        // 5. 先于全局单双判定处理裸单双前后缀（兼容可选「周」字）
        raw = raw.replace(/(^|[,\s])([单双])(?:周)?\s*(?=[0-9])/g, '$1($2)');
        raw = raw.replace(/([0-9]\s*周?)\s+([单双])(?:周)?(?=\s|$|,)/g, '$1($2)');

        // 6. 整串末尾单双标记全局生效（前面不含单/双，且存在多段时作用于前面全部区间）
        var globalMark = '';
        var gm = /^([^单双]+?)\(\s*([单双])(?:周)?\s*\)[,\s]*$/.exec(raw);
        if (gm && /[,\s]/.test(textOf(gm[1]))) {
            globalMark = gm[2];
            raw = gm[1];
        } else {
            var gmBare = /^([^单双]+?[0-9])\s*(?:周)?\s*([单双])(?:周)?[,\s]*$/.exec(raw);
            if (gmBare && /[,\s]/.test(textOf(gmBare[1]))) {
                globalMark = gmBare[2];
                raw = gmBare[1];
            }
        }

        raw = raw.replace(/([0-9])\s*\)\s*\(\s*([0-9])/g, '$1,$2');
        raw = raw.replace(/[()]/g, '');
        raw = raw.replace(/周/g, '');

        // 7. 切分记号：数字段 / 单双标记 / 空白 / 分隔符
        var tokens = [];
        var re = /([0-9]{1,3})(?:-([0-9]{1,3}))?|([单双])|(\s+)|[^0-9单双\s]+/g;
        var m;
        while ((m = re.exec(raw)) !== null) {
            if (m[1] !== undefined) {
                tokens.push({
                    kind: 'num',
                    from: parseInt(m[1], 10),
                    to: m[2] !== undefined ? parseInt(m[2], 10) : parseInt(m[1], 10),
                    odd: false,
                    even: false
                });
            } else if (m[3] !== undefined) {
                tokens.push({ kind: 'mark', mark: m[3] });
            } else if (m[4] !== undefined) {
                tokens.push({ kind: 'ws' });
            } else {
                tokens.push({ kind: 'sep' });
            }
        }

        // 8. 单双标记归属
        var numbers = [];
        var pending = null;
        var atRunStart = true;
        var runFirstIsMark = false;
        var lastNum = null;

        for (var i = 0; i < tokens.length; i++) {
            var tk = tokens[i];
            if (tk.kind === 'sep') {
                pending = null;
                atRunStart = true;
                runFirstIsMark = false;
                continue;
            }
            if (tk.kind === 'ws') {
                if (!pending) runFirstIsMark = false;
                continue;
            }
            if (tk.kind === 'num') {
                if (pending) {
                    tk.odd = pending.odd;
                    tk.even = pending.even;
                    pending = null;
                }
                if (globalMark === '单') tk.odd = true;
                else if (globalMark === '双') tk.even = true;
                numbers.push(tk);
                lastNum = tk;
                atRunStart = false;
                continue;
            }
            if (atRunStart) runFirstIsMark = true;
            var prevAdjNum = i > 0 && tokens[i - 1].kind === 'num';
            var nextNonWsNum = nextNonWsIsNum(tokens, i);
            if (prevAdjNum && !runFirstIsMark) {
                markInto(tokens[i - 1], tk.mark);
            } else if (nextNonWsNum && (runFirstIsMark || !prevAdjNum)) {
                pending = markInto(pending || { odd: false, even: false }, tk.mark);
            } else if (prevAdjNum) {
                markInto(tokens[i - 1], tk.mark);
            } else if (lastNum) {
                markInto(lastNum, tk.mark);
            } else {
                orphanMarks++;
            }
            atRunStart = false;
        }

        var seen = {};
        var weeks = [];
        for (var n = 0; n < numbers.length; n++) {
            var seg = numbers[n];
            var lo = seg.from;
            var hi = seg.to;
            if (hi < lo) {
                reversedRanges++;
                var tmp = lo;
                lo = hi;
                hi = tmp;
            }
            var ranged = lo !== hi;
            if (seg.odd && seg.even) {
                ambiguousMarks++;
                if (!ambiguousSample) ambiguousSample = textOf(source);
            } else if (!ranged && ((seg.odd && lo % 2 === 0) || (seg.even && lo % 2 === 1))) {
                ambiguousMarks++;
                if (!ambiguousSample) ambiguousSample = textOf(source);
            }
            var unfiltered = seg.odd === seg.even;
            for (var w = lo; w <= hi && w < lo + 60; w++) {
                if (ranged && !unfiltered && seg.odd && w % 2 === 0) continue;
                if (ranged && !unfiltered && seg.even && w % 2 === 1) continue;
                if (w < 1 || w > MAX_WEEK) {
                    droppedWeeks++;
                    continue;
                }
                if (hasOwn(seen, w)) continue;
                seen[w] = true;
                weeks.push(w);
            }
        }
        weeks.sort(function (a, b) { return a - b; });
        return weeks;
    }

    function parseRowWeeks(row) {
        var zcstr = textOf(row.zcstr);
        if (zcstr) {
            var fromStr = weeksOf(zcstr);
            if (fromStr.length) return { weeks: fromStr, rawText: zcstr };
        }
        var zc = textOf(row.zc);
        if (zc) {
            return { weeks: weeksOf(zc), rawText: zc };
        }
        return { weeks: [], rawText: zcstr || zc };
    }

    function runsOf(weeks) {
        var runs = [];
        var i = 0;
        while (i < weeks.length) {
            var step = 1;
            if (i + 1 < weeks.length && weeks[i + 1] - weeks[i] === 2) step = 2;
            var j = i;
            while (j + 1 < weeks.length && weeks[j + 1] - weeks[j] === step) j++;
            var run = { start: weeks[i], end: weeks[j] };
            if (run.start === run.end || step === 1) {
                run.weekType = 'ALL';
            } else {
                run.weekType = run.start % 2 === 1 ? 'ODD' : 'EVEN';
            }
            runs.push(run);
            i = j + 1;
        }
        return runs;
    }

    function extractWeeksFromDomLine(line) {
        var s = textOf(line);
        if (!s) return { weeksText: '', rest: '' };
        // 必须有「周」或单双标记锚点，避免把「1-101」「3-204」一类教室编号误认为周次
        if (!/[周单双]/.test(s)) return { weeksText: '', rest: s };
        var m = /(?:[（(]\s*[单双]周?\s*[）)]\s*|[单双]周?\s+)?(?:第\s*)?[0-9]{1,3}(?:\s*[-—–~～至到]\s*(?:第\s*)?[0-9]{1,3})?(?:\s*[,，、]\s*(?:[（(]\s*[单双]周?\s*[）)]\s*|[单双]周?\s+)?(?:第\s*)?[0-9]{1,3}(?:\s*[-—–~～至到]\s*(?:第\s*)?[0-9]{1,3})?)*(?:\s*[（(][^()（）]*[）)])*\s*(?:周|[（(]?\s*[单双]\s*周?[）)]?)\s*(?:改)?/.exec(s);
        if (!m) return { weeksText: '', rest: s };
        var found = textOf(m[0]);
        var rest = textOf(s.replace(m[0], ' '));
        return { weeksText: found, rest: rest };
    }

    function compareText(left, right) {
        var a = left === null || left === undefined ? '' : String(left);
        var b = right === null || right === undefined ? '' : String(right);
        if (a === b) return 0;
        return a < b ? -1 : 1;
    }

    function sectionsText(list) {
        var runs = [];
        var i = 0;
        while (i < list.length) {
            var j = i;
            while (j + 1 < list.length && list[j + 1] === list[j] + 1) j++;
            runs.push(list[i] === list[j] ? String(list[i]) : list[i] + '-' + list[j]);
            i = j + 1;
        }
        return '第 ' + runs.join('、') + ' 节';
    }

    function examplesOf(names) {
        var out = [];
        for (var i = 0; i < names.length && i < 3; i++) out.push(shortName(names[i]));
        return '例如 ' + out.join('、') + (names.length > 3 ? ' 等' : '');
    }

    // ---------- 学期与开学日 ----------

    function parseTermCode(code) {
        var s = textOf(code);
        var m3 = /^([0-9]{4})-([0-9]{4})-([123])$/.exec(s);
        if (m3) return { startYear: parseInt(m3[1], 10), semester: parseInt(m3[3], 10) };
        var m2 = /^([0-9]{4})-([123])$/.exec(s);
        if (m2) return { startYear: parseInt(m2[1], 10), semester: parseInt(m2[2], 10) };
        return null;
    }

    function termNameOf(info) {
        var cn = info.semester === 2 ? '第二学期' : (info.semester === 3 ? '第三学期' : '第一学期');
        return info.startYear + '-' + (info.startYear + 1) + '学年' + cn;
    }

    function anchorOf(info) {
        if (info.semester === 2) return new Date(Date.UTC(info.startYear + 1, 1, 20));
        if (info.semester === 3) return new Date(Date.UTC(info.startYear + 1, 6, 1));
        return new Date(Date.UTC(info.startYear, 8, 1));
    }

    function firstMondayOnOrAfter(date) {
        var shift = (8 - date.getUTCDay()) % 7;
        return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + shift));
    }

    function mondayOnOrBefore(date) {
        var back = (date.getUTCDay() + 6) % 7;
        return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() - back));
    }

    function isoOf(date) {
        return date.getUTCFullYear() + '-' + pad2(date.getUTCMonth() + 1) + '-' + pad2(date.getUTCDate());
    }

    function dateOf(value) {
        var m = /^([0-9]{4})[-/.]([0-9]{1,2})[-/.]([0-9]{1,2})/.exec(textOf(value));
        if (!m) return null;
        var year = parseInt(m[1], 10);
        var month = parseInt(m[2], 10);
        var day = parseInt(m[3], 10);
        if (month < 1 || month > 12 || day < 1 || day > 31) return null;
        var d = new Date(Date.UTC(year, month - 1, day));
        if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null;
        return d;
    }

    function daysBetween(a, b) {
        return Math.round((a.getTime() - b.getTime()) / 86400000);
    }

    // ---------- 课程归并与解析 ----------

    var noNameRows = 0;
    var badDayRows = 0;
    var badPeriodRows = 0;
    var noWeekRows = 0;
    var outOfRangeWeekRows = 0;
    var weekSamples = [];
    var groupMap = {};
    var groupOrder = [];

    function recordWeekSample(raw) {
        var s = shortName(raw);
        if (!s || weekSamples.length >= 3 || weekSamples.indexOf(s) >= 0) return;
        weekSamples.push(s);
    }

    function addEntry(day, startSection, endSection, name, teacher, location, weeks) {
        var gKey = [day, name, teacher || '', location === null ? '' : location].join(KEY_SEP);
        if (!hasOwn(groupMap, gKey)) {
            groupMap[gKey] = {
                day: day,
                name: name,
                teacher: teacher,
                location: location,
                weeksMap: {}
            };
            groupOrder.push(gKey);
        }
        for (var wi = 0; wi < weeks.length; wi++) {
            var wk = weeks[wi];
            if (!hasOwn(groupMap[gKey].weeksMap, wk)) groupMap[gKey].weeksMap[wk] = [];
            groupMap[gKey].weeksMap[wk].push({ start: startSection, end: endSection });
        }
    }

    if (mode === 'dom') {
        for (var c = 0; c < domCells.length; c++) {
            var cell = domCells[c] || {};
            var idMatch = /^Cell([0-9]+)([0-9]{1,2})$/i.exec(textOf(cell.id));
            if (!idMatch) continue;
            var domDay = intOf(idMatch[1]);
            if (!(domDay >= 1 && domDay <= 7)) { badDayRows++; continue; }
            var domStart = intOf(idMatch[2]);
            var span = intOf(cell.rowspan);
            if (!span || span < 1) span = 1;
            var domEnd = domStart ? domStart + span - 1 : 0;
            if (!(domStart >= 1 && domStart <= MAX_PERIOD && domEnd >= domStart && domEnd <= MAX_PERIOD)) {
                badPeriodRows++;
                continue;
            }

            var cellText = String(cell.text || '').replace(/\r/g, '').replace(/^\s+|\s+$/g, '');
            var rawBlocks = cellText ? cellText.split(/\n{2,}/) : [''];
            for (var bi = 0; bi < rawBlocks.length; bi++) {
                var blockStr = rawBlocks[bi].replace(/^\s+|\s+$/g, '');
                var lines = [];
                if (blockStr) {
                    var splitLines = blockStr.split(/\n+/);
                    for (var li = 0; li < splitLines.length; li++) {
                        var ln = textOf(splitLines[li]);
                        if (ln) lines.push(ln);
                    }
                }

                var weekLineIdx = -1;
                var weekLineRest = '';
                var domWeeksText = '';
                for (var wi = 0; wi < lines.length; wi++) {
                    var ext = extractWeeksFromDomLine(lines[wi]);
                    if (ext.weeksText) {
                        weekLineIdx = wi;
                        domWeeksText = ext.weeksText;
                        weekLineRest = ext.rest;
                        break;
                    }
                }

                var domName = courseNameOf(cell.anchorName);
                if (!domName && lines.length && weekLineIdx !== 0) {
                    domName = courseNameOf(lines[0]);
                } else if (!domName && weekLineIdx === 0 && weekLineRest) {
                    domName = courseNameOf(weekLineRest);
                }
                if (!domName) {
                    noNameRows++;
                    continue;
                }

                var beforeDomDropped = droppedWeeks;
                var domWeeks = weeksOf(domWeeksText);
                if (!domWeeks.length) {
                    if (droppedWeeks > beforeDomDropped) outOfRangeWeekRows++;
                    else {
                        noWeekRows++;
                        recordWeekSample(domWeeksText || (lines.length ? lines.join(' ') : ''));
                    }
                    continue;
                }

                var domTeacher = teacherOf(cell.anchorTeacher);
                if (!domTeacher) {
                    if (weekLineIdx === 1 && weekLineRest && weekLineRest !== domName) {
                        domTeacher = teacherOf(weekLineRest);
                    } else if (lines.length > 1 && weekLineIdx !== 1 && lines[1] !== domName) {
                        domTeacher = teacherOf(lines[1]);
                    } else if (weekLineIdx > 0 && weekLineRest && weekLineRest !== domName) {
                        domTeacher = teacherOf(weekLineRest);
                    }
                }

                var domLocation = locationOf(cell.anchorPosition);
                if (domLocation === null) {
                    if (weekLineIdx >= 0 && weekLineIdx + 1 < lines.length) {
                        domLocation = locationOf(lines[weekLineIdx + 1]);
                    }
                    if (domLocation === null) {
                        for (var lj = 0; lj < lines.length; lj++) {
                            if (lj === weekLineIdx) continue;
                            if (lines[lj] === domName) continue;
                            if (domTeacher && lines[lj].indexOf(domTeacher) >= 0) continue;
                            if (lj === 1 && weekLineIdx !== 1 && teacherOf(lines[lj])) continue;
                            var candidateLoc = locationOf(lines[lj]);
                            if (candidateLoc !== null) {
                                domLocation = candidateLoc;
                                break;
                            }
                        }
                    }
                }

                addEntry(domDay, domStart, domEnd, domName, domTeacher, domLocation, domWeeks);
            }
        }
    } else {
        for (var r = 0; r < rows.length; r++) {
            var row = rows[r] || {};
            var name = courseNameOf(row.kcmc);
            if (!name) { noNameRows++; continue; }
            var day = intOf(row.xingqi);
            if (!(day >= 1 && day <= 7)) { badDayRows++; continue; }
            var section = intOf(row.djc);
            if (!(section >= 1 && section <= MAX_PERIOD)) { badPeriodRows++; continue; }

            var beforeDropped = droppedWeeks;
            var wkRes = parseRowWeeks(row);
            if (!wkRes.weeks.length) {
                if (droppedWeeks > beforeDropped) outOfRangeWeekRows++;
                else {
                    noWeekRows++;
                    recordWeekSample(wkRes.rawText);
                }
                continue;
            }

            var teacher = teacherOf(row.tmc);
            var location = locationOf(row.croommc);
            addEntry(day, section, section, name, teacher, location, wkRes.weeks);
        }
    }

    if (!groupOrder.length) {
        throw new Error('没有查询到有效课程：请确认已在教务系统切到已排课的学期并重试');
    }

    // ---------- 同课不同教师绝不合并；先按周合并节次，再按节次签名归并周次 ----------

    var byCourse = {};
    var courseOrder = [];
    var blockSeen = {};
    var maxWeek = 0;
    var maxPeriod = 0;

    for (var g = 0; g < groupOrder.length; g++) {
        var group = groupMap[groupOrder[g]];
        var sortedWeeks = [];
        for (var wkKey in group.weeksMap) {
            if (hasOwn(group.weeksMap, wkKey)) sortedWeeks.push(parseInt(wkKey, 10));
        }
        sortedWeeks.sort(function (a, b) { return a - b; });

        var sigMap = {};
        var sigOrder = [];
        for (var sw = 0; sw < sortedWeeks.length; sw++) {
            var weekNum = sortedWeeks[sw];
            var parts = group.weeksMap[weekNum];
            parts.sort(function (a, b) { return (a.start - b.start) || (a.end - b.end); });
            var mergedParts = [];
            var cur = { start: parts[0].start, end: parts[0].end };
            for (var p = 1; p < parts.length; p++) {
                if (cur.end + 1 >= parts[p].start) {
                    cur.end = Math.max(cur.end, parts[p].end);
                } else {
                    mergedParts.push(cur);
                    cur = { start: parts[p].start, end: parts[p].end };
                }
            }
            mergedParts.push(cur);

            var sigParts = [];
            for (var mp = 0; mp < mergedParts.length; mp++) {
                sigParts.push(mergedParts[mp].start + '-' + mergedParts[mp].end);
            }
            var sig = sigParts.join('|');
            if (!hasOwn(sigMap, sig)) {
                sigMap[sig] = { sections: mergedParts, weeks: [] };
                sigOrder.push(sig);
            }
            sigMap[sig].weeks.push(weekNum);
        }

        var cKey = group.name + KEY_SEP + (group.teacher || '');
        if (!hasOwn(byCourse, cKey)) {
            byCourse[cKey] = { name: group.name, teacher: group.teacher, note: null, blocks: [] };
            courseOrder.push(cKey);
        }

        for (var so = 0; so < sigOrder.length; so++) {
            var secGroup = sigMap[sigOrder[so]];
            var runs = runsOf(secGroup.weeks);
            for (var si = 0; si < secGroup.sections.length; si++) {
                var sec = secGroup.sections[si];
                if (sec.end > maxPeriod) maxPeriod = sec.end;
                for (var ri = 0; ri < runs.length; ri++) {
                    var run = runs[ri];
                    if (run.end > maxWeek) maxWeek = run.end;
                    var blockKey = cKey + KEY_SEP + [
                        group.day, sec.start, sec.end, run.start, run.end,
                        run.weekType, group.location === null ? '' : group.location
                    ].join(KEY_SEP);
                    if (hasOwn(blockSeen, blockKey)) continue;
                    blockSeen[blockKey] = true;
                    byCourse[cKey].blocks.push({
                        dayOfWeek: group.day,
                        startPeriod: sec.start,
                        endPeriod: sec.end,
                        startWeek: run.start,
                        endWeek: run.end,
                        weekType: run.weekType,
                        location: group.location
                    });
                }
            }
        }
    }

    var courses = [];
    for (var co = 0; co < courseOrder.length; co++) {
        var cObj = byCourse[courseOrder[co]];
        cObj.blocks.sort(function (a, b) {
            return (a.dayOfWeek - b.dayOfWeek) ||
                (a.startPeriod - b.startPeriod) ||
                (a.endPeriod - b.endPeriod) ||
                (a.startWeek - b.startWeek) ||
                (a.endWeek - b.endWeek) ||
                compareText(a.location, b.location);
        });
        courses.push(cObj);
    }

    courses.sort(function (a, b) {
        var ba = a.blocks[0];
        var bb = b.blocks[0];
        return (ba.dayOfWeek - bb.dayOfWeek) ||
            (ba.startPeriod - bb.startPeriod) ||
            compareText(a.name, b.name) ||
            (ba.startWeek - bb.startWeek) ||
            compareText(a.teacher, b.teacher);
    });

    // ---------- 节次时间 ----------

    var apiSlotRes = parseSlotList(jcsjszList);
    var domSlotRes = parseSlotList(domTimeSlots);
    var periodTimes = null;
    var usedSlotSource = 'none';
    if (apiSlotRes.slots) {
        periodTimes = copySlots(apiSlotRes.slots);
        usedSlotSource = 'api';
    } else if (domSlotRes.slots) {
        periodTimes = copySlots(domSlotRes.slots);
        usedSlotSource = 'dom';
    }

    var omittedPeriodTimes = false;
    var usedBuiltinBase = false;
    var fromBuiltin = [];
    var bySequence = [];
    var uncoveredFrom = 0;

    if (periodTimes === null) {
        if (maxPeriod <= DEFAULT_PERIOD_TIMES.length) {
            omittedPeriodTimes = true;
        } else {
            periodTimes = copySlots(DEFAULT_PERIOD_TIMES);
            usedBuiltinBase = true;
        }
    }

    if (periodTimes !== null && maxPeriod > periodTimes.length) {
        for (var px = periodTimes.length + 1; px <= maxPeriod; px++) {
            var prevEnd = minutesOf(periodTimes[periodTimes.length - 1].end);
            var defSlot = px <= DEFAULT_PERIOD_TIMES.length ? DEFAULT_PERIOD_TIMES[px - 1] : null;
            if (defSlot && minutesOf(defSlot.start) >= prevEnd) {
                periodTimes.push({ periodIndex: px, start: defSlot.start, end: defSlot.end });
                fromBuiltin.push(px);
            } else {
                var nextStart = prevEnd + EXTEND_BREAK_MINUTES;
                var nextEnd = nextStart + EXTEND_CLASS_MINUTES;
                if (nextEnd > 23 * 60 + 59) {
                    uncoveredFrom = px;
                    break;
                }
                periodTimes.push({
                    periodIndex: px,
                    start: hhmmOf(nextStart),
                    end: hhmmOf(nextEnd)
                });
                bySequence.push(px);
            }
        }
    }

    // ---------- 开学日与总周数 ----------

    var info = parseTermCode(term.code);
    var nowDate = dateOf(data.now) || new Date();
    var anchor = info ? anchorOf(info) : nowDate;
    var ruleText = info
        ? (info.semester === 2 ? '2 月 20 日之后的第一个周一'
            : (info.semester === 3 ? '7 月 1 日之后的第一个周一' : '9 月 1 日之后的第一个周一'))
        : '当前日期所在周的周一';

    var minEntry = null;
    var maxZc = 0;
    var invalidCalDates = 0;
    for (var z = 0; z < zclist.length; z++) {
        var wItem = zclist[z] || {};
        var zcNum = intOf(wItem.zc);
        if (zcNum && zcNum > maxZc) maxZc = zcNum;
        if (!zcNum || zcNum < 1 || zcNum > MAX_WEEK) continue;
        var hasMinrq = !!textOf(wItem.minrq);
        var dVal = dateOf(wItem.minrq);
        if (!dVal) {
            if (hasMinrq) invalidCalDates++;
            continue;
        }
        if (!minEntry || zcNum < minEntry.zc) {
            minEntry = { zc: zcNum, date: dVal };
        }
    }

    var candidateDate = null;
    var backCalcWeek = 0;
    if (minEntry) {
        if (minEntry.zc === 1) {
            candidateDate = minEntry.date;
        } else {
            candidateDate = new Date(Date.UTC(
                minEntry.date.getUTCFullYear(),
                minEntry.date.getUTCMonth(),
                minEntry.date.getUTCDate() - (minEntry.zc - 1) * 7
            ));
            backCalcWeek = minEntry.zc;
        }
    }

    var calendarDay = null;
    var alignedMonday = false;
    var rejectedDay = '';
    if (candidateDate) {
        var monDate = mondayOnOrBefore(candidateDate);
        var plausible = info
            ? Math.abs(daysBetween(monDate, anchor)) <= CALENDAR_TOLERANCE_DAYS
            : Math.abs(monDate.getUTCFullYear() - nowDate.getUTCFullYear()) <= 1;
        if (plausible) {
            calendarDay = monDate;
            if (candidateDate.getUTCDay() !== 1) alignedMonday = true;
        } else {
            rejectedDay = isoOf(candidateDate);
        }
    }

    var calendarTotal = rejectedDay ? 0 : maxZc;
    var firstDay = calendarDay
        ? isoOf(calendarDay)
        : isoOf(info ? firstMondayOnOrAfter(anchor) : mondayOnOrBefore(nowDate));

    var totalWeeks = calendarTotal > 0 ? calendarTotal : MIN_TOTAL_WEEKS;
    var clamped = totalWeeks > MAX_WEEK;
    if (clamped) totalWeeks = MAX_WEEK;
    var raised = maxWeek > totalWeeks;
    if (raised) totalWeeks = maxWeek;

    var termText = textOf(term.text);
    var termNameEmpty = !termText;
    var termName = termText || (info ? termNameOf(info) : (SCHOOL_NAME + ' ' + firstDay.substring(0, 4) + '课表'));

    // ---------- 提醒 ----------

    var shownTerm = shortName(termName);
    if (textOf(term.source) === 'first') {
        warn('教务系统未标记当前学期，已默认导入列表第 1 项（' + shownTerm + '），请在学期管理里核对');
    } else {
        warn('只导入了当前选中的学期（' + shownTerm + '）；如需其他学期，请在教务页面切换后再提取');
    }
    if (termNameEmpty) {
        warn('教务系统没有给出学期名称，已写成「' + shownTerm + '」，可在学期管理里修改');
    }
    if (data.campusFallback) {
        var cLabel = shortName(textOf(data.campusName) || '默认校区');
        warn('学校有多个校区且开学日期或节次时间不同，未选定具体校区，已暂按「' + cLabel + '」导入，请在学期管理里核对');
    }
    if (mode === 'dom') {
        warn('课表列表未返回有效数据，已改从页面课表读取（请核对课程周次与教室是否完整）');
    }

    if (invalidCalDates > 0) {
        warn('教务校历里有 ' + invalidCalDates + ' 条日期格式无效，已忽略');
    }
    if (!calendarDay) {
        if (rejectedDay) {
            warn('教务校历给出的开学日期（' + rejectedDay + '）与当前学期不符，已忽略；第 1 周按「' +
                ruleText + '」推算为 ' + firstDay + '，请在学期管理里核对');
        } else {
            warn('教务系统没有给出开学日期，第 1 周按「' + ruleText + '」推算为 ' +
                firstDay + '，请在学期管理里核对成学校实际开学日');
        }
    } else if (backCalcWeek) {
        warn('教务校历缺少第 1 周日期，已按第 ' + backCalcWeek + ' 周的日期倒推为 ' +
            firstDay + '，请在学期管理里核对成学校实际开学日');
    } else if (alignedMonday) {
        warn('教务校历第 1 周开始日期不是周一，已对齐到该周周一（' + firstDay + '），请在学期管理里核对');
    }

    if (clamped) {
        warn('教务校历的总周数（' + calendarTotal + ' 周）超过 ' + MAX_WEEK + ' 周，已按 ' + MAX_WEEK + ' 周导入，请在学期管理里核对');
    } else if (raised && calendarTotal > 0) {
        warn('教务校历写的一学期是 ' + calendarTotal + ' 周，课表里有第 ' + maxWeek + ' 周的课，已抬高到 ' +
            totalWeeks + ' 周导入，请在学期管理里核对');
    } else if (raised) {
        warn('课表里有第 ' + maxWeek + ' 周的课，超过 ' + MIN_TOTAL_WEEKS + ' 周，学期总周数已抬高到 ' +
            totalWeeks + ' 周，请在学期管理里核对');
    } else if (calendarTotal > 0) {
        warn('学期总周数取自教务校历（' + totalWeeks + ' 周），如与实际不符可在学期管理里修改');
    } else {
        warn('教务系统没有给出学期总周数，已按 ' + MIN_TOTAL_WEEKS + ' 周导入（课表最晚到第 ' +
            maxWeek + ' 周），请在学期管理里核对');
    }

    if (apiSlotRes.rejected) {
        warn('教务系统给出的节次时间存在错误或重叠，未能采用');
    }
    if (domSlotRes.rejected && usedSlotSource !== 'api') {
        warn('页面节次时间列存在错误或重叠，未能采用');
    }
    if (omittedPeriodTimes) {
        warn('教务系统没有给出可用的节次时间，将使用空课默认 12 节节次时间，请在学期管理里核对');
    } else if (usedBuiltinBase) {
        warn('教务系统没有给出可用的节次时间，且课表排到第 ' + maxPeriod + ' 节，已按内置 12 节为基础顺推补齐，请在学期管理里核对');
    }
    if (fromBuiltin.length || bySequence.length) {
        var fillTexts = [];
        if (fromBuiltin.length) fillTexts.push(sectionsText(fromBuiltin) + '沿用内置节次时间');
        if (bySequence.length) {
            fillTexts.push(sectionsText(bySequence) + '按课间 ' + EXTEND_BREAK_MINUTES + ' 分钟、每节 ' + EXTEND_CLASS_MINUTES + ' 分钟顺推');
        }
        var filledAll = fromBuiltin.concat(bySequence).sort(function (a, b) { return a - b; });
        warn('课表用到了' + sectionsText(filledAll) + '，现有节次时间未覆盖，已补齐：' + fillTexts.join('，') + '，请在学期管理里核对');
    }
    if (uncoveredFrom) {
        warn('课表用到了第 ' + uncoveredFrom + ' 节及以后，顺推时间已超过当天 23:59，这些节次未补时间（课程已导入），请在学期管理里补上');
    }

    if (droppedWeeks > 0) {
        warn('有 ' + droppedWeeks + ' 个周次超出第 1 至 ' + MAX_WEEK + ' 周范围，已忽略');
    }
    if (periodInWeeks > 0) {
        warn('周次中有 ' + periodInWeeks + ' 处混入节次文字（例如「' + shortName(periodSample) + '」），已摘除，请核对');
    }
    if (serialGroups > 0) {
        warn('周次中有 ' + serialGroups + ' 处纯数字括号序号（例如「' + shortName(serialSample) + '」），已忽略，请核对');
    }
    if (noteGroups > 0) {
        warn('周次中有 ' + noteGroups + ' 处括号备注（例如「' + shortName(noteSample) + '」）未计入周次，请核对');
    }
    if (orphanMarks > 0) {
        warn('有 ' + orphanMarks + ' 处单双周标记缺少对应周次，已忽略，请核对');
    }
    if (ambiguousMarks > 0) {
        warn('有 ' + ambiguousMarks + ' 处单双周标记存在冲突（例如「' + shortName(ambiguousSample) + '」），已按不过滤处理，请核对');
    }
    if (reversedRanges > 0) {
        warn('有 ' + reversedRanges + ' 处周次起止写反，已按从小到大调整，请核对');
    }

    if (noNameRows > 0) {
        warn('有 ' + noNameRows + ' 条排课缺少课程名称，已跳过');
    }
    if (badDayRows > 0) {
        warn('有 ' + badDayRows + ' 条排课的星期不在周一至周日之内，已跳过');
    }
    if (badPeriodRows > 0) {
        warn('有 ' + badPeriodRows + ' 条排课的节次超出范围或无法识别，已跳过');
    }
    if (noWeekRows > 0) {
        var sampleTip = weekSamples.length ? '（例如「' + weekSamples.join('」「') + '」）' : '';
        warn('有 ' + noWeekRows + ' 条排课缺少有效周次' + sampleTip + '，已跳过');
    }
    if (outOfRangeWeekRows > 0) {
        warn('有 ' + outOfRangeWeekRows + ' 条排课的全部周次都超出第 1 至 ' + MAX_WEEK + ' 周，已跳过');
    }

    var noTeacher = [];
    var noLocation = [];
    for (var q = 0; q < courses.length; q++) {
        var course = courses[q];
        if (!course.teacher) noTeacher.push(course.name);
        for (var b = 0; b < course.blocks.length; b++) {
            if (course.blocks[b].location === null) {
                noLocation.push(course.name);
                break;
            }
        }
    }
    if (noTeacher.length) {
        warn('有 ' + noTeacher.length + ' 门课没有教师信息（' + examplesOf(noTeacher) + '），可在「编辑课程」里补充');
    }
    if (noLocation.length) {
        warn('有 ' + noLocation.length + ' 门课没有教室信息（' + examplesOf(noLocation) + '），可在「编辑课程」里补充');
    }

    var termPayload = {
        name: termName,
        firstDay: firstDay,
        totalWeeks: totalWeeks
    };
    if (periodTimes !== null) {
        termPayload.periodTimes = periodTimes;
    }
    termPayload.courses = courses;

    return JSON.stringify({
        specVersion: 1,
        kind: 'schedule',
        ocrAssisted: false,
        warnings: warningsOut(),
        terms: [termPayload]
    });
})()
