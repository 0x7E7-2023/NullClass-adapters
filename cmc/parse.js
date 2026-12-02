(function () {
    // 成都医学院教务适配器（乘方教务，jwweb.cmc.edu.cn）—— 第二步：教务原始数据转为空课课表数据。
    //
    // 移植自 shiguang_warehouse 的 CMC/cmc_01.js
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，作者 linlinli000）
    //   上游快照 30a1a15（2026-12-01），本校脚本最后一次修改 5bd3e09（2026-10-08）
    // 模板：同平台已审计的 lit / nenu。
    //
    // 移植改动：
    //   1. 纯 ES5 转换函数，不碰页面也不发网络请求，可在 Rhino 1.8.0 解释模式运行。
    //   2. 任选课标签：按 tasks 映射 kcrwdm；xdfsmc === '任选' 时按 kcflmc 含「艺术」-> (艺术)、
    //      kcdlmc 含「通识」-> (通识)、kcdlmc 含「专业」-> (专业) 拼到课名后（原课名已含对应后缀时不重复拼）。
    //   3. 教师与地点清洗：cleanTeacherName 剥离 [...] 备注、按逗号拆分去重并过滤占位词（未知/待定/暂无/无/未指定等），
    //      全为空置 null 并汇总提醒；jxcdmc2 按逗号拆「教室-周次」（空教室名如 -3 归「不用场地」，畸形项跳过并计数），
    //      未覆盖的 zc 周次用主地点补齐并提醒；无 jxcdmc2 时主地点先过滤占位词再判 bapjxcd === '1' 记「不用场地」，其余置 null。
    //   4. 节次时间校验与 H3 补齐：忽略非编号休息行（如 0 / 午休），校验 00:00~23:59、start < end、prevEnd <= curStart、
    //      无冲突且从 1 连续；有效时输出 periodTimes（超长按 H3 顺推补齐并提醒，越 23:59 截停）；失效或缺失时提醒，
    //      且 maxPeriod <= 12 时省略 periodTimes，maxPeriod > 12 时按内置 12 节表 H3 顺推补齐；行自带 qssj/jssj 不一致时提醒。
    //   5. 周次、开学日与总周数：支持逗号/顿号/区间/单双前缀后缀/裸单双/整串末尾单双/共 N 周，超 30 周丢弃并提醒；
    //      firstDay 取 dates 中 xqmc === '1' 优先或最早 rq 回退到周一并校验合理性，不合理/缺失/startDateFailed 时按学期锚点推算周一；
    //      总周数默认 20，课表更晚抬高至最多 30；同课合并保留不同教师不合并；动态原文经 shortName 截到 20 字，warn 满 20 条准确计数 N = total - 19。
    var data = JSON.parse(typeof __ncInput === 'undefined' ? '{}' : __ncInput);
    var term = data.term || {};
    var rows = Array.isArray(data.rows) ? data.rows : [];
    var rawTasks = Array.isArray(data.tasks) ? data.tasks : [];

    var MAX_WEEK = 30;
    var MAX_PERIOD = 20;
    var SCHOOL_NAME = '成都医学院';
    var SCHOOL_TOTAL_WEEKS = 20;
    var MAX_WARNINGS = 20;
    var MAX_WARNING_TEXT = 200;
    var NAME_TEXT_LIMIT = 20;
    var EXTEND_BREAK_MINUTES = 5;
    var EXTEND_CLASS_MINUTES = 45;
    var DAY_END_MINUTES = 23 * 60 + 59;

    var BUILTIN_PERIOD_TIMES = [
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

    var KIND_ANCHOR = {
        first: { month: 9, day: 1 },
        second: { month: 2, day: 20 },
        third: { month: 7, day: 1 }
    };

    function has(dict, key) {
        return Object.prototype.hasOwnProperty.call(dict, key);
    }

    function text(value) {
        if (value === null || value === undefined) return '';
        return String(value).replace(/[\u00a0\u3000\s]+/g, ' ').replace(/^\s+|\s+$/g, '');
    }

    function clipText(value, max) {
        var line = String(value);
        if (line.length <= max) return line;
        var head = line.substring(0, max - 1);
        var last = head.charCodeAt(head.length - 1);
        if (last >= 0xD800 && last <= 0xDBFF) head = head.substring(0, head.length - 1);
        return head + '…';
    }

    function shortName(name) {
        return clipText(text(name), NAME_TEXT_LIMIT);
    }

    function countKeys(dict) {
        var n = 0;
        for (var key in dict) {
            if (has(dict, key)) n++;
        }
        return n;
    }

    function addSample(list, value) {
        if (list.length < 3 && list.indexOf(value) < 0) list.push(value);
    }

    function sampleText(list) {
        var out = [];
        for (var i = 0; i < list.length && i < 3; i++) {
            out.push(shortName(list[i]));
        }
        return out.join('、');
    }

    function intOf(value) {
        var s = text(value);
        if (!/^-?\d+$/.test(s)) return null;
        var n = parseInt(s, 10);
        return isNaN(n) ? null : n;
    }

    function pad2(n) {
        return (n < 10 ? '0' : '') + n;
    }

    function isoOf(date) {
        return date.getUTCFullYear() + '-' + pad2(date.getUTCMonth() + 1) + '-' + pad2(date.getUTCDate());
    }

    function isoOfAny(value) {
        var m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(text(value));
        if (!m) return null;
        var y = parseInt(m[1], 10);
        var mon = parseInt(m[2], 10);
        var day = parseInt(m[3], 10);
        if (y < 2000 || y > 2100 || mon < 1 || mon > 12 || day < 1 || day > 31) return null;
        var d = new Date(Date.UTC(y, mon - 1, day));
        if (isNaN(d.getTime())) return null;
        if (d.getUTCFullYear() !== y || d.getUTCMonth() !== mon - 1 || d.getUTCDate() !== day) return null;
        return y + '-' + pad2(mon) + '-' + pad2(day);
    }

    function weekStartOf(iso) {
        if (!iso) return null;
        var date = new Date(Date.UTC(
            parseInt(iso.substring(0, 4), 10),
            parseInt(iso.substring(5, 7), 10) - 1,
            parseInt(iso.substring(8, 10), 10)
        ));
        var back = (date.getUTCDay() + 6) % 7;
        return isoOf(new Date(date.getTime() - back * 86400000));
    }

    function localTodayIso() {
        var now = new Date();
        return now.getFullYear() + '-' + pad2(now.getMonth() + 1) + '-' + pad2(now.getDate());
    }

    function minutesOf(hhmm) {
        return parseInt(hhmm.substring(0, 2), 10) * 60 + parseInt(hhmm.substring(3, 5), 10);
    }

    function hhmmOf(total) {
        return pad2(Math.floor(total / 60)) + ':' + pad2(total % 60);
    }

    function timeOf(value) {
        var m = /^([01]?[0-9]|2[0-3]):([0-5][0-9])(?::[0-5][0-9])?$/.exec(text(value));
        if (!m) return null;
        return (m[1].length < 2 ? '0' + m[1] : m[1]) + ':' + m[2];
    }

    function isPlaceholder(value) {
        var s = text(value);
        if (!s) return false;
        return /^<?(未知|待定|暂无|无|未指定|未安排|待安排|未分配|待分配)>?(?:上课)?(?:教师|老师|教室|地点|场地|课程)?$/.test(s);
    }

    function rowsIn(value) {
        if (Array.isArray(value)) return value;
        if (!value || typeof value !== 'object') return [];
        var keys = ['rows', 'datas', 'data', 'list', 'items', 'kbList'];
        var i;
        for (i = 0; i < keys.length; i++) {
            var known = rowsIn(value[keys[i]]);
            if (known.length) return known;
        }
        for (var key in value) {
            if (!has(value, key)) continue;
            var found = rowsIn(value[key]);
            if (found.length) return found;
        }
        return [];
    }

    // ---------- warnings（上限 20 条，第 21 条起在第 20 条写「另有 N 条…」，N = total - 19） ----------
    var allWarnings = [];

    function warn(message) {
        var line = text(message);
        if (!line) return;
        allWarnings.push(clipText(line, MAX_WARNING_TEXT));
    }

    function warningsOut() {
        if (allWarnings.length <= MAX_WARNINGS) return allWarnings.slice(0);
        var shown = allWarnings.slice(0, MAX_WARNINGS - 1);
        shown.push('另有 ' + (allWarnings.length - (MAX_WARNINGS - 1)) + ' 条核对提示超出上限未显示，请对照教务系统核对');
        return shown;
    }

    // ---------- 学期名与学期序号 ----------
    var TERM_LABEL = text(term.label);
    var TERM_CODE_PARTS = /^([0-9]{4})([0-9]{2})$/.exec(text(term.code));
    var TERM_SUFFIX = { first: '第一学期', second: '第二学期', third: '短学期' };
    var termGuessed = false;

    function kindOfLabel(label) {
        if (label.indexOf('第二学期') >= 0 || label.indexOf('春') >= 0) return 'second';
        if (label.indexOf('第一学期') >= 0 || label.indexOf('秋') >= 0) return 'first';
        if (label.indexOf('短学期') >= 0 || label.indexOf('夏') >= 0 || label.indexOf('第三学期') >= 0) return 'third';
        return '';
    }

    function kindOfCode() {
        if (!TERM_CODE_PARTS) return '';
        if (TERM_CODE_PARTS[2] === '01') return 'first';
        if (TERM_CODE_PARTS[2] === '02') return 'second';
        if (TERM_CODE_PARTS[2] === '03') return 'third';
        return '';
    }

    function yearOfLabel(label) {
        var m = /(20[0-9]{2})/.exec(label);
        return m ? parseInt(m[1], 10) : 0;
    }

    function guessFromToday() {
        var iso = isoOfAny(data.today) || localTodayIso();
        var year = parseInt(iso.substring(0, 4), 10);
        var month = parseInt(iso.substring(5, 7), 10);
        if (month >= 8) return { kind: 'first', year: year };
        if (month <= 1) return { kind: 'first', year: year - 1 };
        return { kind: 'second', year: year - 1 };
    }

    var TERM_KIND = kindOfLabel(TERM_LABEL) || kindOfCode();
    var TERM_YEAR = yearOfLabel(TERM_LABEL) || (TERM_CODE_PARTS ? parseInt(TERM_CODE_PARTS[1], 10) : 0);
    if (!TERM_KIND || !TERM_YEAR) {
        var guessedTerm = guessFromToday();
        if (!TERM_KIND) TERM_KIND = guessedTerm.kind;
        if (!TERM_YEAR) TERM_YEAR = guessedTerm.year;
        termGuessed = true;
    }

    function termName() {
        if (TERM_LABEL.length <= 40 && (TERM_LABEL.indexOf('学年') >= 0 || /20[0-9]{2}/.test(TERM_LABEL))) return TERM_LABEL;
        if (termGuessed) return SCHOOL_NAME + ' 学年学期';
        return TERM_YEAR + '-' + (TERM_YEAR + 1) + '学年' + TERM_SUFFIX[TERM_KIND];
    }

    function estimateStart(todayIso) {
        if (termGuessed) {
            return { iso: weekStartOf(todayIso) || todayIso, rule: '提取当天所在周的周一' };
        }
        var kind = TERM_KIND;
        var anchor = KIND_ANCHOR[kind];
        var anchorIso = isoOf(new Date(Date.UTC(TERM_YEAR + (kind === 'first' ? 0 : 1), anchor.month - 1, anchor.day)));
        return { iso: weekStartOf(anchorIso), rule: anchor.month + ' 月 ' + anchor.day + ' 日所在周的周一' };
    }

    function plausibleStart(iso) {
        if (termGuessed || !TERM_YEAR) return true;
        var anchor = KIND_ANCHOR[TERM_KIND];
        var anchorYear = TERM_KIND === 'first' ? TERM_YEAR : TERM_YEAR + 1;
        var target = Date.UTC(anchorYear, anchor.month - 1, anchor.day);
        var value = Date.UTC(
            parseInt(iso.substring(0, 4), 10),
            parseInt(iso.substring(5, 7), 10) - 1,
            parseInt(iso.substring(8, 10), 10)
        );
        if (isNaN(target) || isNaN(value)) return true;
        return Math.abs(value - target) <= 45 * 86400000;
    }

    function startFromDates(value) {
        var list = rowsIn(value);
        var mondayIso = null;
        var earliestIso = null;
        var i;
        for (i = 0; i < list.length; i++) {
            var item = list[i] || {};
            var rqIso = isoOfAny(item.rq);
            if (!rqIso) continue;
            if (!earliestIso || rqIso < earliestIso) earliestIso = rqIso;
            var weekday = text(item.xqmc);
            if (!mondayIso && (weekday === '1' || weekday === '周一' || weekday === '一')) {
                mondayIso = rqIso;
            }
        }
        var picked = mondayIso || earliestIso;
        if (!picked) return { iso: null, alignedFrom: null, rejected: null };
        var monday = weekStartOf(picked);
        if (!plausibleStart(monday)) {
            return { iso: null, alignedFrom: null, rejected: picked };
        }
        return { iso: monday, alignedFrom: monday !== picked ? picked : null, rejected: null };
    }

    // ---------- 任选课映射 ----------
    function resolveElectiveTag(task) {
        if (!task || text(task.xdfsmc) !== '任选') return '';
        var fl = text(task.kcflmc);
        var dl = text(task.kcdlmc);
        if (fl.indexOf('艺术') >= 0) return '艺术';
        if (dl.indexOf('通识') >= 0) return '通识';
        if (dl.indexOf('专业') >= 0) return '专业';
        return '';
    }

    var taskMap = {};
    for (var ti = 0; ti < rawTasks.length; ti++) {
        var taskItem = rawTasks[ti] || {};
        var taskKey = text(taskItem.kcrwdm);
        if (!taskKey) continue;
        var tag = resolveElectiveTag(taskItem);
        if (tag) taskMap['k' + taskKey] = tag;
    }

    function courseNameWithTag(rawName, kcrwdm) {
        var base = text(rawName);
        if (!base) return '';
        var dm = text(kcrwdm);
        var tag = dm ? taskMap['k' + dm] : '';
        if (!tag) return base;
        if (base.indexOf('(' + tag + ')') >= 0 || base.indexOf('（' + tag + '）') >= 0) return base;
        return base + '(' + tag + ')';
    }

    // ---------- 周次 ----------
    var droppedWeeks = 0;
    var orphanMarkers = 0;
    var serialGroups = 0;
    var noteGroups = 0;
    var noteSample = '';
    var bothMarks = 0;

    function fullWidthToHalf(source) {
        return source
            .replace(/[０-９]/g, function (ch) {
                return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0);
            })
            .replace(/（/g, '(')
            .replace(/）/g, ')')
            .replace(/[，、；;]/g, ',')
            .replace(/[～~—－–至]/g, '-');
    }

    function weeksOf(source) {
        var cleaned = text(source);
        if (!cleaned) return [];
        cleaned = cleaned.replace(/共\s*[0-9]+\s*周?/g, '');
        cleaned = cleaned.replace(/\s*[-～－−–—~至到]\s*/g, '-');
        cleaned = fullWidthToHalf(cleaned);

        // 整串末尾单双周标记全局生效（如 "1-9,11-16(单周)"）
        var globalMark = '';
        var trailingAll = /^([0-9\s,-]+)\((单|双)周?\)$/.exec(text(cleaned));
        if (trailingAll) {
            globalMark = trailingAll[2];
            cleaned = trailingAll[1];
        }

        // 裸前置与括号前置/后缀单双周标记归属
        cleaned = cleaned.replace(/(^|,)\s*([单双])\s+(?=(?:第\s*)?[0-9])/g, '$1$2');
        cleaned = cleaned.replace(/\(([单双])(?:周)?\)\s*(?=(?:第\s*)?[0-9])/g, function (all, mark, offset, whole) {
            var before = whole.substring(0, offset);
            if (!/[0-9周]\s*$/.test(before)) return mark;
            var prevSeg = before.replace(/\s+$/, '').split(/[,]+/).pop();
            if (/^(?:第)?\(?[单双]/.test(text(prevSeg))) return ',' + mark;
            return all;
        });
        cleaned = cleaned.replace(/([0-9])\s*周?\s*\(([单双])(?:周)?\)/g, function (all, digit, mark, offset, whole) {
            var glue = /^\s*(?:第\s*)?[0-9]/.test(whole.substring(offset + all.length)) ? ',' : '';
            return digit + mark + glue;
        });

        cleaned = cleaned.replace(/\(([^()]*)\)/g, function (all, inner) {
            if (/^[0-9\s,-]+$/.test(inner) && /[0-9]/.test(inner)) {
                serialGroups++;
                return ',';
            }
            if (/[^0-9\s,单双周第-]/.test(inner)) {
                noteGroups++;
                if (!noteSample) noteSample = all;
                return ',';
            }
            return ',' + inner + ',';
        });
        cleaned = cleaned.replace(/[()]/g, ',');
        cleaned = cleaned.replace(/周/g, '');
        cleaned = cleaned.replace(/-\s*第\s*/g, '-');

        var tokens = cleaned.replace(/\s+/g, ',').split(/[,]+/);
        var segments = [];
        var i;
        for (i = 0; i < tokens.length; i++) {
            var token = text(tokens[i]);
            if (token) segments.push(token);
        }

        for (i = 0; i < segments.length; i++) {
            if (/[0-9]/.test(segments[i])) continue;
            if (segments[i].indexOf('单') < 0 && segments[i].indexOf('双') < 0) continue;
            var into = -1;
            var near;
            for (near = i - 1; near >= 0; near--) {
                if (/[0-9]/.test(segments[near])) { into = near; break; }
            }
            for (near = i + 1; into < 0 && near < segments.length; near++) {
                if (/[0-9]/.test(segments[near])) { into = near; break; }
            }
            if (into < 0) { orphanMarkers++; continue; }
            segments[into] = segments[into] + segments[i];
            segments[i] = '';
        }

        var seen = {};
        var weeks = [];
        for (i = 0; i < segments.length; i++) {
            var segment = segments[i];
            if (!segment || !/[0-9]/.test(segment)) continue;
            var onlyOdd = segment.indexOf('单') >= 0 || globalMark === '单';
            var onlyEven = segment.indexOf('双') >= 0 || globalMark === '双';
            if (onlyOdd && onlyEven) { bothMarks++; onlyOdd = false; onlyEven = false; }
            var found = segment.match(/[0-9]+(?:[ ]*-[ ]*[0-9]+)?/g) || [];
            for (var f = 0; f < found.length; f++) {
                var bounds = found[f].split('-');
                var start = parseInt(bounds[0], 10);
                var end = bounds.length > 1 ? parseInt(bounds[1], 10) : start;
                if (isNaN(start) || isNaN(end)) continue;
                if (end < start) { var swap = start; start = end; end = swap; }
                for (var week = start; week <= end; week++) {
                    if (onlyOdd && week % 2 === 0) continue;
                    if (onlyEven && week % 2 === 1) continue;
                    if (week < 1 || week > MAX_WEEK) { droppedWeeks++; continue; }
                    if (!seen[week]) { seen[week] = true; weeks.push(week); }
                }
            }
        }
        weeks.sort(function (a, b) { return a - b; });
        return weeks;
    }

    function runsOf(weeks) {
        var runs = [];
        var i = 0;
        while (i < weeks.length) {
            var step = 1;
            if (i + 1 < weeks.length && weeks[i + 1] - weeks[i] === 2) step = 2;
            var j = i;
            while (j + 1 < weeks.length && weeks[j + 1] - weeks[j] === step) j++;
            var run = { start: weeks[i], end: weeks[j], weekType: 'ALL' };
            if (step === 2 && run.start !== run.end) {
                run.weekType = run.start % 2 === 1 ? 'ODD' : 'EVEN';
            }
            runs.push(run);
            i = j + 1;
        }
        return runs;
    }

    function unionWeeks(a, b) {
        var all = a.concat(b);
        var have = {};
        var out = [];
        for (var i = 0; i < all.length; i++) {
            if (have[all[i]]) continue;
            have[all[i]] = true;
            out.push(all[i]);
        }
        return out.sort(function (x, y) { return x - y; });
    }

    // ---------- 教师与地点 ----------
    function cleanTeacherName(raw) {
        var stripped = text(raw).replace(/\[[^\]]*\]/g, '').replace(/【[^】]*】/g, '');
        if (!stripped) return { value: null, hadRaw: false };
        var parts = stripped.split(/[,，、;；]+/);
        var seen = {};
        var names = [];
        var hadNonEmpty = false;
        for (var i = 0; i < parts.length; i++) {
            var p = text(parts[i]);
            if (!p) continue;
            hadNonEmpty = true;
            if (isPlaceholder(p)) continue;
            if (!has(seen, p)) {
                seen[p] = true;
                names.push(p);
            }
        }
        if (!names.length) return { value: null, hadRaw: hadNonEmpty };
        return { value: names.join(','), hadRaw: false };
    }

    function primaryLocation(row) {
        var raw = text(row.jxcdmc);
        if (raw && !isPlaceholder(raw)) return { value: raw, wasPlaceholder: false };
        var wasPh = !!(raw && isPlaceholder(raw));
        if (text(row.bapjxcd) === '1') return { value: '不用场地', wasPlaceholder: false };
        return { value: null, wasPlaceholder: wasPh };
    }

    function venueWeeksOf(source) {
        var out = { venues: [], unreadable: 0 };
        var raw = text(source);
        if (!raw) return out;
        var index = {};
        var pieces = raw.split(/[,，]/);
        for (var i = 0; i < pieces.length; i++) {
            var piece = text(pieces[i]);
            if (!piece) continue;
            var m = /^(.*)-([0-9]+)$/.exec(piece);
            if (!m) { out.unreadable++; continue; }
            var week = parseInt(m[2], 10);
            if (week < 1 || week > MAX_WEEK) { droppedWeeks++; continue; }
            var rawRoom = text(m[1]);
            var room;
            if (!rawRoom) {
                room = '不用场地';
            } else if (isPlaceholder(rawRoom)) {
                room = null;
            } else {
                room = rawRoom;
            }
            var key = 'v' + (room === null ? '__NULL__' : room);
            var at = index[key];
            if (at === undefined) {
                at = out.venues.length;
                index[key] = at;
                out.venues.push({ room: room, weeks: [] });
            }
            out.venues[at].weeks.push(week);
        }
        for (var v = 0; v < out.venues.length; v++) {
            out.venues[v].weeks = unionWeeks(out.venues[v].weeks, []);
        }
        return out;
    }

    function sectionsOf(row) {
        var start = intOf(row.ps);
        var end = intOf(row.pe);
        if (start === null || start < 1 || start > MAX_PERIOD) return null;
        if (end === null) return { start: start, end: start, guessed: true };
        if (end > MAX_PERIOD || end < start) return null;
        return { start: start, end: end, guessed: false };
    }

    // ---------- 逐行收集与合并 ----------
    var courses = [];
    var byName = {};
    var missing = { name: 0, day: 0, period: 0, week: 0 };
    var missingTeacherCourses = {};
    var missingTeacherSamples = [];
    var placeholderTeacherCourses = {};
    var placeholderTeacherSamples = [];
    var missingLocationCourses = {};
    var missingLocationSamples = [];
    var placeholderLocationCourses = {};
    var placeholderLocationSamples = [];
    var weekSamples = [];
    var guessedCourses = {};
    var guessedSamples = [];
    var venueMismatchCourses = {};
    var venueMismatchNames = [];
    var malformedVenueCount = 0;
    var malformedVenueCourses = [];
    var timeChecks = [];
    var maxWeek = 0;
    var maxPeriod = 0;

    function courseOf(name, teacher) {
        var bucket = byName['k' + name];
        if (!bucket) { bucket = {}; byName['k' + name] = bucket; }
        var key = 't' + (teacher || '');
        var found = bucket[key];
        if (found) return found;
        found = { name: name, teacher: teacher, blocks: [] };
        bucket[key] = found;
        courses.push(found);
        return found;
    }

    function dropExactDuplicates(list) {
        var ledger = {};
        var out = [];
        for (var i = 0; i < list.length; i++) {
            var entry = list[i];
            var key = 'k' + JSON.stringify([entry.name, entry.teacher, entry.location, entry.day, entry.start, entry.end, entry.weeks]);
            if (has(ledger, key)) continue;
            ledger[key] = true;
            out.push(entry);
        }
        return out;
    }

    function cmpText(a, b) {
        var sa = a || '';
        var sb = b || '';
        return sa < sb ? -1 : (sa > sb ? 1 : 0);
    }

    function sameSlotDay(a, b) {
        return a.name === b.name && a.teacher === b.teacher && a.location === b.location && a.day === b.day;
    }

    function weeksKey(entry) {
        return entry.weeks.join(',');
    }

    function orderStageOne(a, b) {
        return cmpText(a.name, b.name) || cmpText(a.teacher, b.teacher) || cmpText(a.location, b.location) ||
            (a.day - b.day) || cmpText(weeksKey(a), weeksKey(b)) || (a.start - b.start);
    }

    function orderStageTwo(a, b) {
        return cmpText(a.name, b.name) || cmpText(a.teacher, b.teacher) || cmpText(a.location, b.location) ||
            (a.day - b.day) || (a.start - b.start) || (a.end - b.end);
    }

    function mergeStageOne(list) {
        var out = [];
        var current = null;
        for (var i = 0; i < list.length; i++) {
            var next = list[i];
            if (current && sameSlotDay(current, next) && weeksKey(current) === weeksKey(next)) {
                if (next.start <= current.end + 1) {
                    if (next.end > current.end) current.end = next.end;
                    continue;
                }
            }
            if (current) out.push(current);
            current = next;
        }
        if (current) out.push(current);
        return out;
    }

    function mergeStageTwo(list) {
        var out = [];
        var current = null;
        for (var i = 0; i < list.length; i++) {
            var next = list[i];
            if (current && sameSlotDay(current, next) && current.start === next.start && current.end === next.end) {
                current.weeks = unionWeeks(current.weeks, next.weeks);
                continue;
            }
            if (current) out.push(current);
            current = next;
        }
        if (current) out.push(current);
        return out;
    }

    var entries = [];
    for (var r = 0; r < rows.length; r++) {
        var row = rows[r] || {};

        var name = courseNameWithTag(row.kcmc, row.kcrwdm);
        if (!name || isPlaceholder(name)) { missing.name++; continue; }

        var day = intOf(row.xq);
        if (!(day >= 1 && day <= 7)) { missing.day++; continue; }

        var sections = sectionsOf(row);
        if (!sections) { missing.period++; continue; }

        var zcText = text(row.zc);
        var zcWeeks = weeksOf(row.zc);
        var split = venueWeeksOf(row.jxcdmc2);
        if (split.unreadable > 0) {
            malformedVenueCount += split.unreadable;
            addSample(malformedVenueCourses, name);
        }

        var plans = [];
        var mismatch = false;
        var v;
        var w;
        var primaryInfo = primaryLocation(row);

        if (split.venues.length) {
            var inVenues = {};
            var inZc = {};
            for (w = 0; w < zcWeeks.length; w++) inZc[zcWeeks[w]] = true;
            for (v = 0; v < split.venues.length; v++) {
                plans.push({ location: split.venues[v].room, weeks: split.venues[v].weeks, isPh: false });
                for (w = 0; w < split.venues[v].weeks.length; w++) {
                    var vw = split.venues[v].weeks[w];
                    inVenues[vw] = true;
                    if (zcWeeks.length && !inZc[vw]) mismatch = true;
                }
            }
            var extraWeeks = [];
            for (w = 0; w < zcWeeks.length; w++) {
                if (!inVenues[zcWeeks[w]]) extraWeeks.push(zcWeeks[w]);
            }
            if (extraWeeks.length) {
                plans.push({ location: primaryInfo.value, weeks: extraWeeks, isPh: primaryInfo.wasPlaceholder });
                mismatch = true;
            }
            if (zcText && !zcWeeks.length) mismatch = true;
        } else if (zcWeeks.length) {
            plans.push({ location: primaryInfo.value, weeks: zcWeeks, isPh: primaryInfo.wasPlaceholder });
        }

        if (!plans.length) {
            missing.week++;
            if (zcText) addSample(weekSamples, zcText);
            continue;
        }
        if (mismatch) {
            venueMismatchCourses['n' + name] = true;
            addSample(venueMismatchNames, name);
        }

        var teacherRes = cleanTeacherName(row.teaxms);
        var teacher = teacherRes.value;
        if (!teacher) {
            if (teacherRes.hadRaw) {
                placeholderTeacherCourses['n' + name] = true;
                addSample(placeholderTeacherSamples, name);
            } else {
                missingTeacherCourses['n' + name] = true;
                addSample(missingTeacherSamples, name);
            }
        }

        var lackLoc = false;
        var phLoc = false;
        for (v = 0; v < plans.length; v++) {
            if (!plans[v].location) {
                if (plans[v].isPh) phLoc = true;
                else lackLoc = true;
            }
        }
        if (phLoc) {
            placeholderLocationCourses['n' + name] = true;
            addSample(placeholderLocationSamples, name);
        }
        if (lackLoc) {
            missingLocationCourses['n' + name] = true;
            addSample(missingLocationSamples, name);
        }

        if (sections.guessed) {
            guessedCourses['n' + name] = true;
            addSample(guessedSamples, name);
        }

        var rowStart = timeOf(row.qssj);
        var rowEnd = timeOf(row.jssj);
        if (rowStart && rowEnd) {
            timeChecks.push({ name: name, start: sections.start, end: sections.end, from: rowStart, to: rowEnd });
        }

        for (v = 0; v < plans.length; v++) {
            entries.push({
                course: courseOf(name, teacher || null),
                name: name,
                teacher: teacher,
                location: plans[v].location || null,
                day: day,
                start: sections.start,
                end: sections.end,
                weeks: plans[v].weeks
            });
        }
    }

    entries = dropExactDuplicates(entries);
    entries.sort(orderStageOne);
    var merged = mergeStageOne(entries);
    merged.sort(orderStageTwo);
    merged = mergeStageTwo(merged);

    for (var m = 0; m < merged.length; m++) {
        var item = merged[m];
        var runs = runsOf(item.weeks);
        for (var k = 0; k < runs.length; k++) {
            var run = runs[k];
            if (run.end > maxWeek) maxWeek = run.end;
            if (item.end > maxPeriod) maxPeriod = item.end;
            item.course.blocks.push({
                dayOfWeek: item.day,
                startPeriod: item.start,
                endPeriod: item.end,
                startWeek: run.start,
                endWeek: run.end,
                weekType: run.weekType,
                location: item.location || null
            });
        }
    }

    if (!courses.length) {
        throw new Error(
            '这个学期没有解析到任何课程：可能还没排课，也可能登录状态已失效。' +
            '请重新登录、在教务系统里确认能看到课表后再试'
        );
    }

    // ---------- 学期名 / 开学日 / 总周数 ----------
    var name0 = termName();
    var todayIso = isoOfAny(data.today) || localTodayIso();
    var startInfo = startFromDates(data.dates);
    var start;
    if (startInfo.iso) {
        start = { iso: startInfo.iso, source: 'dates', alignedFrom: startInfo.alignedFrom, rejected: null };
    } else {
        var est = estimateStart(todayIso);
        start = { iso: est.iso, source: 'estimated', rule: est.rule, rejected: startInfo.rejected };
    }

    var totalWeeks = SCHOOL_TOTAL_WEEKS;
    var raisedBySchedule = false;
    var clamped = false;
    if (maxWeek > totalWeeks) { totalWeeks = maxWeek; raisedBySchedule = true; }
    if (totalWeeks > MAX_WEEK) { totalWeeks = MAX_WEEK; clamped = true; }
    if (totalWeeks < 1) totalWeeks = SCHOOL_TOTAL_WEEKS;

    // ---------- 节次时间校验与 H3 补齐 ----------
    function sectionsText(list) {
        var spans = [];
        var i = 0;
        while (i < list.length) {
            var j = i;
            while (j + 1 < list.length && list[j + 1] === list[j] + 1) j++;
            spans.push(list[i] === list[j] ? String(list[i]) : list[i] + '~' + list[j]);
            i = j + 1;
        }
        return '第 ' + spans.join('、') + ' 节';
    }

    // 忽略非编号休息行（如 0 号或「午休」），其余编号行逐条校验 00:00~23:59、start < end、无冲突、从 1 连续且 prevEnd <= curStart
    function periodTablesOf(value) {
        var list = rowsIn(value);
        var result = { slots: [], reason: list.length ? 'invalid' : 'none' };
        if (!list.length) return result;
        var byIndex = {};
        var slots = [];
        var hasNumbered = false;
        for (var i = 0; i < list.length; i++) {
            var row = list[i] || {};
            var rawCode = text(row.jcdm);
            if (!rawCode) continue;
            var index = intOf(rawCode);
            if (index === null || index === 0) continue; // 跳过非编号休息行（如「午休」/ 0）
            hasNumbered = true;
            var sTime = timeOf(row.qssj);
            var eTime = timeOf(row.jssj);
            if (index < 1 || index > MAX_PERIOD || !sTime || !eTime || minutesOf(sTime) >= minutesOf(eTime)) {
                return { slots: [], reason: 'invalid' };
            }
            var known = byIndex['n' + index];
            if (known) {
                if (known.start === sTime && known.end === eTime) continue;
                return { slots: [], reason: 'conflict' };
            }
            known = { periodIndex: index, start: sTime, end: eTime };
            byIndex['n' + index] = known;
            slots.push(known);
        }
        if (!hasNumbered || !slots.length) return { slots: [], reason: 'invalid' };
        slots.sort(function (a, b) { return a.periodIndex - b.periodIndex; });
        for (var k = 0; k < slots.length; k++) {
            if (slots[k].periodIndex !== k + 1) return { slots: [], reason: 'invalid' };
            if (k > 0 && minutesOf(slots[k - 1].end) > minutesOf(slots[k].start)) {
                return { slots: [], reason: 'invalid' };
            }
        }
        return { slots: slots, reason: 'ok' };
    }

    var tables = periodTablesOf(data.hours);
    var hoursValid = tables.slots.length > 0;
    var periodTimes = null;
    var fromBuiltin = [];
    var bySequence = [];
    var uncoveredFrom = 0;
    var checkSlotByIndex = {};
    var pIndex;

    if (hoursValid || maxPeriod > BUILTIN_PERIOD_TIMES.length) {
        periodTimes = hoursValid ? tables.slots.slice(0) : BUILTIN_PERIOD_TIMES.slice(0);
        for (pIndex = 0; pIndex < periodTimes.length; pIndex++) {
            checkSlotByIndex['n' + periodTimes[pIndex].periodIndex] = periodTimes[pIndex];
        }
        for (pIndex = 1; pIndex <= maxPeriod; pIndex++) {
            if (checkSlotByIndex['n' + pIndex]) continue;
            var prev = null;
            for (var back = pIndex - 1; back >= 1; back--) {
                if (checkSlotByIndex['n' + back]) { prev = checkSlotByIndex['n' + back]; break; }
            }
            var prevEnd = prev ? minutesOf(prev.end) : -1;
            var builtinSlot = BUILTIN_PERIOD_TIMES[pIndex - 1];
            if (builtinSlot && minutesOf(builtinSlot.start) >= prevEnd) {
                var filled = { periodIndex: pIndex, start: builtinSlot.start, end: builtinSlot.end };
                periodTimes.push(filled);
                checkSlotByIndex['n' + pIndex] = filled;
                fromBuiltin.push(pIndex);
                continue;
            }
            if (!prev) { uncoveredFrom = pIndex; break; }
            var nextStart = prevEnd + EXTEND_BREAK_MINUTES;
            var nextEnd = nextStart + EXTEND_CLASS_MINUTES;
            if (nextEnd > DAY_END_MINUTES) { uncoveredFrom = pIndex; break; }
            var extended = { periodIndex: pIndex, start: hhmmOf(nextStart), end: hhmmOf(nextEnd) };
            periodTimes.push(extended);
            checkSlotByIndex['n' + pIndex] = extended;
            bySequence.push(pIndex);
        }
    } else {
        for (pIndex = 0; pIndex < BUILTIN_PERIOD_TIMES.length; pIndex++) {
            checkSlotByIndex['n' + BUILTIN_PERIOD_TIMES[pIndex].periodIndex] = BUILTIN_PERIOD_TIMES[pIndex];
        }
    }

    var rowTimeNames = [];
    var rowTimeCourses = {};
    for (var tc = 0; tc < timeChecks.length; tc++) {
        var chk = timeChecks[tc];
        var firstSlot = checkSlotByIndex['n' + chk.start];
        var lastSlot = checkSlotByIndex['n' + chk.end];
        var badTime = (firstSlot && firstSlot.start !== chk.from) || (lastSlot && lastSlot.end !== chk.to);
        if (badTime && !rowTimeCourses['n' + chk.name]) {
            rowTimeCourses['n' + chk.name] = true;
            addSample(rowTimeNames, chk.name);
        }
    }

    // ---------- warnings ----------
    var source = text(term.source);
    var shownTerm = shortName(name0);
    if (source === 'page') {
        warn('导入的是教务页面里选中的学期（' + shownTerm + '）；要导入别的学期，请先在教务页面里切换到那个学期，再点「提取课表」');
    } else if (source === 'first') {
        warn('教务页面没有标出当前学期，已取学期列表里的第一个「' + shownTerm + '」；如不是目标学期，请在教务页面里切换到那个学期后再点「提取课表」');
    } else if (source === 'selected' || source === 'default') {
        warn('导入的是教务系统默认的学期（' + shownTerm + '）；要导入别的学期，请先在教务课表页里切换到那个学期，再点「提取课表」');
    } else {
        warn('导入的是教务系统里当前的学期（' + shownTerm + '）；要导入别的学期，请先在教务页面里切换到那个学期，再点「提取课表」');
    }

    if (termGuessed) {
        warn('教务系统给的学期名里读不出学年和学期，已按当前日期推算学期，开学日期与总周数可能不准，请在学期管理里核对');
    }

    if (start.source === 'dates') {
        if (start.alignedFrom) {
            warn('开学日期取自教务系统，已由 ' + start.alignedFrom + ' 回退到当周周一 ' + start.iso + '，请在学期管理里核对');
        } else {
            warn('开学日期取自教务系统：第 1 周从 ' + start.iso + ' 开始，请在学期管理里核对');
        }
    } else if (start.rejected) {
        warn('教务系统给出的第 1 周日期（' + start.rejected + '）不属于当前学期，已按' + start.rule + '推算为 ' + start.iso + '，请在学期管理里改正');
    } else if (data.startDateFailed) {
        warn('没能取到教务系统的第 1 周日期，已按' + start.rule + '推算为 ' + start.iso + '，请在学期管理里核对成学校实际开学日');
    } else {
        warn('教务系统没有给出第 1 周日期，已按' + start.rule + '推算为 ' + start.iso + '，请在学期管理里核对成学校实际开学日');
    }

    if (raisedBySchedule) {
        warn(
            '教务系统没有给出学期总周数；课表最晚排到第 ' + maxWeek + ' 周，超过 ' + SCHOOL_TOTAL_WEEKS +
            ' 周，已按 ' + totalWeeks + ' 周导入' + (clamped ? '（最多 ' + MAX_WEEK + ' 周）' : '') + '，请在学期管理里核对'
        );
    } else {
        warn('教务系统没有给出学期总周数，已按 ' + SCHOOL_TOTAL_WEEKS + ' 周导入（课表最晚排到第 ' + maxWeek + ' 周），请在学期管理里核对');
    }

    if (data.tasksFailed) {
        warn('没能取到选修类别信息，部分任选课后缀可能没有标出，可在「编辑课程」里核对');
    }

    if (!hoursValid) {
        var reasonText = tables.reason === 'conflict'
            ? '教务系统给出的节次时间存在冲突'
            : (tables.reason === 'invalid' ? '教务系统给出的节次时间不完整或有误' : '教务系统没有给出节次时间');
        if (periodTimes === null) {
            warn(reasonText + '，将使用空课默认 12 节节次时间，请在学期管理里核对');
        } else {
            warn(reasonText + '，课表用到了第 ' + maxPeriod + ' 节，已以默认 12 节为基础顺推导入，请在学期管理里核对');
        }
    }

    if (fromBuiltin.length || bySequence.length) {
        var fillTexts = [];
        if (fromBuiltin.length) fillTexts.push(sectionsText(fromBuiltin) + '用空课默认节次时间');
        if (bySequence.length) {
            fillTexts.push(sectionsText(bySequence) + '按上一节下课后课间 ' + EXTEND_BREAK_MINUTES + ' 分钟、每节 ' + EXTEND_CLASS_MINUTES + ' 分钟顺推');
        }
        var filledAll = fromBuiltin.concat(bySequence).sort(function (a, b) { return a - b; });
        warn('课表用到了' + sectionsText(filledAll) + '，原有节次时间未覆盖，已补上：' + fillTexts.join('，') + '，请在学期管理里核对');
    }

    if (uncoveredFrom) {
        warn('课表用到了第 ' + uncoveredFrom + ' 节及以后，顺推时间会越过当天 23:59，已停止补齐（课程已导入），请在学期管理里补上');
    }

    var rowTimeCount = countKeys(rowTimeCourses);
    if (rowTimeCount > 0) {
        warn('有 ' + rowTimeCount + ' 门课的上课时间与导入的节次时间不一致（例如 ' + sampleText(rowTimeNames) + '）：已按节次导入，请在教务系统核对');
    }

    var skipped = missing.name + missing.day + missing.period + missing.week;
    if (skipped > 0) {
        var reasons = [];
        if (missing.name) reasons.push('缺课程名称 ' + missing.name + ' 行');
        if (missing.day) reasons.push('星期无效 ' + missing.day + ' 行');
        if (missing.period) reasons.push('节次无效 ' + missing.period + ' 行');
        if (missing.week) reasons.push('周次为空或全超 1~' + MAX_WEEK + ' 周 ' + missing.week + ' 行');
        if (weekSamples.length) reasons.push('未识别周次如「' + sampleText(weekSamples) + '」');
        warn('有 ' + skipped + ' 行课表信息不全（' + reasons.join('、') + '），已跳过，如发现少课请对照教务系统核对');
    }

    var missingTeacherCount = countKeys(missingTeacherCourses);
    if (missingTeacherCount > 0) {
        warn('有 ' + missingTeacherCount + ' 门课没给上课教师（例如 ' + sampleText(missingTeacherSamples) + '）：已照常导入，教师暂时空着，可在「编辑课程」里补上');
    }

    var placeholderTeacherCount = countKeys(placeholderTeacherCourses);
    if (placeholderTeacherCount > 0) {
        warn('有 ' + placeholderTeacherCount + ' 门课的教师为占位文字（例如 ' + sampleText(placeholderTeacherSamples) + '）：已留空，可在「编辑课程」里补上');
    }

    var missingLocationCount = countKeys(missingLocationCourses);
    if (missingLocationCount > 0) {
        warn('有 ' + missingLocationCount + ' 门课没给上课地点（例如 ' + sampleText(missingLocationSamples) + '）：已照常导入，地点暂时空着，可在「编辑课程」里补上');
    }

    var placeholderLocationCount = countKeys(placeholderLocationCourses);
    if (placeholderLocationCount > 0) {
        warn('有 ' + placeholderLocationCount + ' 门课的上课地点为占位文字（例如 ' + sampleText(placeholderLocationSamples) + '）：已留空，可在「编辑课程」里补上');
    }

    if (malformedVenueCount > 0) {
        warn('有 ' + malformedVenueCount + ' 处按周上课地点格式无法识别（例如 ' + sampleText(malformedVenueCourses) + '），已跳过该项，可在「编辑课程」里核对');
    }

    var venueMismatchCount = countKeys(venueMismatchCourses);
    if (venueMismatchCount > 0) {
        warn('有 ' + venueMismatchCount + ' 门课分周次的上课地点与周次不完全对应（例如 ' + sampleText(venueMismatchNames) + '）：未分到地点的周次已用主地点补齐，请在「编辑课程」里核对');
    }

    var guessedCount = countKeys(guessedCourses);
    if (guessedCount > 0) {
        warn('有 ' + guessedCount + ' 门课没给结束节次（例如 ' + sampleText(guessedSamples) + '），已按只上开始那一节导入，请在「编辑课程」里核对');
    }

    if (serialGroups > 0) {
        warn('有 ' + serialGroups + ' 处括号里只写了数字序号（如 (1)、(1-2)），已按教学班序号忽略，请核对周次');
    }

    if (noteGroups > 0) {
        warn('有 ' + noteGroups + ' 处周次里的括号备注（如 ' + shortName(noteSample) + '）不是周次，已忽略，请核对周次');
    }

    if (droppedWeeks > 0) {
        warn('有 ' + droppedWeeks + ' 个周次超出 1~' + MAX_WEEK + ' 周范围，已丢弃，请对照教务系统核对');
    }

    if (orphanMarkers > 0) {
        warn('有 ' + orphanMarkers + ' 处单双周标记找不到对应的周次，已忽略，请对照教务系统核对');
    }

    if (bothMarks > 0) {
        warn('有 ' + bothMarks + ' 处周次同时包含「单」和「双」，已按每周都上处理，请对照教务系统核对');
    }

    var payloadCourses = [];
    for (var c = 0; c < courses.length; c++) {
        payloadCourses.push({
            name: courses[c].name,
            teacher: courses[c].teacher,
            note: null,
            blocks: courses[c].blocks
        });
    }

    var termPayload = {
        name: name0,
        firstDay: start.iso,
        totalWeeks: totalWeeks
    };
    if (periodTimes !== null) {
        termPayload.periodTimes = periodTimes;
    }
    termPayload.courses = payloadCourses;

    return JSON.stringify({
        specVersion: 1,
        kind: 'schedule',
        ocrAssisted: false,
        warnings: warningsOut(),
        terms: [termPayload]
    });
})()
