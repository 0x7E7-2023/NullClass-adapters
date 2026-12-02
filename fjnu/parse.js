(function () {
    // 福建师范大学（研究生）（table#table1.timeTable）课表解析
    // 移植自 shiguang_warehouse 的 FJNU/fjnu_01.js（191 行，MIT，上游作者 Hui0069）
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse
    //   上游快照 30a1a15（2026-12-01），本校脚本提交 fffe99b（2026-09-23）。参照模板：nchu、fafu。
    // 上游的核心：校验 周一..周日,自定 表头与 第1节..第12节 行结构，使用 occupied + rowspan + .displaynone 校验占位格，
    // 从 .tddiv 内 table 读取双列键值对（课程/校区/教室/起始周/单双周/教师），展开周次与单双交集并合并同课同师，
    // 并内置 12 节作息时间（08:20-22:00）。
    //
    // 移植改动（逐条对应 AUDIT.md）：
    //   1. 支持 7 列（周一..周日）或 8 列（周一..周日,自定）表头与第 1..N 节连续行校验；第 8 列「自定」不再整表报错崩溃，
    //      而是跳过该列课程并把课名（经 shortName 截短）计入提醒；若全表无有效课程则按空课表报错；
    //   2. 块内字段缺失、重复键、缺少表格或异常行计数提醒并跳过；校区、教室、教师各自先排除占位词
    //      （未知/待定/暂无/无/未指定/<待定>等）再拼接 [校区, 教室]，避免出现「旗山 暂无教室」，无值交 null 并汇总提醒；
    //   3. 周次支持逗号/顿号/斜杠/波浪线/连字符/单双前后缀/裸单双/整串末尾单双/共N周剥离/防数字教室 3-204 吞并，
    //      单双周支持 全部/单/双/单周/双周 并与起始周取交集过滤（超 30 周丢弃并提醒，交集为空或无法识别跳过并提醒）；
    //   4. 内置上游 12 节表（08:20-22:00），超出 12 节按 H3 补齐（第 13 节 22:05-22:50、第 14 节 22:55-23:40，第 15 节越 23:59 截停并提醒）；
    //   5. 缺 semesterName 时按 now 推算学期名并提醒，开学日按学期锚点或 now 最近周一推算并必出提醒，
    //      总周数默认 20 最高抬至 30；同课不同教师不合并，全部动态原文经 shortName 截到 20 字，提醒满 20 条准确汇总 N = total - 19；全部 ES5 语法。

    var data = JSON.parse(typeof __ncInput === 'undefined' ? '{}' : __ncInput);
    if (!data || typeof data !== 'object') {
        throw new Error('没有拿到教务数据，请重新登录教务系统后再点「提取课表」');
    }

    var SCHOOL_NAME = '福建师范大学（研究生）';

    // 上游 FJNU/fjnu_01.js lines 7-20 的 12 节作息时间表（08:20-22:00）
    var FJNU_SLOT_TIMES = [
        '08:20-09:05', '09:15-10:00', '10:20-11:05', '11:15-12:00',
        '14:00-14:45', '14:55-15:40', '15:50-16:35', '16:45-17:30',
        '18:30-19:15', '19:25-20:10', '20:20-21:05', '21:15-22:00'
    ];

    // 空课内置 12 节默认表（H3 补齐时先看同号节次能否接上）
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

    var WEEKDAY_NAMES = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
    var REQUIRED_KEYS = ['课程', '校区', '教室', '起始周', '单双周', '教师'];

    var PLACEHOLDERS = {
        '未知': 1, '待定': 1, '暂无': 1, '无': 1, '未指定': 1,
        '待安排': 1, 'none': 1, 'null': 1, 'undefined': 1, 'nil': 1, '--': 1,
        '无教师': 1, '无老师': 1, '无教室': 1, '无地点': 1, '无校区': 1, '不安排教室': 1,
        '未知教师': 1, '未知老师': 1, '暂无教师': 1, '暂无老师': 1, '待定教师': 1, '待定老师': 1, '未指定教师': 1, '未指定老师': 1,
        '暂无教室': 1, '暂无地点': 1, '未知地点': 1, '未知教室': 1, '待定地点': 1, '待定教室': 1, '未指定地点': 1, '未指定教室': 1,
        '未知校区': 1, '暂无校区': 1, '待定校区': 1, '未指定校区': 1
    };

    function clean(value) {
        if (value === null || value === undefined) return '';
        return String(value).replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
    }

    function isPlaceholder(text) {
        var norm = clean(text).replace(/[<>\[\]()（）\s]/g, '').toLowerCase();
        return !norm || PLACEHOLDERS[norm] === 1;
    }

    function cleanField(text) {
        var s = clean(text);
        if (!s || isPlaceholder(s)) return '';
        return s;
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

    var warnings = [];

    function pushWarning(message) {
        var text = clipText(clean(message), MAX_WARNING_TEXT);
        if (!text || warnings.indexOf(text) >= 0) return;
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
        var m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(clean(isoDate));
        if (!m) return null;
        var y = parseInt(m[1], 10);
        var mo = parseInt(m[2], 10);
        var d = parseInt(m[3], 10);
        var day = new Date(y, mo - 1, d);
        if (day.getFullYear() !== y || day.getMonth() !== mo - 1 || day.getDate() !== d) return null;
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

    function fullWidthToHalf(source) {
        return source
            .replace(/[０-９]/g, function (ch) {
                return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0);
            })
            .replace(/（/g, '(')
            .replace(/）/g, ')')
            .replace(/[，、；;\/／]/g, ',')
            .replace(/[～~—－–至]/g, '-');
    }

    var noTableBlockCount = 0;
    var badRowBlockCount = 0;
    var duplicateKeyBlockCount = 0;
    var missingFieldBlockCount = 0;
    var noNameBlocks = 0;
    var noWeekBlocks = 0;
    var noWeekNames = [];
    var badParityBlocks = 0;
    var badParityNames = [];
    var emptyIntersectionBlocks = 0;
    var emptyIntersectionNames = [];
    var customColBlocks = 0;
    var customColNames = [];
    var unrecognizedCellCount = 0;
    var droppedTotal = 0;
    var droppedNames = [];

    var droppedWeeks = 0;
    var ambiguousMarks = 0;
    var ambiguousSamples = [];
    var serialGroups = 0;
    var noteGroups = 0;
    var noteSample = '';
    var orphanMarkers = 0;
    var missingTeacherNames = [];
    var missingRoomNames = [];

    function newStats() {
        return { serial: 0, notes: 0, noteSample: '', dropped: 0, orphan: 0, ambiguous: 0, samples: [] };
    }

    function addStats(st) {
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

    function weeksIn(source, st) {
        var cleaned = clean(source);
        if (!cleaned) return [];
        cleaned = cleaned.replace(/(?:星期|礼拜)\s*[一二三四五六日天1-7]/g, ' ');
        cleaned = cleaned.replace(/周[一二三四五六日天]/g, ' ');
        cleaned = cleaned.replace(/[\[【][^\]】]*[\]】]/g, ' ');
        cleaned = cleaned.replace(/第?\s*[0-9]{1,2}(?:\s*[-~～]\s*[0-9]{1,2})?\s*小?节/g, ' ');
        cleaned = cleaned.replace(/共\s*[0-9]+\s*周?/g, '');
        cleaned = cleaned.replace(/\s*[-～－−–—~至到]\s*/g, '-');
        cleaned = clean(fullWidthToHalf(cleaned));
        if (!cleaned) return [];

        // 无[周单双]锚点且形如 3-204 / 1-101 时视作数字教室号而非周次
        if (!/[周单双]/.test(cleaned) && /^[0-9]+-[0-9]+$/.test(cleaned)) {
            var bareEnd = parseInt(cleaned.split('-')[1], 10);
            if (bareEnd > MAX_WEEK) return [];
        }
        cleaned = clean(cleaned.replace(/(^|\s)([0-9]+)-([0-9]+)(?=\s|$)/g, function (all, sp, a, b) {
            return parseInt(b, 10) > MAX_WEEK ? sp : all;
        }));
        if (!cleaned) return [];

        var globalMark = '';
        var trailingAll = /^((?:第\s*)?[0-9][0-9\s,第周-]*)\s*\((单|双)周?\)$/.exec(cleaned);
        if (trailingAll && !/[单双]/.test(trailingAll[1])) {
            globalMark = trailingAll[2];
            cleaned = clean(trailingAll[1]);
        }

        cleaned = cleaned.replace(/(^|,)\s*([单双])\s+(?=第?\s*[0-9])/g, '$1$2');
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
        cleaned = cleaned.replace(/周/g, '');
        cleaned = cleaned.replace(/第/g, '');

        var commaGroups = cleaned.split(/[,]+/);
        var segments = [];
        var gIdx;
        var i;
        for (gIdx = 0; gIdx < commaGroups.length; gIdx++) {
            var tokens = clean(commaGroups[gIdx]).replace(/\s+/g, ',').split(/[,]+/);
            var groupSegs = [];
            for (i = 0; i < tokens.length; i++) {
                var tok = clean(tokens[i]);
                if (tok) groupSegs.push(tok);
            }
            for (i = 0; i < groupSegs.length; i++) {
                if (/[0-9]/.test(groupSegs[i])) continue;
                if (groupSegs[i].indexOf('单') < 0 && groupSegs[i].indexOf('双') < 0 && groupSegs[i].indexOf('隔') < 0) continue;
                var into = -1;
                var near;
                for (near = i - 1; near >= 0; near--) {
                    if (/[0-9]/.test(groupSegs[near])) { into = near; break; }
                }
                for (near = i + 1; into < 0 && near < groupSegs.length; near++) {
                    if (/[0-9]/.test(groupSegs[near])) { into = near; break; }
                }
                if (into < 0) { st.orphan++; continue; }
                groupSegs[into] = groupSegs[into] + groupSegs[i];
                groupSegs[i] = '';
            }
            for (i = 0; i < groupSegs.length; i++) {
                if (groupSegs[i]) segments.push(groupSegs[i]);
            }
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

    function parseParityMode(rawParity) {
        var mode = clean(rawParity).replace(/\s+/g, '');
        if (mode === '全部') return 'ALL';
        if (mode === '单' || mode === '单周') return 'ODD';
        if (mode === '双' || mode === '双周') return 'EVEN';
        return '';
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

    function noteDropped(name, reason) {
        droppedTotal++;
        if (droppedNames.length < 3) {
            droppedNames.push((name ? shortName(name) : '未命名课程') + '（' + reason + '）');
        }
    }

    function extractRawCourseName(block) {
        var pairs = block && Array.isArray(block.pairs) ? block.pairs : [];
        for (var i = 0; i < pairs.length; i++) {
            var pair = pairs[i];
            if (!Array.isArray(pair) || pair.length < 2) continue;
            var k = clean(pair[0]).replace(/[\s：:]/g, '');
            if (k === '课程') return clean(pair[1]);
        }
        return '';
    }

    function readBlockFields(block) {
        if (!block || typeof block !== 'object') {
            noTableBlockCount++;
            noteDropped('', '详情结构异常');
            return null;
        }
        if (block.hasTable === false) {
            noTableBlockCount++;
            noteDropped('', '缺少详情表格');
            return null;
        }
        if (Number(block.badRowCount) > 0) {
            badRowBlockCount++;
            noteDropped(extractRawCourseName(block), '详情行列不完整');
            return null;
        }
        var pairs = Array.isArray(block.pairs) ? block.pairs : [];
        var fields = {};
        var i;
        for (i = 0; i < pairs.length; i++) {
            var pair = pairs[i];
            if (!Array.isArray(pair) || pair.length !== 2) {
                badRowBlockCount++;
                noteDropped(extractRawCourseName(block), '详情行列不完整');
                return null;
            }
            var k = clean(pair[0]).replace(/[\s：:]/g, '');
            if (!k) {
                badRowBlockCount++;
                noteDropped(extractRawCourseName(block), '详情名称为空');
                return null;
            }
            if (Object.prototype.hasOwnProperty.call(fields, k)) {
                duplicateKeyBlockCount++;
                noteDropped(fields['课程'] || extractRawCourseName(block), '详情出现重复项目');
                return null;
            }
            fields[k] = clean(pair[1]);
        }
        for (i = 0; i < REQUIRED_KEYS.length; i++) {
            var req = REQUIRED_KEYS[i];
            if (!Object.prototype.hasOwnProperty.call(fields, req)) {
                missingFieldBlockCount++;
                noteDropped(fields['课程'] || '', '缺少必要信息');
                return null;
            }
        }
        return fields;
    }

    // ---- 1. 表头与节次行校验 ----
    var headers = Array.isArray(data.headers) ? data.headers : [];
    var colCount = headers.length;
    if (colCount !== 7 && colCount !== 8) {
        throw new Error('课表星期表头列数已变化，无法确定课程位置，请反馈给空课');
    }
    for (var hi = 0; hi < 7; hi++) {
        if (clean(headers[hi]) !== WEEKDAY_NAMES[hi]) {
            throw new Error('课表星期表头已变化，无法确定课程位置，请反馈给空课');
        }
    }
    if (colCount === 8 && clean(headers[7]) !== '自定') {
        throw new Error('课表第 8 列表头已变化，无法确定课程位置，请反馈给空课');
    }

    var rows = Array.isArray(data.rows) ? data.rows : [];
    if (!rows.length) {
        throw new Error('课表节次行缺失，无法确定上课节次，请重新查询课表后再提取');
    }
    var sections = [];
    var ri;
    for (ri = 0; ri < rows.length; ri++) {
        var row = rows[ri];
        var lbl = row ? clean(row.sectionLabel) : '';
        var secM = /^第\s*(\d+)\s*节$/.exec(lbl);
        if (!secM) {
            throw new Error('课表节次行结构已变化，无法认出节次，请重新查询课表后再提取');
        }
        var secNum = parseInt(secM[1], 10);
        if (secNum !== ri + 1 || secNum > MAX_PERIOD) {
            throw new Error('课表节次编号不是从第 1 节连续递增，请重新查询课表后再提取');
        }
        sections.push(secNum);
        var rowCells = row && Array.isArray(row.cells) ? row.cells : [];
        if (rowCells.length !== colCount) {
            throw new Error('课表列数异常，请等待课表加载完成后重新提取');
        }
    }

    // ---- 2. occupied + rowspan + .displaynone 校验与取课 ----
    var occupied = [];
    for (var oi0 = 0; oi0 < colCount; oi0++) occupied.push({});

    var cellStyleBlockTotal = 0;
    var order = [];
    var byCourse = {};

    for (ri = 0; ri < rows.length; ri++) {
        var cells = rows[ri].cells;
        for (var col = 0; col < colCount; col++) {
            var cell = cells[col] || {};
            var blocks = Array.isArray(cell.blocks) ? cell.blocks : [];
            cellStyleBlockTotal += blocks.length;

            if (cell.isDisplayNone) {
                var unexpected = Number(cell.unexpectedBlockCount) || 0;
                if (blocks.length > 0 || unexpected > 0 || !occupied[col][ri]) {
                    throw new Error('课表隐藏占位格与连续节次不一致，请重新查询课表后再提取');
                }
                continue;
            }
            if (occupied[col][ri]) {
                throw new Error('课表连续节次重叠，无法确定上课位置，请重新查询课表后再提取');
            }

            if (!blocks.length) {
                if (clean(cell.rawText)) unrecognizedCellCount++;
                continue;
            }

            var span = parseInt(cell.rowspan === undefined ? 1 : cell.rowspan, 10);
            if (isNaN(span) || span < 1 || ri + span > sections.length ||
                sections[ri + span - 1] !== sections[ri] + span - 1) {
                throw new Error('课表中存在连续节次无效的课程格，请重新查询课表后再提取');
            }
            for (var off = 1; off < span; off++) {
                occupied[col][ri + off] = true;
            }

            // 第 8 列「自定」：跳过并按课名记入提醒，不整表崩溃
            if (col === 7) {
                for (var cb = 0; cb < blocks.length; cb++) {
                    customColBlocks++;
                    var customName = extractRawCourseName(blocks[cb]);
                    addUnique(customColNames, customName || '未命名课程');
                }
                continue;
            }

            var day = col + 1;
            var startPeriod = sections[ri];
            var endPeriod = sections[ri] + span - 1;

            for (var bi = 0; bi < blocks.length; bi++) {
                var fields = readBlockFields(blocks[bi]);
                if (!fields) continue;

                var name = clean(fields['课程']);
                if (!name || isPlaceholder(name)) {
                    noNameBlocks++;
                    noteDropped('', '缺少课程名称');
                    continue;
                }

                var parityMode = parseParityMode(fields['单双周']);
                if (!parityMode) {
                    badParityBlocks++;
                    addUnique(badParityNames, name);
                    noteDropped(name, '单双周设置无法识别');
                    continue;
                }

                var st = newStats();
                var rawWeeks = weeksIn(fields['起始周'], st);
                if (!rawWeeks.length) {
                    if (st.dropped > 0) droppedWeeks += st.dropped;
                    if (st.orphan > 0) orphanMarkers += st.orphan;
                    if (st.ambiguous > 0) addStats({ serial: 0, notes: 0, noteSample: '', dropped: 0, orphan: 0, ambiguous: st.ambiguous, samples: st.samples });
                    noWeekBlocks++;
                    addUnique(noWeekNames, name);
                    noteDropped(name, '没认出起始周');
                    continue;
                }
                addStats(st);

                var weeks = [];
                for (var wi = 0; wi < rawWeeks.length; wi++) {
                    var wv = rawWeeks[wi];
                    if (parityMode === 'ODD' && wv % 2 === 0) continue;
                    if (parityMode === 'EVEN' && wv % 2 === 1) continue;
                    weeks.push(wv);
                }
                if (!weeks.length) {
                    emptyIntersectionBlocks++;
                    addUnique(emptyIntersectionNames, name);
                    noteDropped(name, '起始周与单双周没有交集');
                    continue;
                }

                var campus = cleanField(fields['校区']);
                var room = cleanField(fields['教室']);
                var locationParts = [];
                if (campus) locationParts.push(campus);
                if (room) locationParts.push(room);
                var location = locationParts.length ? locationParts.join(' ') : null;

                var teacherRaw = cleanField(fields['教师']);
                var teacher = teacherRaw || null;

                var key = name + SEP + (teacher || '');
                var course = byCourse[key];
                if (!course) {
                    course = { name: name, teacher: teacher, entries: [], seen: {} };
                    byCourse[key] = course;
                    order.push(key);
                }

                var entry = {
                    day: day,
                    start: startPeriod,
                    end: endPeriod,
                    weeks: weeks,
                    location: location
                };
                var entryKey = [entry.day, entry.start, entry.end, entry.weeks.join(','), entry.location || ''].join(SEP);
                if (course.seen[entryKey]) continue;
                course.seen[entryKey] = true;
                course.entries.push(entry);

                if (!teacher) addUnique(missingTeacherNames, name);
                if (!location) addUnique(missingRoomNames, name);
            }
        }
    }

    var totalTddivCount = Number(data.totalTddivCount);
    var outsideTddivCount = (!isNaN(totalTddivCount) && totalTddivCount > cellStyleBlockTotal)
        ? (totalTddivCount - cellStyleBlockTotal)
        : 0;

    if (order.length === 0) {
        if (customColBlocks > 0 && droppedTotal === 0) {
            throw new Error(clipText('当前学期课表为空：只检测到 ' + customColBlocks +
                ' 处未固定上课时间的课程（' + namesText(customColNames) +
                '），请先在教务系统确认排课后再试', MAX_WARNING_TEXT));
        }
        if (droppedTotal > 0) {
            throw new Error(clipText('当前学期课表为空：课表里的 ' + droppedTotal +
                ' 个上课安排都没能认出来（' + droppedNames.join('；') +
                '），请把教务页面的课表截图反馈给空课', MAX_WARNING_TEXT));
        }
        throw new Error('当前学期课表为空：可能本学期还没排课，请在教务系统确认能看到课程后再点「提取课表」');
    }

    // ---- 3. 合并相邻/重叠节次与同节周次并集 ----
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
            var groupItems = groups[keys[g]].slice(0);
            groupItems.sort(function (a, b) { return (a.start - b.start) || (a.end - b.end); });
            var cur = null;
            for (i = 0; i < groupItems.length; i++) {
                var item = groupItems[i];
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
        var cItem = byCourse[order[ci]];
        var outBlocks = [];
        var blockSeen = {};
        for (var mi = 0; mi < cItem.merged.length; mi++) {
            var m2 = cItem.merged[mi];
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
        courses.push({ name: cItem.name, teacher: cItem.teacher, note: null, blocks: outBlocks });
    }

    // ---- 4. 节次时间：内置 12 节表 + H3 补齐（越 23:59 截停） ----
    var periodTimes = [];
    var iSlot;
    for (iSlot = 0; iSlot < FJNU_SLOT_TIMES.length; iSlot++) {
        var spParts = FJNU_SLOT_TIMES[iSlot].split('-');
        periodTimes.push({ periodIndex: iSlot + 1, start: spParts[0], end: spParts[1] });
    }
    var basePeriodCount = periodTimes.length;
    var filledByBuiltin = [];
    var filledBySequence = [];
    var uncoveredFrom = 0;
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

    // ---- 5. 学期名、开学日与总周数 ----
    function termNameFromCode(code) {
        var m = /^(\d{4})-(\d{4})[- ]?([123])$/.exec(clean(code));
        if (!m) return '';
        if (m[3] === '1') return m[1] + '-' + m[2] + ' 学年第一学期';
        if (m[3] === '2') return m[1] + '-' + m[2] + ' 学年第二学期';
        return m[1] + '-' + m[2] + ' 学年第三学期';
    }

    function inferTermFromDate(isoDate) {
        var m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(clean(isoDate));
        if (!m) return '';
        var year = parseInt(m[1], 10);
        var month = parseInt(m[2], 10);
        if (month >= 8) return year + '-' + (year + 1) + ' 学年第一学期';
        if (month === 1) return (year - 1) + '-' + year + ' 学年第一学期';
        return (year - 1) + '-' + year + ' 学年第二学期';
    }

    function anchorFromSemester(nameStr) {
        var s = clean(nameStr);
        if (!s) return null;
        var m = /(\d{4})-(\d{4})[- ]?([123])/.exec(s);
        var year, termType;
        if (m) {
            year = parseInt(m[1], 10);
            termType = m[3];
        } else {
            var m2 = /(\d{4})-\d{4}.*?(第一|第二|第三|[123]|秋|春|夏)(?:学期)?/.exec(s);
            if (m2) {
                year = parseInt(m2[1], 10);
                termType = (m2[2] === '第一' || m2[2] === '秋') ? '1' : ((m2[2] === '第二' || m2[2] === '春') ? '2' : ((m2[2] === '第三' || m2[2] === '夏') ? '3' : m2[2]));
            } else {
                var m3 = /(\d{4})\s*年?\s*(秋|春)/.exec(s);
                if (!m3) return null;
                year = parseInt(m3[1], 10);
                if (m3[2] === '秋') return mondayOf(year + '-09-08');
                return mondayOf(year + '-03-02');
            }
        }
        if (termType === '1') return mondayOf(year + '-09-08');
        if (termType === '2') return mondayOf((year + 1) + '-03-02');
        return mondayOf((year + 1) + '-07-01');
    }

    var rawSemester = clean(data.semesterName);
    var termName = rawSemester ? (termNameFromCode(rawSemester) || rawSemester) : '';
    var inferredTerm = false;
    if (!termName) {
        termName = inferTermFromDate(data.now) || (SCHOOL_NAME + ' 当前学期');
        inferredTerm = true;
    }

    var anchoredDay = anchorFromSemester(rawSemester);
    var fallbackMonday = mondayOf(data.now);
    var firstDay = anchoredDay || fallbackMonday;
    if (!firstDay) {
        throw new Error('无法确定今天的日期，无法推算开学日期，请重新导入');
    }

    if (anchoredDay) {
        pushWarning('学校课表页面未提供教学周历，开学日期已按学期推算为 ' + firstDay + '，请在「学期管理」里核对');
    } else {
        pushWarning('学校课表页面未提供教学周历且未识别出学期信息，开学日期已按最近的周一（' + firstDay + '）推算，请在「学期管理」里核对');
    }

    if (inferredTerm) {
        pushWarning('课表页上找不到学期名称，已按当前日期推算为「' + shortName(termName) + '」，请在「学期管理」里核对');
    }

    var wantedWeeks = Math.max(FALLBACK_TOTAL_WEEKS, maxWeek);
    var totalWeeks = Math.min(wantedWeeks, MAX_WEEK);
    if (maxWeek > FALLBACK_TOTAL_WEEKS) {
        pushWarning('教务页面没有给出学期总周数，课表里有到第 ' + maxWeek + ' 周的课，已按 ' + totalWeeks +
            ' 周计，请在「学期管理」里核对');
    } else {
        pushWarning('教务页面没有给出学期总周数，已按 ' + FALLBACK_TOTAL_WEEKS + ' 周计，请在「学期管理」里核对');
    }

    if (filledByBuiltin.length) {
        pushWarning('课表用到了第 ' + filledByBuiltin[0] + (filledByBuiltin.length > 1 ? ' 至 ' + filledByBuiltin[filledByBuiltin.length - 1] : '') +
            ' 节，内置节次时间只有 ' + basePeriodCount + ' 节，已按通用节次时间补上，请在「学期管理」里核对');
    }
    if (filledBySequence.length) {
        pushWarning('课表用到了第 ' + filledBySequence[0] + (filledBySequence.length > 1 ? ' 至 ' + filledBySequence[filledBySequence.length - 1] : '') +
            ' 节，内置节次时间只有 ' + basePeriodCount + ' 节，已按上一节下课后课间 ' + EXTEND_BREAK_MINUTES +
            ' 分钟、每节 ' + EXTEND_CLASS_MINUTES + ' 分钟顺推补上，请在「学期管理」里核对');
    }
    if (uncoveredFrom) {
        pushWarning('课表用到了第 ' + uncoveredFrom + ' 节及以后，顺推的时间会越过当天 23:59，' +
            '这些节次没有补上时间（课程已导入），请在「学期管理」里补上');
    }

    if (customColBlocks > 0) {
        pushWarning('有未固定上课时间的课程未导入（共 ' + customColBlocks + ' 处，例如 ' + namesText(customColNames) +
            '），请在教务系统确认排课后手动补充');
    }
    if (outsideTddivCount > 0) {
        pushWarning('有 ' + outsideTddivCount + ' 处课程内容不在标准课表星期格子里，未能导入，请回教务页面核对');
    }
    if (unrecognizedCellCount > 0) {
        pushWarning('有 ' + unrecognizedCellCount + ' 个课表格子里的文字无法识别为课程，已跳过，请核对导入结果');
    }
    if (noTableBlockCount > 0) {
        pushWarning('有 ' + noTableBlockCount + ' 处课程详情缺少表格结构，已跳过，请回教务页面核对');
    }
    if (badRowBlockCount > 0) {
        pushWarning('有 ' + badRowBlockCount + ' 处课程详情行列不完整，已跳过，请回教务页面核对');
    }
    if (duplicateKeyBlockCount > 0) {
        pushWarning('有 ' + duplicateKeyBlockCount + ' 处课程详情出现重复项目，已跳过，请回教务页面核对');
    }
    if (missingFieldBlockCount > 0) {
        pushWarning('有 ' + missingFieldBlockCount + ' 处课程详情缺少必要信息，已跳过，请回教务页面核对');
    }
    if (noNameBlocks > 0) {
        pushWarning('有 ' + noNameBlocks + ' 处上课安排没认出课程名称，已跳过，请回教务页面核对');
    }
    if (badParityBlocks > 0) {
        pushWarning('有 ' + badParityBlocks + ' 处上课安排的单双周设置无法识别，已跳过（例如 ' +
            namesText(badParityNames) + '），请回教务页面核对');
    }
    if (noWeekBlocks > 0) {
        pushWarning('有 ' + noWeekBlocks + ' 处上课安排没认出起始周，已跳过（例如 ' +
            namesText(noWeekNames) + '），请回教务页面核对');
    }
    if (emptyIntersectionBlocks > 0) {
        pushWarning('有 ' + emptyIntersectionBlocks + ' 处上课安排的起始周与单双周设置没有交集，已跳过（例如 ' +
            namesText(emptyIntersectionNames) + '），请回教务页面核对');
    }

    if (missingTeacherNames.length) {
        pushWarning('有 ' + missingTeacherNames.length + ' 门课没给上课教师（例如 ' + namesText(missingTeacherNames) +
            '）：已照常导入，教师暂时空着，可在「编辑课程」里补上');
    }
    if (missingRoomNames.length) {
        pushWarning('有 ' + missingRoomNames.length + ' 门课没给上课地点（例如 ' + namesText(missingRoomNames) +
            '）：已照常导入，上课地点暂时空着，可在「编辑课程」里补上');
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
        pushWarning('有 ' + droppedWeeks + ' 个周次超出 1-' + MAX_WEEK + ' 周，已丢弃（教务给出的周次不正常）');
    }
    if (orphanMarkers > 0) {
        pushWarning('有 ' + orphanMarkers + ' 处「单/双」标记找不到对应的周次（教务数据写得不完整），这些标记已忽略');
    }
    if (ambiguousMarks > 0) {
        var marks = ambiguousSamples.length ? '（' + ambiguousSamples.map(shortName).join('、') + '）' : '';
        pushWarning('有 ' + ambiguousMarks + ' 处周次里的单双 / 隔周标记认不出来' + marks +
            '，这些周次已按「每周都上」处理，请核对导入结果');
    }

    return JSON.stringify({
        specVersion: 1,
        kind: 'schedule',
        ocrAssisted: false,
        warnings: finalWarnings(),
        terms: [
            {
                name: termName,
                firstDay: firstDay,
                totalWeeks: totalWeeks,
                periodTimes: periodTimes,
                courses: courses
            }
        ]
    });
})()
