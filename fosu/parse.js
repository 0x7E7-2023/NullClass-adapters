(function () {
    // 佛山大学（强智 · #kbtable）课表解析
    // 移植自 shiguang_warehouse 的 FOSU/fosu_01.js（MIT，上游作者 e7g）
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse
    //   上游快照 30a1a15（2026-12-01），本校脚本提交 1fe584c（2026-08-23）。参照模板：mysy 与 cqjtu（批次四十一）。
    // 上游的核心：读 table#kbtable 中不含 kbcontent1 的 div.kbcontent，按减号分隔线切分块，
    // 按 第[一-六]大节 取默认节次，支持教室内 [01-02]节 覆盖默认节次并从教室名剥离，
    // 支持 pendingCourse 衔接（仅课名与教师、无周次的分段将教师衔接给紧邻同名后续块），
    // 内置 14 节节次时间（08:00-21:30），开学日按 #xnxq01id 第 1 学期 9 月第 2 个周一 / 第 2 学期 3 月第 2 个周一推算。
    //
    // 移植改动（逐条对应 AUDIT.md）：
    //   1. 行标签支持 第[一二三四五六七1-7]大节 与数字节次范围；教室/周次内 [01-02]节 / [01-02-03]节 / [01-02节] 提取起止节次并从教室名剥离；
    //   2. 保留 pendingCourse 衔接逻辑（继承教师），并在换课或块末尾仍有未衔接的悬空 pendingCourse 时记入 warnings 提醒（不静默丢课）；
    //   3. 占位词（待定/<待定>/未知/暂无/无/未指定及其教师/地点组合）先清洗再回落备用标题，无值交 null 并汇总提醒；
    //   4. 完整单双周解析（整串末尾单双、裸前置/括号前置/后置、无逗号、共 N 周、序号与备注括号、超 30 周丢弃，防 3-204/1-101 吞并）；
    //   5. 使用上游 14 节表（08:00-21:30），超出 14 节按 H3 补齐（越 23:59 截停并提醒）；总周数默认 20，课表更晚抬高至最多 30 并提醒；
    //   6. 不同教师不合并，相邻与重叠节次直接合并；动态原文进提醒前截到 20 字，提醒满 20 条溢出写「另有 N 条提醒未列出」，全部 ES5 写法。
    var data = JSON.parse(__ncInput);
    var rows;
    var term = data.term || {};

    var SCHOOL_NAME = '佛山大学';

    // 上游 fosu_01.js lines 468-483 的 14 节节次时间表（08:00-21:30）
    var PRESET_SLOT_TIMES = [
        '08:00-08:40', '08:45-09:25', '09:40-10:20', '10:25-11:05', '11:10-11:50',
        '13:30-14:10', '14:15-14:55', '15:10-15:50', '15:55-16:35', '16:40-17:20',
        '18:30-19:10', '19:15-19:55', '20:05-20:45', '20:50-21:30'
    ];

    // 空课内置 12 节默认表（H3 补齐共用口径）
    var BUILTIN_SLOT_TIMES = [
        '08:00-08:45', '08:55-09:40', '10:00-10:45', '10:55-11:40',
        '14:00-14:45', '14:55-15:40', '16:00-16:45', '16:55-17:40',
        '19:00-19:45', '19:55-20:40', '20:20-21:05', '21:15-22:00'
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

    var DASHES = /-{5,}/;
    var TEACHER_KEYS = ['老师', '教师'];
    var ROOM_KEYS = ['教室', '地点'];
    var COURSE_TITLE = /^(课程|课程名称|课程名|科目)$/;
    var TEACHER_PREFIX = /^(任课教师|授课教师|教师|老师)\s*[:：]\s*/;
    var ROOM_SECTION_TAG = /[\[【]\s*\d+(?:\s*[-,，、~～至到]\s*\d+)*\s*(?:小?节\s*[\]】]|[\]】]\s*小?节)/g;
    var DAY_CHARS = '一二三四五六日天';
    var CN_NUMS = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9, '十': 10 };
    var SEP = String.fromCharCode(1);
    var VOID_TAGS = { BR: true, HR: true, IMG: true, INPUT: true, META: true, LINK: true, WBR: true };

    var PLACEHOLDERS = {
        '未知': 1, '待定': 1, '暂无': 1, '无': 1, '未指定': 1,
        '未知教师': 1, '未知老师': 1, '暂无教师': 1, '暂无老师': 1, '待定教师': 1, '待定老师': 1, '未指定教师': 1, '未指定老师': 1,
        '暂无教室': 1, '暂无地点': 1, '未知地点': 1, '未知教室': 1, '待定地点': 1, '待定教室': 1, '未指定地点': 1, '未指定教室': 1
    };

    function isPlaceholder(text) {
        var compact = String(text).replace(/\s+/g, '');
        if (PLACEHOLDERS[compact] === 1) return true;
        var unwrapped = compact.replace(/^[<＜]+|[>＞]+$/g, '');
        return unwrapped !== '' && PLACEHOLDERS[unwrapped] === 1;
    }

    var noNameBlocks = 0;
    var noWeekBlocks = 0;
    var noPeriodBlocks = 0;
    var overPeriodBlocks = 0;
    var danglingPendingCount = 0;
    var danglingPendingNames = [];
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

    function nameOf(blockHtml, fonts) {
        var i;
        var texts = topLevelTexts(blockHtml);
        for (i = 0; i < texts.length; i++) {
            var text = clean(decodeEntities(texts[i]));
            if (text && /[一-龥]/.test(text)) return text;
        }
        var headLines = String(blockHtml).split(/<font\b/i)[0].split(/<br\s*\/?>/i);
        for (i = 0; i < headLines.length; i++) {
            var line = plainText(headLines[i]);
            if (line) return line;
        }
        for (i = 0; i < fonts.length; i++) {
            if (fonts[i].title === '' && fonts[i].text) return fonts[i].text;
        }
        for (i = 0; i < fonts.length; i++) {
            if (COURSE_TITLE.test(fonts[i].title) && fonts[i].text) return fonts[i].text;
        }
        return '';
    }

    // 主字段先清洗并排除占位词后再回落备用字段，最终无值交 null
    function teacherOf(fonts) {
        for (var k = 0; k < TEACHER_KEYS.length; k++) {
            for (var i = 0; i < fonts.length; i++) {
                if (fonts[i].title.indexOf(TEACHER_KEYS[k]) < 0) continue;
                var text = clean(fonts[i].text);
                if (!text) continue;
                text = clean(text.replace(TEACHER_PREFIX, ''));
                if (text && !isPlaceholder(text)) return text;
            }
        }
        return null;
    }

    function roomOf(fonts) {
        for (var k = 0; k < ROOM_KEYS.length; k++) {
            for (var i = 0; i < fonts.length; i++) {
                if (fonts[i].title.indexOf(ROOM_KEYS[k]) < 0) continue;
                var text = clean(clean(fonts[i].text).replace(ROOM_SECTION_TAG, ''));
                if (text && !isPlaceholder(text)) return text;
            }
        }
        return null;
    }

    function roomPeriodRangesOf(fonts) {
        for (var k = 0; k < ROOM_KEYS.length; k++) {
            for (var i = 0; i < fonts.length; i++) {
                if (fonts[i].title.indexOf(ROOM_KEYS[k]) < 0) continue;
                var text = clean(fonts[i].text);
                if (!text) continue;
                var pattern = /[\[【]\s*([^\]】]*)\s*[\]】]\s*小?节?/g;
                var m = pattern.exec(text);
                while (m) {
                    var got = periodRangesIn(m[1]);
                    if (got) return got;
                    m = pattern.exec(text);
                }
            }
        }
        return null;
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
        var weeks = clean(body.replace(/[\[【]\s*([^\]】]*)\s*[\]】](\s*小?节)?/g, function (whole, inside) {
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

    // 自由文本提取周次时要求「周」字锚点，防止把数字教室（如 3-204、1-101）吞并成周次
    var WEEK_IN_TEXT = /(^|[^0-9A-Za-z一-龥])((?:[(（][单双][)）]\s*)?(?:第\s*)?[0-9]+(?:\s*[-~至到]\s*(?:第\s*)?[0-9]+)?(?:\s*[,，、]\s*(?:[(（][单双][)）]\s*)?(?:第\s*)?[0-9]+(?:\s*[-~至到]\s*(?:第\s*)?[0-9]+)?)*\s*[(（]?\s*周[)）]?(?:\s*[(（][单双][)）])?(?:\s*[,，、]?\s*(?:[(（][单双][)）]\s*)?(?:第\s*)?[0-9]+(?:\s*[-~至到]\s*(?:第\s*)?[0-9]+)?\s*[(（]?\s*周[)）]?(?:\s*[(（][单双][)）])?)*)/;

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
        cleaned = cleaned.replace(/[\[【][^\]】]*[\]】]\s*小?节?/g, ' ');
        cleaned = cleaned.replace(/共\s*[0-9]+\s*周?/g, '');
        cleaned = cleaned.replace(/\s*[-～－−–—~至到]\s*/g, '-');
        cleaned = clean(fullWidthToHalf(cleaned));
        var globalMark = '';
        var trailingAll = /^([0-9\s,-]+?)(?:\(?周\)?)?\((单|双)周?\)$/.exec(cleaned);
        if (trailingAll) {
            globalMark = trailingAll[2];
            cleaned = trailingAll[1];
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
                for (var eIdx = 0; eIdx < ends.length; eIdx++) note(parseInt(ends[eIdx], 10));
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

    function dayOfLabel(value) {
        var text = clean(value);
        var m = /(?:星期|周|礼拜)\s*([一二三四五六日天1-7])/.exec(text);
        if (!m) return 0;
        var at = DAY_CHARS.indexOf(m[1]);
        if (at >= 0) return m[1] === '天' ? 7 : at + 1;
        return parseInt(m[1], 10);
    }

    function isPeriodLabel(value) {
        var text = clean(value);
        return /^第?\s*\d{1,2}\s*([-—~至]\s*\d{1,2})?\s*小?节?$/.test(text) ||
            /^第?\s*[一二三四五六七八九十1-7]+\s*大?节$/.test(text);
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

    function inferTermFromDate(isoDate) {
        var m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(clean(isoDate));
        if (!m) return '';
        var year = parseInt(m[1], 10);
        var month = parseInt(m[2], 10);
        if (month >= 8) return year + '-' + (year + 1) + '学年第一学期';
        if (month === 1) return (year - 1) + '-' + year + '学年第一学期';
        return (year - 1) + '-' + year + '学年第二学期';
    }

    // 上游 fosu_01.js lines 524-547：第 1 学期起始年 9 月第 2 个周一，第 2 学期结束年 3 月第 2 个周一
    function secondWeekMonday(year, monthIndex) {
        var first = new Date(year, monthIndex, 1);
        var dow = first.getDay();
        if (dow === 0) dow = 7;
        var firstMondayDate = dow === 1 ? 1 : (1 + (8 - dow));
        return isoOf(new Date(year, monthIndex, firstMondayDate + 7));
    }

    function anchorFromTermCode(code) {
        var m = /^(\d{4})-(\d{4})-(\d)$/.exec(clean(code));
        if (!m) return null;
        var startYear = parseInt(m[1], 10);
        var endYear = parseInt(m[2], 10);
        if (m[3] === '1') return secondWeekMonday(startYear, 8);
        if (m[3] === '2') return secondWeekMonday(endYear, 2);
        return null;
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

    function findHeaderRow() {
        var best = { row: -1, labels: 0, cells: 0, cols: [0, -1, -1, -1, -1, -1, -1, -1] };
        for (var r = 0; r < rows.length; r++) {
            var hasContent = false;
            var cols = [0, -1, -1, -1, -1, -1, -1, -1];
            var labels = 0;
            var cells = 0;
            for (var c = 0; c < rows[r].length; c++) {
                if (rows[r][c].parts && rows[r][c].parts.length) hasContent = true;
                var day = dayOfLabel(rows[r][c].text);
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
            if (row[i].th === true && isPeriodLabel(row[i].text)) { label = row[i]; break; }
        }
        if (!label) {
            for (i = 0; i < row.length; i++) {
                if (row[i].parts && row[i].parts.length) continue;
                if (isPeriodLabel(row[i].text) && (!label || colOf(row[i]) < colOf(label))) label = row[i];
            }
        }
        if (!label) return null;
        var text = clean(label.text);
        var m = /(\d+)\s*[~～\-—]\s*(\d+)\s*小?节?/.exec(text);
        if (m) return { start: parseInt(m[1], 10), end: parseInt(m[2], 10) };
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
            return sv >= 1 ? { start: sv, end: sv } : null;
        }
        return null;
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

    function candidatesOfPart(partHtml, day, rowSections, cellDrops, out) {
        var blocks = String(partHtml).split(DASHES);
        var pendingCourse = null;

        function flushPending() {
            if (!pendingCourse) return;
            danglingPendingCount++;
            addUnique(danglingPendingNames, pendingCourse.name);
            pendingCourse = null;
        }

        for (var b = 0; b < blocks.length; b++) {
            var blockHtml = blocks[b];
            if (plainText(blockHtml) === '') continue;
            var fonts = fontsOf(blockHtml);
            var name = nameOf(blockHtml, fonts);
            if (!name) {
                flushPending();
                dropOnce(cellDrops, '', 'noName');
                continue;
            }
            var teacher = teacherOf(fonts);
            var location = roomOf(fonts);
            var roomRanges = roomPeriodRangesOf(fonts);
            var specs = specsOf(fonts);
            if (!specs.length) specs = fallbackSpecs(blockHtml, name);

            var parsedSpecs = [];
            var totalOrphans = 0;
            for (var s = 0; s < specs.length; s++) {
                var st = newStats();
                var weeks = weeksIn(specs[s].weeks, st);
                if (st.orphan > 0) totalOrphans += st.orphan;
                if (weeks.length) {
                    parsedSpecs.push({ spec: specs[s], weeks: weeks, stats: st });
                }
            }

            if (!parsedSpecs.length) {
                if (teacher) {
                    flushPending();
                    pendingCourse = { name: name, teacher: teacher, location: location };
                } else {
                    flushPending();
                    if (totalOrphans > 0) orphanMarkers += totalOrphans;
                    dropOnce(cellDrops, name, 'noWeek');
                }
                continue;
            }

            if (pendingCourse && pendingCourse.name === name && (!teacher || teacher === pendingCourse.teacher)) {
                if (!teacher) teacher = pendingCourse.teacher;
                if (!location && pendingCourse.location) location = pendingCourse.location;
                pendingCourse = null;
            } else {
                flushPending();
            }

            for (var ps = 0; ps < parsedSpecs.length; ps++) {
                var itemSpec = parsedSpecs[ps].spec;
                var ranges = itemSpec.periods ? periodRangesIn(itemSpec.periods) : null;
                var bracket = itemSpec.bracket;
                if (!ranges && roomRanges) {
                    ranges = roomRanges;
                    bracket = true;
                }
                if (!ranges && !bracket) {
                    ranges = bracketRanges(blockHtml);
                    if (ranges) bracket = true;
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
                        weeks: parsedSpecs[ps].weeks,
                        periods: span,
                        stats: parsedSpecs[ps].stats,
                        score: (teacher ? 4 : 0) + (bracket ? 3 : 0) + (location ? 1 : 0) +
                            (span && span.end > span.start ? 1 : 0)
                    });
                }
            }
        }
        flushPending();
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
                var partHtml = typeof parts[p] === 'string' ? parts[p] : String((parts[p] && parts[p].html) || '');
                candidatesOfPart(partHtml, d, rowSections, cellDrops, candidates);
            }
            var winners = mergeCandidates(candidates);
            for (var w = 0; w < winners.length; w++) registerCandidate(winners[w], cellDrops);
        }
        for (var mc = 0; mc < row.length; mc++) {
            if (row[mc].parts && row[mc].parts.length && touched.indexOf(row[mc]) < 0) unmappedCells++;
        }
    }

    if (order.length === 0) {
        if (droppedTotal > 0 || danglingPendingCount > 0) {
            var emptySamples = droppedNames.slice(0);
            for (var ds = 0; ds < danglingPendingNames.length && emptySamples.length < 3; ds++) {
                emptySamples.push(shortName(danglingPendingNames[ds]) + '——缺少周次');
            }
            throw new Error(clipText('本学期没有解析到任何课程：课表里的 ' + (droppedTotal + danglingPendingCount) +
                ' 个上课安排都没能认出来（周次或节次的写法不认识，或节次超出 ' + MAX_PERIOD +
                ' 节）。' + (emptySamples.length ? '包含：' + emptySamples.join('；') + '。' : '') +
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

    // ---- 节次时间：上游 14 节默认表 + 超出部分按 H3 补齐 ----
    function presetPeriodSlots() {
        var out = [];
        for (var i = 0; i < PRESET_SLOT_TIMES.length; i++) {
            var parts = PRESET_SLOT_TIMES[i].split('-');
            out.push({ periodIndex: i + 1, start: parts[0], end: parts[1] });
        }
        return out;
    }

    var periodTimes = presetPeriodSlots();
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

    // ---- 学期名称、开学日与总周数（无教学周历时按上游 9 月 / 3 月第二周一推算，无学期回落提取日周一） ----
    if (!data.now) throw new Error('无法确定今天的日期，无法推算开学日期，请重新导入');
    var rawTermCode = clean(term.code);
    var rawTermName = clean(term.name);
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
        pushWarning('当前页面没有教学周历，开学日期已按本学期常见开学时间所在周的周一（' +
            firstDay + '）推算，请在「学期管理」里核对');
    } else {
        pushWarning('当前页面没有教学周历且未识别出学年学期，开学日期已按最近的周一（' +
            firstDay + '）推算，请在「学期管理」里核对');
    }

    if (inferredTerm) {
        pushWarning('课表页上找不到学年学期信息，已按当前日期推算学期名称为「' + shortName(termName) + '」，请在「学期管理」里核对');
    } else if (term.source === 'first' && Number(term.count) > 1) {
        pushWarning('教务页面没有标明当前选中哪一学期，已按列表第一项（' + shortName(termName) + '）导入，请在「学期管理」里核对');
    }

    var wantedWeeks = Math.max(FALLBACK_TOTAL_WEEKS, maxWeek);
    var totalWeeks = Math.min(wantedWeeks, MAX_WEEK);

    if (wantedWeeks > MAX_WEEK) {
        pushWarning('学期总周数算出来是 ' + wantedWeeks + ' 周，超过了上限 ' + MAX_WEEK +
            ' 周，已按 ' + MAX_WEEK + ' 周计，请在「学期管理」里核对');
    }
    if (maxWeek > FALLBACK_TOTAL_WEEKS) {
        pushWarning('教务没有给出学期总周数，课表里有到第 ' + maxWeek + ' 周的课，已按 ' + totalWeeks +
            ' 周计，请在「学期管理」里核对');
    } else {
        pushWarning('教务没有给出学期总周数，已按 ' + FALLBACK_TOTAL_WEEKS + ' 周计，请在「学期管理」里核对');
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

    pushWarning('教务课表未给出每节上课时间，节次时间已按学校常规 14 节时间导入，请在「学期管理」里核对');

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

    if (danglingPendingCount > 0) {
        pushWarning('有 ' + danglingPendingCount + ' 处分段只有课名和教师、没有周次（例如 ' + namesText(danglingPendingNames) +
            '），且没能接上后续安排，已跳过，请在课表里核对');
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
