(function () {
    // 四川托普信息技术职业学院教务适配器（老版正方教务，zf.scetop.com）—— 第二步：原始提取数据 -> 空课课表载荷。
    //
    // 移植自 shiguang_warehouse 的 SCETOP/scetop_zf_legacy.js（784 行）
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，作者 psenY）
    //   上游快照 30a1a15（2026-12-01）
    //   本校脚本最后一次修改 dc5ecf1（2026-09-30）
    //
    // 上游在同一段脚本里请求 xskbcx.aspx、tjkbcx.aspx 与 xsxkqk.aspx，按格内信息行解析个人课表与
    // 班级课表后依课程性质合并，并按 A 教学区/非 A 教学区/周五下午设置自定义时间。
    // 这里只做纯转换（不碰页面、不发请求，CI 用 Rhino 实跑）。
    // extract.js 交来的数据格式：
    //   { now, term: { xn?, xq?, name?, source? } | null, hasTable?,
    //     personalCells: [ { columnDay, lines: [...] } ],
    //     classCells: [ { columnDay, lines: [...] } ],
    //     courseTypes: [ { name, courseType } ],
    //     typeLoaded: boolean, failedPages: string[], untimedCount: number }
    //
    // 移植改动（逐条对应 AUDIT.md 第 4 节）：
    //   1. 行锚点与双格式解析：按空行切分后以「周X第1,2节{第1-17周|双周}」（个人课表）与
    //      「1-14(1,2) / 2-14双(1,2) / 1-8,10-16(1,2)」（班级课表，星期回落 columnDay）为锚点，
    //      上行取课名、下行取教师与地点；支持非连续节次如 1,2,4 拆段；无法识别的非空格计数提醒
    //   2. 完整周次语法：支持单双周前缀/后缀/裸前置/裸后缀粘合、整串末尾全局单双、全角符号、
    //      「共 N 周」仅剥备注、混入节次整段摘除、序号与备注括号、逆序、单双同现及超 30 周丢弃提醒
    //   3. 三页精确合并：规范化课名查 courseTypes（/选修/ 判选修）——选修以个人课表为准（丢弃班级课表选修），
    //      必修只要班级课表有就以班级课表为准、班级课表缺失的必修才由个人课表补齐；
    //      选课性质失败（!typeLoaded）、单页读取失败（failedPages）与未排课实践课（untimedCount）分别明确提醒
    //   4. 10 节表、差时提醒与 H3 补齐：逐节照抄上游 A 教学区 10 节表（08:30-20:05）；
    //      因空课单学期仅一套节次时间，分别统计非 A 区（地点非空且不匹配 /^A\d/i 与 /^A[-区]/i）第 3~4 节
    //      及周五第 5~8 节上课安排并给出差时提醒；超 10 节按 H3 先试内置 12 节默认表再按 5 分钟/45 分钟顺推，
    //      越过 23:59 截停并提醒
    //   5. 占位词与合并：未知/待定/暂无/无/未指定等占位词转 null 并提醒指向「编辑课程」，数字教室保留；
    //      同名同师同地同星期合并周次与相邻/重叠节次，不同教师分开不合并
    //   6. 开学日、总周数与提醒收口：无校历按学期锚点或 now 推算周一并提醒指向「学期管理」；
    //      总周数默认 20，更晚抬高至最多 30；动态原文经 shortName 截到 20 字，满 20 条准确汇总未显示条数

    var data = JSON.parse(typeof __ncInput === 'undefined' ? '{}' : __ncInput);
    if (!data || typeof data !== 'object') {
        throw new Error('没有拿到教务数据：请重新登录教务系统后再点「提取课表」');
    }

    var term = data.term && typeof data.term === 'object' ? data.term : {};
    var personalCells = Array.isArray(data.personalCells) ? data.personalCells : [];
    var classCells = Array.isArray(data.classCells) ? data.classCells : [];
    var rawCourseTypes = Array.isArray(data.courseTypes) ? data.courseTypes : [];
    var typeLoaded = data.typeLoaded === true;
    var failedPages = Array.isArray(data.failedPages) ? data.failedPages : [];
    var untimedCount = parseInt(data.untimedCount, 10);
    if (isNaN(untimedCount) || untimedCount < 0) untimedCount = 0;

    var MAX_WEEK = 30;
    var MAX_PERIOD = 20;
    var SCHOOL_NAME = '四川托普信息技术职业学院';
    var SCHOOL_TOTAL_WEEKS = 20;
    var MAX_WARNINGS = 20;
    var MAX_WARNING_TEXT = 200;
    var NAME_TEXT_LIMIT = 20;
    var EXTEND_BREAK_MINUTES = 5;
    var EXTEND_CLASS_MINUTES = 45;

    // 逐节照抄上游 SCETOP/scetop_zf_legacy.js 第 48-59 行（A 教学区 10 节表）
    var PERIOD_TIMES = [
        { periodIndex: 1, start: '08:30', end: '09:15' },
        { periodIndex: 2, start: '09:20', end: '10:05' },
        { periodIndex: 3, start: '10:20', end: '11:05' },
        { periodIndex: 4, start: '11:10', end: '11:55' },
        { periodIndex: 5, start: '14:00', end: '14:45' },
        { periodIndex: 6, start: '14:50', end: '15:35' },
        { periodIndex: 7, start: '15:50', end: '16:35' },
        { periodIndex: 8, start: '16:40', end: '17:25' },
        { periodIndex: 9, start: '18:30', end: '19:15' },
        { periodIndex: 10, start: '19:20', end: '20:05' }
    ];

    // 空课内置默认 12 节表（H3 超出校内节次表时先查同号节次是否接得上）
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

    var DAY_MAP = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '日': 7, '天': 7 };
    var PLACEHOLDER_RE = /^(?:<待定>|未知|待定|暂无|无|未指定|未安排|空|none|--|(?:未知|暂无|待定|无|未指定)(?:上课)?(?:教师|老师|教室|地点))$/i;

    var KIND_CN = { first: '一', second: '二', third: '三' };
    var KIND_ANCHOR = {
        first: { month: 9, day: 1, yearShift: 0, rule: '第一学期 = 9 月 1 日所在周的周一' },
        second: { month: 2, day: 20, yearShift: 1, rule: '第二学期 = 2 月 20 日所在周的周一' },
        third: { month: 7, day: 1, yearShift: 1, rule: '第三学期 = 7 月 1 日所在周的周一' }
    };

    function text(value) {
        if (value === null || value === undefined) return '';
        return String(value)
            .replace(/[\u200B-\u200D\uFEFF]/g, '')
            .replace(/\u00A0/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
    }

    function cleanField(value) {
        var s = text(value);
        if (!s || PLACEHOLDER_RE.test(s) || /^nil$/i.test(s)) return '';
        if (s === 'null' || s === 'undefined') return '';
        return s;
    }

    function shortName(value) {
        var line = text(value);
        return line.length > NAME_TEXT_LIMIT ? line.substring(0, NAME_TEXT_LIMIT - 1) + '…' : line;
    }

    function countKeys(dict) {
        var n = 0;
        for (var key in dict) {
            if (Object.prototype.hasOwnProperty.call(dict, key)) n++;
        }
        return n;
    }

    function pad2(n) {
        return (n < 10 ? '0' : '') + n;
    }

    function isoOf(date) {
        return date.getUTCFullYear() + '-' + pad2(date.getUTCMonth() + 1) + '-' + pad2(date.getUTCDate());
    }

    function mondayOnOrBefore(year, month, day) {
        var date = new Date(Date.UTC(year, month - 1, day));
        var offset = (date.getUTCDay() + 6) % 7;
        return new Date(date.getTime() - offset * 86400000);
    }

    function minutesOf(hhmm) {
        return parseInt(hhmm.substring(0, 2), 10) * 60 + parseInt(hhmm.substring(3, 5), 10);
    }

    function hhmmOf(total) {
        return pad2(Math.floor(total / 60)) + ':' + pad2(total % 60);
    }

    function sectionsText(list) {
        var runs = [];
        var i = 0;
        while (i < list.length) {
            var j = i;
            while (j + 1 < list.length && list[j + 1] === list[j] + 1) j++;
            runs.push(list[i] === list[j] ? String(list[i]) : list[i] + '~' + list[j]);
            i = j + 1;
        }
        return '第 ' + runs.join('、') + ' 节';
    }

    function fullWidthToHalf(source) {
        return source
            .replace(/[０-９]/g, function (ch) {
                return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0);
            })
            .replace(/（/g, '(')
            .replace(/）/g, ')')
            .replace(/｛/g, '{')
            .replace(/｝/g, '}')
            .replace(/｜/g, '|')
            .replace(/[，、；;]/g, ',')
            .replace(/[～~—－–]/g, '-');
    }

    // ---------- warnings ----------
    var warnings = [];

    function warn(message) {
        var line = text(message);
        if (!line) return;
        if (line.length > MAX_WARNING_TEXT) line = line.substring(0, MAX_WARNING_TEXT - 1) + '…';
        warnings.push(line);
    }

    // ---------- 学期名与序号 ----------
    var xnMatch = /^([0-9]{4})/.exec(text(term.xn));
    var termYear = xnMatch ? parseInt(xnMatch[1], 10) : 0;
    var termXq = text(term.xq);
    var termMatch = termYear > 0 && /^[123]$/.test(termXq);
    var termKind = termMatch ? (termXq === '2' ? 'second' : (termXq === '3' ? 'third' : 'first')) : 'first';

    function termName() {
        var given = text(term.name);
        if (given && !/^[0-9]{4}-[123]$/.test(given)) {
            return given.length > 40 ? given.substring(0, 40) : given;
        }
        if (!termMatch) return SCHOOL_NAME + ' 当前学期';
        return termYear + '-' + (termYear + 1) + '学年第' + KIND_CN[termKind] + '学期';
    }

    // ---------- 开学日推算 ----------
    function parseIsoParts(s) {
        var m = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/.exec(text(s));
        if (!m) return null;
        var y = parseInt(m[1], 10);
        var mo = parseInt(m[2], 10);
        var d = parseInt(m[3], 10);
        var dt = new Date(Date.UTC(y, mo - 1, d));
        if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
        return { year: y, month: mo, day: d };
    }

    function estimateStart() {
        if (termMatch) {
            var anchor = KIND_ANCHOR[termKind];
            return {
                iso: isoOf(mondayOnOrBefore(termYear + anchor.yearShift, anchor.month, anchor.day)),
                rule: anchor.rule
            };
        }
        var nowParts = parseIsoParts(data.now) || parseIsoParts(data.today);
        if (!nowParts) {
            var now = new Date();
            nowParts = { year: now.getUTCFullYear(), month: now.getUTCMonth() + 1, day: now.getUTCDate() };
        }
        return {
            iso: isoOf(mondayOnOrBefore(nowParts.year, nowParts.month, nowParts.day)),
            rule: '当前日期所在周的周一'
        };
    }

    // ---------- 周次解析 ----------
    var droppedWeeks = 0;
    var orphanMarkers = 0;
    var serialGroups = 0;
    var noteGroups = 0;
    var noteSample = '';
    var bothMarks = 0;
    var reversedRanges = 0;

    function weeksOf(source) {
        var cleaned = text(source);
        if (!cleaned) return [];
        cleaned = cleaned.replace(/\s*[-～－−–—~]\s*/g, '-');
        cleaned = cleaned.replace(/([0-9])\s*[至到]\s*(?:第\s*)?(?=[0-9])/g, '$1-');
        cleaned = fullWidthToHalf(cleaned);
        // 剥掉正方「|2节/周」后缀并把竖线视作分隔空格
        cleaned = cleaned.replace(/\|?\s*[0-9]+\s*节\s*\/\s*周/g, ' ');
        cleaned = cleaned.replace(/\|/g, ' ');
        // 混入周次的节次整段摘除（如「第3-4节,1-16周」）
        cleaned = cleaned.replace(/第?\s*[0-9]+\s*(?:-\s*[0-9]+\s*)?节/g, ',');
        // 「共 N 周」只剥备注本身，不吞后面的周次
        cleaned = cleaned.replace(/共\s*[0-9]+\s*周?/g, '');
        // 段首或区间前的「第」剥掉
        cleaned = cleaned.replace(/第\s*(?=[0-9])/g, '');
        cleaned = cleaned.replace(/-\s*第\s*/g, '-');
        // 裸前置「单/双(周) 1-8」先于末尾全局单双识别粘合
        cleaned = cleaned.replace(/(^|[,\s])([单双])(?:周)?\s+(?=[0-9])/g, '$1$2');
        // 前缀括号标记：「(单)1-8周」「(单)1-8周(双) 9-16周」「单1-8周(双) 9-16周」
        cleaned = cleaned.replace(/\(([单双])(?:周)?\)\s*(?=[0-9])/g, function (all, mark, offset, whole) {
            var before = whole.substring(0, offset);
            if (!/[0-9周]\s*$/.test(before)) return mark;
            if (/^(?:\([单双]|[单双])/.test(before.replace(/\s+$/, '').split(/[,\s]+/).pop())) return ',' + mark;
            return all;
        });
        // 后缀括号标记：「1-8周(单)」「1-8周(单) 9-16周(双)」「(单)1-8周(双)9-16周」
        cleaned = cleaned.replace(/([0-9])\s*周?\s*\(([单双])(?:周)?\)/g, function (all, digit, mark, offset, whole) {
            var rest = whole.substring(offset + all.length);
            var head = whole.substring(0, offset).split(',').pop();
            if (/^\s*[0-9]/.test(rest) && (head.indexOf('单') >= 0 || head.indexOf('双') >= 0)) {
                return digit + ',' + mark;
            }
            var glue = /^\s*[0-9]/.test(rest) ? ',' : '';
            return digit + mark + glue;
        });
        cleaned = cleaned.replace(/(^|[,\s])([单双])(?:周)?\s+(?=[0-9])/g, '$1$2');
        // 裸后缀「2-16 双周」「1-8周 双周」「1-9,11-16 双周」先于末尾全局单双识别规整
        cleaned = cleaned.replace(/([0-9])\s*周?\s+([单双])(?:周)?(?=$|[,\s])/g, '$1$2');
        // 其余括号：纯数字当作教学班序号摘掉；仅含单/双/周当作相邻标记保留；含非周次字当作备注摘掉
        cleaned = cleaned.replace(/\(([^()]*)\)/g, function (all, inner) {
            if (/^[0-9\s,-]+$/.test(inner) && /[0-9]/.test(inner)) {
                serialGroups++;
                return ',';
            }
            if (/[^0-9\s,单双周第-]/.test(inner)) {
                noteGroups++;
                if (!noteSample) noteSample = shortName(all);
                return ',';
            }
            if (!/[0-9]/.test(inner) && /[单双]/.test(inner)) {
                return ' ' + inner + ' ';
            }
            return ',' + inner + ',';
        });
        cleaned = cleaned.replace(/[()]/g, ',');
        cleaned = cleaned.replace(/周/g, '');
        cleaned = text(cleaned);

        // 整串末尾单双周标记全局生效（如「1-9,11-16(单周)」「1-9,11-16 双周」「第1-9,11-16周|单周」）
        var globalMark = '';
        var gm = /^([^单双]*[0-9][^单双]*?)\s*([单双])(?:\s*,*\s*)$/.exec(cleaned);
        if (gm && cleaned.indexOf(',') >= 0) {
            globalMark = gm[2];
            cleaned = gm[1];
        }

        // 先按逗号切开，保证逗号两侧的裸单/双标记不跨逗号误粘
        var commaGroups = cleaned.split(/[,]+/);
        var segments = [];
        var gIdx;
        var i;
        for (gIdx = 0; gIdx < commaGroups.length; gIdx++) {
            var tokens = text(commaGroups[gIdx]).replace(/\s+/g, ',').split(/[,]+/);
            var groupSegs = [];
            for (i = 0; i < tokens.length; i++) {
                var tok = text(tokens[i]);
                if (tok) groupSegs.push(tok);
            }
            for (i = 0; i < groupSegs.length; i++) {
                if (/[0-9]/.test(groupSegs[i])) continue;
                if (groupSegs[i].indexOf('单') < 0 && groupSegs[i].indexOf('双') < 0) continue;
                var into = -1;
                var near;
                for (near = i - 1; near >= 0; near--) {
                    if (/[0-9]/.test(groupSegs[near])) { into = near; break; }
                }
                for (near = i + 1; into < 0 && near < groupSegs.length; near++) {
                    if (/[0-9]/.test(groupSegs[near])) { into = near; break; }
                }
                if (into < 0) { orphanMarkers++; continue; }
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
            var onlyOdd = globalMark === '单' || segment.indexOf('单') >= 0;
            var onlyEven = globalMark === '双' || segment.indexOf('双') >= 0;
            if (onlyOdd && onlyEven) { bothMarks++; onlyOdd = false; onlyEven = false; }
            var found = segment.match(/[0-9]+(?:[ ]*-[ ]*[0-9]+)?/g) || [];
            for (var f = 0; f < found.length; f++) {
                var bounds = found[f].split('-');
                var isRange = bounds.length > 1;
                var start = parseInt(bounds[0], 10);
                var end = isRange ? parseInt(bounds[1], 10) : start;
                if (isNaN(start) || isNaN(end)) continue;
                if (end < start) {
                    reversedRanges++;
                    var swap = start;
                    start = end;
                    end = swap;
                }
                for (var week = start; week <= end; week++) {
                    if (isRange && onlyOdd && week % 2 === 0) continue;
                    if (isRange && onlyEven && week % 2 === 1) continue;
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

    // ---------- 节次与信息行解析 ----------
    function periodRangesFromNumbers(nums) {
        if (!nums.length) return null;
        var seen = {};
        var uniq = [];
        var i;
        for (i = 0; i < nums.length; i++) {
            var p = nums[i];
            if (!(p >= 1 && p <= MAX_PERIOD)) return null;
            if (!seen[p]) { seen[p] = true; uniq.push(p); }
        }
        uniq.sort(function (a, b) { return a - b; });
        var ranges = [];
        var runStart = 0;
        for (i = 0; i < uniq.length; i++) {
            if (i === uniq.length - 1 || uniq[i + 1] !== uniq[i] + 1) {
                ranges.push({ start: uniq[runStart], end: uniq[i] });
                runStart = i + 1;
            }
        }
        return ranges;
    }

    function parseSectionExpression(expr) {
        var cleaned = fullWidthToHalf(text(expr)).replace(/\s*-\s*/g, '-');
        var tokens = cleaned.replace(/\s+/g, ',').split(/[,]+/);
        var nums = [];
        for (var i = 0; i < tokens.length; i++) {
            var tok = text(tokens[i]);
            if (!tok) continue;
            if (!/^[0-9]+(?:-[0-9]+)?$/.test(tok)) return null;
            var parts = tok.split('-');
            var start = parseInt(parts[0], 10);
            var end = parts.length > 1 ? parseInt(parts[1], 10) : start;
            if (!(start >= 1 && end >= start && end <= MAX_PERIOD)) return null;
            for (var p = start; p <= end; p++) nums.push(p);
        }
        return periodRangesFromNumbers(nums);
    }

    function parseInfoLine(raw, columnDay) {
        var s = fullWidthToHalf(text(raw)).replace(/\s*-\s*/g, '-');
        if (!s) return null;

        // 个人课表格式：周X第1,2节{第1-17周|双周}
        var m1 = /^(?:(?:星期|周)([一二三四五六日天])\s*)?第\s*([0-9,-]+)\s*节?\s*\{([^}]+)\}$/.exec(s);
        if (m1) {
            var day1 = m1[1] ? (DAY_MAP[m1[1]] || 0) : (parseInt(columnDay, 10) || 0);
            return {
                day: day1,
                sectionRanges: parseSectionExpression(m1[2]),
                weeksRaw: m1[3]
            };
        }

        // 班级课表格式：1-14(1,2) / 2-14双(1,2) / 1-8,10-16(1,2)
        var m2 = /^([0-9\s,\-()单双周第共节]+)\((?:第\s*)?([0-9]+(?:\s*[,-]\s*[0-9]+)*)\s*节?\)$/.exec(s);
        if (m2 && /[0-9]/.test(m2[1])) {
            return {
                day: parseInt(columnDay, 10) || 0,
                sectionRanges: parseSectionExpression(m2[2]),
                weeksRaw: m2[1]
            };
        }

        return null;
    }

    // ---------- 节次表校验 ----------
    function validatePeriodTable(list) {
        var out = [];
        for (var i = 0; i < list.length; i++) {
            var item = list[i];
            if (item.periodIndex !== i + 1) return null;
            if (minutesOf(item.end) <= minutesOf(item.start)) return null;
            if (i > 0 && minutesOf(item.start) < minutesOf(list[i - 1].end)) return null;
            out.push({ periodIndex: item.periodIndex, start: item.start, end: item.end });
        }
        return out;
    }

    // ---------- 块切分、格内解析与三页合并 ----------
    function splitBlocks(lines) {
        var blocks = [];
        var cur = [];
        for (var i = 0; i < lines.length; i++) {
            var ln = text(lines[i]);
            if (!ln) {
                if (cur.length) {
                    blocks.push(cur);
                    cur = [];
                }
            } else {
                cur.push(ln);
            }
        }
        if (cur.length) blocks.push(cur);
        return blocks;
    }

    function isHeaderLabelBlock(block) {
        for (var i = 0; i < block.length; i++) {
            if (!/^(上午|下午|晚上|早晨|中午|傍晚|时间|节次|时段|第\s*\d+\s*节|星期[一二三四五六日天]|周[一二三四五六日天])$/.test(block[i])) {
                return false;
            }
        }
        return true;
    }

    function normalizeCourseName(name) {
        return text(name).replace(/\s+/g, '').replace(/（/g, '(').replace(/）/g, ')');
    }

    function isAreaA(location) {
        var p = text(location);
        if (!p) return true;
        return /^A\d/i.test(p) || /^A[-区]/i.test(p);
    }

    var unrecognizedCount = 0;
    var unrecognizedSample = '';
    var missingNameCount = 0;
    var missingNameSample = '';
    var unreadableWeekCount = 0;
    var unreadableWeekSample = '';
    var allOutOfRangeWeekCount = 0;
    var allOutOfRangeWeekSample = '';
    var unreadableSectionCount = 0;
    var unreadableSectionSample = '';
    var badDayCourses = 0;
    var anyContent = false;

    function parsePageCells(pageCells) {
        var entries = [];
        var seen = {};
        for (var ci = 0; ci < pageCells.length; ci++) {
            var cell = pageCells[ci] || {};
            var columnDay = parseInt(cell.columnDay, 10) || 0;
            var lines = Array.isArray(cell.lines) ? cell.lines : [];
            var subBlocks = splitBlocks(lines);

            for (var bi = 0; bi < subBlocks.length; bi++) {
                var block = subBlocks[bi];
                if (isHeaderLabelBlock(block)) continue;
                anyContent = true;
                var matchedInBlock = 0;

                for (var i = 0; i < block.length; i++) {
                    var info = parseInfoLine(block[i], columnDay);
                    if (!info) continue;
                    matchedInBlock++;

                    var name = i > 0 ? text(block[i - 1]) : '';
                    if (!name || name === '未知课程' || parseInfoLine(name, columnDay)) {
                        missingNameCount++;
                        if (!missingNameSample) missingNameSample = shortName(block[i]);
                        continue;
                    }

                    var teacherRaw = '';
                    var locationRaw = '';
                    if (i + 1 < block.length && !parseInfoLine(block[i + 1], columnDay)) {
                        var nextIsInfo = i + 2 < block.length && !!parseInfoLine(block[i + 2], columnDay);
                        if (!nextIsInfo) {
                            teacherRaw = block[i + 1];
                            if (i + 2 < block.length && !parseInfoLine(block[i + 2], columnDay)) {
                                var next2IsInfo = i + 3 < block.length && !!parseInfoLine(block[i + 3], columnDay);
                                if (!next2IsInfo) {
                                    locationRaw = block[i + 2];
                                }
                            }
                        }
                    }

                    if (!(info.day >= 1 && info.day <= 7)) {
                        badDayCourses++;
                        continue;
                    }
                    if (!info.sectionRanges || !info.sectionRanges.length) {
                        unreadableSectionCount++;
                        if (!unreadableSectionSample) unreadableSectionSample = shortName(name);
                        continue;
                    }

                    var droppedBefore = droppedWeeks;
                    var weeks = weeksOf(info.weeksRaw);
                    if (!weeks.length) {
                        if (droppedWeeks > droppedBefore) {
                            allOutOfRangeWeekCount++;
                            if (!allOutOfRangeWeekSample) allOutOfRangeWeekSample = shortName(name);
                        } else {
                            unreadableWeekCount++;
                            if (!unreadableWeekSample) unreadableWeekSample = shortName(name);
                        }
                        continue;
                    }

                    var teacher = cleanField(teacherRaw);
                    var location = cleanField(locationRaw);
                    var secKeyParts = [];
                    for (var sr = 0; sr < info.sectionRanges.length; sr++) {
                        secKeyParts.push(info.sectionRanges[sr].start + '-' + info.sectionRanges[sr].end);
                    }
                    var dedupeKey = 'd' + JSON.stringify([name, teacher, location, info.day, secKeyParts.join(','), weeks.join(',')]);
                    if (seen[dedupeKey]) continue;
                    seen[dedupeKey] = true;

                    entries.push({
                        name: name,
                        teacher: teacher,
                        location: location,
                        day: info.day,
                        weeks: weeks,
                        sectionRanges: info.sectionRanges
                    });
                }

                if (!matchedInBlock) {
                    unrecognizedCount++;
                    if (!unrecognizedSample) unrecognizedSample = shortName(block.join(' / '));
                }
            }
        }
        return entries;
    }

    var typeMap = {};
    for (var ti = 0; ti < rawCourseTypes.length; ti++) {
        var item = rawCourseTypes[ti] || {};
        var tKey = normalizeCourseName(item.name);
        var tVal = text(item.courseType);
        if (tKey && tVal) typeMap[tKey] = tVal;
    }

    function isElective(courseName) {
        var t = typeMap[normalizeCourseName(courseName)] || '';
        return /选修/.test(t);
    }

    var personalEntries = parsePageCells(personalCells);
    var classEntries = parsePageCells(classCells);

    // 三页合并：选修以个人课表为准；必修只要班级课表有就以班级课表为准，班级课表没有的必修才由个人课表补齐
    var classNames = {};
    var i0;
    for (i0 = 0; i0 < classEntries.length; i0++) {
        classNames[normalizeCourseName(classEntries[i0].name)] = true;
    }

    var mergedEntries = [];
    for (i0 = 0; i0 < classEntries.length; i0++) {
        if (isElective(classEntries[i0].name)) continue;
        mergedEntries.push(classEntries[i0]);
    }
    for (i0 = 0; i0 < personalEntries.length; i0++) {
        var pEntry = personalEntries[i0];
        if (isElective(pEntry.name)) {
            mergedEntries.push(pEntry);
        } else if (!classNames[normalizeCourseName(pEntry.name)]) {
            mergedEntries.push(pEntry);
        }
    }

    // ---------- 课程合并与输出结构（不同教师绝不合并） ----------
    var missingTeacherCourses = {};
    var missingTeacherSamples = [];
    var missingLocationCourses = {};
    var missingLocationSamples = [];
    var outsideACount = 0;
    var outsideASamples = [];
    var fridayPmCount = 0;
    var fridayPmSamples = [];
    var maxWeek = 0;
    var maxPeriod = 0;

    var groups = [];
    var groupByKey = {};

    function groupOf(name, teacher, location, day) {
        var key = 'k' + JSON.stringify([name, teacher, location, day]);
        var found = groupByKey[key];
        if (found) return found;
        found = { name: name, teacher: teacher, location: location, day: day, matrix: {} };
        groupByKey[key] = found;
        groups.push(found);
        return found;
    }

    for (var mi = 0; mi < mergedEntries.length; mi++) {
        var entry = mergedEntries[mi];
        if (!entry.teacher) {
            missingTeacherCourses['n' + entry.name] = true;
            var snT = shortName(entry.name);
            if (missingTeacherSamples.length < 3 && missingTeacherSamples.indexOf(snT) < 0) {
                missingTeacherSamples.push(snT);
            }
        }
        if (!entry.location) {
            missingLocationCourses['n' + entry.name] = true;
            var snL = shortName(entry.name);
            if (missingLocationSamples.length < 3 && missingLocationSamples.indexOf(snL) < 0) {
                missingLocationSamples.push(snL);
            }
        }
        var grp = groupOf(entry.name, entry.teacher, entry.location, entry.day);
        for (var rg = 0; rg < entry.sectionRanges.length; rg++) {
            for (var wk = 0; wk < entry.weeks.length; wk++) {
                var perWeek = grp.matrix[entry.weeks[wk]];
                if (!perWeek) {
                    perWeek = {};
                    grp.matrix[entry.weeks[wk]] = perWeek;
                }
                for (var s = entry.sectionRanges[rg].start; s <= entry.sectionRanges[rg].end; s++) {
                    perWeek[s] = true;
                }
            }
        }
    }

    function numericAsc(a, b) { return a - b; }

    var courses = [];
    var courseByKey = {};

    function courseOf(name, teacher) {
        var key = 'k' + JSON.stringify([name, teacher || '']);
        var found = courseByKey[key];
        if (found) return found;
        found = { name: name, teacher: teacher || null, blocks: [] };
        courseByKey[key] = found;
        courses.push(found);
        return found;
    }

    for (var gi = 0; gi < groups.length; gi++) {
        var g = groups[gi];
        var weekKeys = [];
        for (var wKey in g.matrix) {
            if (Object.prototype.hasOwnProperty.call(g.matrix, wKey)) weekKeys.push(parseInt(wKey, 10));
        }
        weekKeys.sort(numericAsc);
        var patterns = [];
        var patternByKey = {};
        for (var wi = 0; wi < weekKeys.length; wi++) {
            var sectionKeys = [];
            for (var sKey in g.matrix[weekKeys[wi]]) {
                if (Object.prototype.hasOwnProperty.call(g.matrix[weekKeys[wi]], sKey)) sectionKeys.push(parseInt(sKey, 10));
            }
            sectionKeys.sort(numericAsc);
            var runStart = 0;
            for (var si = 0; si < sectionKeys.length; si++) {
                if (si === sectionKeys.length - 1 || sectionKeys[si + 1] !== sectionKeys[si] + 1) {
                    var pKey = sectionKeys[runStart] + '-' + sectionKeys[si];
                    var pattern = patternByKey[pKey];
                    if (!pattern) {
                        pattern = { start: sectionKeys[runStart], end: sectionKeys[si], weeks: [] };
                        patternByKey[pKey] = pattern;
                        patterns.push(pattern);
                    }
                    pattern.weeks.push(weekKeys[wi]);
                    runStart = si + 1;
                }
            }
        }

        var owner = courseOf(g.name, g.teacher);
        for (var pi = 0; pi < patterns.length; pi++) {
            var runs = runsOf(patterns[pi].weeks);
            for (var ri = 0; ri < runs.length; ri++) {
                if (runs[ri].end > maxWeek) maxWeek = runs[ri].end;
                if (patterns[pi].end > maxPeriod) maxPeriod = patterns[pi].end;

                if (g.location && !isAreaA(g.location) && patterns[pi].start <= 4 && patterns[pi].end >= 3) {
                    outsideACount++;
                    var snA = shortName(g.name);
                    if (outsideASamples.length < 3 && outsideASamples.indexOf(snA) < 0) outsideASamples.push(snA);
                }
                if (g.day === 5 && patterns[pi].start >= 5 && patterns[pi].end <= 8) {
                    fridayPmCount++;
                    var snF = shortName(g.name);
                    if (fridayPmSamples.length < 3 && fridayPmSamples.indexOf(snF) < 0) fridayPmSamples.push(snF);
                }

                owner.blocks.push({
                    dayOfWeek: g.day,
                    startPeriod: patterns[pi].start,
                    endPeriod: patterns[pi].end,
                    startWeek: runs[ri].start,
                    endWeek: runs[ri].end,
                    weekType: runs[ri].weekType,
                    location: g.location || null
                });
            }
        }
    }

    for (var ci = 0; ci < courses.length; ci++) {
        courses[ci].blocks.sort(function (a, b) {
            return (a.dayOfWeek - b.dayOfWeek) || (a.startPeriod - b.startPeriod) ||
                (a.endPeriod - b.endPeriod) || (a.startWeek - b.startWeek) || (a.endWeek - b.endWeek);
        });
    }

    var name0 = termName();
    var shownTermName = shortName(name0);

    if (data.hasTable === false && !personalCells.length && !classCells.length) {
        throw new Error(
            '教务系统没有返回这个学期（' + name0 + '）的课表：可能这个学期还没有排课，也可能登录状态已失效；' +
            '请在教务系统里确认能看到课表后再点「提取课表」'
        );
    }
    if (!anyContent) {
        throw new Error(
            '这个学期（' + name0 + '）在教务系统里还没有课；如果要导入别的学期，' +
            '请在教务系统里切换学期后再点「提取课表」'
        );
    }
    if (!courses.length) {
        throw new Error(
            '教务系统返回了课表，但没有一门课能读成课程（课表页面的格式可能改过）：' +
            '请把这个问题反馈给空课，并附上教务系统里课表页的截图'
        );
    }

    var payloadCourses = [];
    for (var pc = 0; pc < courses.length; pc++) {
        payloadCourses.push({
            name: courses[pc].name,
            teacher: courses[pc].teacher,
            note: null,
            blocks: courses[pc].blocks
        });
    }

    // ---------- 开学日 / 总周数 ----------
    var estimated = estimateStart();
    var firstDay = estimated.iso;

    var totalWeeks = SCHOOL_TOTAL_WEEKS;
    var raisedBySchedule = false;
    var clamped = false;
    if (maxWeek > totalWeeks) { totalWeeks = maxWeek; raisedBySchedule = true; }
    if (totalWeeks > MAX_WEEK) { totalWeeks = MAX_WEEK; clamped = true; }

    // ---------- 节次时间：10 节固定表 + H3 补齐 ----------
    var periodTimes = validatePeriodTable(PERIOD_TIMES);
    var byBuiltin = [];
    var bySequence = [];
    var uncoveredFrom = 0;
    for (var p = periodTimes.length + 1; p <= maxPeriod; p++) {
        var prevEnd = minutesOf(periodTimes[periodTimes.length - 1].end);
        var builtin = p <= BUILTIN_PERIOD_TIMES.length ? BUILTIN_PERIOD_TIMES[p - 1] : null;
        if (builtin && minutesOf(builtin.start) >= prevEnd) {
            periodTimes.push({ periodIndex: p, start: builtin.start, end: builtin.end });
            byBuiltin.push(p);
        } else {
            var nextStart = prevEnd + EXTEND_BREAK_MINUTES;
            var nextEnd = nextStart + EXTEND_CLASS_MINUTES;
            if (nextEnd > 23 * 60 + 59) { uncoveredFrom = p; break; }
            periodTimes.push({ periodIndex: p, start: hhmmOf(nextStart), end: hhmmOf(nextEnd) });
            bySequence.push(p);
        }
    }

    // ---------- warnings ----------
    var source = text(term.source);
    if (source === 'page') {
        warn(
            '已按教务页面上选中的学期（' + shownTermName +
            '）导入；要导入别的学期，请在教务系统里切到那个学期再点「提取课表」'
        );
    } else if (source === 'first') {
        warn(
            '教务页面没有标明当前学期，已按列表第一项（' + shownTermName +
            '）导入；要导入别的学期，请在教务系统里切到那个学期再点「提取课表」'
        );
    } else if (termMatch) {
        warn(
            '只导入了教务系统当前的学期（' + shownTermName +
            '）；要导入别的学期，请在教务系统里切到那个学期再点「提取课表」'
        );
    } else {
        warn('教务页面没有给出学年和学期序号，学期名称暂按「' + shownTermName + '」导入，请在学期管理里核对');
    }

    warn(
        '教务系统没有给出开学日期，第 1 周按「' + estimated.rule +
        '」推算为 ' + firstDay + '，请在学期管理里核对成学校实际开学日'
    );

    if (raisedBySchedule) {
        warn(
            '课表里有第 ' + maxWeek + ' 周的课，超过 ' + SCHOOL_TOTAL_WEEKS + ' 周，学期总周数已按 ' +
            totalWeeks + ' 周导入' + (clamped ? '（最多 ' + MAX_WEEK + ' 周）' : '') + '，如与实际不符可在学期管理里改'
        );
    } else {
        warn(
            '教务系统没有给出学期总周数，已按 ' + SCHOOL_TOTAL_WEEKS +
            ' 周导入（课表里最晚排到第 ' + maxWeek + ' 周），如与实际不符可在学期管理里改'
        );
    }

    warn('学校各节的上下课时间未从页面读取，已按学校 A 教学区常规 10 节节次时间导入，请在学期管理里核对');

    if (!typeLoaded) {
        warn('这次没能读到课程性质，选修课与必修课没有区分，已全部按班级课表优先处理，请在导入后核对选修课');
    }
    if (failedPages.length > 0) {
        var safeFailed = [];
        for (var fp = 0; fp < failedPages.length; fp++) safeFailed.push(shortName(failedPages[fp]));
        warn('本次「' + safeFailed.join('、') + '」没有读取到，课表可能不完整，可重新登录教务系统后再试一次');
    }
    if (untimedCount > 0) {
        warn('另有 ' + untimedCount + ' 门没有固定上课时间的课程（实践、实训类）未导入，可在「编辑课程」或新建课程里手动添加');
    }
    if (outsideACount > 0) {
        warn(
            '有 ' + outsideACount + ' 条非 A 教学区第 3~4 节的上课安排（如 ' + outsideASamples.join('、') +
            '）：因空课每学期只保留一套节次时间，已统一按 A 教学区时间导入，非 A 教学区第 3~4 节实际顺延 20 分钟（10:40~11:25、11:30~12:15），请在「编辑课程」或学期管理里留意'
        );
    }
    if (fridayPmCount > 0) {
        warn(
            '有 ' + fridayPmCount + ' 条周五第 5~8 节的上课安排（如 ' + fridayPmSamples.join('、') +
            '）：因空课每学期只保留一套节次时间，已统一按平时时间导入，周五下午第 5~8 节实际提前 30 分钟（13:30 起），请在「编辑课程」或学期管理里留意'
        );
    }

    if (byBuiltin.length) {
        warn('课表用到了' + sectionsText(byBuiltin) + '，学校公布的节次时间没有覆盖，已按默认节次时间补上，请在学期管理里核对');
    }
    if (bySequence.length) {
        warn(
            '课表用到了' + sectionsText(bySequence) + '，学校公布的节次时间没有覆盖，已补上：按上一节下课后课间 ' +
            EXTEND_BREAK_MINUTES + ' 分钟、每节 ' + EXTEND_CLASS_MINUTES + ' 分钟顺推，请在学期管理里核对'
        );
    }
    if (uncoveredFrom) {
        warn(
            '课表用到了第 ' + uncoveredFrom + ' 节及以后，顺推的时间会越过当天 23:59，这些节次没有补上时间（课程已导入），请在学期管理里补上'
        );
    }

    if (unrecognizedCount > 0) {
        warn('有 ' + unrecognizedCount + ' 处格内内容认不出上课时间（如「' + unrecognizedSample + '」），未导入：如发现少课请核对');
    }
    if (missingNameCount > 0) {
        warn('有 ' + missingNameCount + ' 条课程缺少课程名称（如「' + missingNameSample + '」），已跳过：如发现少课请反馈');
    }
    if (unreadableWeekCount > 0) {
        warn('有 ' + unreadableWeekCount + ' 条课程的周次认不出（如「' + unreadableWeekSample + '」），已跳过：如发现少课请反馈');
    }
    if (allOutOfRangeWeekCount > 0) {
        warn('有 ' + allOutOfRangeWeekCount + ' 条课程的周次全部超出 1~' + MAX_WEEK + ' 周（如「' + allOutOfRangeWeekSample + '」），已跳过：如发现少课请反馈');
    }
    if (unreadableSectionCount > 0) {
        warn('有 ' + unreadableSectionCount + ' 条课程的节次认不出或超出范围（如「' + unreadableSectionSample + '」），已跳过：如发现少课请反馈');
    }
    if (badDayCourses > 0) {
        warn('有 ' + badDayCourses + ' 条课程所在的格子超出了星期一到星期日的范围（认不出是星期几），已跳过：如发现少课请反馈');
    }

    var missingTeacher = countKeys(missingTeacherCourses);
    if (missingTeacher > 0) {
        warn(
            '有 ' + missingTeacher + ' 门课没给上课教师（例如 ' + missingTeacherSamples.join('、') +
            '）：已照常导入，教师暂时空着，可在「编辑课程」里补上'
        );
    }
    var missingLocation = countKeys(missingLocationCourses);
    if (missingLocation > 0) {
        warn(
            '有 ' + missingLocation + ' 门课没给上课地点（例如 ' + missingLocationSamples.join('、') +
            '）：已照常导入，上课地点暂时空着，可在「编辑课程」里补上'
        );
    }

    if (droppedWeeks > 0) {
        warn('有 ' + droppedWeeks + ' 个周次超出 1~' + MAX_WEEK + ' 周，已丢弃（教务给出的周次不正常）');
    }
    if (serialGroups > 0) {
        warn('有 ' + serialGroups + ' 处括号里只写了纯数字（如「(1)」「(1-2)」）：那是教学班序号不是周次，已忽略，请核对这几门课的周次');
    }
    if (noteGroups > 0) {
        warn('有 ' + noteGroups + ' 处周次里的括号备注（如「' + noteSample + '」）不是周次，已忽略，请核对这几门课的周次');
    }
    if (orphanMarkers > 0) {
        warn('有 ' + orphanMarkers + ' 处「单/双」标记找不到对应的周次（教务数据写得不完整），这些标记已忽略');
    }
    if (bothMarks > 0) {
        warn('有 ' + bothMarks + ' 处周次里「单」「双」同时出现（如「1-16周(单双周)」），已按每周都上处理，请核对');
    }
    if (reversedRanges > 0) {
        warn('有 ' + reversedRanges + ' 处周次起止写反了（已自动按从小到大排列），请核对这几门课的周次');
    }

    if (warnings.length > MAX_WARNINGS) {
        var hiddenWarnings = warnings.length - (MAX_WARNINGS - 1);
        warnings = warnings.slice(0, MAX_WARNINGS - 1);
        warnings.push('另有 ' + hiddenWarnings + ' 条核对提示超出上限未显示，请以教务系统为准核对');
    }

    return JSON.stringify({
        specVersion: 1,
        kind: 'schedule',
        ocrAssisted: false,
        warnings: warnings,
        terms: [
            {
                name: name0,
                firstDay: firstDay,
                totalWeeks: totalWeeks,
                periodTimes: periodTimes,
                courses: payloadCourses
            }
        ]
    });
})()
