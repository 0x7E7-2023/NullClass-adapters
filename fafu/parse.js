(function () {
    // 福建农林大学教务适配器（经典正方教务，jwgl.fafu.edu.cn）—— 第二步：原始提取数据 -> 空课课表载荷。
    //
    // 移植自 shiguang_warehouse 的 FAFU/FAFU.js（273 行）
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse  （MIT，作者 Haooz）
    //   上游快照 30a1a15（2026-12-01）
    //   本校脚本最后一次修改 264f154（2026-09-02）
    //
    // 上游在同一段脚本里定位同源课表网格、按 <br> 切行并按空行切块，解析 4 行课程块与 12 节固定表后保存。
    // 这里只做纯转换（不碰页面、不发请求，CI 用 Rhino 实跑）。
    // extract.js 交来的数据格式：
    //   { now, term: { xn?, xq?, name?, source? } | null,
    //     cells: [ { rowSectionStart, rowSpan, dayByRect, colIndex, lines: [...] } ... ] }
    //
    // 移植改动（逐条对应 AUDIT.md 第 4 节）：
    //   1. 块切分与 3/4 行兼容：空行切块后过滤纯表头/节次标签块（上午/下午/晚上/第X节）；
    //      兼容标准 4 行块（多余备注行提醒并保留第 4 行合法地点）及缺地点 3 行块（第 2 行命中周次/节次特征时地点置 null 并提醒）
    //   2. 信息行解析：星期?/周([一二三四五六日天])（缺失用 dayByRect 或逻辑列 colIndex 回落）；
    //      第(\d+(?:,\d+|\s*-\s*\d+)*)节 支持非连续节次如 1,2,4 拆成连续段，缺失时用 rowSectionStart..rowSectionStart+rowSpan-1 兜底；
    //      无节次也无 rowSectionStart 时跳过并提醒
    //   3. 周次全写法：支持 {第1-5周}、{第1-16周|单周}、{第1-16周|双周}、{第1-17周|2节/周}、全套单双前后缀粘合、
    //      全角空格逗号、「共 N 周」仅剥备注、混入节次整段摘除、教学班序号与备注括号、逆序、单双同写、超 1-30 周丢弃并提醒
    //   4. 占位词与合并：未知/待定/暂无/无等占位词转 null 并按类别汇总提醒，数字教室 1-101 保留；
    //      同名同师同地同星期合并周次与相邻/重叠节次，不同教师分开
    //   5. 12 节固定表与 H3 补齐：逐节照抄 FAFU/FAFU.js lines 230-243 的 12 节表，超出按 H3 顺推（越 23:59 截停并提醒）
    //   6. 开学日、总周数与提醒收口：按学期锚点（第 1 学期 xn-09-01 周一、第 2 学期 (xn+1)-02-20 周一，否则 now 周一）推算并必出提醒；
    //      总周数默认 20，更晚抬高至最多 30；动态原文经 shortName 截到 20 字，超 20 条时第 20 条替换为准确的未显示条数

    var data = JSON.parse(typeof __ncInput === 'undefined' ? '{}' : __ncInput);
    if (!data || typeof data !== 'object') {
        throw new Error('没有拿到教务数据：请重新登录教务系统后再点「提取课表」');
    }
    var term = data.term && typeof data.term === 'object' ? data.term : {};
    var cells = Array.isArray(data.cells) ? data.cells : [];

    var MAX_WEEK = 30;
    var MAX_PERIOD = 20;
    var SCHOOL_NAME = '福建农林大学';
    var SCHOOL_TOTAL_WEEKS = 20;
    var MAX_WARNINGS = 20;
    var MAX_WARNING_TEXT = 200;
    var NAME_TEXT_LIMIT = 20;
    var EXTEND_BREAK_MINUTES = 5;
    var EXTEND_CLASS_MINUTES = 45;

    // 逐节照抄上游 FAFU/FAFU.js lines 230-243 的 12 节固定时间表
    var PERIOD_TIMES = [
        { periodIndex: 1, start: '08:00', end: '08:45' },
        { periodIndex: 2, start: '08:50', end: '09:35' },
        { periodIndex: 3, start: '09:55', end: '10:40' },
        { periodIndex: 4, start: '10:45', end: '11:30' },
        { periodIndex: 5, start: '11:35', end: '12:20' },
        { periodIndex: 6, start: '14:00', end: '14:45' },
        { periodIndex: 7, start: '14:50', end: '15:35' },
        { periodIndex: 8, start: '15:50', end: '16:35' },
        { periodIndex: 9, start: '16:40', end: '17:25' },
        { periodIndex: 10, start: '18:25', end: '19:10' },
        { periodIndex: 11, start: '19:15', end: '20:00' },
        { periodIndex: 12, start: '20:05', end: '20:50' }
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
    var PLACEHOLDER_RE = /^(未知|待定|暂无|无|未指定|none|--|未知教师|未知老师|暂无教师|暂无老师|待定教师|待定老师|无教师|无老师|未知地点|未知教室|暂无地点|暂无教室|待定地点|待定教室|无地点|无教室)$/i;

    var KIND_CN = { first: '一', second: '二' };
    var KIND_ANCHOR = {
        first: { month: 9, day: 1, yearShift: 0, rule: '第一学期 = 9 月 1 日所在周的周一' },
        second: { month: 2, day: 20, yearShift: 1, rule: '第二学期 = 2 月 20 日所在周的周一' }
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
            runs.push(list[i] === list[j] ? String(list[i]) : list[i] + '-' + list[j]);
            i = j + 1;
        }
        return '第 ' + runs.join('、') + ' 节';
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
    var termMatch = termYear > 0 && /^[12]$/.test(termXq);
    var termKind = termMatch && termXq === '2' ? 'second' : 'first';

    function termName() {
        var given = text(term.name);
        if (given && !/^[0-9]{4}-[12]$/.test(given)) {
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
        cleaned = cleaned.replace(/\s*[-～－−–—~至到]\s*/g, '-');
        cleaned = fullWidthToHalf(cleaned);
        // 剥掉正方常见「|2节/周」后缀并把竖线视作分隔空格
        cleaned = cleaned.replace(/\|?\s*[0-9]+\s*节\s*\/\s*周/g, ' ');
        cleaned = cleaned.replace(/\|/g, ' ');
        // 混入周次的节次整段摘除（如「第5-8节,1-4周」）
        cleaned = cleaned.replace(/第?\s*[0-9]+\s*(?:-\s*[0-9]+\s*)?节/g, ',');
        // 「共 N 周」只剥备注本身
        cleaned = cleaned.replace(/共\s*[0-9]+\s*周?/g, '');
        // 段首或区间前的「第」剥掉，保证「(单)第1-8周」与「第1-第8周」一致
        cleaned = cleaned.replace(/第\s*(?=[0-9])/g, '');
        // 前缀单/双括号：前面不紧挨数字或「周」时绑定到下一段数字
        cleaned = cleaned.replace(/\(([单双])(?:周)?\)\s*(?=[0-9])/g, function (all, mark, offset, whole) {
            if (/[0-9周]\s*$/.test(whole.substring(0, offset))) return all;
            return mark;
        });
        // 后缀单/双括号：若本段已有标记且后面又紧跟下一段数字，则把该标记分给下一段前缀
        cleaned = cleaned.replace(/([0-9])\s*周?\s*\(([单双])(?:周)?\)(\s*)/g, function (all, digit, mark, space, offset, whole) {
            var rest = whole.substring(offset + all.length);
            var head = whole.substring(0, offset).split(',').pop();
            if (/^[0-9]/.test(rest) && (head.indexOf('单') >= 0 || head.indexOf('双') >= 0)) {
                return digit + ',' + mark;
            }
            var glue = /^[0-9]/.test(rest) ? ',' : space;
            return digit + mark + glue;
        });
        // 其余括号：纯数字当作教学班序号摘掉；仅含单/双/周当作相邻单双标记保留在同一逗号组；含非周次字当作备注摘掉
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
        cleaned = cleaned.replace(/-\s*第\s*/g, '-');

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
            var onlyOdd = segment.indexOf('单') >= 0;
            var onlyEven = segment.indexOf('双') >= 0;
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

    // ---------- 节次解析 ----------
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

    function looksLikeInfoLine(line) {
        var s = fullWidthToHalf(text(line));
        if (!s) return false;
        if (/(?:星期|周)[一二三四五六日天]/.test(s)) return true;
        if (/第\s*[0-9]+(?:\s*[,|-]\s*[0-9]+)*\s*节/.test(s)) return true;
        if (/\{[^}]*\}/.test(s)) return true;
        if (/第?\s*[0-9]+(?:\s*-\s*[0-9]+)?\s*周/.test(s)) return true;
        return false;
    }

    function parseInfoLine(info, cell) {
        var s = fullWidthToHalf(text(info));
        var day = 0;
        var dayM = /(?:星期|周)([一二三四五六日天])/.exec(s);
        if (dayM) day = DAY_MAP[dayM[1]] || 0;
        if (!day) day = parseInt(cell.dayByRect, 10) || parseInt(cell.colIndex, 10) || 0;

        var secM = /第([0-9]+(?:\s*[,-]\s*[0-9]+)*)\s*节/.exec(s);
        var sectionRanges = null;
        var hasExplicitSection = !!secM;
        if (secM) {
            sectionRanges = parseSectionExpression(secM[1]);
        } else {
            var rowStart = parseInt(cell.rowSectionStart, 10) || 0;
            var span = parseInt(cell.rowSpan, 10) || 1;
            if (span < 1) span = 1;
            if (rowStart >= 1 && rowStart + span - 1 <= MAX_PERIOD) {
                sectionRanges = [{ start: rowStart, end: rowStart + span - 1 }];
            }
        }

        var weeksRaw = '';
        var braceM = /\{([^}]*)\}/.exec(s);
        if (braceM) {
            weeksRaw = braceM[1];
        } else {
            var stripped = s
                .replace(/(?:星期|周)[一二三四五六日天]/g, ' ')
                .replace(/第[0-9]+(?:\s*[,-]\s*[0-9]+)*\s*节/g, ' ');
            weeksRaw = text(stripped);
        }

        return {
            day: day,
            sectionRanges: sectionRanges,
            hasExplicitSection: hasExplicitSection,
            weeksRaw: weeksRaw
        };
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

    // ---------- 块切分与表头标签过滤 ----------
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

    // ---------- 逐格转换 ----------
    var missingTeacherCourses = {};
    var missingTeacherSamples = [];
    var missingLocationCourses = {};
    var missingLocationSamples = [];
    var missingNameCount = 0;
    var missingNameSample = '';
    var unreadableBlockCount = 0;
    var unreadableBlockSample = '';
    var unreadableInfoCount = 0;
    var unreadableInfoSample = '';
    var unreadableWeekCount = 0;
    var unreadableWeekSample = '';
    var unreadableSectionCount = 0;
    var unreadableSectionSample = '';
    var extraNoteCount = 0;
    var extraNoteSample = '';
    var badDayCourses = 0;
    var anyContent = false;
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

    function processBlock(block, cell) {
        if (isHeaderLabelBlock(block)) return;
        anyContent = true;

        if (block.length < 3) {
            unreadableBlockCount++;
            if (!unreadableBlockSample) unreadableBlockSample = shortName(block[0]);
            return;
        }

        var name = text(block[0]);
        var info = block[1];
        var teacherRaw = block[2];
        var locationRaw = block.length >= 4 ? block[3] : '';
        var extraLines = block.length > 4 ? block.slice(4) : [];

        if (!name || name === '未知课程') {
            missingNameCount++;
            if (!missingNameSample) missingNameSample = shortName(info || '空课名');
            return;
        }

        if (block.length === 3 && !looksLikeInfoLine(info)) {
            unreadableInfoCount++;
            if (!unreadableInfoSample) unreadableInfoSample = shortName(name);
            return;
        }

        if (block.length >= 4 && !looksLikeInfoLine(info)) {
            unreadableInfoCount++;
            if (!unreadableInfoSample) unreadableInfoSample = shortName(name);
            return;
        }

        var parsed = parseInfoLine(info, cell);
        if (!(parsed.day >= 1 && parsed.day <= 7)) {
            badDayCourses++;
            return;
        }

        var weeks = weeksOf(parsed.weeksRaw);
        if (!weeks.length) {
            unreadableWeekCount++;
            if (!unreadableWeekSample) unreadableWeekSample = shortName(name);
            return;
        }

        if (!parsed.sectionRanges || !parsed.sectionRanges.length) {
            unreadableSectionCount++;
            if (!unreadableSectionSample) unreadableSectionSample = shortName(name);
            return;
        }

        var teacher = cleanField(teacherRaw);
        var location = cleanField(locationRaw);

        if (extraLines.length) {
            extraNoteCount++;
            if (!extraNoteSample) extraNoteSample = shortName(extraLines.join(' '));
        }

        if (!teacher) {
            missingTeacherCourses['n' + name] = true;
            var snT = shortName(name);
            if (missingTeacherSamples.length < 3 && missingTeacherSamples.indexOf(snT) < 0) {
                missingTeacherSamples.push(snT);
            }
        }
        if (!location) {
            missingLocationCourses['n' + name] = true;
            var snL = shortName(name);
            if (missingLocationSamples.length < 3 && missingLocationSamples.indexOf(snL) < 0) {
                missingLocationSamples.push(snL);
            }
        }

        var group = groupOf(name, teacher, location, parsed.day);
        for (var rg = 0; rg < parsed.sectionRanges.length; rg++) {
            for (var w = 0; w < weeks.length; w++) {
                var perWeek = group.matrix[weeks[w]];
                if (!perWeek) {
                    perWeek = {};
                    group.matrix[weeks[w]] = perWeek;
                }
                for (var s = parsed.sectionRanges[rg].start; s <= parsed.sectionRanges[rg].end; s++) {
                    perWeek[s] = true;
                }
            }
        }
    }

    for (var ci0 = 0; ci0 < cells.length; ci0++) {
        var cell = cells[ci0] || {};
        var lines = Array.isArray(cell.lines) ? cell.lines : [];
        var blocks = splitBlocks(lines);
        for (var bi0 = 0; bi0 < blocks.length; bi0++) {
            processBlock(blocks[bi0], cell);
        }
    }

    // ---------- 合并与输出结构 ----------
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
        for (var wk in g.matrix) {
            if (Object.prototype.hasOwnProperty.call(g.matrix, wk)) weekKeys.push(parseInt(wk, 10));
        }
        weekKeys.sort(numericAsc);
        var patterns = [];
        var patternByKey = {};
        for (var wi = 0; wi < weekKeys.length; wi++) {
            var sectionKeys = [];
            for (var sk in g.matrix[weekKeys[wi]]) {
                if (Object.prototype.hasOwnProperty.call(g.matrix[weekKeys[wi]], sk)) sectionKeys.push(parseInt(sk, 10));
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

    if (data.hasTable === false) {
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

    // ---------- 节次时间：12 节固定表 + H3 补齐 ----------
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

    warn(
        '学校各节的上下课时间未从页面读取，已按学校常规 12 节节次时间导入，请在学期管理里核对'
    );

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

    if (missingNameCount > 0) {
        warn('有 ' + missingNameCount + ' 条课程缺少课程名称（如「' + missingNameSample + '」），已跳过：如发现少课请反馈');
    }
    if (unreadableBlockCount > 0) {
        warn('有 ' + unreadableBlockCount + ' 条格内安排不足 3 行（如「' + unreadableBlockSample + '」），已跳过：如发现少课请反馈');
    }
    if (unreadableInfoCount > 0) {
        warn('有 ' + unreadableInfoCount + ' 条课程的时间行认不出周次或节次（如「' + unreadableInfoSample + '」），已跳过：如发现少课请反馈');
    }
    if (unreadableWeekCount > 0) {
        warn('有 ' + unreadableWeekCount + ' 条课程的周次认不出或全超出 1-' + MAX_WEEK + ' 周（如「' + unreadableWeekSample + '」），已跳过：如发现少课请反馈');
    }
    if (unreadableSectionCount > 0) {
        warn('有 ' + unreadableSectionCount + ' 条课程的节次认不出或超出范围（如「' + unreadableSectionSample + '」），已跳过：如发现少课请反馈');
    }
    if (badDayCourses > 0) {
        warn('有 ' + badDayCourses + ' 门课所在的格子超出了星期一到星期日的范围（认不出是星期几），这些课已跳过：如发现少课请反馈');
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
    if (extraNoteCount > 0) {
        warn('有 ' + extraNoteCount + ' 门课在地点后面还有多余备注行（如「' + extraNoteSample + '」），这部分没有导入');
    }
    if (serialGroups > 0) {
        warn('有 ' + serialGroups + ' 处括号里只写了纯数字（如「(1)」「(1-2)」）：那是教学班序号不是周次，已忽略，请核对这几门课的周次');
    }
    if (noteGroups > 0) {
        warn('有 ' + noteGroups + ' 处周次里的括号备注（如「' + noteSample + '」）不是周次，已忽略，请核对这几门课的周次');
    }
    if (droppedWeeks > 0) {
        warn('有 ' + droppedWeeks + ' 个周次超出 1-' + MAX_WEEK + ' 周，已丢弃（教务给出的周次不正常）');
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
