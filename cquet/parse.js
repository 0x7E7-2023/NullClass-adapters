(function () {
    // 重庆电子科技职业大学（强智 · #kbtable）课表解析
    // 移植自 shiguang_warehouse 的 CQUET/cquet_01.js（629 行，MIT，上游作者 Mutx666）
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse
    //   上游快照 30a1a15（2026-12-01），本校脚本提交 1fe584c（2026-08-23）。参照模板：cqjtu、fosu、fjnu（批次四十一）。
    // 上游的核心：读 table#kbtable / #tab1 / table.kb_table / table.kbtable 的星期列与数据行，
    // 支持 <p> 块、按 (周)+[...小?节] 锚定顺序行与紧凑单行切分，剥离工具行、--- 与课名 [必修]/[选修]/[数字]，
    // 保留 [N]班/纯数字转备注与无教师置空，从行首格 (1,2节) HH:mm-HH:mm 均分推算节次时间，
    // 从 #xnxq01id 推学期名与开学日、从 #zc 取最大周次。
    //
    // 移植改动（逐条对应 AUDIT.md）：
    //   1. 修复上游 parseWeekText 全局测 /单/ 与 /双/ 导致「1-8(单),9-16(双)(周)」全空 bug，改为完整分段周次解析
    //      （支持分段单双、整串末尾单双、裸单双带可选周字、共 N 周剥离、序号与备注括号、超 30 周截断/跳过提醒）；
    //   2. 修复上游 parseSectionText 对 [01-02-05-06节] 取 min..max 吞并 3-4 节 bug，改为拆分为连续整数段（1-2 与 5-6）；
    //   3. 按上游 parseTimeSlots 均分公式从 sectionHeader 推算节次时间并整表重校验（跳过非编号休息行；任一行冲突或
    //      格式非法整表回退）；缺失/非法且 maxPeriod <= 12 时省略 periodTimes 并提醒，> 12 节按内置 12 节 + H3 顺推至 23:59 截停；
    //   4. 教师与地点占位词（未知/待定/暂无/无/未指定/<待定>/未安排/空等）统一转 null 并汇总提醒指向「编辑课程」；
    //      不同教师绝不合并，同课同师相邻/重叠合并；开学日按学期锚点或 now 对齐周一推算并提醒指向「学期管理」；
    //      totalWeeks 优先 #zc 最大值（>30 截 30 并提醒），否则 20 周按课表抬高；
    //   5. 所有动态原文进提醒前截到 20 字，提醒满 20 条溢出写「另有 N 条提醒未列出」（N = total - 19）；全部 ES5 语法。

    var data = JSON.parse(typeof __ncInput === 'undefined' ? '{}' : __ncInput);
    if (!data || typeof data !== 'object') {
        throw new Error('没有拿到教务数据，请重新登录教务系统后再点「提取课表」');
    }

    var SCHOOL_NAME = '重庆电子科技职业大学';

    // 空课内置 12 节默认表（与 core:model DefaultPeriodTimes 一致，用于 H3 顺推与超 12 节回退）
    var BUILTIN_SLOT_TIMES = [
        '08:00-08:45', '08:55-09:40', '10:00-10:45', '10:55-11:40',
        '14:00-14:45', '14:55-15:40', '16:00-16:45', '16:55-17:40',
        '18:30-19:15', '19:25-20:10', '20:20-21:05', '21:15-22:00'
    ];

    var NO_MERGE_AFTER = {};
    var MAX_PERIOD = 50;
    var EXTEND_BREAK_MINUTES = 5;
    var EXTEND_CLASS_MINUTES = 45;
    var MAX_WEEK = 30;
    var FALLBACK_TOTAL_WEEKS = 20;
    var MAX_WARNINGS = 20;
    var MAX_WARNING_TEXT = 200;
    var NAME_TEXT_LIMIT = 20;
    var MAX_MINUTE = 23 * 60 + 59;
    var SEP = String.fromCharCode(1);
    var DAY_CHARS = '一二三四五六日天';
    var CN_NUMS = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9, '十': 10 };

    var PLACEHOLDERS = {
        '未知': 1, '待定': 1, '暂无': 1, '无': 1, '未指定': 1, '未安排': 1, '空': 1,
        '未知教师': 1, '未知老师': 1, '暂无教师': 1, '暂无老师': 1, '待定教师': 1, '待定老师': 1,
        '未指定教师': 1, '未指定老师': 1, '未安排教师': 1, '未安排老师': 1,
        '暂无教室': 1, '暂无地点': 1, '未知地点': 1, '未知教室': 1, '待定地点': 1, '待定教室': 1,
        '未指定地点': 1, '未指定教室': 1, '未安排教室': 1, '未安排地点': 1
    };

    var TEACHER_PREFIX = /^(任课教师|授课教师|教师|老师)\s*[:：]\s*/;
    var ROOM_PREFIX = /^(上课教室|上课地点|教室|地点)\s*[:：]\s*/;
    var MEANINGLESS_RE = /^(学期理论课表|理论课表|实践课表|课表查询|筛选|放大|时间模式[:：]?.*|周次[:：]?.*)$/;

    var noNameBlocks = 0;
    var noWeekBlocks = 0;
    var noPeriodBlocks = 0;
    var overPeriodBlocks = 0;
    var droppedWeeks = 0;
    var ambiguousMarks = 0;
    var ambiguousSamples = [];
    var serialGroups = 0;
    var noteGroups = 0;
    var noteSample = '';
    var orphanMarkers = 0;
    var mergedCells = 0;
    var unmappedCells = 0;
    var noColCells = 0;
    var droppedNames = [];
    var droppedTotal = 0;
    var missingTeacherNames = [];
    var missingRoomNames = [];
    var warnings = [];

    function clean(value) {
        if (value === null || value === undefined) return '';
        return String(value).replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
    }

    function isPlaceholder(text) {
        var compact = clean(text).replace(/\s+/g, '');
        if (!compact) return true;
        if (PLACEHOLDERS[compact] === 1) return true;
        var unwrapped = compact.replace(/^[<＜]+|[>＞]+$/g, '');
        return unwrapped === '' || PLACEHOLDERS[unwrapped] === 1;
    }

    function clipText(text, max) {
        var one = String(text);
        if (one.length <= max) return one;
        var head = one.substring(0, max - 1);
        var last = head.charCodeAt(head.length - 1);
        if (last >= 0xD800 && last <= 0xDBFF) head = head.substring(0, head.length - 1);
        return head + '…';
    }

    function shortName(name) {
        return clipText(clean(name), NAME_TEXT_LIMIT);
    }

    function addUnique(list, value) {
        if (list.indexOf(value) < 0) list.push(value);
    }

    function namesText(list) {
        var shown = [];
        for (var i = 0; i < list.length && i < 3; i++) shown.push(shortName(list[i]));
        return shown.join('、') + (list.length > 3 ? ' 等' : '');
    }

    function pushWarning(message) {
        var text = clipText(message, MAX_WARNING_TEXT);
        if (warnings.indexOf(text) >= 0) return;
        warnings.push(text);
    }

    function finalWarnings() {
        if (warnings.length <= MAX_WARNINGS) return warnings;
        var kept = warnings.slice(0, MAX_WARNINGS - 1);
        var hidden = warnings.length - kept.length;
        kept.push(clipText('另有 ' + hidden + ' 条提醒未列出', MAX_WARNING_TEXT));
        return kept;
    }

    function pad2(n) {
        return (n < 10 ? '0' : '') + n;
    }

    function isoOf(date) {
        return date.getFullYear() + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate());
    }

    function mondayOf(isoDate) {
        var m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(clean(isoDate));
        if (!m) return null;
        var day = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
        var back = (day.getDay() + 6) % 7;
        return isoOf(new Date(day.getFullYear(), day.getMonth(), day.getDate() - back));
    }

    function minutesOf(text) {
        var m = /^(\d{1,2}):(\d{2})$/.exec(clean(text));
        if (!m) return -1;
        var hh = parseInt(m[1], 10);
        var mm = parseInt(m[2], 10);
        if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return -1;
        return hh * 60 + mm;
    }

    function clockText(minutes) {
        return pad2(Math.floor(minutes / 60)) + ':' + pad2(minutes % 60);
    }

    function noteDropped(name, reason) {
        droppedTotal++;
        if (droppedNames.length >= 3) return;
        droppedNames.push((name ? shortName(name) : '(没认出课名)') + '——' + reason);
    }

    function dropOnce(cellDrops, name, reason) {
        var key = reason + SEP + name;
        if (cellDrops[key]) return;
        cellDrops[key] = true;
        if (reason === 'noName') {
            noNameBlocks++;
            noteDropped('', '没认出课名');
        } else if (reason === 'noWeek') {
            noWeekBlocks++;
            noteDropped(name, '没认出周次');
        } else if (reason === 'noPeriod') {
            noPeriodBlocks++;
            noteDropped(name, '没认出节次');
        } else {
            overPeriodBlocks++;
            noteDropped(name, '节次超出 ' + MAX_PERIOD + ' 节');
        }
    }

    function newStats() {
        return { serial: 0, notes: 0, noteSample: '', dropped: 0, orphan: 0, ambiguous: 0, samples: [] };
    }

    function addStats(st) {
        if (!st || st.done) return;
        st.done = true;
        serialGroups += st.serial;
        noteGroups += st.notes;
        if (!noteSample && st.noteSample) noteSample = st.noteSample;
        droppedWeeks += st.dropped;
        orphanMarkers += st.orphan;
        ambiguousMarks += st.ambiguous;
        for (var i = 0; i < st.samples.length; i++) {
            if (ambiguousSamples.length < 3) addUnique(ambiguousSamples, st.samples[i]);
        }
    }

    function noteAmbiguous(segment, st) {
        st.ambiguous++;
        var text = clean(segment);
        if (!text || st.samples.indexOf(text) >= 0) return;
        if (st.samples.length >= 3) return;
        st.samples.push(text);
    }

    function fullWidthToHalf(source) {
        return source
            .replace(/[０-９]/g, function (ch) {
                return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0);
            })
            .replace(/（/g, '(')
            .replace(/）/g, ')')
            .replace(/[【]/g, '[')
            .replace(/[】]/g, ']')
            .replace(/[，、；;]/g, ',')
            .replace(/[～~—－–至]/g, '-');
    }

    function normalizeLine(text) {
        return clean(text)
            .replace(/（/g, '(')
            .replace(/）/g, ')')
            .replace(/【/g, '[')
            .replace(/】/g, ']');
    }

    function isMeaninglessLine(line) {
        var text = clean(line);
        if (!text) return true;
        return MEANINGLESS_RE.test(text);
    }

    // 分段周次解析：兼容分段单双 1-8(单),9-16(双)(周)、整串末尾单双、裸单双带可选周字、共 N 周剥离、序号与备注括号、超 30 周丢弃
    function weeksIn(source, st) {
        var cleaned = clean(source);
        if (!cleaned) return [];
        cleaned = cleaned.replace(/[\[【][^\]】]*[\]】]\s*小?节?/g, ' ');
        cleaned = cleaned.replace(/共\s*[0-9]+\s*周?/g, '');
        cleaned = cleaned.replace(/\s*[-～－−–—~至到]\s*/g, '-');
        cleaned = clean(fullWidthToHalf(cleaned));

        // 裸前置与裸后置单双周（兼容可选「周」字）需先于整串末尾全局单双识别
        cleaned = cleaned.replace(/(^|,)\s*([单双])(?:周)?\s*(?=第?\s*[0-9])/g, '$1$2');
        cleaned = cleaned.replace(/([0-9])\s*(?:\(?周\)?)?\s+([单双])(?:周)?(?=\s*(?:$|,|第|[0-9]))/g, '$1($2)');

        var globalMark = '';
        var trailingAll = /^([0-9\s,-]+?)(?:\(?周\)?)?\((单|双)周?\)(?:\(?周\)?)?$/.exec(cleaned);
        if (trailingAll) {
            globalMark = trailingAll[2];
            cleaned = trailingAll[1];
        }

        cleaned = cleaned.replace(/\(([单双])(?:周)?\)\s*(?=第?\s*[0-9])/g, function (all, mark, offset, whole) {
            var before = whole.substring(0, offset);
            if (!/[0-9周]\s*$/.test(before)) return mark;
            var segmentHead = before.substring(before.lastIndexOf(',') + 1);
            if (/^\s*\(?[单双]/.test(segmentHead)) return ',' + mark;
            return all;
        });
        cleaned = cleaned.replace(/([0-9])\s*周?\s*\(([单双])(?:周)?\)/g, function (all, digit, mark, offset, whole) {
            var glue = /^\s*第?\s*[0-9]/.test(whole.substring(offset + all.length)) ? ',' : '';
            return digit + mark + glue;
        });
        cleaned = cleaned.replace(/\(([^()]*)\)/g, function (all, inner) {
            if (/^[0-9\s,-]+$/.test(inner) && /[0-9]/.test(inner)) {
                st.serial++;
                return ',';
            }
            if (/[^0-9\s,单双周第-]/.test(inner)) {
                st.notes++;
                if (!st.noteSample) st.noteSample = all;
                return ',';
            }
            return ',' + inner + ',';
        });
        cleaned = cleaned.replace(/[()]/g, ',');
        cleaned = cleaned.replace(/(^|[^隔])周/g, '$1');
        cleaned = cleaned.replace(/第/g, '');
        var tokens = cleaned.replace(/\s+/g, ',').split(/[,]+/);
        var segments = [];
        var i;
        for (i = 0; i < tokens.length; i++) {
            var token = clean(tokens[i]);
            if (token) segments.push(token);
        }
        for (i = 0; i < segments.length; i++) {
            if (/[0-9]/.test(segments[i])) continue;
            if (segments[i].indexOf('单') < 0 && segments[i].indexOf('双') < 0 && segments[i].indexOf('隔') < 0) continue;
            var into = -1;
            var near;
            for (near = i - 1; near >= 0; near--) {
                if (/[0-9]/.test(segments[near])) { into = near; break; }
            }
            for (near = i + 1; into < 0 && near < segments.length; near++) {
                if (/[0-9]/.test(segments[near])) { into = near; break; }
            }
            if (into < 0) { st.orphan++; continue; }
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
            if (onlyOdd && onlyEven) {
                noteAmbiguous(segment, st);
                onlyOdd = false;
                onlyEven = false;
            } else if (!onlyOdd && !onlyEven && segment.indexOf('隔') >= 0) {
                noteAmbiguous(segment, st);
            }
            var found = segment.match(/[0-9]+(?:-[0-9]+)?/g) || [];
            for (var f = 0; f < found.length; f++) {
                var bounds = found[f].split('-');
                var start = parseInt(bounds[0], 10);
                var end = bounds.length > 1 ? parseInt(bounds[1], 10) : start;
                if (isNaN(start) || isNaN(end)) continue;
                if (end < start) { var swap = start; start = end; end = swap; }
                for (var week = start; week <= end; week++) {
                    if (onlyOdd && week % 2 === 0) continue;
                    if (onlyEven && week % 2 === 1) continue;
                    if (week < 1 || week > MAX_WEEK) { st.dropped++; continue; }
                    if (!seen[week]) { seen[week] = true; weeks.push(week); }
                }
            }
        }
        weeks.sort(function (a, b) { return a - b; });
        return weeks;
    }

    // 非连续节次按连续整数段拆分（如 01-02-05-06 -> 1-2 与 5-6，绝不取 min..max 吞并中间节次）
    function expandSectionNumbers(source) {
        var body = clean(source).replace(/[第节小\s]/g, '').replace(/[（）()\[\]【】]/g, '')
            .replace(/[～－−–—~至到]/g, '-');
        if (!body) return null;
        var segments = body.split(/[,，、;；]/);
        var nums = [];
        var seen = {};
        function pushNum(n) {
            if (!(n >= 1)) return;
            if (!seen[n]) {
                seen[n] = true;
                nums.push(n);
            }
        }
        for (var i = 0; i < segments.length; i++) {
            var seg = clean(segments[i]);
            if (!seg) continue;
            var twoRange = /^(\d{1,2})-(\d{1,2})$/.exec(seg);
            if (twoRange) {
                var a = parseInt(twoRange[1], 10);
                var b = parseInt(twoRange[2], 10);
                if (a > b) { var t = a; a = b; b = t; }
                for (var p = a; p <= b; p++) pushNum(p);
                continue;
            }
            if (/^\d{1,2}(?:-\d{1,2}){2,}$/.test(seg)) {
                var parts = seg.split('-');
                for (var pi = 0; pi < parts.length; pi++) pushNum(parseInt(parts[pi], 10));
                continue;
            }
            if (/^\d+[.\/·|+&]\d+(?:[.\/·|+&]\d+)*$/.test(seg)) {
                var loose = seg.match(/\d+/g);
                for (var q = 0; q < loose.length; q++) pushNum(parseInt(loose[q], 10));
                continue;
            }
            if (!/^\d+$/.test(seg)) return null;
            if (seg.length >= 4 && seg.length % 2 === 0) {
                for (var k = 0; k < seg.length; k += 2) pushNum(parseInt(seg.substring(k, k + 2), 10));
            } else {
                pushNum(parseInt(seg, 10));
            }
        }
        if (!nums.length) return null;
        nums.sort(function (x, y) { return x - y; });
        return nums;
    }

    function periodRangesIn(source) {
        var nums = expandSectionNumbers(source);
        if (!nums || !nums.length) return null;
        var out = [];
        var start = nums[0];
        var end = nums[0];
        for (var i = 1; i < nums.length; i++) {
            if (nums[i] === end + 1) {
                end = nums[i];
            } else {
                out.push({ start: start, end: end });
                start = nums[i];
                end = nums[i];
            }
        }
        out.push({ start: start, end: end });
        return out;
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

    function dayOfLabel(value, allowBare) {
        var text = clean(value);
        var m = /(?:星期|周|礼拜)\s*([一二三四五六日天1-7])/.exec(text);
        if (!m) {
            if (!allowBare || text.length !== 1) return 0;
            var bare = DAY_CHARS.indexOf(text);
            if (bare < 0) return 0;
            return text === '天' ? 7 : bare + 1;
        }
        var at = DAY_CHARS.indexOf(m[1]);
        if (at >= 0) return m[1] === '天' ? 7 : at + 1;
        return parseInt(m[1], 10);
    }

    function rowSectionsOf(headerText) {
        var text = clean(headerText);
        if (!text) return null;
        var secMatch = /(\d+(?:[,，\-—~～]\d+)*)\s*小?节/.exec(text);
        if (secMatch) {
            var nums = expandSectionNumbers(secMatch[1]);
            if (nums && nums.length) return { start: nums[0], end: nums[nums.length - 1] };
        }
        var bigNum = /^第?\s*([1-7])\s*大节$/.exec(text);
        if (bigNum) {
            var bn = parseInt(bigNum[1], 10);
            return { start: bn * 2 - 1, end: bn * 2 };
        }
        var cn = /^第?\s*([一二三四五六七八九十]+)\s*大节$/.exec(text);
        if (cn && CN_NUMS[cn[1]]) {
            var big = CN_NUMS[cn[1]];
            return { start: big * 2 - 1, end: big * 2 };
        }
        var single = /^第?\s*(\d{1,2})\s*小?节?$/.exec(text);
        if (single) {
            var sv = parseInt(single[1], 10);
            return sv >= 1 && sv <= MAX_PERIOD ? { start: sv, end: sv } : null;
        }
        return null;
    }

    // 表格行归一化：兼容带 col 的数据行
    var rawRows = data.rows || [];
    var rows = [];
    for (var rr = 0; rr < rawRows.length; rr++) {
        var rObj = rawRows[rr] || {};
        var rawCells = rObj.cells || [];
        var keptCells = [];
        for (var rc = 0; rc < rawCells.length; rc++) {
            var cell = rawCells[rc];
            var col = cell ? cell.col : undefined;
            if (typeof col === 'number' && col >= 0) keptCells.push(cell);
            else noColCells++;
        }
        rows.push({
            sectionHeader: clean(rObj.sectionHeader || ''),
            cells: keptCells
        });
    }

    function spanOf(cell) {
        var span = cell ? cell.span : undefined;
        return (typeof span === 'number' && span >= 1) ? span : 1;
    }

    function cellAtGridCol(cells, want) {
        if (want < 0) return null;
        for (var i = 0; i < cells.length; i++) {
            var start = cells[i].col;
            if (want >= start && want < start + spanOf(cells[i])) return cells[i];
        }
        return null;
    }

    var rawHeaders = data.headers || [];
    var tableCols = Math.max(0, Math.floor(Number(data.cols) || 0));
    var headerCols = [0, -1, -1, -1, -1, -1, -1, -1];
    var headerLabels = 0;
    var headerCellsCount = 0;
    var hi;
    for (hi = 0; hi < rawHeaders.length; hi++) {
        var hCell = rawHeaders[hi];
        if (!hCell) continue;
        if (typeof hCell.col === 'number' && hCell.col + spanOf(hCell) > tableCols) {
            tableCols = hCell.col + spanOf(hCell);
        }
        var day = dayOfLabel(hCell.text, true);
        if (day < 1 || day > 7) continue;
        headerCellsCount++;
        if (headerCols[day] >= 0) continue;
        if (typeof hCell.col === 'number' && hCell.col >= 0) {
            headerCols[day] = hCell.col;
            headerLabels++;
        }
    }
    var hasAnySectionHeader = false;
    for (var ri0 = 0; ri0 < rows.length; ri0++) {
        if (rows[ri0].sectionHeader) hasAnySectionHeader = true;
        for (var ci0 = 0; ci0 < rows[ri0].cells.length; ci0++) {
            var cEnd = rows[ri0].cells[ci0].col + spanOf(rows[ri0].cells[ci0]);
            if (cEnd > tableCols) tableCols = cEnd;
        }
    }

    var fallbackStart = tableCols > 7 ? tableCols - 7 : (hasAnySectionHeader ? 1 : 0);
    var dayColOf = [0, -1, -1, -1, -1, -1, -1, -1];
    var usedCols = {};
    var guessedDays = 0;
    var unplacedDays = 0;
    var dd;
    for (dd = 1; dd <= 7; dd++) {
        if (headerLabels >= 4 && headerCols[dd] >= 0) {
            dayColOf[dd] = headerCols[dd];
            usedCols[dayColOf[dd]] = true;
        }
    }
    for (dd = 1; dd <= 7; dd++) {
        if (dayColOf[dd] >= 0) continue;
        var guess = fallbackStart + dd - 1;
        if (guess < 0 || (tableCols > 0 && guess >= tableCols) || usedCols[guess]) {
            unplacedDays++;
            continue;
        }
        dayColOf[dd] = guess;
        usedCols[guess] = true;
        guessedDays++;
    }

    // 按上游 parseTimeSlots 均分公式从 sectionHeader 推算节次时间，并做整表校验（任一行冲突或非法整表回退）
    function derivePeriodTimes() {
        var collected = [];
        var seenNums = {};
        var hadSectionHeader = false;
        var hadMissingTime = false;
        var hadInvalid = false;

        for (var r = 0; r < rows.length; r++) {
            var sh = clean(rows[r].sectionHeader);
            if (!sh) continue;
            var secMatch = /(\d+(?:[,，\-—~～]\d+)*)\s*小?节/.exec(sh);
            if (!secMatch) continue;
            hadSectionHeader = true;
            var nums = expandSectionNumbers(secMatch[1]);
            if (!nums || !nums.length) {
                hadInvalid = true;
                continue;
            }
            for (var ni = 0; ni < nums.length; ni++) {
                if (nums[ni] < 1 || nums[ni] > MAX_PERIOD || seenNums[nums[ni]]) {
                    hadInvalid = true;
                }
                seenNums[nums[ni]] = true;
            }
            var timeMatch = /(\d{1,2}):(\d{2})\s*[-~～]\s*(\d{1,2}):(\d{2})/.exec(sh);
            if (!timeMatch) {
                hadMissingTime = true;
                continue;
            }
            var startH = parseInt(timeMatch[1], 10);
            var startM = parseInt(timeMatch[2], 10);
            var endH = parseInt(timeMatch[3], 10);
            var endM = parseInt(timeMatch[4], 10);
            if (startH < 0 || startH > 23 || startM < 0 || startM > 59 ||
                endH < 0 || endH > 23 || endM < 0 || endM > 59) {
                hadInvalid = true;
                continue;
            }
            var startMin = startH * 60 + startM;
            var endMin = endH * 60 + endM;
            if (startMin >= endMin || endMin > MAX_MINUTE || (endMin - startMin) < nums.length) {
                hadInvalid = true;
                continue;
            }
            var step = (endMin - startMin) / nums.length;
            for (var idx = 0; idx < nums.length; idx++) {
                var sMin = Math.round(startMin + step * idx);
                var eMin = Math.round(idx === nums.length - 1 ? endMin : (startMin + step * (idx + 1)));
                if (sMin < 0 || eMin > MAX_MINUTE || sMin >= eMin) {
                    hadInvalid = true;
                }
                collected.push({ periodIndex: nums[idx], startMin: sMin, endMin: eMin });
            }
        }

        if (hadInvalid || hadMissingTime || !collected.length) {
            return {
                valid: false,
                reason: hadInvalid ? 'invalid' : (hadSectionHeader ? 'missing' : 'none'),
                slots: []
            };
        }

        collected.sort(function (a, b) { return a.periodIndex - b.periodIndex; });
        var out = [];
        for (var i = 0; i < collected.length; i++) {
            var cur = collected[i];
            if (cur.periodIndex !== i + 1) return { valid: false, reason: 'invalid', slots: [] };
            if (cur.startMin < 0 || cur.endMin > MAX_MINUTE || cur.startMin >= cur.endMin) {
                return { valid: false, reason: 'invalid', slots: [] };
            }
            if (i > 0 && collected[i - 1].endMin > cur.startMin) {
                return { valid: false, reason: 'invalid', slots: [] };
            }
            out.push({
                periodIndex: cur.periodIndex,
                start: clockText(cur.startMin),
                end: clockText(cur.endMin)
            });
        }
        return { valid: true, reason: 'ok', slots: out };
    }

    var SEC_TAG_RE = /\[\s*\d+(?:\s*[-,，、~～至到]\s*\d+)*\s*小?节\s*\]/;
    var WEEK_ANCHOR_RE = /\(\s*周\s*\)|(?:[0-9]|第\s*[0-9]+)(?:\s*\(?\s*[单双]\s*\)?)?\s*周|[单双]周?\s*(?:第\s*)?\d+/;
    var INLINE_WS_RE = /((?:(?:[(]?[单双隔]+周?[)]?\s*)*(?:第\s*)?\d+(?:\s*[-~至到]\s*(?:第\s*)?\d+)?(?:\s*[,，、]\s*(?:[(]?[单双隔]+周?[)]?\s*)*(?:第\s*)?\d+(?:\s*[-~至到]\s*(?:第\s*)?\d+)?)*(?:\s*(?:[(][^()\[\]]{0,20}[)]|周|[单双]周?))+\s*[,，、]?\s*)+)(\[\s*\d+(?:\s*[-,，、~～至到]\s*\d+)*\s*小?节\s*\])/;

    function isWsLine(line) {
        var s = normalizeLine(line);
        return SEC_TAG_RE.test(s) && (WEEK_ANCHOR_RE.test(s) || /[单双]\s*\d/.test(s));
    }

    // 紧凑单行切分：将夹在同一行内的「课名 (教师) 周次[节次] 教室」拆成多行
    function expandCompactLines(lines) {
        var out = [];
        for (var i = 0; i < lines.length; i++) {
            var rest = String(lines[i] || '')
                .replace(/\u00a0/g, ' ')
                .replace(/（/g, '(')
                .replace(/）/g, ')')
                .replace(/【/g, '[')
                .replace(/】/g, ']')
                .trim();
            if (!rest || isMeaninglessLine(rest)) continue;
            if (/^[-]{3,}$/.test(rest)) {
                out.push('-----');
                continue;
            }
            var expandedAny = false;
            while (rest) {
                var m = INLINE_WS_RE.exec(rest);
                if (!m) break;
                var prefix = rest.substring(0, m.index).trim();
                var wsToken = clean(m[1]) + clean(m[2]);
                var after = rest.substring(m.index + m[0].length).trim();
                if (/^[\s()单双隔周]*$/.test(prefix)) {
                    wsToken = clean((prefix ? prefix + ' ' : '') + wsToken);
                    prefix = '';
                }
                if (!prefix && !after && !expandedAny) break;
                expandedAny = true;
                if (prefix) {
                    var preParts = prefix.split(/\s{2,}/);
                    for (var pp = 0; pp < preParts.length; pp++) {
                        if (clean(preParts[pp])) out.push(clean(preParts[pp]));
                    }
                }
                out.push(wsToken);
                rest = after;
            }
            if (rest) {
                if (expandedAny) {
                    var tailParts = rest.split(/\s{2,}/);
                    for (var tp = 0; tp < tailParts.length; tp++) {
                        if (clean(tailParts[tp])) out.push(clean(tailParts[tp]));
                    }
                } else {
                    out.push(clean(rest));
                }
            }
        }
        return out;
    }

    function splitChunkBySequentialWs(chunkLines) {
        var lines = expandCompactLines(chunkLines);
        if (!lines.length) return [];
        var wsIndices = [];
        var i;
        for (i = 0; i < lines.length; i++) {
            if (isWsLine(lines[i])) wsIndices.push(i);
        }
        if (!wsIndices.length) return [lines];

        var blocks = [];
        var prevEnd = 0;
        for (var k = 0; k < wsIndices.length; k++) {
            var wsIdx = wsIndices[k];
            var nextWsIdx = k + 1 < wsIndices.length ? wsIndices[k + 1] : lines.length;
            var block = [];
            for (i = prevEnd; i <= wsIdx; i++) block.push(lines[i]);
            var consumedEnd = wsIdx + 1;
            // 若下一条就是另一个 wsLine 或紧邻它的只有 1 行（必属下一门课的课名），则当前课无教室行
            if (wsIdx + 1 < nextWsIdx && (k + 1 === wsIndices.length || nextWsIdx - (wsIdx + 1) >= 2)) {
                block.push(lines[wsIdx + 1]);
                consumedEnd = wsIdx + 2;
            }
            blocks.push(block);
            prevEnd = consumedEnd;
        }
        if (prevEnd < lines.length) {
            var trailing = [];
            for (i = prevEnd; i < lines.length; i++) trailing.push(lines[i]);
            if (trailing.length) blocks.push(trailing);
        }
        return blocks;
    }

    function splitLinesIntoBlocks(rawLines) {
        var chunks = [];
        var cur = [];
        for (var i = 0; i < rawLines.length; i++) {
            var rawLine = String(rawLines[i] || '')
                .replace(/\u00a0/g, ' ')
                .replace(/（/g, '(')
                .replace(/）/g, ')')
                .replace(/【/g, '[')
                .replace(/】/g, ']')
                .trim();
            if (!rawLine || isMeaninglessLine(rawLine)) continue;
            if (/^[-]{3,}$/.test(rawLine)) {
                if (cur.length) { chunks.push(cur); cur = []; }
                continue;
            }
            cur.push(rawLine);
        }
        if (cur.length) chunks.push(cur);

        var blocks = [];
        for (var c = 0; c < chunks.length; c++) {
            var sub = splitChunkBySequentialWs(chunks[c]);
            for (var s = 0; s < sub.length; s++) {
                if (sub[s].length) blocks.push(sub[s]);
            }
        }
        return blocks;
    }

    function splitCellIntoBlocks(cell) {
        var pBlocks = cell.pBlocks || [];
        var i;
        if (pBlocks.length) {
            var fromP = [];
            for (i = 0; i < pBlocks.length; i++) {
                var pLines = String(pBlocks[i]).split('\n');
                var subP = splitLinesIntoBlocks(pLines);
                for (var sp = 0; sp < subP.length; sp++) fromP.push(subP[sp]);
            }
            if (fromP.length) return fromP;
        }
        return splitLinesIntoBlocks(cell.lines || []);
    }

    function cleanCourseName(rawName) {
        var s = clean(rawName);
        if (!s) return '';
        if (/^[\d,\-，()\[\]【】单双周节小节\s]+$/.test(s)) return '';
        s = s.replace(/[\[【](?:必修|选修|\d+)[\]】]/g, '').trim();
        if (!s || isPlaceholder(s)) return '';
        return s;
    }

    function parseBlock(lines, day, rowSections, cellDrops, out) {
        if (!lines || !lines.length) return;
        var wsIndex = -1;
        var i;
        for (i = 0; i < lines.length; i++) {
            if (isWsLine(lines[i])) {
                wsIndex = i;
                break;
            }
        }

        // 兜底：若没有同时带周次与节次的行，检查是否只有 (周) 或只有 [节]
        var hasExplicitSection = true;
        if (wsIndex < 0) {
            for (i = 0; i < lines.length; i++) {
                if (WEEK_ANCHOR_RE.test(lines[i]) || SEC_TAG_RE.test(lines[i])) {
                    wsIndex = i;
                    hasExplicitSection = SEC_TAG_RE.test(lines[i]);
                    break;
                }
            }
        }

        if (wsIndex <= 0) {
            var guessedName = cleanCourseName(lines[0] || '');
            if (!guessedName) dropOnce(cellDrops, '', 'noName');
            else dropOnce(cellDrops, guessedName, 'noWeek');
            return;
        }

        var name = cleanCourseName(lines[0]);
        if (!name) {
            dropOnce(cellDrops, '', 'noName');
            return;
        }

        var wsLine = lines[wsIndex];
        var secMatch = /\[\s*(\d+(?:\s*[-,，、~～至到]\s*\d+)*)\s*小?节\s*\]/.exec(wsLine);
        var weekRaw = secMatch
            ? clean(wsLine.substring(0, secMatch.index) + ' ' + wsLine.substring(secMatch.index + secMatch[0].length))
            : clean(wsLine);

        var st = newStats();
        var weeks = weeksIn(weekRaw, st);
        if (!weeks.length) {
            if (st.orphan > 0) orphanMarkers += st.orphan;
            if (st.dropped > 0) droppedWeeks += st.dropped;
            dropOnce(cellDrops, name, 'noWeek');
            return;
        }

        var ranges = null;
        if (secMatch) {
            ranges = periodRangesIn(secMatch[1]);
        } else if (!hasExplicitSection && rowSections) {
            ranges = [rowSections];
        }
        if (!ranges || !ranges.length) {
            dropOnce(cellDrops, name, 'noPeriod');
            return;
        }

        var beforeWeek = lines.slice(1, wsIndex);
        var teacher = '';
        var noteParts = [];
        if (beforeWeek.length === 1) {
            teacher = beforeWeek[0];
        } else if (beforeWeek.length > 1) {
            teacher = beforeWeek[beforeWeek.length - 1] || '';
            noteParts = beforeWeek.slice(0, -1);
        }

        if (/^\[[0-9]+(?:-[0-9]+)?\]班$/.test(teacher) || /^\d+$/.test(teacher) ||
            WEEK_ANCHOR_RE.test(teacher) || SEC_TAG_RE.test(teacher)) {
            noteParts.push(teacher);
            teacher = '';
        }

        teacher = clean(teacher.replace(TEACHER_PREFIX, ''));
        if (!teacher || isPlaceholder(teacher)) teacher = null;

        var cleanNotes = [];
        for (i = 0; i < noteParts.length; i++) {
            var np = clean(noteParts[i]);
            if (np && !isPlaceholder(np)) cleanNotes.push(np);
        }
        var note = cleanNotes.length ? cleanNotes.join(' ') : null;

        var location = '';
        for (i = wsIndex + 1; i < lines.length; i++) {
            if (clean(lines[i])) {
                location = clean(lines[i]);
                break;
            }
        }
        location = clean(location.replace(ROOM_PREFIX, ''));
        if (!location || isPlaceholder(location)) location = null;

        for (var g = 0; g < ranges.length; g++) {
            out.push({
                name: name,
                teacher: teacher,
                note: note,
                location: location,
                day: day,
                weeks: weeks,
                periods: ranges[g],
                stats: st
            });
        }
    }

    var order = [];
    var byCourse = {};

    function registerCandidate(item, cellDrops) {
        if (!item.periods) {
            dropOnce(cellDrops, item.name, 'noPeriod');
            return;
        }
        if (item.periods.end > MAX_PERIOD) {
            dropOnce(cellDrops, item.name, 'overPeriod');
            return;
        }
        addStats(item.stats);
        // 分组键带教师，不同教师绝不合并
        var key = item.name + SEP + (item.teacher || '');
        var course = byCourse[key];
        if (!course) {
            course = { name: item.name, teacher: item.teacher, note: item.note, entries: [], seen: {} };
            byCourse[key] = course;
            order.push(key);
        } else if (item.note) {
            if (!course.note) course.note = item.note;
            else if (course.note.indexOf(item.note) < 0) course.note = course.note + ' ' + item.note;
        }
        var entry = {
            day: item.day,
            start: item.periods.start,
            end: item.periods.end,
            weeks: item.weeks,
            location: item.location
        };
        var entryKey = [entry.day, entry.start, entry.end, entry.weeks.join(','), entry.location || ''].join(SEP);
        if (course.seen[entryKey]) return;
        course.seen[entryKey] = true;
        course.entries.push(entry);
        if (!item.teacher) addUnique(missingTeacherNames, item.name);
        if (!item.location) addUnique(missingRoomNames, item.name);
    }

    for (var ri = 0; ri < rows.length; ri++) {
        var row = rows[ri];
        var rowSections = rowSectionsOf(row.sectionHeader);
        var touched = [];
        var countedMerged = [];
        for (var d = 1; d <= 7; d++) {
            var cell = cellAtGridCol(row.cells, dayColOf[d]);
            if (!cell) continue;
            if (touched.indexOf(cell) < 0) touched.push(cell);
            var hasContent = (cell.pBlocks && cell.pBlocks.length) || (cell.lines && cell.lines.length);
            if (hasContent && spanOf(cell) > 1 && countedMerged.indexOf(cell) < 0) {
                countedMerged.push(cell);
                mergedCells++;
            }
            var cellDrops = {};
            var blocks = splitCellIntoBlocks(cell);
            var candidates = [];
            for (var b = 0; b < blocks.length; b++) {
                parseBlock(blocks[b], d, rowSections, cellDrops, candidates);
            }
            for (var w = 0; w < candidates.length; w++) {
                registerCandidate(candidates[w], cellDrops);
            }
        }
        for (var mc = 0; mc < row.cells.length; mc++) {
            var rcCell = row.cells[mc];
            var rcHas = (rcCell.pBlocks && rcCell.pBlocks.length) || (rcCell.lines && rcCell.lines.length);
            if (rcHas && touched.indexOf(rcCell) < 0) unmappedCells++;
        }
    }

    if (order.length === 0) {
        if (droppedTotal > 0) {
            throw new Error(clipText('本学期没有解析到任何课程：课表里的 ' + droppedTotal +
                ' 个上课安排都没能认出来（周次或节次的写法不认识，或节次超出 ' + MAX_PERIOD +
                ' 节）。' + (droppedNames.length ? '包含：' + droppedNames.join('；') + '。' : '') +
                '请把教务页面的课表截图反馈给空课', MAX_WARNING_TEXT));
        }
        throw new Error(
            '本学期没有解析到任何课程：可能是还没排课，或教务页面改了结构（也可能登录状态已失效）'
        );
    }

    function mergeAdjacent(list) {
        var groups = {};
        var keys = [];
        var i;
        for (i = 0; i < list.length; i++) {
            var e = list[i];
            var k = [e.day, e.location || '', e.weeks.join(',')].join(SEP);
            if (!groups[k]) {
                groups[k] = [];
                keys.push(k);
            }
            groups[k].push(e);
        }
        var out = [];
        for (var g = 0; g < keys.length; g++) {
            var items = groups[keys[g]].slice(0);
            items.sort(function (a, b) { return (a.start - b.start) || (a.end - b.end); });
            var cur = null;
            for (i = 0; i < items.length; i++) {
                var item = items[i];
                if (!cur) {
                    cur = { day: item.day, start: item.start, end: item.end, weeks: item.weeks, location: item.location };
                    continue;
                }
                if (item.start >= cur.start && item.end <= cur.end) continue;
                if (item.start <= cur.end || (item.start === cur.end + 1 && !NO_MERGE_AFTER[cur.end])) {
                    if (item.end > cur.end) cur.end = item.end;
                    continue;
                }
                out.push(cur);
                cur = { day: item.day, start: item.start, end: item.end, weeks: item.weeks, location: item.location };
            }
            if (cur) out.push(cur);
        }
        return out;
    }

    function unionWeeks(list) {
        var groups = {};
        var keys = [];
        var i;
        for (i = 0; i < list.length; i++) {
            var e = list[i];
            var k = [e.day, e.start, e.end, e.location || ''].join(SEP);
            if (!groups[k]) {
                groups[k] = { day: e.day, start: e.start, end: e.end, weeks: [], location: e.location };
                keys.push(k);
            }
            for (var w = 0; w < e.weeks.length; w++) {
                if (groups[k].weeks.indexOf(e.weeks[w]) < 0) groups[k].weeks.push(e.weeks[w]);
            }
        }
        var out = [];
        for (var g = 0; g < keys.length; g++) {
            groups[keys[g]].weeks.sort(function (a, b) { return a - b; });
            out.push(groups[keys[g]]);
        }
        return out;
    }

    var maxWeek = 0;
    var maxPeriod = 0;
    for (var oi = 0; oi < order.length; oi++) {
        var held = byCourse[order[oi]];
        held.merged = unionWeeks(mergeAdjacent(held.entries));
        for (var ei = 0; ei < held.merged.length; ei++) {
            var me = held.merged[ei];
            if (me.end > maxPeriod) maxPeriod = me.end;
            if (me.weeks[me.weeks.length - 1] > maxWeek) maxWeek = me.weeks[me.weeks.length - 1];
        }
    }

    var courses = [];
    for (var ci = 0; ci < order.length; ci++) {
        var item = byCourse[order[ci]];
        var outBlocks = [];
        var blockSeen = {};
        for (var mi = 0; mi < item.merged.length; mi++) {
            var m2 = item.merged[mi];
            var runs = runsOf(m2.weeks);
            for (var rn = 0; rn < runs.length; rn++) {
                var block = {
                    dayOfWeek: m2.day,
                    startPeriod: m2.start,
                    endPeriod: m2.end,
                    startWeek: runs[rn].start,
                    endWeek: runs[rn].end,
                    weekType: runs[rn].weekType,
                    location: m2.location
                };
                var blockKey = [block.dayOfWeek, block.startPeriod, block.endPeriod, block.startWeek,
                    block.endWeek, block.weekType, block.location || ''].join(SEP);
                if (blockSeen[blockKey]) continue;
                blockSeen[blockKey] = true;
                outBlocks.push(block);
            }
        }
        outBlocks.sort(function (a, b) {
            return (a.dayOfWeek - b.dayOfWeek) || (a.startPeriod - b.startPeriod) ||
                (a.startWeek - b.startWeek) || (a.endWeek - b.endWeek);
        });
        courses.push({ name: item.name, teacher: item.teacher, note: item.note || null, blocks: outBlocks });
    }

    if (!data.now) throw new Error('无法确定今天的日期，无法推算开学日期，请重新导入');

    var term = data.term || {};
    var rawTermCode = clean(term.code);
    var rawTermName = clean(term.name);

    function termNameFromCode(code) {
        var m = /^(\d{4})-(\d{4})-(\d)$/.exec(clean(code));
        if (!m) return '';
        if (m[3] === '1') return m[1] + '-' + m[2] + '学年第一学期';
        if (m[3] === '2') return m[1] + '-' + m[2] + '学年第二学期';
        if (m[3] === '3') return m[1] + '-' + m[2] + '学年第三学期';
        return m[1] + '-' + m[2] + '学年第' + m[3] + '学期';
    }

    function inferTermFromDate(isoDate) {
        var m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(clean(isoDate));
        if (!m) return '';
        var year = parseInt(m[1], 10);
        var month = parseInt(m[2], 10);
        if (month >= 8) return year + '-' + (year + 1) + '学年第一学期';
        if (month === 1) return (year - 1) + '-' + year + '学年第一学期';
        return (year - 1) + '-' + year + '学年第二学期';
    }

    function anchorFromTermCode(code) {
        var m = /^(\d{4}).*?(\d)$/.exec(clean(code));
        if (!m) return null;
        var year = parseInt(m[1], 10);
        var termType = m[2];
        var anchor = termType === '1' ? (year + '-09-08') : ((year + 1) + '-03-02');
        return mondayOf(anchor);
    }

    var termName = '';
    if (rawTermName) termName = termNameFromCode(rawTermName) || rawTermName;
    else termName = termNameFromCode(rawTermCode);

    var inferredTerm = false;
    if (!termName) {
        termName = inferTermFromDate(data.now) || (SCHOOL_NAME + '当前学期');
        inferredTerm = true;
    }

    var anchoredDay = anchorFromTermCode(rawTermCode);
    var firstDay = anchoredDay || mondayOf(data.now);
    if (!firstDay) throw new Error('无法确定今天的日期，无法推算开学日期，请重新导入');

    if (anchoredDay) {
        pushWarning('学校课表页面未提供教学周历，开学日期已按学期锚点推算为 ' + firstDay + '，请在「学期管理」里核对');
    } else {
        pushWarning('学校课表页面未提供教学周历且未识别出学期代码，开学日期已按最近的周一（' + firstDay + '）推算，请在「学期管理」里核对');
    }

    if (inferredTerm) {
        pushWarning('课表页上找不到学年学期信息，已按当前日期推算学期名称为「' + shortName(termName) + '」，请在「学期管理」里核对');
    } else if (term.source === 'first' && Number(term.count) > 1) {
        pushWarning('教务页面没有标明当前选中哪一学期，已按列表第一项（' + shortName(termName) + '）导入，请在「学期管理」里核对');
    }

    var zcRaw = Math.floor(Number(data.zcMaxWeek) || 0);
    var zcMax = zcRaw > 0 ? Math.min(zcRaw, MAX_WEEK) : 0;
    var totalWeeks;
    if (zcMax > 0) {
        if (zcRaw > MAX_WEEK) {
            pushWarning('教务周次列表里的最大周数是 ' + zcRaw + ' 周，超过了上限 ' + MAX_WEEK +
                ' 周，已按 ' + MAX_WEEK + ' 周计，请在「学期管理」里核对');
        }
        if (maxWeek > zcMax) {
            totalWeeks = Math.min(maxWeek, MAX_WEEK);
            pushWarning('课表里有到第 ' + maxWeek + ' 周的课，比周次列表里的 ' + zcMax +
                ' 周更晚，已抬高至 ' + totalWeeks + ' 周，请在「学期管理」里核对');
        } else {
            totalWeeks = zcMax;
        }
    } else {
        var wantedWeeks = Math.max(FALLBACK_TOTAL_WEEKS, maxWeek);
        totalWeeks = Math.min(wantedWeeks, MAX_WEEK);
        if (wantedWeeks > MAX_WEEK) {
            pushWarning('学期总周数算出来是 ' + wantedWeeks + ' 周，超过了上限 ' + MAX_WEEK +
                ' 周，已按 ' + MAX_WEEK + ' 周计，请在「学期管理」里核对');
        }
        if (maxWeek > FALLBACK_TOTAL_WEEKS) {
            pushWarning('教务页面没有给出学期总周数，课表里有到第 ' + maxWeek + ' 周的课，已按 ' + totalWeeks +
                ' 周计，请在「学期管理」里核对');
        } else {
            pushWarning('教务页面没有给出学期总周数，已按 ' + FALLBACK_TOTAL_WEEKS + ' 周计，请在「学期管理」里核对');
        }
    }

    if (data.filtered === true) {
        pushWarning('当前页面选定了单个周次，导入的可能不是整学期课表，请在课表页把周次切回「全部」后核对');
    }

    if (headerLabels === 0) {
        pushWarning('课表顶部没有认出星期几的标题，已按课表最右边 7 列推断为星期一到星期日' +
            (tableCols > 0 ? '（本表共 ' + tableCols + ' 列）' : '') +
            '，课表可能整体错位，请核对导入结果');
    } else {
        if (headerLabels < 7) {
            pushWarning('课表顶部只认出了 ' + headerLabels + ' 天的星期名称，其余 ' + guessedDays +
                ' 天按课表最右边 7 列推断，请核对导入结果');
        }
        if (headerCellsCount > 7) {
            pushWarning('课表顶部出现了 ' + headerCellsCount + ' 个星期名称，比星期一到星期日多：' +
                '同一天以第一次出现的为准，请核对导入结果');
        }
    }
    if (unplacedDays > 0) {
        pushWarning('有 ' + unplacedDays + ' 天在课表里找不到对应的位置，这几天的课没有导入，请核对导入结果');
    }
    if (unmappedCells > 0) {
        pushWarning('有 ' + unmappedCells + ' 个格子里有课，但对不上星期几，这些课没有导入，请核对导入结果');
    }
    if (noColCells > 0) {
        pushWarning('有 ' + noColCells + ' 个格子无法确定它是星期几，已跳过，这些格子里的内容没有导入，请核对导入结果');
    }
    if (mergedCells > 0) {
        pushWarning('有 ' + mergedCells + ' 处课占了连续几天的格子，这些课被同时放进了这几天，请核对导入结果');
    }

    // ---- 节次时间推导、整表校验与 H3 补齐 ----
    var derived = derivePeriodTimes();
    var periodTimes = derived.valid ? derived.slots : null;
    var basePeriodCount = periodTimes ? periodTimes.length : 0;
    var filledByBuiltin = [];
    var filledBySequence = [];
    var uncoveredFrom = 0;
    var usedBuiltinFallback = false;

    if (!periodTimes && maxPeriod > BUILTIN_SLOT_TIMES.length) {
        usedBuiltinFallback = true;
        periodTimes = [];
        for (var bi = 0; bi < BUILTIN_SLOT_TIMES.length; bi++) {
            var bParts = BUILTIN_SLOT_TIMES[bi].split('-');
            periodTimes.push({ periodIndex: bi + 1, start: bParts[0], end: bParts[1] });
        }
        basePeriodCount = periodTimes.length;
    }

    if (periodTimes) {
        for (var extra = basePeriodCount + 1; extra <= maxPeriod; extra++) {
            var prevEnd = minutesOf(periodTimes[periodTimes.length - 1].end);
            var builtin = extra <= BUILTIN_SLOT_TIMES.length ? BUILTIN_SLOT_TIMES[extra - 1].split('-') : null;
            if (builtin && minutesOf(builtin[0]) >= prevEnd) {
                periodTimes.push({ periodIndex: extra, start: builtin[0], end: builtin[1] });
                filledByBuiltin.push(extra);
            } else {
                var nextStart = prevEnd + EXTEND_BREAK_MINUTES;
                var nextEnd = nextStart + EXTEND_CLASS_MINUTES;
                if (nextEnd > MAX_MINUTE) {
                    uncoveredFrom = extra;
                    break;
                }
                periodTimes.push({ periodIndex: extra, start: clockText(nextStart), end: clockText(nextEnd) });
                filledBySequence.push(extra);
            }
        }
    }

    if (derived.valid) {
        pushWarning('节次时间按教务页面每大节的起止时间均分推算，学校如有课间调整，请在「学期管理」里核对');
    } else if (usedBuiltinFallback) {
        pushWarning('未能从课表里读出有效的节次时间，已改用空课默认 12 节时间作为基础，请在「学期管理」里核对');
    } else {
        pushWarning('未能从课表里读出有效的节次时间，已改用空课默认节次时间，请在「学期管理」里核对');
    }

    if (filledByBuiltin.length) {
        pushWarning('课表用到了第 ' + filledByBuiltin[0] + (filledByBuiltin.length > 1 ? ' 至 ' + filledByBuiltin[filledByBuiltin.length - 1] : '') +
            ' 节，页面节次时间只有 ' + basePeriodCount + ' 节，已按通用节次时间补上，请在「学期管理」里核对');
    }
    if (filledBySequence.length) {
        pushWarning('课表用到了第 ' + filledBySequence[0] + (filledBySequence.length > 1 ? ' 至 ' + filledBySequence[filledBySequence.length - 1] : '') +
            ' 节，已有节次时间不够用，已按上一节下课后课间 ' + EXTEND_BREAK_MINUTES +
            ' 分钟、每节 ' + EXTEND_CLASS_MINUTES + ' 分钟顺推补上，请在「学期管理」里核对');
    }
    if (uncoveredFrom) {
        pushWarning('课表用到了第 ' + uncoveredFrom + ' 节及以后，顺推的时间会越过当天 23:59，' +
            '这些节次没有补上时间（课程已导入），请在「学期管理」里补上');
    }

    var remarkText = shortName(data.remarks);
    if (remarkText) {
        pushWarning('教务课表下面还有备注「' + remarkText + '」：没排定时间的课程不会出现在导入结果里，请回教务核对后手动添加');
    }

    if (droppedTotal > 0) {
        var parts3 = [];
        if (noNameBlocks) parts3.push('没认出课名 ' + noNameBlocks + ' 个');
        if (noWeekBlocks) parts3.push('没认出周次 ' + noWeekBlocks + ' 个');
        if (noPeriodBlocks) parts3.push('没认出节次 ' + noPeriodBlocks + ' 个');
        if (overPeriodBlocks) parts3.push('节次超出 ' + MAX_PERIOD + ' 节 ' + overPeriodBlocks + ' 个');
        pushWarning('有 ' + droppedTotal + ' 个上课安排没能认出来，已跳过（' + parts3.join('，') + '）。' +
            '教务页面的写法可能有变化，欢迎反馈。包含：' + droppedNames.join('；'));
    }

    if (missingTeacherNames.length || missingRoomNames.length) {
        var fieldParts = [];
        if (missingTeacherNames.length) fieldParts.push(missingTeacherNames.length + ' 门课没给上课教师');
        if (missingRoomNames.length) fieldParts.push(missingRoomNames.length + ' 门课没给上课地点');
        var sampleNames = missingTeacherNames.slice(0);
        for (var sr = 0; sr < missingRoomNames.length; sr++) addUnique(sampleNames, missingRoomNames[sr]);
        var emptyText = missingTeacherNames.length && missingRoomNames.length
            ? '教师或地点暂时空着'
            : (missingTeacherNames.length ? '教师暂时空着' : '上课地点暂时空着');
        pushWarning('有 ' + fieldParts.join('、') + '（例如 ' + namesText(sampleNames) + '）：已照常导入，' +
            emptyText + '，可在「编辑课程」里补上');
    }

    if (serialGroups > 0) {
        pushWarning('有 ' + serialGroups + ' 处括号里只写了纯数字（如「(1)」「(1-2)」）：那是教学班序号不是周次，' +
            '已忽略，请核对这几门课的周次');
    }
    if (noteGroups > 0) {
        pushWarning('有 ' + noteGroups + ' 处周次里的括号备注（如「' + shortName(noteSample) + '」）不是周次，' +
            '已忽略，请核对这几门课的周次');
    }
    if (droppedWeeks > 0) {
        pushWarning('有 ' + droppedWeeks + ' 个周次超出 1~' + MAX_WEEK + ' 周，已丢弃（教务给出的周次不正常）');
    }
    if (orphanMarkers > 0) {
        pushWarning('有 ' + orphanMarkers + ' 处「单/双」标记找不到对应的周次（教务数据写得不完整），这些标记已忽略');
    }
    if (ambiguousMarks > 0) {
        var marks = ambiguousSamples.length ? '（' + ambiguousSamples.map(shortName).join('、') + '）' : '';
        pushWarning('有 ' + ambiguousMarks + ' 处周次里的单双 / 隔周标记认不出来' + marks +
            '，这些周次已按「每周都上」处理，请核对导入结果');
    }

    var termOut = {
        name: termName,
        firstDay: firstDay,
        totalWeeks: totalWeeks,
        courses: courses
    };
    if (periodTimes) {
        termOut.periodTimes = periodTimes;
    }

    return JSON.stringify({
        specVersion: 1,
        kind: 'schedule',
        ocrAssisted: false,
        warnings: finalWarnings(),
        terms: [termOut]
    });
})()