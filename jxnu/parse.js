(function () {
    // 江西师范大学（table.rows）课表解析
    // 移植自 shiguang_warehouse 的 JXNU/JXNU.js（500 行，MIT，上游作者 glxgo）
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse
    //   上游快照 30a1a15（2026-12-01），本校脚本提交 1fe584c（2026-08-23）。参照模板：fjnu、fafu。
    // 上游的核心：识别 1..13 节与「晚上」/「晚自习」节次标签，优先读取 .title font / .title 与 p font 块，
    // 回落 parseCellText 解析「课程(教室)合班/教工教师.N班」文本，使用内置 12 节时间表（08:00-21:20）并按课程去重。
    //
    // 移植改动（逐条对应 AUDIT.md）：
    //   1. 完整复刻 isPeriodLabel / parsePeriodText（支持单节、区间、空格/换行、晚上/晚自习 -> 10-12 节及方案 C 候选回落），
    //      并将非连续节次（如 1,3 或 1 3）拆分为独立连续段而非误跨中间节次；
    //   2. 课内双分支解析：分支 A（.title + p font）先过滤教室/教师占位词再做 pFonts[0] 楼栋教室回落；
    //      分支 B（parseCellText）支持 合班/教工/去.\d+班 与无括号纯文本；超 50 字课名截 50 并提醒，解析失败非空格计数提醒；
    //   3. 按 (name, teacher) 分组去重并合并连续/重叠节次（不同教师绝不合并）；
    //   4. 课表无每门课周次信息，统一按第 1~20 周导入并必出清晰提醒指向「编辑课程」与「学期管理」；
    //      开学日按学期锚点或 now 最近周一推算并必出提醒指向「学期管理」；
    //   5. 内置上游 12 节表（08:00-21:20），第 13 节及更高节次按 H3 顺推（13 21:25-22:10、14 22:15-23:00、15 23:05-23:50，
    //      第 16 节越 23:59 截停并提醒）；动态原文经 shortName 截到 20 字，提醒满 20 条准确汇总 N = total - 19；全部 ES5 语法。

    var data = JSON.parse(typeof __ncInput === 'undefined' ? '{}' : __ncInput);
    if (!data || typeof data !== 'object') {
        throw new Error('没有拿到教务数据，请重新登录教务系统后再点「提取课表」');
    }

    var SCHOOL_NAME = '江西师范大学';

    // 上游 JXNU/JXNU.js lines 391-404 的 12 节节次时间（08:00-21:20）
    var JXNU_SLOT_TIMES = [
        '08:00-08:40', '08:50-09:30', '09:40-10:20', '10:30-11:10',
        '11:20-12:00', '14:00-14:40', '14:50-15:30', '15:40-16:20',
        '16:30-17:10', '19:00-19:40', '19:50-20:30', '20:40-21:20'
    ];

    // 空课内置 12 节默认节次时间（H3 补齐时先看同号节次能否接上）
    var BUILTIN_SLOT_TIMES = [
        '08:00-08:45', '08:55-09:40', '10:00-10:45', '10:55-11:40',
        '14:00-14:45', '14:55-15:40', '16:00-16:45', '16:55-17:40',
        '18:30-19:15', '19:25-20:10', '20:20-21:05', '21:15-22:00'
    ];

    var NO_MERGE_AFTER = {};
    var MAX_PERIOD = 20;
    var EXTEND_BREAK_MINUTES = 5;
    var EXTEND_CLASS_MINUTES = 45;
    var SCHOOL_TOTAL_WEEKS = 20;
    var MAX_COURSE_NAME = 50;
    var MAX_WARNINGS = 20;
    var MAX_WARNING_TEXT = 200;
    var NAME_TEXT_LIMIT = 20;
    var MAX_MINUTE = 23 * 60 + 59;
    var SEP = String.fromCharCode(1);

    var SKIP_CELL_WORDS = {
        '上午': 1, '下午': 1, '晚上': 1, '中午': 1, '午休': 1, '节次': 1
    };

    var PLACEHOLDERS = {
        '未知': 1, '待定': 1, '暂无': 1, '无': 1, '未指定': 1,
        '未安排': 1, '空': 1, '待安排': 1, 'none': 1, 'null': 1, 'undefined': 1, 'nil': 1, '--': 1,
        '无教师': 1, '无老师': 1, '无教室': 1, '无地点': 1, '无校区': 1, '不安排教室': 1,
        '未知教师': 1, '未知老师': 1, '暂无教师': 1, '暂无老师': 1, '待定教师': 1, '待定老师': 1, '未指定教师': 1, '未指定老师': 1,
        '暂无教室': 1, '暂无地点': 1, '未知地点': 1, '未知教室': 1, '待定地点': 1, '待定教室': 1, '未指定地点': 1, '未指定教室': 1,
        '未知校区': 1, '暂无校区': 1, '待定校区': 1, '未指定校区': 1
    };

    function clean(value) {
        if (value === null || value === undefined) return '';
        return String(value)
            .replace(/[\u200B-\u200D\uFEFF]/g, '')
            .replace(/\u00a0/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
    }

    function cleanMultiline(value) {
        if (value === null || value === undefined) return '';
        var lines = String(value)
            .replace(/[\u200B-\u200D\uFEFF]/g, '')
            .replace(/\u00a0/g, ' ')
            .replace(/\r\n?/g, '\n')
            .split('\n');
        var out = [];
        for (var i = 0; i < lines.length; i++) {
            var ln = lines[i].replace(/[ \t\f\v]+/g, ' ').trim();
            if (ln) out.push(ln);
        }
        return out.join('\n');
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
        return date.getUTCFullYear() + '-' + pad2(date.getUTCMonth() + 1) + '-' + pad2(date.getUTCDate());
    }

    function mondayOf(isoDate) {
        var m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(clean(isoDate));
        if (!m) return null;
        var y = parseInt(m[1], 10);
        var mo = parseInt(m[2], 10);
        var d = parseInt(m[3], 10);
        var day = new Date(Date.UTC(y, mo - 1, d));
        if (day.getUTCFullYear() !== y || day.getUTCMonth() !== mo - 1 || day.getUTCDate() !== d) return null;
        var back = (day.getUTCDay() + 6) % 7;
        return isoOf(new Date(day.getTime() - back * 86400000));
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

    // ---- 1. 节次标签解析（完整复刻 isPeriodLabel / parsePeriodText 并拆分非连续段） ----

    function allTokensInPeriodRange(tokens) {
        if (!tokens.length) return false;
        for (var i = 0; i < tokens.length; i++) {
            var n = parseInt(tokens[i], 10);
            if (isNaN(n) || n < 1 || n > MAX_PERIOD) return false;
        }
        return true;
    }

    function uniqueSortedInts(tokens) {
        var seen = {};
        var out = [];
        for (var i = 0; i < tokens.length; i++) {
            var n = parseInt(tokens[i], 10);
            if (isNaN(n) || n < 1 || n > MAX_PERIOD) continue;
            if (!seen[n]) {
                seen[n] = true;
                out.push(n);
            }
        }
        out.sort(function (a, b) { return a - b; });
        return out;
    }

    function isPeriodLabel(text) {
        var t = cleanMultiline(text);
        if (!t) return false;
        if (t.indexOf('晚') >= 0 && (t.indexOf('上') >= 0 || t.indexOf('自') >= 0)) return true;

        var cleaned = t.replace(/\s+/g, '');
        var normalized = cleaned.replace(/^第/, '').replace(/节$/, '');

        if (/^\d{1,2}$/.test(normalized)) {
            var single = parseInt(normalized, 10);
            if (single >= 1 && single <= MAX_PERIOD) return true;
        }

        var rangeMatch = /^(\d{1,2})(?:[-–—~～]|至)(\d{1,2})$/.exec(normalized);
        if (rangeMatch) {
            var s = parseInt(rangeMatch[1], 10);
            var e = parseInt(rangeMatch[2], 10);
            if (s >= 1 && e <= MAX_PERIOD && s <= e) return true;
        }

        var listMatch = /^(\d{1,2})(?:[,，、](\d{1,2}))+$/.test(normalized);
        if (listMatch) {
            var listTokens = normalized.match(/\d{1,2}/g) || [];
            if (allTokensInPeriodRange(listTokens)) return true;
        }

        var rawTokens = t.match(/\d{1,2}/g) || [];
        if (rawTokens.length >= 2 && allTokensInPeriodRange(rawTokens)) {
            var stripped = t.replace(/\d{1,2}/g, '').replace(/[第节\s]/g, '');
            if (!stripped) return true;
        }
        return false;
    }

    function parsePeriodText(text) {
        var t = cleanMultiline(text);
        if (!t) return [];
        if (t.indexOf('晚') >= 0 && (t.indexOf('上') >= 0 || t.indexOf('自') >= 0)) return [10, 11, 12];

        var rawTokens = t.match(/\d{1,2}/g) || [];
        if (rawTokens.length >= 2 && allTokensInPeriodRange(rawTokens)) {
            var stripped = t.replace(/\d{1,2}/g, '').replace(/[第节\s]/g, '');
            if (!stripped) {
                return uniqueSortedInts(rawTokens);
            }
        }

        if (t.indexOf('\n') >= 0 || /\s{2,}/.test(t)) {
            var parts = t.split(/[\n\r]+/);
            var lineNums = [];
            for (var pi = 0; pi < parts.length; pi++) {
                var part = clean(parts[pi]);
                if (!part) continue;
                var pn = parseInt(part, 10);
                if (!isNaN(pn) && pn >= 1 && pn <= MAX_PERIOD && lineNums.indexOf(pn) < 0) {
                    lineNums.push(pn);
                }
            }
            if (lineNums.length >= 2) {
                lineNums.sort(function (a, b) { return a - b; });
                return lineNums;
            }
        }

        var cleaned = t.replace(/\s+/g, '');
        var normalized = cleaned.replace(/^第/, '').replace(/节$/, '');

        var rangeMatch = /^(\d{1,2})(?:[-–—~～]|至)(\d{1,2})$/.exec(normalized);
        if (rangeMatch) {
            var start = parseInt(rangeMatch[1], 10);
            var end = parseInt(rangeMatch[2], 10);
            if (start >= 1 && end <= MAX_PERIOD && start <= end) {
                var result = [];
                for (var i = start; i <= end; i++) result.push(i);
                return result;
            }
        }

        if (/^(\d{1,2})(?:[,，、](\d{1,2}))+$/.test(normalized)) {
            return uniqueSortedInts(normalized.match(/\d{1,2}/g) || []);
        }

        var singleMatch = /^(\d{1,2})$/.exec(normalized);
        if (singleMatch) {
            var num = parseInt(singleMatch[1], 10);
            if (num >= 1 && num <= MAX_PERIOD) return [num];
        }

        return uniqueSortedInts(normalized.match(/\d{1,2}/g) || []);
    }

    function periodRangesFromNumbers(nums) {
        var uniq = uniqueSortedInts(nums);
        if (!uniq.length) return [];
        var ranges = [];
        var runStart = 0;
        for (var i = 0; i < uniq.length; i++) {
            if (i === uniq.length - 1 || uniq[i + 1] !== uniq[i] + 1) {
                ranges.push({ start: uniq[runStart], end: uniq[i] });
                runStart = i + 1;
            }
        }
        return ranges;
    }

    // ---- 2. 单元格课程解析（.title + p font 与 parseCellText 双分支） ----

    function parseCellText(line) {
        var s = clean(line);
        if (s.length < 3) return null;

        var room = '';
        var name = '';
        var teacher = '';

        var rmMatch = /\(([^)]+)\)/.exec(s);
        if (rmMatch) {
            room = clean(rmMatch[1]);
            var paren = '(' + rmMatch[1] + ')';
            var idx = s.indexOf(paren);
            name = clean(s.substring(0, idx));
            var after = clean(s.substring(idx + paren.length));

            var hbMatch = /合班(.+?)(?:$|\.\d+班|\s)/.exec(after);
            if (hbMatch) teacher = clean(hbMatch[1]);

            if (!teacher) {
                var jgMatch = /教工(.+?)(?:#|$|\s)/.exec(after);
                if (jgMatch) teacher = clean(jgMatch[1]);
            }

            if (!teacher && after.length > 0 && !/^\d+班$/.test(after)) {
                teacher = clean(after.replace(/\.\d+班$/, ''));
            }
        } else {
            name = s;
        }

        name = name.replace(/\s+/g, '');
        if (!/[\u4e00-\u9fa5a-zA-Z]/.test(name)) return null;
        return { name: name, teacher: teacher, room: room };
    }

    // ---- 3. 校验表结构与逐行取课 ----

    if (Array.isArray(data.headers) && data.headers.length > 0) {
        var hasMon = false;
        for (var hi = 0; hi < data.headers.length; hi++) {
            if (clean(data.headers[hi]).replace(/\s+/g, '').indexOf('星期一') >= 0) {
                hasMon = true;
                break;
            }
        }
        if (data.headers.length < 7 || !hasMon) {
            throw new Error('课表星期表头已变化，无法确定课程位置，请反馈给空课');
        }
    }

    var rows = Array.isArray(data.rows) ? data.rows : [];
    if (!rows.length) {
        throw new Error('课表节次行缺失，无法确定上课节次，请重新查询课表后再提取');
    }

    var order = [];
    var byCourse = {};
    var missingTeacherNames = [];
    var missingRoomNames = [];
    var truncatedNames = [];
    var truncatedNameCount = 0;
    var unparsedCount = 0;
    var unparsedSamples = [];
    var nonContiguousCount = 0;
    var nonContiguousSamples = [];
    var missingPeriodRows = 0;
    var missingPeriodSamples = [];
    var badDayCount = 0;

    for (var ri = 0; ri < rows.length; ri++) {
        var row = rows[ri] || {};
        var cells = Array.isArray(row.cells) ? row.cells : [];

        var matchedPeriodText = '';
        var periods = [];
        var pText = cleanMultiline(row.periodText);
        if (pText && isPeriodLabel(pText)) {
            periods = parsePeriodText(pText);
            if (periods.length > 0) matchedPeriodText = pText;
        }

        // 方案 C：若 periodLabelCol 未识别出节次，扫描同行候选格
        if (!periods.length && Array.isArray(row.fallbackTexts)) {
            for (var fi = 0; fi < row.fallbackTexts.length; fi++) {
                var ft = cleanMultiline(row.fallbackTexts[fi]);
                if (ft && isPeriodLabel(ft)) {
                    var fp = parsePeriodText(ft);
                    if (fp.length > 0) {
                        periods = fp;
                        matchedPeriodText = ft;
                        break;
                    }
                }
            }
        }

        if (!periods.length) {
            for (var chk = 0; chk < cells.length; chk++) {
                var chkRaw = clean(cells[chk] && (cells[chk].title || cells[chk].rawText));
                if (chkRaw && SKIP_CELL_WORDS[chkRaw.replace(/\s+/g, '')] !== 1) {
                    missingPeriodRows++;
                    addUnique(missingPeriodSamples, chkRaw);
                    break;
                }
            }
            continue;
        }

        var periodRanges = periodRangesFromNumbers(periods);
        if (periodRanges.length > 1) {
            nonContiguousCount++;
            addUnique(nonContiguousSamples, matchedPeriodText.replace(/\n+/g, ' '));
        }

        for (var ci = 0; ci < cells.length; ci++) {
            var cell = cells[ci] || {};
            var day = parseInt(cell.day, 10);
            if (isNaN(day) || day < 1 || day > 7) {
                badDayCount++;
                continue;
            }

            var rawText = clean(cell.rawText);
            var titleRaw = clean(cell.title);
            var compactRaw = rawText.replace(/\s+/g, '');
            if (!compactRaw && !titleRaw) continue;
            if (SKIP_CELL_WORDS[compactRaw] === 1 && !titleRaw) continue;

            var name = '';
            var teacher = '';
            var room = '';

            // 分支 A：.title + p font
            if (titleRaw && /[\u4e00-\u9fa5a-zA-Z]/.test(titleRaw)) {
                name = titleRaw;
                var pFonts = Array.isArray(cell.pFonts) ? cell.pFonts : [];
                var p0 = pFonts.length >= 1 ? clean(pFonts[0]) : '';
                var p1 = pFonts.length >= 2 ? clean(pFonts[1]) : '';
                var p2 = pFonts.length >= 3 ? clean(pFonts[2]) : '';

                if (pFonts.length >= 2) room = cleanField(p1);
                if (pFonts.length >= 3) teacher = cleanField(p2);
                if (!room && pFonts.length >= 1) {
                    var p0Clean = cleanField(p0);
                    if (p0Clean && /[楼馆教栋区斋轩堂室]/.test(p0Clean)) room = p0Clean;
                }
            }

            // 分支 B：parseCellText 文本兜底
            if (!name) {
                var parsed = parseCellText(rawText);
                if (!parsed || !parsed.name) {
                    unparsedCount++;
                    addUnique(unparsedSamples, rawText || titleRaw);
                    continue;
                }
                name = parsed.name;
                teacher = cleanField(parsed.teacher);
                room = cleanField(parsed.room);
            }

            name = name.replace(/\s+/g, '');
            if (!/[\u4e00-\u9fa5a-zA-Z]/.test(name) || isPlaceholder(name)) {
                unparsedCount++;
                addUnique(unparsedSamples, rawText || name);
                continue;
            }
            if (name.length > MAX_COURSE_NAME) {
                truncatedNameCount++;
                addUnique(truncatedNames, name);
                name = name.substring(0, MAX_COURSE_NAME);
            }

            var finalTeacher = teacher || null;
            var finalRoom = room || null;

            if (!finalTeacher) addUnique(missingTeacherNames, name);
            if (!finalRoom) addUnique(missingRoomNames, name);

            var courseKey = name + SEP + (finalTeacher || '');
            var course = byCourse[courseKey];
            if (!course) {
                course = { name: name, teacher: finalTeacher, entries: [], seen: {} };
                byCourse[courseKey] = course;
                order.push(courseKey);
            }

            for (var pr = 0; pr < periodRanges.length; pr++) {
                var rng = periodRanges[pr];
                var entryKey = [day, rng.start, rng.end, finalRoom || ''].join(SEP);
                if (course.seen[entryKey]) continue;
                course.seen[entryKey] = true;
                course.entries.push({
                    day: day,
                    start: rng.start,
                    end: rng.end,
                    location: finalRoom
                });
            }
        }
    }

    if (order.length === 0) {
        if (unparsedCount > 0 || missingPeriodRows > 0) {
            throw new Error('课表里的课程内容未能识别出来，请把教务页面的课表截图反馈给空课');
        }
        throw new Error('当前学期课表为空：可能本学期还没排课，请在教务系统确认能看到课程后再点「提取课表」');
    }

    // ---- 4. 同课程同教师同地点同星期合并连续/重叠节次 ----

    function mergeAdjacent(list) {
        var groups = {};
        var keys = [];
        var i;
        for (i = 0; i < list.length; i++) {
            var e = list[i];
            var k = [e.day, e.location || ''].join(SEP);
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
                    cur = { day: item.day, start: item.start, end: item.end, location: item.location };
                    continue;
                }
                if (item.start >= cur.start && item.end <= cur.end) continue;
                if (item.start <= cur.end || (item.start === cur.end + 1 && !NO_MERGE_AFTER[cur.end])) {
                    if (item.end > cur.end) cur.end = item.end;
                    continue;
                }
                out.push(cur);
                cur = { day: item.day, start: item.start, end: item.end, location: item.location };
            }
            if (cur) out.push(cur);
        }
        return out;
    }

    var maxPeriod = 0;
    var courses = [];
    for (var oi = 0; oi < order.length; oi++) {
        var held = byCourse[order[oi]];
        var merged = mergeAdjacent(held.entries);
        var outBlocks = [];
        for (var mi = 0; mi < merged.length; mi++) {
            var me = merged[mi];
            if (me.end > maxPeriod) maxPeriod = me.end;
            outBlocks.push({
                dayOfWeek: me.day,
                startPeriod: me.start,
                endPeriod: me.end,
                startWeek: 1,
                endWeek: SCHOOL_TOTAL_WEEKS,
                weekType: 'ALL',
                location: me.location
            });
        }
        outBlocks.sort(function (a, b) {
            return (a.dayOfWeek - b.dayOfWeek) || (a.startPeriod - b.startPeriod) || (a.endPeriod - b.endPeriod);
        });
        courses.push({
            name: held.name,
            teacher: held.teacher,
            note: null,
            blocks: outBlocks
        });
    }

    // ---- 5. 节次时间：内置 12 节表 + H3 补齐（越 23:59 截停） ----

    var periodTimes = [];
    for (var iSlot = 0; iSlot < JXNU_SLOT_TIMES.length; iSlot++) {
        var spParts = JXNU_SLOT_TIMES[iSlot].split('-');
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

    // ---- 6. 学期名、开学日与总周数 ----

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

    var termObj = data.term && typeof data.term === 'object' ? data.term : {};
    var termXn = clean(termObj.xn);
    var termXq = clean(termObj.xq);
    var rawTermName = clean(termObj.name);
    var termSource = clean(termObj.source);

    var termName = '';
    if (termXn && /^[123]$/.test(termXq)) {
        var yNum = parseInt(termXn, 10);
        if (!isNaN(yNum)) {
            var xqCn = termXq === '1' ? '一' : (termXq === '2' ? '二' : '三');
            termName = yNum + '-' + (yNum + 1) + ' 学年第' + xqCn + '学期';
        }
    }
    if (!termName && rawTermName) {
        termName = termNameFromCode(rawTermName) || rawTermName;
    }

    var inferredTerm = false;
    if (!termName) {
        termName = inferTermFromDate(data.now) || (SCHOOL_NAME + ' 当前学期');
        inferredTerm = true;
    }

    var anchorSeed = rawTermName || ((termXn && termXq) ? (termXn + '-' + (parseInt(termXn, 10) + 1) + '-' + termXq) : '');
    var anchoredDay = anchorFromSemester(anchorSeed);
    var fallbackMonday = mondayOf(data.now);
    var firstDay = anchoredDay || fallbackMonday;
    if (!firstDay) {
        throw new Error('无法确定今天的日期，无法推算开学日期，请重新导入');
    }

    // ---- 7. 清晰提醒（所有动态原文过 shortName） ----

    if (anchoredDay) {
        pushWarning('学校课表页面未提供教学周历，开学日期已按学期推算为 ' + firstDay + '，请在「学期管理」里核对');
    } else {
        pushWarning('学校课表页面未提供教学周历且未识别出学期信息，开学日期已按最近的周一（' + firstDay + '）推算，请在「学期管理」里核对');
    }

    if (inferredTerm) {
        pushWarning('课表页上找不到学期名称，已按当前日期推算为「' + shortName(termName) + '」，请在「学期管理」里核对');
    } else if (termSource === 'first') {
        pushWarning('教务页面没有标明当前学期，已按列表第一项（' + shortName(termName) + '）导入，请在「学期管理」里核对');
    }

    pushWarning('教务页面未提供各课程的上课周次范围，已统一按第 1~' + SCHOOL_TOTAL_WEEKS + ' 周导入，请在「编辑课程」中核对');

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

    if (nonContiguousCount > 0) {
        pushWarning('有 ' + nonContiguousCount + ' 行的节次标注不连续（如「' + shortName(nonContiguousSamples[0]) + '」），已拆成多段导入，请核对节次');
    }
    if (missingPeriodRows > 0) {
        pushWarning('有 ' + missingPeriodRows + ' 行包含课程内容但未认出节次标注（如「' + shortName(missingPeriodSamples[0]) + '」），已跳过，请回教务页面核对');
    }
    if (badDayCount > 0) {
        pushWarning('有 ' + badDayCount + ' 门课的上课星期超出周一到周日范围，已跳过，请回教务页面核对');
    }
    if (truncatedNameCount > 0) {
        pushWarning('有 ' + truncatedNameCount + ' 门课的名称超过 ' + MAX_COURSE_NAME + ' 字（例如 ' + namesText(truncatedNames) + '），已截断，可在「编辑课程」里修改');
    }
    if (unparsedCount > 0) {
        pushWarning('有 ' + unparsedCount + ' 个课表格子的内容未能识别为有效课程（如「' + shortName(unparsedSamples[0]) + '」），已跳过，请核对导入结果');
    }

    for (var mti = 0; mti < missingTeacherNames.length; mti++) {
        pushWarning('课程「' + shortName(missingTeacherNames[mti]) + '」未提供上课教师，教师暂时空着，可在「编辑课程」里补上');
    }
    for (var mri = 0; mri < missingRoomNames.length; mri++) {
        pushWarning('课程「' + shortName(missingRoomNames[mri]) + '」未提供上课地点，上课地点暂时空着，可在「编辑课程」里补上');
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
                totalWeeks: SCHOOL_TOTAL_WEEKS,
                periodTimes: periodTimes,
                courses: courses
            }
        ]
    });
})()
