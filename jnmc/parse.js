(function () {
    // 济宁医学院教务适配器（乘方教务，210.44.16.13）—— 第二步：教务原始数据转为空课课表数据。
    //
    // 移植自 shiguang_warehouse 的 JNMC/jnmc.js（376 行）
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，作者 yukoimi）
    //   上游快照 30a1a15（2026-12-01），本校脚本最后一次修改 2fd7de0（2026-10-02）。
    // 模板：同平台已审计的 cmc / cqut / sicnu。
    //
    // 移植改动：
    //   1. 纯 ES5 转换函数，不碰页面也不发网络请求，可在 Rhino 1.8.0 解释模式运行。
    //   2. 沿用上游「周课表优先、失败周用整学期 kbxx 补齐」策略，保留按周换教室差异；
    //      若 failedWeeks 非空或周课表全退化，给出核对提醒并由 kbxx 兜底补齐。
    //   3. 清洗教师与教室占位词（未知/待定/暂无/无/未指定等）：
    //      - 教室将反斜杠「\」替换为「/」（如 B205\206教室 -> B205/206教室），
    //        主字段 jxcdmc 先过滤占位词再回落 jxcdmcs，无有效值置 null 并提醒指向「编辑课程」；
    //      - 教师按逗号与顿号拆分、过滤占位词、保序去重并以「、」拼接，无有效值置 null 并提醒指向「编辑课程」，
    //        不同教师绝不合并。
    //   4. jcdm2 解析正整数节次并按连续整数段拆分（不再 min..max 吞掉中间空节）；
    //      内置济宁医学院 14 节节次表（08:00-08:40 至 21:40-22:20），超出 14 节按 H3 顺推（第 15 节 22:25-23:10，
    //      第 16 节及以后越过 23:59 截停并提醒）。
    //   5. 开学日从最早有效周的 weekDates 取 xqmc == 1（或首条）合法日期，纯 UTC 倒推 -7*(week-1) 天
    //      并回退对齐周一、校验学期合理范围；缺失或被拒绝时按 selectedTerm 锚点或 now 推算周一并提醒指向「学期管理」。
    //      总周数默认 20 周，最晚周更晚时抬高至最多 30 周（超 30 周丢弃并提醒）；
    //      动态原文全部经过 shortName 截到 20 字，提醒上限 20 条并在溢出时于第 20 条准确计数 N = total - 19。

    var data = JSON.parse(typeof __ncInput === 'undefined' ? '{}' : __ncInput);
    var selectedTerm = data.selectedTerm || {};
    var kbxx = Array.isArray(data.kbxx) ? data.kbxx : [];
    var weeklyRows = Array.isArray(data.weeklyRows) ? data.weeklyRows : [];
    var weekDates = Array.isArray(data.weekDates) ? data.weekDates : [];
    var rawSuccessWeeks = Array.isArray(data.successfulWeeks) ? data.successfulWeeks : [];
    var rawFailedWeeks = Array.isArray(data.failedWeeks) ? data.failedWeeks : [];

    var MAX_WEEK = 30;
    var MAX_PERIOD = 20;
    var SCHOOL_NAME = '济宁医学院';
    var SCHOOL_TOTAL_WEEKS = 20;
    var MAX_WARNINGS = 20;
    var MAX_WARNING_TEXT = 200;
    var NAME_TEXT_LIMIT = 20;
    var EXTEND_BREAK_MINUTES = 5;
    var EXTEND_CLASS_MINUTES = 45;
    var DAY_END_MINUTES = 23 * 60 + 59;

    var BUILTIN_PERIOD_TIMES = [
        { periodIndex: 1, start: '08:00', end: '08:40' },
        { periodIndex: 2, start: '08:50', end: '09:30' },
        { periodIndex: 3, start: '09:50', end: '10:30' },
        { periodIndex: 4, start: '10:40', end: '11:20' },
        { periodIndex: 5, start: '11:30', end: '12:10' },
        { periodIndex: 6, start: '14:00', end: '14:40' },
        { periodIndex: 7, start: '14:50', end: '15:30' },
        { periodIndex: 8, start: '15:50', end: '16:30' },
        { periodIndex: 9, start: '16:40', end: '17:20' },
        { periodIndex: 10, start: '17:30', end: '18:10' },
        { periodIndex: 11, start: '19:00', end: '19:40' },
        { periodIndex: 12, start: '19:50', end: '20:30' },
        { periodIndex: 13, start: '20:50', end: '21:30' },
        { periodIndex: 14, start: '21:40', end: '22:20' }
    ];

    var KIND_ANCHOR = {
        first: { month: 9, day: 1 },
        second: { month: 2, day: 20 },
        third: { month: 7, day: 1 }
    };

    var EMPTY_WORD = {
        '未知': true, '未知教师': true, '未知老师': true, '未知地点': true, '未知教室': true, '未知课程': true,
        '待定': true, '待定教师': true, '待定老师': true, '待定地点': true, '待定教室': true,
        '暂无': true, '暂无教师': true, '暂无老师': true, '暂无教室': true, '暂无地点': true,
        '未指定': true, '未定': true, '未安排': true, '待安排': true, '未分配': true, '待分配': true,
        '无': true, '空': true, '无教师': true, '无老师': true, '无教室': true, '无地点': true
    };
    var PLACEHOLDER_WRAP = /^[<(\[（【]?\s*(?:未知|待定|暂无|未指定|未定|未安排|待安排|未分配|待分配|无|空)(?:上课)?(?:教师|老师|教室|地点|场地|课程)?\s*[>)\]）】]?$/;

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
        if (!/^-?[0-9]+$/.test(s)) return null;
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
        var m = /^([0-9]{4})[-/.]([0-9]{1,2})[-/.]([0-9]{1,2})/.exec(text(value));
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

    function shiftIsoDays(iso, dayOffset) {
        if (!iso) return null;
        var date = new Date(Date.UTC(
            parseInt(iso.substring(0, 4), 10),
            parseInt(iso.substring(5, 7), 10) - 1,
            parseInt(iso.substring(8, 10), 10)
        ));
        var shifted = new Date(date.getTime() + dayOffset * 86400000);
        var y = shifted.getUTCFullYear();
        if (isNaN(y) || y < 2000 || y > 2100) return null;
        return isoOf(shifted);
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

    function isPlaceholder(value) {
        var s = text(value);
        if (!s) return false;
        return has(EMPTY_WORD, s) || PLACEHOLDER_WRAP.test(s);
    }

    function uniqueSortedWeekList(arr) {
        var seen = {};
        var out = [];
        for (var i = 0; i < arr.length; i++) {
            var n = intOf(arr[i]);
            if (n !== null && n >= 1 && n <= MAX_WEEK && !has(seen, 'w' + n)) {
                seen['w' + n] = true;
                out.push(n);
            }
        }
        out.sort(function (a, b) { return a - b; });
        return out;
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

    // ---------- 学期名与学期锚点 ----------
    var TERM_LABEL = text(selectedTerm.label);
    var TERM_VALUE = text(selectedTerm.value);
    var TERM_SUFFIX = { first: '第一学期', second: '第二学期', third: '短学期' };
    var termGuessed = false;

    function kindOfLabel(label) {
        if (label.indexOf('第二学期') >= 0 || label.indexOf('第2学期') >= 0 || label.indexOf('春') >= 0) return 'second';
        if (label.indexOf('第一学期') >= 0 || label.indexOf('第1学期') >= 0 || label.indexOf('秋') >= 0) return 'first';
        if (label.indexOf('短学期') >= 0 || label.indexOf('夏') >= 0 || label.indexOf('第三学期') >= 0 || label.indexOf('第3学期') >= 0) return 'third';
        return '';
    }

    function parseTermCode(val) {
        var m6 = /^([0-9]{4})0([123])$/.exec(val);
        if (m6) {
            return {
                year: parseInt(m6[1], 10),
                kind: m6[2] === '1' ? 'first' : (m6[2] === '2' ? 'second' : 'third')
            };
        }
        var md = /^([0-9]{4})-[0-9]{4}-([123])$/.exec(val);
        if (md) {
            return {
                year: parseInt(md[1], 10),
                kind: md[2] === '1' ? 'first' : (md[2] === '2' ? 'second' : 'third')
            };
        }
        var m5 = /^([0-9]{4})([123])$/.exec(val);
        if (m5) {
            return {
                year: parseInt(m5[1], 10),
                kind: m5[2] === '1' ? 'first' : (m5[2] === '2' ? 'second' : 'third')
            };
        }
        return { year: 0, kind: '' };
    }

    function yearOfLabel(label) {
        var m = /(20[0-9]{2})/.exec(label);
        return m ? parseInt(m[1], 10) : 0;
    }

    function guessFromToday(todayIso) {
        var year = parseInt(todayIso.substring(0, 4), 10);
        var month = parseInt(todayIso.substring(5, 7), 10);
        if (month >= 8) return { kind: 'first', year: year };
        if (month <= 1) return { kind: 'first', year: year - 1 };
        return { kind: 'second', year: year - 1 };
    }

    var todayIso = isoOfAny(data.now) || localTodayIso();
    var codeParts = parseTermCode(TERM_VALUE);
    var TERM_KIND = kindOfLabel(TERM_LABEL) || codeParts.kind;
    var TERM_YEAR = yearOfLabel(TERM_LABEL) || codeParts.year;
    if (!TERM_KIND || !TERM_YEAR) {
        var guessedTerm = guessFromToday(todayIso);
        if (!TERM_KIND) TERM_KIND = guessedTerm.kind;
        if (!TERM_YEAR) TERM_YEAR = guessedTerm.year;
        termGuessed = true;
    }

    function termName() {
        if (TERM_LABEL && TERM_LABEL.length <= 40 && TERM_LABEL.indexOf('学年') >= 0 && /20[0-9]{2}/.test(TERM_LABEL)) {
            return TERM_LABEL;
        }
        if (termGuessed) {
            if (TERM_LABEL && TERM_LABEL.length <= 40 && /20[0-9]{2}/.test(TERM_LABEL)) return TERM_LABEL;
            return SCHOOL_NAME + ' 学年学期';
        }
        return TERM_YEAR + '-' + (TERM_YEAR + 1) + '学年' + TERM_SUFFIX[TERM_KIND];
    }

    function estimateStart() {
        if (termGuessed) {
            return { iso: weekStartOf(todayIso) || todayIso, rule: '当前日期所在周的周一' };
        }
        var kind = TERM_KIND;
        var anchor = KIND_ANCHOR[kind];
        var anchorIso = isoOf(new Date(Date.UTC(TERM_YEAR + (kind === 'first' ? 0 : 1), anchor.month - 1, anchor.day)));
        return { iso: weekStartOf(anchorIso), rule: anchor.month + ' 月 ' + anchor.day + ' 日所在周的周一' };
    }

    function plausibleStart(iso) {
        if (!iso) return false;
        var y = parseInt(iso.substring(0, 4), 10);
        if (isNaN(y) || y < 2000 || y > 2100) return false;
        if (termGuessed || !TERM_YEAR) return true;
        var anchor = KIND_ANCHOR[TERM_KIND];
        var anchorYear = TERM_KIND === 'first' ? TERM_YEAR : TERM_YEAR + 1;
        var target = Date.UTC(anchorYear, anchor.month - 1, anchor.day);
        var value = Date.UTC(
            y,
            parseInt(iso.substring(5, 7), 10) - 1,
            parseInt(iso.substring(8, 10), 10)
        );
        if (isNaN(target) || isNaN(value)) return true;
        return Math.abs(value - target) <= 60 * 86400000;
    }

    function startFromWeekDates(list) {
        var entries = [];
        var i;
        for (i = 0; i < list.length; i++) {
            var item = list[i];
            if (!item || typeof item !== 'object') continue;
            var wk = intOf(item.week);
            if (wk === null || wk < 1 || wk > MAX_WEEK) continue;
            if (!Array.isArray(item.dates) || !item.dates.length) continue;
            entries.push({ week: wk, dates: item.dates });
        }
        entries.sort(function (a, b) { return a.week - b.week; });

        var lastRejected = null;
        for (i = 0; i < entries.length; i++) {
            var entry = entries[i];
            var mondayIso = null;
            var firstValidIso = null;
            for (var j = 0; j < entry.dates.length; j++) {
                var dItem = entry.dates[j] || {};
                var rqIso = isoOfAny(dItem.rq);
                if (!rqIso) continue;
                if (!firstValidIso) firstValidIso = rqIso;
                var xqmc = text(dItem.xqmc);
                if (!mondayIso && (xqmc === '1' || xqmc === '周一' || xqmc === '一' || xqmc === '星期一')) {
                    mondayIso = rqIso;
                }
            }
            var picked = mondayIso || firstValidIso;
            if (!picked) continue;
            var shifted = shiftIsoDays(picked, -7 * (entry.week - 1));
            if (!shifted) {
                lastRejected = picked;
                continue;
            }
            var monday = weekStartOf(shifted);
            if (!plausibleStart(monday)) {
                lastRejected = shifted;
                continue;
            }
            return {
                iso: monday,
                fromWeek: entry.week,
                alignedFrom: monday !== shifted ? shifted : null,
                rejected: null
            };
        }
        return { iso: null, fromWeek: 0, alignedFrom: null, rejected: lastRejected };
    }

    // ---------- 周次解析 ----------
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

        // 裸单双周前后缀（兼容可选「周」字）先于整串末尾全局单双识别
        cleaned = cleaned.replace(/(^|,)\s*([单双])(?:周)?\s*(?=(?:第\s*)?[0-9])/g, '$1$2');
        cleaned = cleaned.replace(/([0-9])\s*(?:周\s*)?([单双])(?:周)?(?=\s*(?:,|第|[0-9]|$))/g, '$1($2)');

        // 整串末尾单双周标记全局生效（如 "1-9,11-16(单周)" 或 "1-9,11-16 双周"）
        var globalMark = '';
        var trailingAll = /^([0-9\s,-]+)\((单|双)周?\)$/.exec(text(cleaned));
        if (trailingAll) {
            globalMark = trailingAll[2];
            cleaned = trailingAll[1];
        }

        // 括号前置与后缀单双周归属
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
            var found = segment.match(/[0-9]+(?:\s*-\s*[0-9]+)?/g) || [];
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

    // ---------- 教师、教室与节次 ----------
    function cleanTeacherName(raw) {
        var s = text(raw);
        if (!s) return { value: null, state: 'missing' };
        var parts = s.split(/[,，、]+/);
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
        if (!names.length) {
            return { value: null, state: hadNonEmpty ? 'placeholder' : 'missing' };
        }
        return { value: names.join('、'), state: 'ok' };
    }

    function normalizeRoom(raw) {
        return text(raw).replace(/\\/g, '/').replace(/\s+/g, ' ').replace(/^\s+|\s+$/g, '');
    }

    function cleanLocation(primary, fallback) {
        var p = normalizeRoom(primary);
        if (p && !isPlaceholder(p)) return { value: p, state: 'ok' };
        var f = normalizeRoom(fallback);
        if (f && !isPlaceholder(f)) return { value: f, state: 'ok' };
        var hadPlaceholder = (p && isPlaceholder(p)) || (f && isPlaceholder(f));
        return { value: null, state: hadPlaceholder ? 'placeholder' : 'missing' };
    }

    function periodSpansOf(raw) {
        var s = fullWidthToHalf(text(raw));
        if (!s) return { spans: [], droppedOverMax: 0 };
        var tokens = s.replace(/[，、；;\s]+/g, ',').split(',');
        var seen = {};
        var nums = [];
        var droppedOverMax = 0;
        for (var i = 0; i < tokens.length; i++) {
            var tok = text(tokens[i]);
            if (!tok) continue;
            var range = /^([0-9]+)-([0-9]+)$/.exec(tok);
            if (range) {
                var a = parseInt(range[1], 10);
                var b = parseInt(range[2], 10);
                if (a >= 1 && b >= a) {
                    for (var k = a; k <= b; k++) {
                        if (k > MAX_PERIOD) { droppedOverMax++; continue; }
                        if (!has(seen, 'p' + k)) { seen['p' + k] = true; nums.push(k); }
                    }
                }
                continue;
            }
            if (/^[0-9]+$/.test(tok)) {
                var n = parseInt(tok, 10);
                if (n >= 1) {
                    if (n > MAX_PERIOD) { droppedOverMax++; continue; }
                    if (!has(seen, 'p' + n)) { seen['p' + n] = true; nums.push(n); }
                }
            }
        }
        nums.sort(function (x, y) { return x - y; });
        var spans = [];
        var idx = 0;
        while (idx < nums.length) {
            var endIdx = idx;
            while (endIdx + 1 < nums.length && nums[endIdx + 1] === nums[endIdx] + 1) endIdx++;
            spans.push({ start: nums[idx], end: nums[endIdx] });
            idx = endIdx + 1;
        }
        return { spans: spans, droppedOverMax: droppedOverMax };
    }

    // ---------- 逐行收集与合并 ----------
    var courses = [];
    var byName = {};
    var missing = { name: 0, day: 0, period: 0, week: 0 };
    var droppedOverMaxPeriods = 0;
    var missingTeacherCourses = {};
    var missingTeacherSamples = [];
    var placeholderTeacherCourses = {};
    var placeholderTeacherSamples = [];
    var missingLocationCourses = {};
    var missingLocationSamples = [];
    var placeholderLocationCourses = {};
    var placeholderLocationSamples = [];
    var weekSamples = [];
    var validCourseNames = {};
    var skippedByCourse = {};
    var skippedCourseOrder = [];
    var maxWeek = 0;
    var maxPeriod = 0;
    var entries = [];

    function recordSkippedCourse(name) {
        if (!name || isPlaceholder(name)) return;
        var key = 's' + name;
        if (!has(skippedByCourse, key)) {
            skippedByCourse[key] = { name: name, count: 0 };
            skippedCourseOrder.push(key);
        }
        skippedByCourse[key].count++;
    }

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

    function addRowEntries(row, weeks) {
        var name = text(row.kcmc);
        if (!name || isPlaceholder(name)) { missing.name++; return; }

        var day = intOf(row.xq);
        if (day === null || day < 1 || day > 7) { missing.day++; recordSkippedCourse(name); return; }

        var periodInfo = periodSpansOf(row.jcdm2);
        if (periodInfo.droppedOverMax > 0) droppedOverMaxPeriods += periodInfo.droppedOverMax;
        if (!periodInfo.spans.length) { missing.period++; recordSkippedCourse(name); return; }

        var teacherRes = cleanTeacherName(row.teaxms);
        var teacher = teacherRes.value;
        if (!teacher) {
            if (teacherRes.state === 'placeholder') {
                placeholderTeacherCourses['n' + name] = true;
                addSample(placeholderTeacherSamples, name);
            } else {
                missingTeacherCourses['n' + name] = true;
                addSample(missingTeacherSamples, name);
            }
        }

        var locRes = cleanLocation(row.jxcdmc, row.jxcdmcs);
        var loc = locRes.value;
        if (!loc) {
            if (locRes.state === 'placeholder') {
                placeholderLocationCourses['n' + name] = true;
                addSample(placeholderLocationSamples, name);
            } else {
                missingLocationCourses['n' + name] = true;
                addSample(missingLocationSamples, name);
            }
        }

        validCourseNames['n' + name] = true;
        for (var s = 0; s < periodInfo.spans.length; s++) {
            var span = periodInfo.spans[s];
            entries.push({
                course: courseOf(name, teacher || null),
                name: name,
                teacher: teacher,
                location: loc || null,
                day: day,
                start: span.start,
                end: span.end,
                weeks: weeks.slice(0)
            });
        }
    }

    var successfulWeeks = uniqueSortedWeekList(rawSuccessWeeks);
    var failedWeeks = uniqueSortedWeekList(rawFailedWeeks);
    var successSet = {};
    for (var sw = 0; sw < successfulWeeks.length; sw++) {
        successSet['w' + successfulWeeks[sw]] = true;
    }

    var allWeeklyFallback = weeklyRows.length === 0;
    if (!allWeeklyFallback) {
        for (var wr = 0; wr < weeklyRows.length; wr++) {
            var wRow = weeklyRows[wr] || {};
            var wk = intOf(wRow.week);
            if (wk === null || wk < 1) {
                missing.week++;
                recordSkippedCourse(text(wRow.kcmc));
                continue;
            }
            if (wk > MAX_WEEK) {
                droppedWeeks++;
                missing.week++;
                recordSkippedCourse(text(wRow.kcmc));
                continue;
            }
            addRowEntries(wRow, [wk]);
        }
        for (var kr = 0; kr < kbxx.length; kr++) {
            var kRow = kbxx[kr] || {};
            var zcRaw = text(kRow.zcs);
            var droppedBeforeK = droppedWeeks;
            var zcWeeks = weeksOf(zcRaw);
            if (!zcWeeks.length) {
                missing.week++;
                if (zcRaw && droppedWeeks === droppedBeforeK) addSample(weekSamples, zcRaw);
                recordSkippedCourse(text(kRow.kcmc));
                continue;
            }
            var fallbackWeeks = [];
            for (var zw = 0; zw < zcWeeks.length; zw++) {
                if (!has(successSet, 'w' + zcWeeks[zw])) {
                    fallbackWeeks.push(zcWeeks[zw]);
                }
            }
            if (fallbackWeeks.length) {
                addRowEntries(kRow, fallbackWeeks);
            }
        }
    } else {
        for (var fr = 0; fr < kbxx.length; fr++) {
            var fRow = kbxx[fr] || {};
            var fRaw = text(fRow.zcs);
            var droppedBeforeF = droppedWeeks;
            var fWeeks = weeksOf(fRaw);
            if (!fWeeks.length) {
                missing.week++;
                if (fRaw && droppedWeeks === droppedBeforeF) addSample(weekSamples, fRaw);
                recordSkippedCourse(text(fRow.kcmc));
                continue;
            }
            addRowEntries(fRow, fWeeks);
        }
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

    entries = dropExactDuplicates(entries);
    entries.sort(orderStageOne);
    var merged = mergeStageOne(entries);
    merged.sort(orderStageTwo);
    merged = mergeStageTwo(merged);

    for (var m = 0; m < merged.length; m++) {
        var item = merged[m];
        var runs = runsOf(item.weeks);
        for (var r = 0; r < runs.length; r++) {
            var run = runs[r];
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

    var finalCourses = [];
    for (var c = 0; c < courses.length; c++) {
        if (!courses[c].blocks.length) continue;
        finalCourses.push({
            name: courses[c].name,
            teacher: courses[c].teacher,
            note: null,
            blocks: courses[c].blocks
        });
    }

    if (!finalCourses.length) {
        throw new Error(
            '这个学期没有解析到任何课程：可能还没排课，也可能登录状态已失效。' +
            '请重新登录、在教务系统里确认能看到课表后再试'
        );
    }

    // ---------- 学期名 / 开学日 / 总周数 / 节次时间 ----------
    var name0 = termName();
    var startInfo = startFromWeekDates(weekDates);
    var start;
    if (startInfo.iso) {
        start = { iso: startInfo.iso, source: 'dates', fromWeek: startInfo.fromWeek, alignedFrom: startInfo.alignedFrom, rejected: null };
    } else {
        var est = estimateStart();
        start = { iso: est.iso, source: 'estimated', rule: est.rule, rejected: startInfo.rejected };
    }

    var totalWeeks = SCHOOL_TOTAL_WEEKS;
    var raisedBySchedule = false;
    var clamped = false;
    if (maxWeek > totalWeeks) { totalWeeks = maxWeek; raisedBySchedule = true; }
    if (totalWeeks > MAX_WEEK) { totalWeeks = MAX_WEEK; clamped = true; }
    if (totalWeeks < 1) totalWeeks = SCHOOL_TOTAL_WEEKS;

    var periodTimes = BUILTIN_PERIOD_TIMES.slice(0);
    var extendedPeriods = [];
    var uncoveredFrom = 0;
    if (maxPeriod > BUILTIN_PERIOD_TIMES.length) {
        var lastSlot = periodTimes[periodTimes.length - 1];
        for (var pIdx = BUILTIN_PERIOD_TIMES.length + 1; pIdx <= maxPeriod; pIdx++) {
            var prevEndMin = minutesOf(lastSlot.end);
            var nextStart = prevEndMin + EXTEND_BREAK_MINUTES;
            var nextEnd = nextStart + EXTEND_CLASS_MINUTES;
            if (nextEnd > DAY_END_MINUTES) {
                uncoveredFrom = pIdx;
                break;
            }
            lastSlot = { periodIndex: pIdx, start: hhmmOf(nextStart), end: hhmmOf(nextEnd) };
            periodTimes.push(lastSlot);
            extendedPeriods.push(pIdx);
        }
    }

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

    // ---------- warnings ----------
    var termSource = text(selectedTerm.source);
    var shownTerm = shortName(name0);
    var otherTermCount = intOf(data.otherTermCount) || 0;
    if (termSource === 'page') {
        warn('导入的是教务页面里选中的学期（' + shownTerm + '）；要导入别的学期，请先在教务页面里切换到那个学期，再点「提取课表」');
    } else if (termSource === 'first') {
        warn('教务页面没有标出当前学期，已取学期列表里的第一个「' + shownTerm + '」；如不是目标学期，请在教务页面里切换到那个学期后再点「提取课表」');
    } else if (otherTermCount > 0) {
        warn('导入的是教务系统默认的学期（' + shownTerm + '），列表中另有 ' + otherTermCount + ' 个学期；如需导入别的学期，请先在教务页面切换后再提取');
    } else {
        warn('导入的是教务系统当前的学期（' + shownTerm + '），请在学期管理里核对');
    }

    if (termGuessed) {
        warn('教务系统给的学期名里读不出学年和学期，已按当前日期推算学期，开学日期与总周数可能不准，请在学期管理里核对');
    }

    if (start.source === 'dates') {
        if (start.alignedFrom) {
            warn('开学日期由教务第 ' + start.fromWeek + ' 周日历倒推，并由 ' + start.alignedFrom + ' 回退到当周周一 ' + start.iso + '，请在学期管理里核对');
        } else {
            warn('开学日期由教务第 ' + start.fromWeek + ' 周日历推算：第 1 周从 ' + start.iso + ' 开始，请在学期管理里核对');
        }
    } else if (start.rejected) {
        warn('教务系统给出的周历日期（' + start.rejected + '）不属于当前学期，已按' + start.rule + '推算为 ' + start.iso + '，请在学期管理里改正');
    } else {
        warn('没能取到教务系统的有效周历日期，已按' + start.rule + '推算为 ' + start.iso + '，请在学期管理里核对成学校实际开学日');
    }

    if (raisedBySchedule) {
        warn(
            '教务系统没有给出学期总周数；课表最晚排到第 ' + maxWeek + ' 周，超过 ' + SCHOOL_TOTAL_WEEKS +
            ' 周，已按 ' + totalWeeks + ' 周导入' + (clamped ? '（最多 ' + MAX_WEEK + ' 周）' : '') + '，请在学期管理里核对'
        );
    } else {
        warn('教务系统没有给出学期总周数，已按 ' + SCHOOL_TOTAL_WEEKS + ' 周导入（课表最晚排到第 ' + maxWeek + ' 周），请在学期管理里核对');
    }

    if (failedWeeks.length > 0 && allWeeklyFallback) {
        warn('按周课表全部读取失败（共 ' + failedWeeks.length + ' 周），已改用整学期课表导入，实际换教室或调课情况请在教务系统核对');
    } else if (failedWeeks.length > 0) {
        var wkLabels = [];
        for (var fw = 0; fw < failedWeeks.length && fw < 6; fw++) wkLabels.push(String(failedWeeks[fw]));
        var wkDesc = wkLabels.join('、') + (failedWeeks.length > 6 ? ' 等共 ' + failedWeeks.length + ' 周' : '');
        warn('第 ' + wkDesc + ' 周按周课表读取失败，这部分周次已改用整学期课表补齐，实际换教室情况请在教务系统核对');
    } else if (allWeeklyFallback && kbxx.length > 0) {
        warn('按周课表没有返回课程，已改用整学期课表导入，实际换教室或调课情况请在教务系统核对');
    }

    if (extendedPeriods.length) {
        warn(
            '课表用到了' + sectionsText(extendedPeriods) + '，超出学校预设的 14 节，已按上一节下课后课间 ' +
            EXTEND_BREAK_MINUTES + ' 分钟、每节 ' + EXTEND_CLASS_MINUTES + ' 分钟顺推，请在学期管理里核对'
        );
    }

    if (uncoveredFrom) {
        warn('课表用到了第 ' + uncoveredFrom + ' 节及以后，顺推时间会越过当天 23:59，已停止补齐（课程已导入），请在学期管理里补上');
    }

    if (droppedOverMaxPeriods > 0) {
        warn('有 ' + droppedOverMaxPeriods + ' 个节次超出第 ' + MAX_PERIOD + ' 节上限，已忽略，请对照教务系统核对');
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

    for (var sc = 0; sc < skippedCourseOrder.length; sc++) {
        var skItem = skippedByCourse[skippedCourseOrder[sc]];
        if (!has(validCourseNames, 'n' + skItem.name)) {
            warn('课程「' + shortName(skItem.name) + '」没有可导入的上课安排（共 ' + skItem.count + ' 行无效或超出第 ' + MAX_WEEK + ' 周），已跳过，请对照教务系统核对');
        }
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

    return JSON.stringify({
        specVersion: 1,
        kind: 'schedule',
        ocrAssisted: false,
        warnings: warningsOut(),
        terms: [{
            name: name0,
            firstDay: start.iso,
            totalWeeks: totalWeeks,
            periodTimes: periodTimes,
            courses: finalCourses
        }]
    });
})()
