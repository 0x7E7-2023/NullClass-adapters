(function () {
    // 伊犁师范大学（强智 · 综合教务管理系统 /jsxsd/）课表解析
    // 移植自 shiguang_warehouse 的 YLNU/ylnu_01.js（MIT，上游作者 RunRunxka）
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse
    //   上游快照 30a1a15（2026-12-01），本校脚本最后一次修改 eccf4e5（2026-12-01）。模板：fspt（批次三十八）与 wit（批次三十七）。
    // 上游的核心：读 table#timetable 每个格子里的 div.kbcontent，用 /-{5,}/ 把一位或多位老师接力的多段分开；
    // 课程名取未带 title 的 <font>（并兼容裸文本），font[title=教师|老师]、font[title=周次(节次)]、font[title=教室] 取字段；
    // 周次是方括号之外那一段、节次是方括号里那一小段（如 1-18(周)[03-04节]、1,3,5(周)[03-04节]）；
    // 开学日期与总周数来自教学周历（jxzl_query）；节次时间是上游写死的新疆 10 节作息（10:00 起）。
    //
    // 移植改动（逐条对应 AUDIT.md）：
    //   1. 不因缺教师丢课：上游 seg.querySelector('[title="教师"]') 缺失会直接跳过整门课，这里照常导入（teacher 为 null）并提醒；
    //   2. 周次逐段判单双：上游仅认显式列举与连续区间，这里兼容 (单)1-8周,(双)9-16周、(单)1-8周(双)9-16周、
    //      1-8周(单)9-16周(双)、(单)1-8周(双) 9-16周、(单)1-8周，(双)9-16周、(单)第1-8周、1-8周(共8周),9-16周、1~8,10~16、第3周；
    //   3. 节次兼容单节（[05节]）与多段拆条（[01-02节,05-06节]），超出 50 节跳过并点名；
    //   4. 合并策略：同上游相邻与重叠直接合并，不设午饭/晚饭合并阻断（NO_MERGE_AFTER 为空）；
    //   5. 节次时间：内置 10 节新疆时间（10:00-22:40），超出第 10 节先查内置 12 节默认表能否接上，
    //      第 11 节 20:20 接不上 22:40 下课，按 H3 顺推为 22:45-23:30，第 12 节起顺推越过 23:59 停止并提醒；
    //   6. 周历第 1 周行无日期时按周号倒推并必定提醒，非周一对齐并提醒，周历取不到按提取日推算并提醒；
    //   7. 占位词（未知/待定/暂无/暂无教师/暂无教室/未知教师/未知地点）交 null；所有动态原文进提醒前截到 20 字；
    //      提醒满 20 条溢出时第 20 条写「另有 N 条提醒未列出」（N = 未展示条数）。
    var data = JSON.parse(__ncInput);
    var rows;
    var term = data.term || {};
    var calendarRows;

    var SCHOOL_NAME = '伊犁师范大学';

    // 新疆 10 节作息（逐分照抄上游 ylnu_01.js saveAppTimeSlots；第 10 节 22:40 下课）
    var SLOT_TIMES = [
        '10:00-10:45', '10:55-11:40', '12:20-13:05', '13:15-14:00',
        '16:00-16:45', '16:55-17:40', '18:10-18:55', '19:05-19:50',
        '21:00-21:45', '21:55-22:40'
    ];
    var PERIOD_COUNT = SLOT_TIMES.length;

    // 空课内置 12 节默认表（用于 H3 顺推前先看同号节次是否接得上）
    var BUILTIN_SLOT_TIMES = [
        '08:00-08:45', '08:55-09:40', '10:00-10:45', '10:55-11:40',
        '14:00-14:45', '14:55-15:40', '16:00-16:45', '16:55-17:40',
        '19:00-19:45', '19:55-20:40', '20:20-21:05', '21:15-22:00'
    ];

    // 伊犁师大无饭点合并阻断，照上游相邻或重叠直接合并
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

    // 块内多老师接力按 /-{5,}/ 分段（与上游一致）
    var DASHES = /-{5,}/;
    var TEACHER_KEYS = ['教师', '老师'];
    var PLACEHOLDERS = { '未知': 1, '待定': 1, '暂无': 1, '暂无教师': 1, '暂无教室': 1, '未知教师': 1, '未知地点': 1 };
    function isPlaceholder(text) {
        return PLACEHOLDERS[String(text).replace(/\s+/g, '')] === 1;
    }
    var ROOM_KEYS = ['教室', '地点'];
    var COURSE_TITLE = /^(课程|课程名称|课程名|科目)$/;
    var TEACHER_PREFIX = /^(任课教师|授课教师|教师|老师)\s*[:：]\s*/;
    var DAY_CHARS = '一二三四五六日天';
    var SEP = String.fromCharCode(1);
    var VOID_TAGS = { BR: true, HR: true, IMG: true, INPUT: true, META: true, LINK: true, WBR: true };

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

    function withColOnly(grid) {
        var out = [];
        for (var r = 0; r < grid.length; r++) {
            var kept = [];
            for (var c = 0; c < grid[r].length; c++) {
                var col = grid[r][c] ? grid[r][c].col : undefined;
                if (typeof col === 'number' && col >= 0) kept.push(grid[r][c]);
                else noColCells++;
            }
            out.push(kept);
        }
        return out;
    }
    rows = withColOnly(data.rows || []);
    calendarRows = withColOnly((data.calendar && data.calendar.rows) || []);

    var warnings = [];

    function clipText(text, max) {
        var one = String(text);
        if (one.length <= max) return one;
        var head = one.substring(0, max - 1);
        var last = head.charCodeAt(head.length - 1);
        if (last >= 0xD800 && last <= 0xDBFF) head = head.substring(0, head.length - 1);
        return head + '…';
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

    function clean(value) {
        if (value === null || value === undefined) return '';
        return String(value).replace(/\s+/g, ' ').trim();
    }

    function shortName(name) {
        return clipText(clean(name), NAME_TEXT_LIMIT);
    }

    function namesText(list) {
        var shown = [];
        for (var i = 0; i < list.length && i < 3; i++) shown.push(shortName(list[i]));
        return shown.join('、') + (list.length > 3 ? ' 等' : '');
    }

    function addUnique(list, value) {
        if (list.indexOf(value) < 0) list.push(value);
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

    function shiftDays(isoDate, days) {
        var m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(clean(isoDate));
        if (!m) return null;
        return isoOf(new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + days));
    }

    function stripTags(value) {
        if (value === null || value === undefined) return '';
        return String(value).replace(/<[^>]*>/g, '');
    }

    function decodeEntities(value) {
        return String(value)
            .replace(/&nbsp;/gi, ' ')
            .replace(/&lt;/gi, '<')
            .replace(/&gt;/gi, '>')
            .replace(/&quot;/gi, '"')
            .replace(/&#39;/g, '\'')
            .replace(/&amp;/gi, '&');
    }

    function plainText(value) {
        return clean(decodeEntities(stripTags(value)));
    }

    function spacedText(value) {
        return plainText(String(value).replace(/<br\s*\/?>/gi, ' '));
    }

    var FONT_TAG = /<font\b([^>]*)>([\s\S]*?)(?:<\/font>|(?=<)|$)/gi;

    function fontsOf(blockHtml) {
        var html = String(blockHtml);
        var out = [];
        FONT_TAG.lastIndex = 0;
        var m = FONT_TAG.exec(html);
        while (m) {
            var title = /title\s*=\s*["']?([^"'>]*)["']?/i.exec(m[1]);
            out.push({ title: clean(title ? title[1] : ''), text: plainText(m[2]) });
            m = FONT_TAG.exec(html);
        }
        FONT_TAG.lastIndex = 0;
        return out;
    }

    function topLevelTexts(blockHtml) {
        var tokens = String(blockHtml).split(/(<[^>]*>)/);
        var depth = 0;
        var out = [];
        for (var i = 0; i < tokens.length; i++) {
            var token = tokens[i];
            if (!token) continue;
            if (token.charAt(0) === '<') {
                var tag = /^<\s*(\/?)\s*([A-Za-z][A-Za-z0-9]*)/.exec(token);
                if (!tag) continue;
                if (VOID_TAGS[tag[2].toUpperCase()] || /\/\s*>$/.test(token)) continue;
                if (tag[1]) {
                    if (depth > 0) depth--;
                } else {
                    depth++;
                }
            } else if (depth === 0) {
                out.push(token);
            }
        }
        return out;
    }

    // 课程名：首段 <font> 之前的裸文本优先；否则取不带 title 的 <font>（伊犁师大标准写法）；
    // 再兜底取顶层文字或标了「课程」标题的字段。
    function nameOf(blockHtml, fonts) {
        var i;
        var headLines = String(blockHtml).split(/<font\b/i)[0].split(/<br\s*\/?>/i);
        for (i = 0; i < headLines.length; i++) {
            var hLine = plainText(headLines[i]);
            if (hLine && /[一-龥]/.test(hLine)) return hLine;
        }
        for (i = 0; i < headLines.length; i++) {
            var rawLine = plainText(headLines[i]);
            if (rawLine) return rawLine;
        }
        for (i = 0; i < fonts.length; i++) {
            if (fonts[i].title === '' && fonts[i].text) return fonts[i].text;
        }
        var texts = topLevelTexts(blockHtml);
        for (i = 0; i < texts.length; i++) {
            var text = clean(decodeEntities(texts[i]));
            if (text && /[一-龥]/.test(text)) return text;
        }
        for (i = 0; i < fonts.length; i++) {
            if (COURSE_TITLE.test(fonts[i].title) && fonts[i].text) return fonts[i].text;
        }
        return '';
    }

    function titledText(fonts, keys) {
        for (var k = 0; k < keys.length; k++) {
            for (var i = 0; i < fonts.length; i++) {
                if (fonts[i].title.indexOf(keys[k]) < 0) continue;
                var text = clean(fonts[i].text);
                if (text) return text;
            }
        }
        return '';
    }

    function teacherOf(fonts) {
        var text = titledText(fonts, TEACHER_KEYS);
        if (!text) return null;
        text = clean(text.replace(TEACHER_PREFIX, ''));
        if (!text || isPlaceholder(text)) return null;
        return text;
    }

    function roomOf(fonts) {
        var text = clean(titledText(fonts, ROOM_KEYS).replace(/\[\s*\d+\s*-\s*\d+\s*\]\s*节?$/, ''));
        if (!text || isPlaceholder(text)) return null;
        return text;
    }

    function marksIn(inside) {
        var one = clean(inside);
        if (!one) return ' ';
        var odd = one.indexOf('单') >= 0;
        var even = one.indexOf('双') >= 0;
        if (odd && even) return '单双';
        if (odd) return '单';
        if (even) return '双';
        return ' ';
    }

    function splitSpec(text) {
        var body = clean(text);
        var periods = '';
        var bracket = false;
        var weeks = clean(body.replace(/[\[【]\s*([^\]】]*)\s*[\]】]/g, function (whole, inside) {
            bracket = true;
            var one = clean(inside);
            if (!one) return ' ';
            if (periodsIn(one)) {
                if (!periods) periods = one;
                return whole;
            }
            return marksIn(one);
        }));
        return { weeks: weeks, periods: periods, bracket: bracket };
    }

    function specsOf(fonts) {
        var out = [];
        var onlyPeriods = '';
        for (var i = 0; i < fonts.length; i++) {
            var title = fonts[i].title;
            var text = clean(fonts[i].text);
            if (!text) continue;
            var isWeek = title.indexOf('周次') >= 0;
            var isPeriodOnly = !isWeek && title.indexOf('节次') >= 0;
            if (!isWeek && !isPeriodOnly) continue;
            if (isPeriodOnly) {
                if (!onlyPeriods) onlyPeriods = text;
                continue;
            }
            out.push(splitSpec(text));
        }
        if (out.length && !out[0].periods && onlyPeriods) {
            out[0].periods = onlyPeriods;
            out[0].bracket = true;
        }
        return out;
    }

    var WEEK_IN_TEXT = /(^|[^0-9A-Za-z一-龥])([0-9][0-9,，、\s~至到第-]*[(（]?\s*周[)）]?(?:\s*[(（][单双][)）])?)/;

    function fallbackSpecs(blockHtml, name) {
        var text = spacedText(blockHtml);
        var at = text.indexOf(name);
        if (at >= 0) text = clean(text.substring(0, at) + ' ' + text.substring(at + name.length));
        var found = WEEK_IN_TEXT.exec(text);
        if (!found) return [];
        return [{ weeks: found[2], periods: '', bracket: false }];
    }

    function periodRangesIn(source) {
        var body = clean(source);
        if (!body) return null;
        var parts = body.split(/[,，、;；]/);
        var out = [];
        for (var i = 0; i < parts.length; i++) {
            var one = clean(parts[i]);
            if (!one) continue;
            var got = periodsIn(one);
            if (got) out.push(got);
        }
        return out.length ? out : null;
    }

    function bracketRanges(blockHtml) {
        var text = spacedText(blockHtml);
        var pattern = /[\[【]([^\]】]*)[\]】]/g;
        var m = pattern.exec(text);
        while (m) {
            var got = periodRangesIn(m[1]);
            if (got) return got;
            m = pattern.exec(text);
        }
        return null;
    }

    function newStats() {
        return { serial: 0, notes: 0, noteSample: '', dropped: 0, orphan: 0, ambiguous: 0, samples: [] };
    }

    function addStats(st) {
        if (st.done) return;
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
            .replace(/[，、；;]/g, ',')
            .replace(/[～~—－–至]/g, '-');
    }

    function weeksIn(source, st) {
        var cleaned = clean(source);
        if (!cleaned) return [];
        cleaned = cleaned.replace(/[\[【][^\]】]*[\]】]/g, ' ');
        cleaned = cleaned.replace(/共\s*[0-9]+\s*周?/g, '');
        cleaned = cleaned.replace(/\s*[-～－−–—~至到]\s*/g, '-');
        cleaned = fullWidthToHalf(cleaned);
        cleaned = cleaned.replace(/\(([单双])(?:周)?\)\s*(?=第?\s*[0-9])/g, function (all, mark, offset, whole) {
            var before = whole.substring(0, offset);
            if (!/[0-9周]\s*$/.test(before)) return mark;
            var segmentHead = before.substring(before.lastIndexOf(',') + 1);
            if (/^\s*\([单双]/.test(segmentHead)) return ',' + mark;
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
        var tokens = cleaned.replace(/\s+/g, ',').split(/[,]+/);
        var segments = [];
        var i;
        for (i = 0; i < tokens.length; i++) {
            var token = clean(tokens[i]);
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
            if (into < 0) { st.orphan++; continue; }
            segments[into] = segments[into] + segments[i];
            segments[i] = '';
        }
        var seen = {};
        var weeks = [];
        for (i = 0; i < segments.length; i++) {
            var segment = segments[i];
            if (!segment || !/[0-9]/.test(segment)) continue;
            var onlyOdd = segment.indexOf('单') >= 0;
            var onlyEven = segment.indexOf('双') >= 0;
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

    function periodsIn(source) {
        var body = clean(source).replace(/[第节小\s]/g, '').replace(/[（）()]/g, '')
            .replace(/[～－−–—~至到]/g, '-');
        if (!body) return null;
        var start = null;
        var end = null;
        function note(value) {
            if (!(value >= 1)) return;
            if (start === null || value < start) start = value;
            if (end === null || value > end) end = value;
        }
        var segments = body.split(/[,，、;；]/);
        for (var i = 0; i < segments.length; i++) {
            var segment = segments[i];
            var range = /^(\d{1,2})\s*-\s*(\d{1,2})$/.exec(segment);
            if (range) {
                note(parseInt(range[1], 10));
                note(parseInt(range[2], 10));
                continue;
            }
            if (/^\d{1,2}(\s*-\s*\d{1,2})+$/.test(segment)) {
                var ends = segment.split('-');
                note(parseInt(ends[0], 10));
                note(parseInt(ends[ends.length - 1], 10));
                continue;
            }
            if (/^\d+[.\/·|+&]\d+([.\/·|+&]\d+)*$/.test(segment)) {
                var loose = segment.match(/\d+/g);
                for (var q = 0; q < loose.length; q++) note(parseInt(loose[q], 10));
                continue;
            }
            if (!/^\d+$/.test(segment)) return null;
            if (segment.length >= 4 && segment.length % 2 === 0) {
                for (var k = 0; k < segment.length; k += 2) note(parseInt(segment.substring(k, k + 2), 10));
            } else {
                note(parseInt(segment, 10));
            }
        }
        if (start === null || end === null) return null;
        return { start: start, end: end };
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

    function isPeriodLabel(value) {
        return /^第?\s*\d{1,2}\s*([-—~至]\s*\d{1,2})?\s*节?$/.test(clean(value));
    }

    function colOf(cell) {
        return cell.col;
    }

    function spanOf(cell) {
        var span = cell ? cell.span : undefined;
        return (typeof span === 'number' && span >= 1) ? span : 1;
    }

    function cellAtGridCol(row, want) {
        if (want < 0) return null;
        for (var i = 0; i < row.length; i++) {
            var start = colOf(row[i]);
            if (want >= start && want < start + spanOf(row[i])) return row[i];
        }
        return null;
    }

    function gridWidthOf(allRows) {
        var width = Math.max(0, Math.floor(Number(data.cols) || 0));
        for (var r = 0; r < allRows.length; r++) {
            var row = allRows[r] || [];
            for (var c = 0; c < row.length; c++) {
                var end = colOf(row[c]) + spanOf(row[c]);
                if (end > width) width = end;
            }
        }
        return width;
    }

    function termNameFromCode(code) {
        var m = /^(\d{4})-(\d{4})-(\d)$/.exec(clean(code));
        if (!m) return '';
        if (m[3] === '1') return m[1] + '-' + m[2] + '学年第一学期';
        if (m[3] === '2') return m[1] + '-' + m[2] + '学年第二学期';
        if (m[3] === '3') return m[1] + '-' + m[2] + '学年第三学期';
        return m[1] + '-' + m[2] + '学年第' + m[3] + '学期';
    }

    function minutesOf(text) {
        var m = /^(\d{1,2}):(\d{2})$/.exec(clean(text));
        return m ? parseInt(m[1], 10) * 60 + parseInt(m[2], 10) : -1;
    }

    function clockText(minutes) {
        return pad2(Math.floor(minutes / 60)) + ':' + pad2(minutes % 60);
    }

    function noteDropped(name, reason) {
        droppedTotal++;
        if (droppedNames.length >= 3) return;
        droppedNames.push((name ? shortName(name) : '(没认出课名)') + '——' + reason);
    }

    function findHeaderRow() {
        var best = { row: -1, labels: 0, cells: 0, cols: [0, -1, -1, -1, -1, -1, -1, -1] };
        for (var r = 0; r < rows.length; r++) {
            var hasContent = false;
            var cols = [0, -1, -1, -1, -1, -1, -1, -1];
            var labels = 0;
            var cells = 0;
            for (var c = 0; c < rows[r].length; c++) {
                if (rows[r][c].parts && rows[r][c].parts.length) hasContent = true;
                var day = dayOfLabel(rows[r][c].text, false);
                if (day < 1 || day > 7) continue;
                cells++;
                if (cols[day] >= 0) continue;
                cols[day] = colOf(rows[r][c]);
                labels++;
            }
            if (hasContent || labels < 4) continue;
            if (labels > best.labels) best = { row: r, labels: labels, cells: cells, cols: cols };
        }
        return best;
    }

    var header = findHeaderRow();
    var tableCols = gridWidthOf(rows);

    var fallbackStart = tableCols > 7 ? tableCols - 7 : 0;
    if (tableCols <= 7) {
        for (var fr = 0; fr < rows.length; fr++) {
            if (rows[fr].length && isPeriodLabel(rows[fr][0].text)) {
                fallbackStart = 1;
                break;
            }
        }
    }

    var dayColOf = [0, -1, -1, -1, -1, -1, -1, -1];
    var usedCols = {};
    var guessedDays = 0;
    var unplacedDays = 0;
    var dd;
    for (dd = 1; dd <= 7; dd++) {
        if (header.labels >= 4 && header.cols[dd] >= 0) {
            dayColOf[dd] = header.cols[dd];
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

    function rowSectionsOf(row) {
        var label = null;
        var i;
        for (i = 0; i < row.length; i++) {
            if (row[i].th === true) { label = row[i]; break; }
        }
        if (!label) {
            for (i = 0; i < row.length; i++) {
                if (row[i].parts && row[i].parts.length) continue;
                if (!label || colOf(row[i]) < colOf(label)) label = row[i];
            }
        }
        if (!label) return null;
        var m = /(\d+)\s*[~～\-—]\s*(\d+)\s*小?节/.exec(clean(label.text));
        return m ? { start: parseInt(m[1], 10), end: parseInt(m[2], 10) } : null;
    }

    var order = [];
    var byCourse = {};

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

    function candidatesOfBlock(blockHtml, day, rowSections, cellDrops, out) {
        if (plainText(blockHtml) === '') return;
        var fonts = fontsOf(blockHtml);
        var name = nameOf(blockHtml, fonts);
        if (!name) {
            dropOnce(cellDrops, '', 'noName');
            return;
        }
        var teacher = teacherOf(fonts);
        var location = roomOf(fonts);
        var specs = specsOf(fonts);
        if (!specs.length) specs = fallbackSpecs(blockHtml, name);
        if (!specs.length) {
            dropOnce(cellDrops, name, 'noWeek');
            return;
        }
        for (var s = 0; s < specs.length; s++) {
            var ranges = specs[s].periods ? periodRangesIn(specs[s].periods) : null;
            var bracket = specs[s].bracket;
            if (!ranges && !bracket) {
                ranges = bracketRanges(blockHtml);
                if (ranges) bracket = true;
            }
            var st = newStats();
            var weeks = weeksIn(specs[s].weeks, st);
            if (!weeks.length) {
                if (st.orphan > 0) orphanMarkers += st.orphan;
                dropOnce(cellDrops, name, 'noWeek');
                continue;
            }
            var explicit = !!ranges;
            if (!ranges) ranges = [rowSections];
            for (var g = 0; g < ranges.length; g++) {
                var span = ranges[g];
                out.push({
                    explicit: explicit,
                    name: name,
                    teacher: teacher,
                    location: location,
                    day: day,
                    weeks: weeks,
                    periods: span,
                    stats: st,
                    score: (teacher ? 4 : 0) + (bracket ? 3 : 0) + (location ? 1 : 0) +
                        (span && span.end > span.start ? 1 : 0)
                });
            }
        }
    }

    function sameOrEmpty(a, b) {
        return !a || !b || a === b;
    }

    function samePeriods(a, b) {
        return a.start === b.start && a.end === b.end;
    }

    function compatible(group, item) {
        if (group.name !== item.name || group.weekKey !== item.weeks.join(',')) return false;
        if (!sameOrEmpty(group.teacher, item.teacher) || !sameOrEmpty(group.location, item.location)) return false;
        if (group.explicit && item.explicit && !samePeriods(group.periods, item.periods)) return false;
        return true;
    }

    function mergeCandidates(list) {
        var groups = [];
        var pass;
        var i;
        var g;
        for (pass = 0; pass < 2; pass++) {
            for (i = 0; i < list.length; i++) {
                var item = list[i];
                if ((pass === 0) !== (item.explicit === true)) continue;
                var found = null;
                for (g = 0; g < groups.length && !found; g++) {
                    if (compatible(groups[g], item)) found = groups[g];
                }
                if (!found) {
                    groups.push({
                        name: item.name,
                        weekKey: item.weeks.join(','),
                        best: item,
                        teacher: item.teacher || null,
                        location: item.location || null,
                        periods: item.periods,
                        explicit: item.explicit === true,
                        first: i
                    });
                    continue;
                }
                if (item.score > found.best.score) found.best = item;
                if (!found.teacher && item.teacher) found.teacher = item.teacher;
                if (!found.location && item.location) found.location = item.location;
                if (!found.periods && item.periods) found.periods = item.periods;
                if (i < found.first) found.first = i;
            }
        }
        groups.sort(function (a, b) { return a.first - b.first; });
        var out = [];
        for (g = 0; g < groups.length; g++) {
            var best = groups[g].best;
            out.push({
                name: best.name,
                teacher: groups[g].teacher,
                location: groups[g].location,
                day: best.day,
                weeks: best.weeks,
                periods: groups[g].periods,
                stats: best.stats,
                score: best.score
            });
        }
        return out;
    }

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
        var key = item.name + SEP + (item.teacher || '');
        var course = byCourse[key];
        if (!course) {
            course = { name: item.name, teacher: item.teacher, entries: [], seen: {} };
            byCourse[key] = course;
            order.push(key);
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
        if (ri === header.row) continue;
        var row = rows[ri];
        var rowSections = rowSectionsOf(row);
        var touched = [];
        var countedMerged = [];
        for (var d = 1; d <= 7; d++) {
            var cell = cellAtGridCol(row, dayColOf[d]);
            if (!cell) continue;
            if (touched.indexOf(cell) < 0) touched.push(cell);
            var parts = cell.parts || [];
            if (parts.length && spanOf(cell) > 1 && countedMerged.indexOf(cell) < 0) {
                countedMerged.push(cell);
                mergedCells++;
            }
            var cellDrops = {};
            var candidates = [];
            for (var p = 0; p < parts.length; p++) {
                var blocks = String(parts[p]).split(DASHES);
                for (var b = 0; b < blocks.length; b++) candidatesOfBlock(blocks[b], d, rowSections, cellDrops, candidates);
            }
            var winners = mergeCandidates(candidates);
            for (var w = 0; w < winners.length; w++) registerCandidate(winners[w], cellDrops);
        }
        for (var mc = 0; mc < row.length; mc++) {
            if (row[mc].parts && row[mc].parts.length && touched.indexOf(row[mc]) < 0) unmappedCells++;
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
    for (var ci2 = 0; ci2 < order.length; ci2++) {
        var item = byCourse[order[ci2]];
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
        courses.push({ name: item.name, teacher: item.teacher, note: null, blocks: outBlocks });
    }

    function firstCellOf(row) {
        if (!row || !row.length) return null;
        var first = row[0];
        for (var k = 1; k < row.length; k++) {
            if (colOf(row[k]) < colOf(first)) first = row[k];
        }
        return first;
    }

    function calendarHeader() {
        var best = null;
        var bestLabels = 0;
        for (var r = 0; r < calendarRows.length; r++) {
            var cols = [0, -1, -1, -1, -1, -1, -1, -1];
            var labels = 0;
            for (var c = 0; c < calendarRows[r].length; c++) {
                var day = dayOfLabel(calendarRows[r][c].text, true);
                if (day < 1 || day > 7 || cols[day] >= 0) continue;
                cols[day] = colOf(calendarRows[r][c]);
                labels++;
            }
            if (labels > bestLabels) {
                bestLabels = labels;
                best = cols;
            }
        }
        return bestLabels >= 4 ? best : null;
    }

    function isoOfCnDate(value) {
        var text = clean(value);
        var m = /(\d{4})\s*[-年]\s*(\d{1,2})\s*[-月]\s*(\d{1,2})/.exec(text);
        if (!m) return null;
        var year = parseInt(m[1], 10);
        var month = parseInt(m[2], 10);
        var day = parseInt(m[3], 10);
        if (month < 1 || month > 12 || day < 1 || day > 31) return null;
        var probe = new Date(year, month - 1, day);
        if (probe.getFullYear() !== year || probe.getMonth() !== month - 1 || probe.getDate() !== day) {
            return null;
        }
        return year + '-' + pad2(month) + '-' + pad2(day);
    }

    function calendarFirstMonday() {
        var headerCols = calendarHeader();
        if (!headerCols || headerCols[1] < 0) return null;
        for (var r = 0; r < calendarRows.length; r++) {
            var row = calendarRows[r];
            var first = firstCellOf(row);
            if (!first) continue;
            if (!/^第?\s*1\s*周?$/.test(clean(first.text))) continue;
            var cell = cellAtGridCol(row, headerCols[1]);
            if (!cell) continue;
            var iso = isoOfCnDate(cell.title) || isoOfCnDate(cell.text);
            if (iso) return iso;
        }
        return null;
    }

    function calendarFirstTitled() {
        var r;
        var c;
        var iso;
        for (r = 0; r < calendarRows.length; r++) {
            var first = firstCellOf(calendarRows[r]);
            var num = first ? /^第?\s*(\d{1,3})\s*周?$/.exec(clean(first.text)) : null;
            if (!num) continue;
            for (c = 0; c < calendarRows[r].length; c++) {
                if (calendarRows[r][c] === first) continue;
                iso = isoOfCnDate(calendarRows[r][c].title) || isoOfCnDate(calendarRows[r][c].text);
                if (iso) return { iso: iso, weekNo: parseInt(num[1], 10) };
            }
        }
        for (r = 0; r < calendarRows.length; r++) {
            for (c = 0; c < calendarRows[r].length; c++) {
                iso = isoOfCnDate(calendarRows[r][c].title) || isoOfCnDate(calendarRows[r][c].text);
                if (iso) return { iso: iso, weekNo: 0 };
            }
        }
        return null;
    }

    function mondayFromTitled(iso) {
        var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
        var day = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
        if (day.getDay() === 0) {
            return isoOf(new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1));
        }
        return mondayOf(iso);
    }

    function calendarWeekCount() {
        var max = 0;
        for (var r = 0; r < calendarRows.length; r++) {
            var first = firstCellOf(calendarRows[r]);
            if (!first) continue;
            var number = /^(\d{1,3})$/.exec(clean(first.text));
            if (!number) continue;
            var value = parseInt(number[1], 10);
            if (value > max) max = value;
        }
        return max;
    }

    var calendarWeeks = calendarWeekCount();
    var baseWeeks = calendarWeeks > 0 ? calendarWeeks : FALLBACK_TOTAL_WEEKS;
    var wantedWeeks = Math.max(baseWeeks, maxWeek);
    var totalWeeks = Math.min(wantedWeeks, MAX_WEEK);

    var periodTimes = [];
    for (var pi = 0; pi < SLOT_TIMES.length; pi++) {
        var parts2 = SLOT_TIMES[pi].split('-');
        periodTimes.push({ periodIndex: pi + 1, start: parts2[0], end: parts2[1] });
    }
    var filledByBuiltin = [];
    var filledBySequence = [];
    var uncoveredFrom = 0;
    for (var extra = PERIOD_COUNT + 1; extra <= maxPeriod; extra++) {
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

    if (!data.now) throw new Error('无法确定今天的日期，无法推算开学日期，请重新导入');
    var termName = '';
    var rawTermName = clean(term.name);
    if (rawTermName) termName = termNameFromCode(rawTermName) || rawTermName;
    else termName = termNameFromCode(term.code);

    var firstDay = calendarFirstMonday();
    var titledDay = firstDay ? null : calendarFirstTitled();
    if (firstDay) {
        var aligned = mondayOf(firstDay);
        if (aligned && aligned !== firstDay) {
            pushWarning('教务的教学周历里第 1 周的星期一写的是 ' + firstDay +
                '（那天不是星期一），开学日期已按它所在那一周的周一（' + aligned +
                '）对齐，请在「学期管理」里核对');
            firstDay = aligned;
        }
    } else if (titledDay) {
        var titledIso = titledDay.iso;
        if (titledDay.weekNo > 1) titledIso = shiftDays(titledIso, -(titledDay.weekNo - 1) * 7);
        firstDay = mondayFromTitled(titledIso);
        if (titledDay.weekNo > 1) {
            pushWarning('教务的教学周历里第 1 周没有日期，开学日期按第 ' + titledDay.weekNo + ' 周的日期（' + titledDay.iso +
                '）往前倒推到 ' + firstDay + '，请在「学期管理」里核对');
        } else if (titledDay.weekNo === 0) {
            pushWarning('教务的教学周历里认不出周次，开学日期是从周历里第一个日期（' + titledDay.iso +
                '）推出来的，不一定是第 1 周，请在「学期管理」里核对');
        } else if (firstDay !== titledIso) {
            pushWarning('教务的教学周历没有标出第 1 周的星期一，开学日期已由第一个日期格（' + titledIso +
                '）对齐为周一（' + firstDay + '），请在「学期管理」里核对');
        }
    } else {
        firstDay = mondayOf(data.now);
        if (!firstDay) throw new Error('无法确定今天的日期，无法推算开学日期，请重新导入');
        pushWarning('开学日期无法从教务获取（教学周历取不到或表格结构认不出来），已按最近的周一（' +
            firstDay + '）推算，请在「学期管理」里核对');
    }

    if (!termName) {
        termName = SCHOOL_NAME + '当前学期';
        pushWarning('没能识别出学年学期（课表页的「学年学期」下拉框认不出来），' +
            '学期名已用「' + termName + '」占位，请在「学期管理」里改名');
    }
    if (data.screenTermMissing === true) {
        pushWarning('课表页上找不到「学年学期」下拉框，无法确认屏幕上的课表是哪一学期，' +
            '导入的是教务默认选中的学期（' + shortName(termName) + '），请核对是否是要导入的那一学期');
    }
    if (wantedWeeks > MAX_WEEK) {
        pushWarning('学期总周数算出来是 ' + wantedWeeks + ' 周，超过了上限 ' + MAX_WEEK +
            ' 周，已按 ' + MAX_WEEK + ' 周计，请在「学期管理」里核对');
    }
    if (calendarWeeks === 0) {
        if (maxWeek > FALLBACK_TOTAL_WEEKS) {
            pushWarning('教务没有给出学期总周数，课表里有到第 ' + maxWeek + ' 周的课，已按 ' + totalWeeks +
                ' 周计，请在「学期管理」里核对');
        } else {
            pushWarning('教务没有给出学期总周数，已按 ' + FALLBACK_TOTAL_WEEKS + ' 周计，请在「学期管理」里核对');
        }
    } else if (totalWeeks > calendarWeeks) {
        pushWarning('课表里有到第 ' + maxWeek + ' 周的课，比教务教学周历的 ' + calendarWeeks +
            ' 周多，学期总周数已按 ' + totalWeeks + ' 周计，请在「学期管理」里核对');
    }
    if (header.labels === 0) {
        pushWarning('课表顶部没有认出星期几的标题，已按课表最右边 7 列推断为星期一到星期日' +
            (tableCols > 0 ? '（本表共 ' + tableCols + ' 列）' : '') +
            '，课表可能整体错位，请核对导入结果');
    } else {
        if (header.labels < 7) {
            pushWarning('课表顶部只认出了 ' + header.labels + ' 天的星期名称，其余 ' + guessedDays +
                ' 天按课表最右边 7 列推断，请核对导入结果');
        }
        if (header.cells > 7) {
            pushWarning('课表顶部出现了 ' + header.cells + ' 个星期名称，比星期一到星期日多：' +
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

    pushWarning('课表按默认的节次时间导入，学校如有调整，请在「学期管理」里核对');
    if (filledByBuiltin.length) {
        pushWarning('课表用到了第 ' + filledByBuiltin[0] + (filledByBuiltin.length > 1 ? ' 至 ' + filledByBuiltin[filledByBuiltin.length - 1] : '') +
            ' 节，默认的节次时间只有 ' + PERIOD_COUNT + ' 节，已按通用节次时间补上，请在「学期管理」里核对');
    }
    if (filledBySequence.length) {
        pushWarning('课表用到了第 ' + filledBySequence[0] + (filledBySequence.length > 1 ? ' 至 ' + filledBySequence[filledBySequence.length - 1] : '') +
            ' 节，默认的节次时间只有 ' + PERIOD_COUNT + ' 节，已按上一节下课后课间 ' + EXTEND_BREAK_MINUTES +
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
