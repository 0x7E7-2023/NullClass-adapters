(function () {
    // 新疆工程学院（强智 · 高校综合管理教务系统，学生端 /jsxsd/）课表解析
    // 移植自 shiguang_warehouse 的 XJIE/xjie_01.js（MIT，作者 星河欲转）
    //   https://github.com/XingHeYuZhuan/shiguang_warehouse
    // 上游的核心是 parseTimetableToModel() + parseWeeks()：读 #timetable 里每个格子
    // div.kbcontent 的明细，按 font[title=教师|周次(节次)|教室] 取字段；周次文本形如
    // "1-9,11-17(周)[01-02节]" / "12-15(周)"（上游注释里的原话）。
    // 它与已移植的 hynu 是同平台近克隆：逐行比对只有四处不同（文件头注释、教师前缀、
    // 作息表、请求主机），但**同平台不等于同一套编码**，上游的坑一个都没少，逐条改掉：
    //   ① 上游 parseWeeks 先 split('(')[0]：单/双写在括号里时会被整段丢掉，
    //      "1-16周(双)" 退化成每周都上（hynu 第一批就踩过这条）——
    //      这里用本批统一的周次解析 weeksOf（整串末尾的单双只管最后一段，与 1.0.0 一致）；
    //   ② 括号里的纯数字（如 "(1)"）是序号不是周次，不当周次用（当成周次会把同一门课的
    //      真实周次一起吃掉），认到就计数进 warnings；整条周次只有序号的块跳过并出声；
    //   ③ 上游节次只认 /\[(\d+)(?:-(\d+))?节\]/：连堂的 "[03-04-05节]"（同平台的 BTBU
    //      注释里有这种写法）、"[0102节]" 都读不出来，而这些块上游是**直接丢**的
    //      （它最后一句是 if (name && weekStr && start > 0)）。这里会认，认不出就回落
    //      所在行的节次标签，再不行计数进 warnings —— 不静默丢课；
    //   ④ 上游按「第几个格子就是星期几」硬算星期（cells.forEach((cell, dayIndex))），
    //      课表首列是节次列时整表错一天，这里按表头的星期标签对列号（hynu 也改了这条）；
    //   ⑤ 作息表（上游写死 11 节）覆盖课表里用到的每一节：超出内置表的节次进 warnings，
    //      不替教务猜时间；
    //   ⑥ 总周数被课表里更晚的周次抬高时要出声（上游写死 20，超了也不说）。
    //
    // 1.0.1（上游 eec4d40）：开学日、总周数取教学周历；相邻节次与同节次周次合并。
    // 输入是 extract.js 交出来的原始结构：
    //   { now: "2026-09-12", term: { code, name, source }, weekOnly: 0 | 第几周,
    //     offSchool, calendar: { term, weeks: [ { week, dates } ] } | null,
    //     rows: [ [ { col, span, slot, more, text, parts: [ { name, fonts: [ { title, text } ] } ] }, … ], … ] }
    // parts 里也接受 1.0.0 的形状（原始 HTML 字符串）。
    // 这里不碰 DOM（CI 的 Rhino 里没有），全部按字符串 + 正则处理，是纯函数。
    var data = JSON.parse(__ncInput);
    var rows = data.rows || [];
    var term = data.term || {};

    // 学校作息时间（教务处 11 节）。上游硬编码在 saveAppTimeSlots() 里，逐条照搬：
    // 新疆用北京时间，但作息整体后移，第一节是 10:00。
    var PERIOD_TIMES = [
        { periodIndex: 1, start: '10:00', end: '10:45' },
        { periodIndex: 2, start: '10:55', end: '11:40' },
        { periodIndex: 3, start: '11:55', end: '12:40' },
        { periodIndex: 4, start: '12:50', end: '13:35' },
        { periodIndex: 5, start: '13:45', end: '14:30' },
        { periodIndex: 6, start: '16:00', end: '16:45' },
        { periodIndex: 7, start: '16:55', end: '17:40' },
        { periodIndex: 8, start: '17:55', end: '18:40' },
        { periodIndex: 9, start: '18:50', end: '19:35' },
        { periodIndex: 10, start: '19:50', end: '20:35' },
        { periodIndex: 11, start: '20:45', end: '21:30' }
    ];

    var DEFAULT_TOTAL_WEEKS = 20;   // 上游写死的学期总周数（教务页面不给这个值）
    var MAX_WEEK = 30;              // 载荷校验的周次上限（1..30），超出的按脏数据丢弃
    var MAX_PERIOD = 30;            // 节次的合理范围，读出来更大的按脏数据算
    var MAX_WARNINGS = 20;          // 载荷校验的条数上限，给满了就不再往里塞
    // 课程合并键的分隔符：运行期生成这个不可见字符，源码里**不写转义序列**
    //（本仓库的工具链会把那种转义序列落成真控制字符，文件会被 grep 当成二进制）。
    var KEY_SEP = String.fromCharCode(0);
    var DASHES = /-{5,}/;           // 一格放多门课时的分隔线（上游写死 21/22 个减号，这里放宽）
    var TEACHER_TITLE = /^(教师|老师|任课教师|授课教师|教师姓名)$/;
    var ROOM_TITLE = /^(教室|上课地点|上课教室|地点|教室名称)$/;
    var COURSE_TITLE = /^(课程|课程名称|课程名|科目)$/;
    var SPEC_TITLE = /周次|节次/;   // 别把「时间」并进来：标着「上课时间」的 font 内容是钟点（11:10-11:50），
    // 会被下面的区间正则读成第 10-11 周，凭空造出排课。上游只查固定 title，这个宽匹配是移植时自己加的。
    var TEACHER_LABEL = /^(任课教师|授课教师|教师|老师)\s*[:：]\s*/;
    var ROOM_LABEL = /^(上课地点|上课教室|教室|地点)\s*[:：]\s*/;
    var PLACEHOLDER = /^<?(未知|待定|暂无|无|未指定|未安排|空|(未知|暂无|待定)(教师|老师|教室|地点))>?$/;

    var warnings = [];

    // 解析过程中攒下来的计数与样例：哪些块被跳过了必须说得出来（手册：不许静默丢数据）
    var stats = {
        parity: 0,            // 带单/双标记的周次段
        bothParity: 0,        // 写成「单双周」（每周都上）的
        serial: 0,            // 当序号忽略掉的纯数字括号组
        serialOnly: 0,        // 整条周次只有序号的块
        rowFallback: 0,       // 节次回落到所在行的标签
        noWeeks: 0,           // 读不出周次的块
        except: 0,            // 写明哪几周不上的块
        overWeeks: 0,         // 周次全部超过上限的块
        noPeriods: 0,         // 读不出节次的块
        noSpec: 0,            // 连周次/节次字段都没有的块
        noName: 0,            // 读不出课名的块
        samples: [],          // 没读出来的课名，最多 3 个
        clipped: [],          // 周次部分超过上限的课名
        notes: [],            // 「课名「写法不标准的周次」」，最多 3 个
        noted: 0,             // 写法不标准、要核对的安排条数
        bothSample: '',       // 写成单双周的原文
        shifted: false,       // 有行的格数和星期那一行对不上
        partial: 0,           // 一门课里只有个别段没读出来的处数
        partialSamples: []    // 「课名「那一段」」，最多 3 个
    };

    function warn(message) {
        if (warnings.length >= MAX_WARNINGS) return;
        if (warnings.indexOf(message) >= 0) return;
        warnings.push(message);
    }

    function clean(value) {
        if (value === null || value === undefined) return '';
        return String(value).replace(/\s+/g, ' ').trim();
    }

    function clip(value, max) {
        var text = clean(value);
        if (text.length <= max) return text;
        return text.substring(0, max) + '…';
    }

    function noteName(list, value) {
        var text = clip(value, 20);
        if (list.length < 3 && list.indexOf(text) < 0) list.push(text);
    }

    function noteSample(value) {
        noteName(stats.samples, value);
    }

    function notePartial(name, segment) {
        stats.partial++;
        var text = clip(name, 14) + '的「' + clip(segment, 14) + '」';
        if (stats.partialSamples.length < 3 && stats.partialSamples.indexOf(text) < 0) stats.partialSamples.push(text);
    }

    function pad2(n) {
        return (n < 10 ? '0' : '') + n;
    }

    function isoOf(date) {
        return date.getFullYear() + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate());
    }

    // 提取时刻那一周的周一。§4.3：firstDay 是第 1 周的第一天，上游 firstDayOfWeek=1（周一），
    // 所以推算值取「回退到周一」的那天。不用 Date.parse：Rhino 对 ISO 串的支持不齐。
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

    // 明细 HTML 里的 <font title="…">文本</font>，按出现顺序返回。
    // 末尾的 </font> 允许缺失（教务页面的 <font> 偶尔不闭合），那时取到下一个 '<' 为止。
    function fontsOf(blockHtml) {
        var html = String(blockHtml);
        var re = /<font\b[^>]*title\s*=\s*["']?([^"'>]+)["']?[^>]*>([\s\S]*?)(?:<\/font>|(?=<)|$)/gi;
        var out = [];
        var m = re.exec(html);
        while (m) {
            out.push({ title: clean(m[1]), text: plainText(m[2]) });
            m = re.exec(html);
        }
        return out;
    }

    // 课程名：明细里第一个 <font> 之前的第一行文字（与上游取「第一个非空文本节点」等价）；
    // 有的学校把课名也放进 font[title=课程]，兜底认一下。
    function nameOf(blockHtml) {
        var lines = String(blockHtml).split(/<font\b/i)[0].split(/<br\s*\/?>/i);
        for (var i = 0; i < lines.length; i++) {
            var line = plainText(lines[i]);
            if (line) return line;
        }
        return courseTitle(fontsOf(blockHtml));
    }

    function courseTitle(fonts) {
        for (var f = 0; f < fonts.length; f++) {
            if (COURSE_TITLE.test(fonts[f].title) && fonts[f].text) return clean(fonts[f].text);
        }
        return '';
    }

    // 取某一类 font 的文本：上游把教师写成「任课教师:张三」（它只 replace 了「任课教师:」这一种），
    // 这里把常见前缀都去掉；去完只剩「未知 / 待定」这类占位符的按**空**处理 ——
    // 「未知」会被当成真姓名、真地点显示出来，空着更好（手册 §4.7）。
    function labelTexts(fonts, titleRe, labelRe) {
        var out = [];
        for (var i = 0; i < fonts.length; i++) {
            if (!titleRe.test(fonts[i].title)) continue;
            var text = clean(fonts[i].text).replace(labelRe, '');
            if (!text || PLACEHOLDER.test(text)) continue;
            if (out.indexOf(text) < 0) out.push(text);
        }
        return out;
    }

    // "周次(节次)" 一条 font 里既有周次也有节次（上游这所学校就是），有的强智学校拆成
    // 「周次」与「节次」两条 font —— 两种都按「方括号前是周次、方括号里是节次」切。
    // 一条里可以有多组："1-8周[01-02节],9-16周[03-04节]"；紧挨着的第二个方括号沿用前面的周次。
    function splitSpecs(value) {
        var text = clean(value);
        var re = /[\[【]([^\]】]*)[\]】]/g;
        var out = [];
        var waiting = [];
        var last = 0;
        var weeks = '';
        var m;
        while ((m = re.exec(text)) !== null) {
            var before = clean(text.substring(last, m.index).replace(/^[\s,，、;；]+|[\s,，、;；]+$/g, ''));
            last = re.lastIndex;
            if (before) weeks = before;
            var spec = { weeks: weeks, periods: clean(m[1]) };
            out.push(spec);
            if (!weeks) waiting.push(spec);
        }
        if (!out.length) return [{ weeks: text, periods: '' }];
        var tail = clean(text.substring(last));
        if (tail) {
            // 方括号写在前面："[01-02节]1-16周"
            if (waiting.length === out.length) {
                for (var i = 0; i < waiting.length; i++) waiting[i].weeks = tail;
            } else {
                var shared = out[out.length - 1].weeks;
                // 「停、除」这类话管的是整段周次：共用这段周次的几组一起带上
                var all = weeksOf(tail, true).error === 'except';
                var more = tail.replace(/^[\s,，、;；]+/, '');
                if (all || /^[（(]?[单双]周?[)）]?$/.test(more) ||
                    /^\d+(\s*[-~—–至到]\s*\d+)?\s*周(\s*[（(]?[单双]周?[)）]?)?$/.test(more)) {
                    for (var t = 0; t < out.length; t++) {
                        if (t === out.length - 1 || (all && out[t].weeks === shared)) {
                            out[t].weeks = clean(shared + ' ' + tail);
                        }
                    }
                } else if (!/^[（(]\s*\d{1,3}\s*[)）]$/.test(more)) {
                    out[out.length - 1].extra = clean(shared + ' ' + more);
                } else {
                    stats.serial++;
                }
            }
        }
        return out;
    }

    // 把「周次」「节次」两类 font 配成一条排课记录：一条合写的（周次(节次)）直接成对，
    // 拆写的（周次 + 节次）相邻两条配成一对，顺序反过来也认。
    function specsOf(fonts) {
        var specs = [];
        var pending = null;
        for (var i = 0; i < fonts.length; i++) {
            if (!SPEC_TITLE.test(fonts[i].title)) continue;
            var groups = splitSpecs(fonts[i].text);
            if (groups.length > 1) {
                if (pending) specs.push(pending);
                pending = null;
                specs = specs.concat(groups);
                continue;
            }
            var split = groups[0];
            if (!split.weeks && !split.periods) continue;
            if (split.weeks && split.periods) {
                if (pending) {
                    specs.push(pending);
                    pending = null;
                }
                specs.push(split);
                continue;
            }
            if (split.weeks) {
                if (pending) specs.push(pending);
                pending = split;
                continue;
            }
            if (pending) {
                pending.periods = split.periods;
                specs.push(pending);
                pending = null;
            } else {
                specs.push({ weeks: '', periods: split.periods });
            }
        }
        if (pending) specs.push(pending);
        return specs;
    }

    function uniqueSorted(weeks) {
        var seen = {};
        var out = [];
        for (var i = 0; i < weeks.length; i++) {
            var w = weeks[i];
            if (w >= 1 && !seen[w]) {
                seen[w] = true;
                out.push(w);
            }
        }
        out.sort(function (a, b) { return a - b; });
        return out;
    }

    // ==== 周次解析（批次四十六统一实现，各件逐字相同；改动请改 .test/port-batch46/weeks.js 后同步）====
    // weeksOf("1-8周(单),10-16周") → { weeks: [1,3,5,7,10,…], error, over, both, lost, note }
    //   error：'' | empty 没写 | except 写了哪几周不上 | over 全超 30 周 | bad 读不出
    //   over 超出 30 周的个数；both 单双同时写（按每周）；lost 没导入的段原文；note 没采用的说明文字
    // 口径：
    //   标记紧贴哪一段就归哪一段，两边都贴时归还没有标记的前一段；前一段已有不同标记时归后一段。
    //   整串只在末尾写了单双，向前作用到写了「周」或已有标记的段为止（tailLast 为 true 时只管最后一段）。
    //   写法不是标准的「a-b周 / 单双 / 逗号空格分段」时，note 一定不为空（没有具体说明就给整串原文），调用方据此提醒核对。
    //   单独一个周数与单双对不上时保留这一周。读不出的段单独丢掉，其余照常。
    function weeksOf(raw, tailLast) {
        function chinese(n, all) {
            var digits = '一二三四五六七八九';
            var ten = n.indexOf('十');
            if (ten < 0) return n.length === 1 ? String(digits.indexOf(n) + 1) : all;
            if (ten > 1 || n.length - ten > 2) return all;
            return String((ten ? digits.indexOf(n.charAt(0)) + 1 : 1) * 10 + (n.length > ten + 1 ? digits.indexOf(n.charAt(ten + 1)) + 1 : 0));
        }
        var out = { weeks: [], error: '', over: 0, both: false, lost: [], note: '' };
        var s = String(raw === null || raw === undefined ? '' : raw).replace(/^((?:(?![周单双第至到])[\u4e00-\u9fa5])+)[0-9]+ *<br\s*\/?>/i, function (all, word) { return /星期$/.test(word) ? ',' : word + ' '; }).replace(/<br\s*\/?>/gi, ',').replace(/[\uFF01-\uFF5E]/g, function (c) {
            return String.fromCharCode(c.charCodeAt(0) - 0xFEE0);
        }).replace(/[\s\u3000\u00A0]+/g, ' ').replace(/^ | $/g, '');
        if (!s) { out.error = 'empty'; return out; }
        if (s.length > 500) { out.error = 'bad'; return out; }
        // 中文数字：「第一周至第十六周」
        s = s.replace(/第([一二三四五六七八九十]{1,3})(?=周|至|到|[-~\u2013\u2014]|、|,)/g, function (all, n) { return '第' + chinese(n, all); })
            .replace(/([一二三四五六七八九十]{1,3})(?=周(?!一次|[0-9一二三四五六]次))/g, function (all, n, at, whole) { return /[至到\-~\u2013\u2014]第?$|第[0-9]+(?:[、,][0-9]+)*[、,]$/.test(whole.slice(0, at)) ? chinese(n, all) : all; });
        s = s.replace(/\(\[周\]\)|\[周\]/g, '(周)').replace(/^[ ,;\u3001]+|[ ,;\u3001]+$/g, '');
        // 标准写法：不在此列的，读出来也要提醒核对。整串套着一层括号、「全周」「每周」「周三」没有歧义，先去掉
        s = s.replace(/^\(([^()]*[0-9]周?)\)$/, function (all, body) { return /周|[0-9][^0-9]+[0-9]/.test(body) ? body : all; }).replace(/([0-9](?: ?周)?) ?(?:全周|\((?:全周|每周)\)| 每周)$/, '$1').replace(/^每周 (?=第?[0-9]+(?:-[0-9]+)?周$)/, '').replace(/周 (?:星期|周)[一二三四五六日天]$/, '周');
        var SEG = '(?:\\([单双]周?\\)|[单双]周?)?(?:第 ?)?[0-9]+(?:(?: ?周)? ?(?:[-~\u2013\u2014]|至|到) ?(?:第 ?)?[0-9]+)?(?: ?周| ?\\(周\\))?(?: ?\\([单双]周?\\)| ?[单双]周?(?![0-9第]))?';
        // 两边都空着的单双先排除：既能算前一段也能算后一段，留给正则会指数级回溯
        var plain = !/ (?:\([单双]周?\)|[单双]周?) 第?[0-9]/.test(s) && new RegExp('^' + SEG + '(?:(?: ?[,;\u3001] ?| )' + SEG + ')*$').test(s) && !/周(?:\([单双]周?\)|[单双]周?)? [0-9]+(?![0-9周\-~\u2013\u2014至到]| ?周)/.test(s);
        var original = s;
        // 有歧义、照口径读但要提醒：开头单双后面接列举；单双两边都空着；没写「周」的段排在更早的位置
        if (/^\(?[单双]周?\)? *第?[0-9][^单双]*[0-9周)][ ,\u3001;]+第?[0-9][^单双]*$/.test(s) || /周\)? \(?[单双]周?\)? 第?[0-9]/.test(s)) plain = false;
        // 写明某几周不上：照周次导入会多排课，不替学生猜。带这些字却与停课无关的词先放过
        var HARMLESS = /双休|停课不停学|排除故障|不上早自习|不(?:停课|放假|调课|取消|休息)|无课(?:本|件|程设计|堂)|除 *[0-9]+ *(?:[组班](?!周)|[号种台]|个(?!周))|不含 *[0-9]+ *(?:学时|课时|学分)|停车|停机坪|[拆消清扫]除(?!(?:第 *)?[0-9])|除(?:尘|草|锈|湿|法|颤|霜|油|污)|可调课|缺勤|休息[室区]|不排考试?|(?:不含|不包括?)(?=(?:实验|理论|上机|实践|讲课|考试)(?!周))/g;
        if (/没有(?!教室)|少 *[0-9]+ *次|(?:^|[^0-9\-第])(?:[2-9]|[两二三四五]) *周 *[1-9一二两三] *次|轮空|顺延|无需(?=上|来|到)|不用(?=上|来|到)|[改换移]到 *(?:第|[0-9])|[0-9]周?无(?=$|[ ,)\u3001;课])|隔 *[0-9一两] *周|[3-9三四五] *周[1一]次|[两二]周 *1 *次|冲掉|去掉|不开(?!放)|[减非](?=(?:第 *)?[0-9])|周空(?=$|[ ,)\u3001;课])|隔周|每 *[2两二] *周|(?:^|[^0-9\-])[2两二] *周一次|[单双]周?(?:休|空|无|没)(?=$|[ ,)\u3001;课])|非[单双]|[0-9]周?(?:(?:休|空)(?=$|[ ,)\u3001;课])|免)|免 *(?:第 *)?[0-9]|除|停|缺|跳过|不含|不包|不上|不排|无课|没课|没有课|放假|休息|取消|调课|调休|调至|调到/.test(s.replace(HARMLESS, ''))) { out.error = 'except'; return out; }

        function addNote(text) {
            var t = text.replace(/^[\s,]+|[\s,]+$/g, '');
            if (t && out.note.indexOf(t) < 0) out.note += (out.note ? ' ' : '') + t;
        }

        s = s.replace(/^周次 *: */, '');
        // 「12-20周(1)(机房3)」：数字后面、说明括号前面单独一个数字的括号是教学班序号
        s = s.replace(/([0-9].*?[^0-9(])\([0-9]{1,2}\) *(?=\([\u4e00-\u9fa5])/, function (all, head) { addNote(original); return head; });
        // 「1-1610月8日」「3-48:00」「1-162学时」：区间终点和后面的数粘在一起，终点取不超过 30 的那一截
        s = s.replace(/(^|[^\u4e00-\u9fa50-9\-]|[第周单双])([0-9]{1,2}) *([-~\u2010-\u2015]|至|到) *([0-9]{2,4})(?=(学时|课时|学分|月[0-9]|:[0-5][0-9](?![0-9])))/g, function (all, head, a, dash, tail, unit) {
            if (+tail <= 30) return all;
            var most = /^月/.test(unit) ? 12 : unit.charAt(0) === ':' ? 23 : 99;   // 后一截是月份、钟点时有上限
            for (var n = 2; n > 0; n--) {
                var end = +tail.slice(0, n);
                if (tail.length > n && end <= 30 && end > +a && +tail.slice(n) <= most && tail.charAt(n) !== '0') return head + a + dash + tail.slice(0, n) + ' ' + tail.slice(n);
            }
            return all;
        });
        // 「实验1:【3周】」「(1)[3-8周]」：括号前的编号
        s = s.replace(/^星期 *[1-7] *: *(?=[(\[\u3010])/, function () { addNote(original); return ''; })
            .replace(/^(?:(?![周单双第至到])[\u4e00-\u9fa5])+[0-9]{1,2} *: *[(\[\u3010]([0-9]+)[)\]\u3011](?= *(?:$|[(\[\u3010]|(?![单双周节班组人次])[\u4e00-\u9fa5]))/, function (all, n) { addNote(original); return n + '周 '; })   // 「实训3:(3)」
            .replace(/^(?:(?![周单双第至到])[\u4e00-\u9fa5])+[0-9]{1,2} *: *[(\[\u3010]([0-9 ,;\/\u3001\-~\u2010-\u2015第周单双至到]*[0-9] *(?:周|[\-~\u2010-\u2015至到])[0-9 ,;\/\u3001\-~\u2010-\u2015第周单双至到]*)[)\]\u3011](?! *[(\[\u3010]? *[单双周](?![\u4e00-\u9fa5]))/, function (all, body) { addNote(original); return body.replace(/([0-9]) +周/g, '$1周').replace(/([单双])$/, '$1周') + (/周|[单双]$/.test(body) ? ' ' : '周 '); })
            .replace(/^((?:(?![周单双第至到])[\u4e00-\u9fa5])+)[0-9]{1,2} *: *(?=[(\[\u3010])/, function (all, word) { addNote(original); return word + ' '; })
            .replace(/^\([0-9]+\) *(?=[(\[\u3010][^()\[\]\u3010\u3011]*(?:周|[0-9] *[-~\u2010-\u2015至到]))/, function () { addNote(original); return ''; });
        // 「[3周][3-4节]外教」「共8次,【4-8周,11周】(3-4节)A302」：括号里写明了「周」、后面跟着节次，去掉括号当普通周次
        s = s.replace(/[(\[\u3010]([^()\[\]\u3010\u3011]*[0-9] *周[^()\[\]\u3010\u3011]*)[)\]\u3011](?= *(?:[(\[\u3010]|第)[^()\[\]\u3010\u3011]{0,12}节)/g, function (all, body, at) {
            if (/[^0-9 ,;\/\u3001\-~\u2010-\u2015第周单双至到]/.test(body)) return all;
            addNote(original);
            return (at ? ',' : '') + body.replace(/([0-9]) +周/g, '$1周');
        });
        // 「第4-7周[01-02节]教3-101」：夹在中间的节次先换成空格，免得前后两段粘在一起
        s = s.replace(/[(\[\u3010](?:第 *)?[0-9]+(?:(?:[\-~\u2010-\u2015,\u3001]|至|到) *(?:第 *)?[0-9]+)* *节[)\]\u3011]/g, function (all, at, whole) {
            var left = whole.slice(0, at);
            var right = whole.slice(at + all.length);
            if (!/[0-9]/.test(left)) return all;
            addNote(original);
            if (/[0-9周)\]\u3011\/] *[单双]$/.test(left) && right) return '周 ';
            if (/^ *[0-9]/.test(right)) return ',';
            return !right ? '' : /^ *[(\[\u3010]? *[单双](?![\u4e00-\u9fa5])/.test(right) ? '' : ' ';
        });
        // 「[4-8]S101」「理论：【第1周,第3-11周】(1)外教」：整组周次写在开头的括号里，后面没有别的周次，都是说明
        var group = /^((?:(?![单双0-9])[^()\[\]\u3010\u3011:])*(?:[0-9]{0,2} *: *)?)?[(\[\u3010]((?:[0-9 ,;\/\u3001\-~\u2010-\u2015第周单双至到]|\([单双]周?\))*)[)\]\u3011](.*)$/.exec(s);
        if (group && /[0-9]/.test(group[2]) && (/[^ ]/.test(group[1] || '') || group[3])) {
            var rest = group[3].replace(/(?:[01]?[0-9]|2[0-3]):[0-5][0-9](?: *(?:[-~\u2010-\u2015]|至|到) *(?:[01]?[0-9]|2[0-3]):[0-5][0-9])?/g, '').replace(/(?:第 *)?[0-9]+(?:[\-~,\u3001][0-9]+)* *节/g, '');
            var WORD = /^[单双](?=[\u4e00-\u9fa5])(?!周|双)/;
            // 括号外还有像周次的数（「(1-8周),10,12」）：不能只取括号里的
            var loose = rest.replace(/^[ ,]*\([0-9]+\)/, '').replace(/[0-9]{1,2}月[0-9]{1,2}[日号]?/g, '').replace(/[A-Za-z]+[0-9]+(?:-[0-9]+)?|[0-9]+-[0-9]{3,}|[0-9]{3,}|[0-9]+ *(?:号|楼|层|班|组|人|次|级|栋|幢|座|室|学时|课时|学分|小时)|(?:教|楼|房|室|班|组|第)[0-9]+(?![0-9]|[ ,\u3001]*[0-9])/g, '');
            var many = /[0-9] *(?:[^0-9 ]|[ ]+[0-9])/.test(group[2]);
            if (!/(?:^|[^0-9:\-])(?:[1-9]|[12][0-9]|30)(?![0-9:\-])/.test(loose) && !/^ *,? *第[0-9]/.test(rest) && (/: *$/.test(group[1] || ':') || many || /周/.test(group[2])) && !/^ *(?:[单双周节班组人次楼号]|学时|学分|[(\[\u3010] *(?:[单双]|周))/.test(rest.replace(WORD, '')) && !/周|[单双]|[0-9] *(?:[-~\u2010-\u2015]|至|到) *[0-9]{1,2}(?![0-9])/.test(rest.replace(WORD, '')) && (many || /[0-9] *周/.test(group[2]) || !/[0-9]/.test(rest))) {
                addNote(original);
                s = group[2];
            }
        }

        // 「双语」不是双周；「1-8周单次」就是单周
        s = s.replace(/(?:批次|课次|次数) *:? *[0-9]+(?:-[0-9]+)?(?![0-9\-]| *周)|[0-9]+ *次 *\/ *[0-9]* *周/g, function () { addNote(original); return ' '; });
        s = s.replace(/双语(?:教学|授课|课)?/g, function (all) { addNote(all); return ' '; })
            .replace(/([单双] *[)\]\u3011])次(?!课)/g, '$1 ').replace(/([0-9周)\/] *[单双])次(?!课)/g, '$1周').replace(/([单双]周? *[0-9]+ *(?:[-~\u2010-\u2015]|至|到) *[0-9]+) *次(?!课)/g, function (all, seg) { addNote(all); return seg + '周'; });
        // 「9-16周 第8周报到」「9-16周 实习2周」：说明里提到的周数，不是上课周次
        s = s.replace(/(周[^0-9]{0,4})(?:第 *)?[0-9]+ *周(?=考试|报到|报名|答辩|结课|交作业|考核|测验|汇报)/g, function (all, head) { addNote(original); return head; })
            .replace(/([0-9]-[0-9]+周[ ,(\u3001;]*)(?:实习|实训|实践|集中|见习)[0-9]+周/g, function (all, head) { addNote(original); return head; });
        // 别处写了「N周」时，「1-2次」「17、18次」是次数
        if (/[0-9]\)?周/.test(s)) {
            s = s.replace(/(^|[^0-9周\-])(?:第 *)?[0-9]+(?: *(?:[-~\u2010-\u2015\u3001]|至|到) *[0-9]+)+ *次(?!课)/g, function (all, head) { addNote(original); return head + ' '; });
        }
        // 「(1)双2-5周」：开头单独一个数字的括号是教学班序号
        s = s.replace(/^\([0-9]+\) *(?=\(?[单双])/, function () { addNote(original); return ''; });
        // 整串没写「周」：「第4次」「1,3,5次」的数就是周次；只写「4次」分不清是第 4 周还是共 4 次，不猜
        if (!/周/.test(s) && !/[共总计每]/.test(s)) {
            s = s.replace(/(第 *[0-9]+(?: *[,\u3001] *(?:第 *)?[0-9]+)*|[0-9]+(?: *[,\u3001] *(?:第 *)?[0-9]+)+) *次(?!课)/g, function (all, list) { addNote(all); return list + '周'; });
        }

        // 钟点、日期、「实验2:」这类编号不是周次；「单数周」「奇数周」就是单周
        // 「星期3」是星期；「实验1:11-21周」冒号前是编号，要赶在认钟点之前去掉
        s = s.replace(/每? *星期 *[1-7](?![0-9\-]) *:?/g, function () { addNote(original); return ' '; })
            .replace(/([\u4e00-\u9fa5])[0-9]+ *:(?![0-5][0-9](?![0-9]| *(?:[-~\u2010-\u2015]|至|到|周|,|\u3001)))(?= *\(?[单双]?周?\)? *(?:第 *)?[0-9])/g, function (all, ch) { return /[第周单双至到午晚早间时点上下]/.test(ch) ? all : ch + ','; })
            .replace(/^((?:(?![周单双第至到])[\u4e00-\u9fa5])+)([0-9]+) *([\/,]|和|及|与) *(?=\(?[单双]?周?\)? *([0-9]+) *(?:周 *)?(?:[-~\u2010-\u2015]|至|到))/, function (all, word, no, sep, from) {
                addNote(original);
                return +no < +from && (sep === ',' || (sep !== '/' && !(/(?:实验|项目|实训)$/.test(word) && +no === 1))) ? all : word + ' ';   // 「理论2,10-11周」的 2 更像第 2 周，留着并提醒
            })
            // 「1-7周教1-101」「3-4(双)A101」「1-2周实训楼B203」：写完周次后跟着的地点编号
            .replace(/([周单双)]|[0-9] *(?:[-~\u2010-\u2015]|至|到) *(?:第 *)?[0-9]{1,2}(?= *[\u4e00-\u9fa5]))( *(?:(?![周单双第至到])[\u4e00-\u9fa5]){0,8}?) *(?:[A-Za-z]+[0-9]+(?:-[0-9]+)?|[0-9]{1,2}-[0-9]{3,}|[0-9]{3,})(?![0-9A-Za-z\-:]| *[周月年])/g, function (all, mark, word) { addNote(original); return mark + word + ' '; })
            // 「1-5周单缺勤扣分」：周次后面的单双，后面是已知的说明词才算标记（「单摆实验」「双缝干涉」「双导师」都不是单双周）
            .replace(/([0-9周)] *\/? *[单双])(?= *(?:缺勤|除尘|拆除|不排考试|休息[室区]|可调课|全部|停车|不含|星期|周[一二三四五六日天]|教(?=[ 0-9]|$)|综合楼|实训楼|实验楼|机房|教室|空调|上课|授课|讲课|讲授|线上|线下|实验|理论|实践|上机|讨论|见习|实训|合班|腾讯会议))/g, '$1周').replace(/([0-9周)] *\/? *[单双])(?=\()/g, '$1周');
        s = s.replace(/(节) *(?=(?:[01]?[0-9]|2[0-3]):[0-5][0-9])/g, '$1 ');
        s = s.replace(/(^|[^0-9\-])(?:[01]?[0-9]|2[0-3]):[0-5][0-9](?::[0-5][0-9])?(?![0-9]| *周)(?: *(?:[-~\u2013\u2014]|至|到) *(?:[01]?[0-9]|2[0-3]):[0-5][0-9](?::[0-5][0-9])?)?/g, '$1 ')
            .replace(/(?:[0-9]{4}年)?[0-9]{1,2}月[0-9]{1,2}[日号]?/g, function (all) { addNote(all); return ' '; })
            .replace(/([单双])[数号](?=周|[ ,\u3001;)\]\u3011]|$)/g, '$1').replace(/奇数?(?=周|[ ,)\]]|$)/g, '单').replace(/偶数?(?=周|[ ,)\]]|$)/g, '双')
            .replace(/([单双])周? *: */g, '$1#')   // 「双周:2-8,10-16」管到下一个标记，后面再展开
            .replace(/([0-9周)]) *\/ *([单双]周?)(?=[ ,;\u3001]|$)/g, '$1$2')   // 「1-8周/单 9-16周」
            .replace(/(^|[^0-9\-~\/\u2013\u2014至到])(?:0?[1-9]|1[0-2])\/(?:[12][0-9]|3[01]|0?[1-9]) *(?:[-~\u2013\u2014]|至|到) *(?:0?[1-9]|1[0-2])\/(?:[12][0-9]|3[01]|0?[1-9])(?![0-9\-~\/\u2013\u2014至到])/g, '$1 ')   // 日期
            .replace(/(^|[ ,周(])[0-9]+ *\/ *(?:周|[0-9]+ *(?:学时|课时))/g, '$1 ')
            .replace(/^[0-9]+[).] *(?=.*周)/, '')
            .replace(/(^|[ ,(\u3001;])[1一]周 *[0-9]+(?:[,\u3001\-][0-9]+)* *次/g, '$1 ')
            .replace(/[0-9]+(?:-[0-9]+)?(?: +[0-9]+(?:-[0-9]+)?)+ *节/g, function (all) { return all.replace(/ +(?=[0-9])/g, ','); })
            .replace(/(^|[ ,(\u3001;)])周[1-7](?![0-9\-]| *(?:周|学时|课时|学分|节|次|班|组|人|号|楼|个|位|小时|分钟))/g, function (all, head, at, whole) { return head === ' ' && /(?:^|[^0-9\-~\u2010-\u2015至到])[0-9]+ *$/.test(whole.slice(0, at)) ? all : head + ' '; })
            .replace(/([房室楼]) *[0-9]+(?! *(?:[-~\u2010-\u2015]|至|到|周))(?= *(?:[ ,\u3001;]|$))/g, function (all, ch) { addNote(all); return ch + ' '; })   // 「机房3,8-11周」
            .replace(/(^|[ ,\u3001;])([\u4e00-\u9fa5]*(?:教|英语|体育|数学|物理|实验)) *[0-9]+(?:-[0-9]+)?(?= +第?[0-9]+(?:[-~]|至|到)|$)/g, function (all, head, word) { var no = /([0-9]+)-([0-9]+)/.exec(all); if (/[周单双第]/.test(word) || (no && no[2] - no[1] > 1)) return all; addNote(original); return head; })
            .replace(/节次 *:? *[0-9]+(?:-[0-9]+)?(?: *节)?/g, ' ')
            .replace(/\( *周 *\)/g, '周');

        s = s.replace(/[\[\u3010{\u3014]/g, '(').replace(/[\]\u3011}\u3015]/g, ')')
            .replace(/[\u3001;:\/\\|\u3002]|和|及|与/g, ',')
            .replace(/([改换移报])到(?! *(?:第|[0-9]))/g, '$1 ')
            .replace(/ *(?:[-~\u2010-\u2015\u2212\uFE63\u301C\u223C\u2026\u2192]|至|到)+ */g, '-')
            .replace(/每周[一二两三四五六]次/g, ' ')
            .replace(/每(?=(?:星期|周|礼拜)[一二三四五六日天])/g, ' ')
            .replace(/(?:星期|周|礼拜)[一二三四五六日天]/g, ' ')
            .replace(/每周 *[0-9]+(?:[,\-][0-9]+)* *(?:次课|次|小节|节课|节|学时|课时)/g, ' ')
            .replace(/每(?=[单双]周)/g, ' ')
            .replace(/教学周|周次|周数|连续周|全周|每周/g, function (w, at, all) { return /[0-9)]\s*$/.test(all.slice(0, at)) ? '周' : ' '; })
            .replace(/([0-9]) *第 *(?=[0-9])/g, '$1,').replace(/周 +第 *(?=[0-9])/g, '周,')   // 「2-8第3-4节」「5-11周 第14」
            .replace(/第 */g, '')
            // 「1-16周A101」：周次写完后跟着的教室号、班号；「1-8周B9-16周」分不清，不动
            .replace(/(周[()单双周]* *|^|[ ,]|[0-9]-[0-9]{1,2}(?=[A-Za-z]+[0-9](?:[0-9]|-[0-9])))([A-Za-z]+[0-9]+(?:-[0-9]+)?)(?![0-9A-Za-z\-]| *周)/g, function (all, zhou, code) { addNote(code); return zhou + ' '; })
            // 混进来的节次、总数、学时：从带单位的那个数往前，连着的递增数都算
            .replace(/(^|[^设])(?:总共|总计|合计|共计|共|总|计) *[0-9]+(?![0-9\-]) *(?:周|次课|次|学时|课时|学分|节课|节|讲)?/g, '$1 ')
            .replace(/[0-9]+(?:-[0-9]+)*(?: *, *[0-9]+(?:-[0-9]+)*)* *(?:大节|小节|节|学时|课时|学分|次|班|组|人|小时|分钟|号楼|个班|位老师|批|(?:楼|级|届)(?=[ ,()]|$))(?:,?周)?/g, function (all, at, whole) {
                var parts = all.replace(/[^0-9]*$/, '').split(/ *, */);
                var i = parts.length - 1;
                // 「6-9次」不会是总次数，留着当周次，「次」字进 note 提醒
                if (/次/.test(all) && parts[i].indexOf('-') >= 0 && !(parts.length === 1 && /周 *$/.test(whole.slice(0, at)))) return all;
                var next = parseInt(parts[i], 10);
                while (i > 0 && /[节班组楼级]/.test(all)) {
                    var nums = parts[i - 1].split('-');
                    if (nums.length > 1 && !/节/.test(all)) break;
                    if (parseInt(nums[nums.length - 1], 10) >= next) break;
                    next = parseInt(nums[0], 10);
                    i--;
                }
                // 「1-8,9-10节」：整串没写「周」又收光了，留下前面的段并提醒
                if (!i && parts.length > 1 && /节/.test(all) && !/[0-9]周|周 *[0-9]/.test(whole)) { i = parts.length - 1; addNote(original); }
                return i ? parts.slice(0, i).join(',') + ',' : ' ';
            });

        s = s.replace(/([单双])#([^单双]*)/g, function (all, mark, rest) {
            return /^\(/.test(rest) ? mark + rest : rest.replace(/(^|[ ,])(?=[0-9])/g, '$1' + mark);
        });

        // 括号由里到外拆：自成一段的数字是周次；跟在周次后面的数字是教学班序号；说明文字只取其中的单双
        var inner = /\(([^()]*)\)/;
        var m;
        function bareOf(text) {
            while (inner.test(text)) text = text.replace(inner, '');
            return !/[0-9]/.test(text);
        }
        // 「理论(1-8) 实验(9-16)」「张三(1-8周),李四(9周)」：每组括号前各有说明，都是周次
        if (bareOf(s) && /[\u4e00-\u9fa5]\([0-9][^()]*\)[ ,]*[\u4e00-\u9fa5]+\([0-9]/.test(s) && !/[单双]周?\(/.test(s)) {
            addNote(original);
            s = s.replace(/[\u4e00-\u9fa5]+\(([0-9][^()]*)\)/g, ',$1,');
        }
        // 「(2-3)(1)」「[4-9,13-20](1)」：跟在一组周次后面、单独一个数字的括号是教学班序号
        s = s.replace(/([0-9]-[0-9][^()]*\)) *\([0-9]+\)(?= *(?:$|[(,]))/g, function (all, head) { addNote(original); return head; });
        var bare = bareOf(s);   // 括号外面没有数字时，括号里的就是周次：「(2-10周)理论」
        if (bare) s = s.replace(/(-[0-9]+|周)\) *\((?=[0-9])/g, '$1),(');   // 「(1-8)(9-16)周」
        // 「9-16周8周」：后一个正好是前面的周数，是总数
        s = s.replace(/([0-9]+)-([0-9]+)周([0-9]+)周/g, function (all, a, b, n) {
            if (b - a + 1 !== +n) return all;
            addNote(n + '周');
            return a + '-' + b + '周';
        });
        while ((m = inner.exec(s)) !== null) {
            var before = s.slice(0, m.index).replace(/ +$/, '');
            var after = s.slice(m.index + m[0].length).replace(/^ +/, '');
            var body = m[1].replace(/^[ ,]+|[ ,]+$/g, '');
            var marks = body.match(/单双周?|双单周?|[单双]周|(?:^|[ ,])[单双](?=[ ,]|$)/g);
            // 「(1),9-16周」「9-16周,(1)」：别处写了「周」，单独一个数字的是教学班序号
            if (/^[0-9]+$/.test(body) && /[0-9]\)?周/.test(before + ',' + after) && !/^周/.test(after) && (!before || !after)) {
                addNote(m[0]);
                s = before + ',' + after;
                continue;
            }
            var alone = (!before || /[,(]$/.test(before)) && (!after || bare || /^(?:[,)(周]|[单双])/.test(after));
            if (bare && !/[0-9]/.test(before) && /[0-9]周/.test(body)) alone = true;
            if (bare && /-/.test(body) && /[单双]周?$/.test(before)) alone = true;   // 「单周(1-8),双周(9-16)」
            if (bare && /^[0-9]+$/.test(body) && /^\([0-9]+-/.test(after)) alone = false;   // 「(1)(2-16周)」
            var put;
            // 括号里是一段周次：自带单双；前面是单双标记；或三周以上、与相邻的周次不重叠（「1-5周(7-9)」）
            var span = /^([0-9]+)-([0-9]+)$/.exec(body);
            var near = /([0-9]+)周?$/.exec(before);
            var next = /^周?([0-9]+)-/.exec(after);
            var long = span && span[2] - span[1] > 1;
            if (/^(?:[单双]周?)?[0-9]+-[0-9]+周?(?:[单双]周?)?$/.test(body) && (!span || (/(?:^|[ ,])[单双]周?$/.test(before)) ||
                (long && ((near && +span[1] > +near[1]) || (!before && next && +span[2] < +next[1]))))) {
                s = (/[单双]周?$/.test(before) && !/[0-9周][单双]周?$/.test(before) ? before : before + ',') + body + ',' + after.replace(/^周/, '');
                continue;
            }
            if (long && !alone) addNote(m[0]);
            if (/^[0-9 ,\-单双周]*$/.test(body) && /[0-9]/.test(body) && (alone || (/[单双]/.test(body) && !/[0-9]/.test(before + after)))) put = body;
            else if (!body) put = '';
            else if (/^[0-9]+-[0-9]+周$/.test(body)) put = ',' + body + ',';   // 「1-8周 (10-16周)」
            else if (body === '周') put = '周';
            else {
                put = marks && !/[0-9]周/.test(body) ? marks.join('').replace(/[^单双]/g, '') + '周' : '';
                if (/^-|-$/.test(body) || !/^[0-9 ,\-单双周]*$/.test(body) || /周/.test(body.replace(/[单双]+周/g, ''))) addNote(m[0]);
            }
            s = s.slice(0, m.index) + put + (/[0-9]$/.test(before) && !put && /^[0-9]/.test(after) ? ',' : '') + s.slice(m.index + m[0].length);
        }
        s = s.replace(/[()]/g, ',').replace(/([0-9]) +周/g, '$1周').replace(/ +/g, ' ').replace(/ *, */g, ',').replace(/-+/g, '-').replace(/周+/g, '周')
            .replace(/([0-9])周-/g, '$1-').replace(/([0-9])-+(?=[^0-9]|$)/g, '$1');

        // 切成记号：R 区间、M 单双、S 空格、C 逗号、X 丢掉的段
        var items = [];
        var pieces = s.split(/([ ,])/);
        for (var p = 0; p < pieces.length; p++) {
            var piece = pieces[p];
            if (!piece) continue;
            if (piece === ' ' || piece === ',') { items.push({ k: piece === ' ' ? 'S' : 'C' }); continue; }
            // 会改变周次含义的字、数字贴着字母：这一段读不准
            var broken = /前|后|末|起|始|隔|约|或|每(?!次)/.test(piece) || /[0-9][A-Za-z]|[A-Za-z][0-9]/.test(piece);
            var found = [];
            var glued = false;   // 数字前面紧贴着说明文字
            var re = /([0-9]+)(?:-([0-9]+))?(周)?|([单双]+)(?:周|(?=[0-9]|$|[^\u4e00-\u9fa5]|理论|实验|实践|上机|上课|讲课|讲授|授课|上|线上|线下|机房|教室|讨论|见习|实训|合班))|([^0-9单双]+|[单双])/g;
            var t;
            while (!broken && (t = re.exec(piece)) !== null) {
                if (t[1]) {
                    var a = parseInt(t[1], 10);
                    var b = t[2] ? parseInt(t[2], 10) : a;
                    if (a < 1 || b < a || b > 60) broken = true;
                    found.push({ k: 'R', a: a, b: b, zhou: !!t[3], mark: 0, glued: glued });
                    glued = false;
                } else if (t[4]) {
                    found.push({ k: 'M', v: (t[4].indexOf('单') >= 0 ? 1 : 0) | (t[4].indexOf('双') >= 0 ? 2 : 0) });
                } else if (t[5] !== '周') {
                    addNote(t[5]);
                    glued = true;
                }
            }
            if (broken) {
                out.lost.push(piece);
                items.push({ k: 'X' });
                // 管整串的末尾标记不跟着坏段丢
                if (p === pieces.length - 1 && found.length && found[found.length - 1].k === 'M') items.push(found[found.length - 1]);
            } else {
                items = items.concat(found);
            }
        }

        // 「9-16周 机房3」「9-16周实验2」：写完周次后贴着文字的单个数字是编号；「1-8周理论9,10周」是列举，留着
        var written = false;
        var marked = false;
        var top = 0;
        items = items.filter(function (x, at) {
            if (x.k !== 'R') return true;
            var more = items[at + 1] && /[SC]/.test(items[at + 1].k) && items[at + 2] && items[at + 2].k === 'R' && !items[at + 2].glued;
            // 「5-16周 1」：写完周次后只隔空格的零散数字；比前面的周次都大时像是漏写了「周」，留着并提醒
            if (written && !x.zhou && x.b < top) addNote(original);
            var loose = items[at - 1] && items[at - 1].k === 'S' && !(items[at + 1] && items[at + 1].k === 'M');
            if (x.a <= top && x.glued && more && items[at + 2].b > items[at + 2].a) more = false;   // 「10-14周实验1、14-22」
            if ((written || (x.glued && marked)) && (x.glued || loose) && !x.zhou && x.a === x.b && !more) {
                addNote(original);
                if (x.glued || x.a <= top) return false;
            }
            top = Math.max(top, x.b);
            written = written || x.zhou;
            marked = marked || !!(items[at + 1] && items[at + 1].k === 'M');   // 「3-7(单)实验2」
            return true;
        });

        var ranges = items.filter(function (x) { return x.k === 'R'; });
        if (!ranges.length) { out.error = 'bad'; return out; }
        var last = items.lastIndexOf(ranges[ranges.length - 1]);
        var tail = 0;
        for (var i = 0; i < items.length; i++) {
            if (items[i].k !== 'M') continue;
            var v = items[i].v;
            if (i > last) {
                // 「单1-8周(双) 16-9周」：前一段已有不同标记、后面又是读不出的段，这个标记属于那一段，跟着丢
                var lost = items[i + 1] && items[i + 1].k === 'S' ? items[i + 2] : items[i + 1];
                var own = ranges[ranges.length - 1].mark;
                if (!(own && own !== v && lost && lost.k === 'X')) tail |= v;
                continue;
            }
            var left = items[i - 1];
            var right = items[i + 1];
            var far = right && right.k === 'S' ? items[i + 2] : right;
            var prev = left && left.k === 'S' && !(right && right.k === 'R') ? items[i - 2] : left;
            // 「3-7/单,9-10周」：标记自成一段，归前一段，前面没有才归后一段
            if (left && left.k === 'C' && far && far.k === 'C') prev = items[i - 2];
            prev = prev && prev.k === 'R' ? prev : null;
            if (!left && far && far.k === 'C') far = items[items.indexOf(far) + 1];
            var next = far && far.k === 'R' ? far : null;
            if (prev && (!prev.mark || prev.mark === v)) prev.mark = v;
            else if (next) next.mark |= v;
            else if (prev && !(far && far.k === 'X')) prev.mark |= v;
            // 剩下的情况：标记属于读不出的那一段，跟着丢
        }
        if (tail) {
            var k = ranges.length - 1;
            var open = !ranges[k].mark && !tailLast;
            ranges[k].mark |= tail;
            for (k--; open && k >= 0 && !ranges[k].mark && !ranges[k].zhou; k--) ranges[k].mark = tail;
        }

        var seen = {};
        ranges.forEach(function (r) {
            if (r.mark === 3) out.both = true;
            for (var w = r.a; w <= r.b; w++) {
                if (r.a !== r.b && ((r.mark === 1 && w % 2 === 0) || (r.mark === 2 && w % 2 === 1))) continue;
                if (w > 30) { out.over++; continue; }
                if (!seen[w]) { seen[w] = true; out.weeks.push(w); }
            }
        });
        out.weeks.sort(function (x, y) { return x - y; });
        if (!out.weeks.length) out.error = out.over ? 'over' : 'bad';
        else if (!plain && !out.note) out.note = original;
        return out;
    }
    // ==== 周次解析结束 ====

    // 本校口径（与 1.0.0 一致）：纯数字括号是教学班序号。括号外面还有数字时去掉它；整条只有它就不导入；
    // 其余情况（如「(1)实验」）交给 weeksOf 判断。
    function weeksIn(source) {
        var text = clean(source);
        var serial = /[（(]\s*\d{1,3}\s*[)）]/g;
        if (/^([（(]\s*\d{1,3}\s*[)）]\s*)+$/.test(text)) {
            stats.serial++;
            stats.serialOnly++;
            return { weeks: [], error: 'empty', lost: [], note: '', over: 0, both: false };
        }
        var bare = text.replace(serial, ' ');
        if (/\d/.test(bare)) {
            stats.serial += (text.match(serial) || []).length;
            text = bare;
        }
        return weeksOf(text, true);
    }

    // 周次里写了几处单 / 双（「单双周」另计；「双语」这类词不算）
    function parityMarks(source) {
        var found = clean(source).replace(/单\s*周?\s*[、,，\/和及]?\s*双|双\s*周?\s*[、,，\/和及]?\s*单/g, '')
            .match(/[单双](?=周|[)）\]】\s,，、;；\/]|$|\d)/g);
        return found ? found.length : 0;
    }

    // 节次文本 → 连续段数组 [{start, end}]。"01-02节"、"03-04-05节"、"0102节"、"9,10节" 都认；
    // 两个数用 '-' 连是区间，三个及以上是逐节列出（"01-02-05-06" 拆成 1-2 和 5-6）。
    // 认不出返回 null —— 调用方回落这一行的节次标签或计数进 warnings，不许静默丢课。
    function periodsIn(source) {
        var body = clean(clean(source).replace(/[第节（）()]/g, ' ').replace(/[–—－−~～至到]/g, '-')
            .replace(/\s*([-,，、])\s*/g, '$1'));
        if (!body) return null;
        var found = [];
        function note(value) {
            if (value >= 1 && value <= MAX_PERIOD) found.push(value);
        }
        var segments = body.split(/[,，、 ]/);
        for (var i = 0; i < segments.length; i++) {
            var segment = segments[i];
            if (!segment) continue;
            if (/^\d+$/.test(segment)) {
                // 四位以上且偶数个数字是「两位一节」连着写（0102 = 1-2 节），否则当一节读
                if (segment.length >= 4 && segment.length % 2 === 0) {
                    for (var k = 0; k < segment.length; k += 2) {
                        note(parseInt(segment.substring(k, k + 2), 10));
                    }
                } else {
                    note(parseInt(segment, 10));
                }
                continue;
            }
            if (!/^\d{1,3}(-\d{1,3})+$/.test(segment)) return null;
            var nums = segment.split('-');
            if (nums.length === 2) {
                var a = parseInt(nums[0], 10);
                var b = parseInt(nums[1], 10);
                for (var v = Math.min(a, b); v <= Math.max(a, b) && v <= MAX_PERIOD; v++) note(v);
                continue;
            }
            for (var n = 0; n < nums.length; n++) note(parseInt(nums[n], 10));
        }
        var sorted = uniqueSorted(found);
        var out = [];
        for (var s = 0; s < sorted.length; s++) {
            if (out.length && sorted[s] === out[out.length - 1].end + 1) out[out.length - 1].end = sorted[s];
            else out.push({ start: sorted[s], end: sorted[s] });
        }
        return out.length ? out : null;
    }

    // 周次集合 → 极大段（手册 §4.1）：步长 1 视作每周，步长 2 视作单/双周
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

    var DAY_CHARS = '一二三四五六日天';

    function dayOfLabel(value) {
        var m = /(?:星期|周|礼拜)\s*([一二三四五六日天1-7])/.exec(clean(value));
        if (!m) return 0;
        var at = DAY_CHARS.indexOf(m[1]);
        if (at >= 0) return m[1] === '天' ? 7 : at + 1;
        return parseInt(m[1], 10);
    }

    function termNameFromCode(code) {
        var m = /^(\d{4})-(\d{4})-(\d)$/.exec(clean(code));
        if (!m) return '';
        if (m[3] === '1') return m[1] + '-' + m[2] + '学年第一学期';
        if (m[3] === '2') return m[1] + '-' + m[2] + '学年第二学期';
        if (m[3] === '3') return m[1] + '-' + m[2] + '学年第三学期';
        return m[1] + '-' + m[2] + '学年第' + m[3] + '学期';
    }

    // 星期表头：找「没有课程内容、且有 ≥4 个星期标签」的那一行，按它的列号取每天那一列。
    // 上游把「第几个格子」直接当星期几，课表首列是节次列时整张表会错一天。
    function colOf(cell, index) {
        return cell.col === undefined ? index : cell.col;
    }

    function widthOf(row) {
        var width = 0;
        for (var i = 0; i < row.length; i++) {
            width = Math.max(width, colOf(row[i], i) + (row[i].span || 1));
        }
        return width;
    }

    function hasCourse(cell) {
        return !!(cell.parts && cell.parts.length);
    }

    var dayColumns = [-1, -1, -1, -1, -1, -1, -1];
    var headerRow = -1;
    var bestLabels = 0;
    for (var r = 0; r < rows.length; r++) {
        var found = [-1, -1, -1, -1, -1, -1, -1];
        var labels = 0;
        for (var c = 0; c < rows[r].length; c++) {
            var day = dayOfLabel(rows[r][c].text);
            if (day >= 1 && day <= 7 && found[day - 1] < 0) {
                found[day - 1] = colOf(rows[r][c], c);
                labels++;
            }
        }
        if (rows[r].some(hasCourse) || labels < 4) continue;
        if (labels > bestLabels) {
            bestLabels = labels;
            headerRow = r;
            dayColumns = found;
        }
    }
    var columnFallback = bestLabels < 4;
    var headerWidth = columnFallback ? 0 : widthOf(rows[headerRow]);
    // 表头里从左到右依次是星期几
    var headerDays = [1, 2, 3, 4, 5, 6, 7].filter(function (d) { return dayColumns[d - 1] >= 0; })
        .sort(function (a, b) { return dayColumns[a - 1] - dayColumns[b - 1]; });

    // 这一行里星期一到星期日各是哪个格子（下标 0-6，没有的是 undefined）
    function dayCells(row) {
        var out = [];
        var width = widthOf(row);
        var slots = row.filter(function (cell) { return cell.slot; });
        var shifted = !columnFallback && width !== headerWidth;
        if (shifted && row.some(hasCourse)) stats.shifted = true;
        // 放课的格子正好和表头的星期一样多：按先后对应，不受合并单元格和多余空格子影响
        if (!columnFallback && slots.length === headerDays.length) {
            for (var i = 0; i < slots.length; i++) out[headerDays[i] - 1] = slots[i];
            return out;
        }
        for (var d = 1; d <= 7; d++) {
            var want = columnFallback || (shifted && width >= 7) ? (width > 7 ? width - 7 : 0) + d - 1 : dayColumns[d - 1];
            for (var c = 0; c < row.length; c++) {
                if (colOf(row[c], c) === want) out[d - 1] = row[c];
            }
        }
        return out;
    }

    // 这一行的「节次」标签（强智是行首那一列，如「第1-2节」）。有的明细只写周次不写节次
    //（上游注释里的 "12-15(周)" 就是这种），那一行的标签就是它的回落值；不回落的话
    // 上游会把这些课整块丢掉。
    function rowPeriodsOf(row, days) {
        for (var c = 0; c < row.length; c++) {
            if (days.indexOf(row[c]) >= 0) continue;
            var got = periodsIn(row[c].text);
            if (got) return got;
        }
        return null;
    }

    var order = [];
    var byCourse = {};

    for (var ri = 0; ri < rows.length; ri++) {
        if (ri === headerRow) continue;
        var row = rows[ri];
        var days = dayCells(row);
        var rowPeriods = rowPeriodsOf(row, days);
        for (var d = 1; d <= 7; d++) {
            if (!days[d - 1]) continue;
            if (days[d - 1].more) stats.more = true;
            var parts = days[d - 1].parts || [];
            for (var p = 0; p < parts.length; p++) {
                // 字符串是 1.0.0 的形状（整格 HTML，旧用例在用）
                var blocks = typeof parts[p] === 'string' ? parts[p].split(DASHES) : [parts[p]];
                for (var b = 0; b < blocks.length; b++) {
                    var name;
                    var fonts;
                    if (typeof blocks[b] === 'string') {
                        if (plainText(blocks[b]) === '') continue;
                        name = nameOf(blocks[b]);
                        fonts = fontsOf(blocks[b]);
                    } else {
                        fonts = blocks[b].fonts || [];
                        name = clean(blocks[b].name) || courseTitle(fonts);
                    }
                    if (!name) {
                        stats.noName++;
                        continue;
                    }
                    var teachers = labelTexts(fonts, TEACHER_TITLE, TEACHER_LABEL);
                    var rooms = labelTexts(fonts, ROOM_TITLE, ROOM_LABEL);
                    var specs = specsOf(fonts);
                    if (!specs.length) {
                        stats.noSpec++;
                        noteSample(name);
                        continue;
                    }
                    var key = name + KEY_SEP + teachers.join(',');
                    var failed = [];
                    var kept = 0;
                    for (var s = 0; s < specs.length; s++) {
                        var parsed = weeksIn(specs[s].weeks);
                        var spans = periodsIn(specs[s].periods);
                        if (!spans && rowPeriods) {
                            spans = rowPeriods;
                            stats.rowFallback++;
                        }
                        if (parsed.error || !spans) {
                            var kinds = { except: 'except', over: 'overWeeks', empty: 'noWeeks', bad: 'noWeeks' };
                            failed.push({
                                kind: kinds[parsed.error] || 'noPeriods',
                                text: specs[s].weeks + (parsed.error ? '' : ' ' + specs[s].periods)
                            });
                            continue;
                        }
                        kept++;
                        for (var x = 0; x < parsed.lost.length; x++) notePartial(name, parsed.lost[x]);
                        stats.parity += parityMarks(specs[s].weeks);
                        if (parsed.both) {
                            stats.bothParity++;
                            if (!stats.bothSample) stats.bothSample = clip(specs[s].weeks, 20);
                        }
                        var odd = specs[s].extra || (parsed.note ? specs[s].weeks : '');
                        if (odd) stats.noted++;
                        if (odd) noteName(stats.notes, clip(name, 8) + '「' + clip(odd, 12) + '」');
                        if (parsed.over) noteName(stats.clipped, clip(name, 8) + '「' + clip(specs[s].weeks, 12) + '」');
                        // 课程要等真产出一条安排才登记，不能留下一门「没有任何安排」的空课。
                        if (!byCourse[key]) {
                            byCourse[key] = {
                                name: name,
                                teacher: teachers.length ? teachers.join(',') : null,
                                slots: []
                            };
                            order.push(key);
                        }
                        for (var n = 0; n < spans.length; n++) {
                            byCourse[key].slots.push({
                                day: d,
                                start: spans[n].start,
                                end: spans[n].end,
                                weeks: parsed.weeks,
                                room: rooms.length ? rooms[0] : null
                            });
                        }
                    }
                    // 一条都没成：按整条跳过计；成了一部分：写明少了哪一段
                    for (var y = 0; y < failed.length; y++) {
                        if (kept) {
                            notePartial(name, failed[y].text);
                        } else {
                            stats[failed[y].kind]++;
                            noteSample(name);
                        }
                    }
                }
            }
        }
    }

    // 上游 mergeAndDistinctCourses 的两步：① 星期、地点、周次都相同的相邻（或重叠）节次接成一段；
    // ② 星期、地点、节次都相同的周次取并集。保持各条第一次出现的顺序。
    function mergeSlots(slots) {
        var sorted = slots.map(function (slot, index) {
            return {
                day: slot.day, start: slot.start, end: slot.end, weeks: slot.weeks, room: slot.room,
                index: index, group: [slot.day, slot.room || '', slot.weeks.join(',')].join('|')
            };
        });
        sorted.sort(function (a, b) {
            if (a.group !== b.group) return a.group < b.group ? -1 : 1;
            return a.start - b.start || a.index - b.index;
        });
        var joined = [];
        sorted.forEach(function (slot) {
            var last = joined[joined.length - 1];
            if (last && last.group === slot.group && slot.start <= last.end + 1) {
                if (slot.end > last.end) last.end = slot.end;
                if (slot.index < last.index) last.index = slot.index;
                return;
            }
            joined.push(slot);
        });
        joined.sort(function (a, b) { return a.index - b.index; });
        var bySpan = {};
        var out = [];
        joined.forEach(function (slot) {
            var span = [slot.day, slot.start, slot.end, slot.room || ''].join('|');
            if (bySpan[span]) {
                bySpan[span].weeks = uniqueSorted(bySpan[span].weeks.concat(slot.weeks));
                return;
            }
            bySpan[span] = slot;
            out.push(slot);
        });
        return out;
    }

    function dropDetail() {
        var detail = [];
        if (stats.noWeeks) detail.push('周次读不出 ' + stats.noWeeks + ' 条');
        if (stats.except) detail.push('写明有几周不上 ' + stats.except + ' 条');
        if (stats.overWeeks) detail.push('周次超过第 ' + MAX_WEEK + ' 周 ' + stats.overWeeks + ' 条');
        if (stats.noPeriods) detail.push('节次读不出 ' + stats.noPeriods + ' 条');
        if (stats.noName) detail.push('没有课名 ' + stats.noName + ' 条');
        if (stats.noSpec) detail.push('没写周次和节次 ' + stats.noSpec + ' 条');
        return detail.join('、');
    }

    var dropped = stats.noWeeks + stats.except + stats.overWeeks + stats.noPeriods + stats.noSpec + stats.noName;
    var sampleText = stats.samples.length ? '「' + stats.samples.join('」「') + '」' : '';

    if (order.length === 0) {
        // 一条都没解析出来时不能说「没排课」了事：写明课名和原因
        if (dropped > 0) {
            throw new Error('课表里有 ' + dropped + ' 条安排，一条都没能读出来（' + dropDetail() +
                (sampleText ? '；如' + sampleText : '') + '）。请在教务页面核对');
        }
        throw new Error(
            '本学期没有读到任何课程：可能是还没排课；如果登录已过期，请重新登录后再试'
        );
    }

    var DAY_MS = 86400000;

    function utcOf(date) {
        return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
    }

    // 教学周历：第 1 周那一行的星期一是开学日（行里没有星期一才往前回退并提醒），首列最大周次是总周数。
    // 两种情况整张不用：标题写的是别的学期；第 1 周的日期不在本学期该开学的月份。
    // 周号和日期对不上（中间跳过一周）仍采用，另外提醒。
    function calendarInfo(calendar) {
        var info = { firstDay: null, total: 0, rejected: false, noMonday: false, uneven: false };
        var list = (calendar && calendar.weeks) || [];
        var code = /^(\d{4})-(\d{4})-(\d)$/.exec(clean(term.code));
        var rows = [];
        for (var i = 0; i < list.length; i++) {
            var week = Number(list[i].week);
            var dates = [];
            var raw = list[i].dates || [];
            for (var j = 0; j < raw.length; j++) {
                var m = /^(\d{4})年(\d{1,2})月(\d{1,2})日?$/.exec(clean(raw[j]));
                if (!m) continue;
                var day = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
                if (day.getMonth() === Number(m[2]) - 1) dates.push(day);
            }
            if (week >= 1) rows.push({ week: week, dates: dates });
        }
        var reject = { firstDay: null, total: 0, rejected: true, noMonday: false };
        if (calendar && calendar.term && code && calendar.term !== clean(term.code)) return reject;

        // 第 1 周的星期一：有第 1 周那一行就按它，没有就按第一个带日期的行倒推
        var base = null;
        for (var a = 0; a < rows.length; a++) {
            if (!rows[a].dates.length || (base && rows[a].week !== 1)) continue;
            base = rows[a];
            if (rows[a].week === 1) break;
        }
        if (base) {
            var start = null;
            for (var k = 0; k < base.dates.length; k++) {
                if (base.dates[k].getDay() === 1) {
                    start = base.dates[k];
                    break;
                }
            }
            var monday = mondayOf(isoOf(start || base.dates[0]));
            var parts = monday.split('-');
            var mondayUtc = Date.UTC(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2])) -
                (base.week - 1) * 7 * DAY_MS;
            for (var r = 0; r < rows.length; r++) {
                if (!rows[r].dates.length) continue;
                var expected = mondayUtc + (rows[r].week - 1) * 7 * DAY_MS;
                var fits = false;
                for (var d = 0; d < rows[r].dates.length; d++) {
                    var offset = utcOf(rows[r].dates[d]) - expected;
                    if (offset >= -DAY_MS && offset <= 6 * DAY_MS) fits = true;
                }
                if (!fits) info.uneven = true;
            }
            if (code) {
                var head = base.week === 1 ? (start || base.dates[0]) : new Date(mondayUtc);
                var year = Number(code[3] === '1' ? code[1] : code[2]);
                var months = code[3] === '1' ? [8, 10] : (code[3] === '2' ? [1, 4] : [6, 8]);
                var month = head.getMonth() + 1;
                if (head.getFullYear() !== year || month < months[0] || month > months[1]) return reject;
            }
            if (base.week === 1) {
                info.firstDay = monday;
                info.noMonday = !start;
            }
        }
        for (var t = 0; t < rows.length; t++) {
            // 没有日期的行可能是末尾备注（「30 日前完成选课」），不算周
            if (rows[t].dates.length && rows[t].week > info.total) info.total = rows[t].week;
        }
        return info;
    }

    var maxWeek = 0;
    var maxPeriod = 0;
    var courses = [];
    for (var oi = 0; oi < order.length; oi++) {
        var item = byCourse[order[oi]];
        var blocks = [];
        var slots = mergeSlots(item.slots);
        for (var si = 0; si < slots.length; si++) {
            var slot = slots[si];
            var runs = runsOf(slot.weeks);
            for (var ru = 0; ru < runs.length; ru++) {
                blocks.push({
                    dayOfWeek: slot.day,
                    startPeriod: slot.start,
                    endPeriod: slot.end,
                    startWeek: runs[ru].start,
                    endWeek: runs[ru].end,
                    weekType: runs[ru].weekType,
                    location: slot.room
                });
                if (runs[ru].end > maxWeek) maxWeek = runs[ru].end;
                if (slot.end > maxPeriod) maxPeriod = slot.end;
            }
        }
        courses.push({ name: item.name, teacher: item.teacher, note: null, blocks: blocks });
    }

    var calendar = calendarInfo(data.calendar);
    var baseWeeks = calendar.total || DEFAULT_TOTAL_WEEKS;
    var totalWeeks = Math.min(MAX_WEEK, Math.max(baseWeeks, maxWeek));
    if (maxPeriod < PERIOD_TIMES.length) maxPeriod = PERIOD_TIMES.length;

    var termName = clean(term.name) || termNameFromCode(term.code);
    if (!termName) {
        termName = '新疆工程学院课表';
    }

    var firstDay = calendar.firstDay;
    if (!firstDay) {
        // extract.js 一定会带 now（提取时刻）；缺了就没法推算开学日，明确报错而不是瞎猜一个日期
        firstDay = mondayOf(data.now);
        if (!firstDay) {
            throw new Error('缺少提取时间，无法推算开学日期，请重新提取');
        }
    }

    // 推算/假定出来的东西逐条说清楚（手册 §4.2）：这些值在库里和真值长得一模一样，
    // 不说明用户就没有机会发现「现在第几周」是错的。
    if (data.offSchool) {
        warn('这个页面不在本校网址（xjie.edu.cn）下，请核对是不是本校课表');
    }
    if (data.weekOnly) {
        warn('只读到第 ' + data.weekOnly + ' 周的课表，其他周的课没有导入，请在教务页面把周次切到全部后重新导入');
    }
    if (calendar.rejected) {
        warn('教学周历和这个学期对不上，没有采用');
    }
    if (calendar.uneven && calendar.firstDay) {
        warn('教学周历的周号和日期有对不上的地方，开学日期仍按第 1 周的日期填写，请在「学期管理」里核对');
    }
    if (!calendar.firstDay) {
        warn('开学日期无法从教务获取，已按最近的周一（' + firstDay + '）推算，请在「学期管理」里核对');
    } else if (calendar.noMonday) {
        warn('教学周历第 1 周没有星期一的日期，开学日期按那一周的周一（' + firstDay + '）填写，请在「学期管理」里核对');
    }
    if (!clean(term.name) && !termNameFromCode(term.code)) {
        warn('没能认出学年学期，学期名暂时写作「新疆工程学院课表」，请在「学期管理」里改名');
    } else if (clean(term.source) === 'select-guessed') {
        warn('教务页面没有写明课表属于哪一学期，已按页面上当前选的（' + clean(term.code) + '）提取，请核对');
    } else if (clean(term.source) === 'text') {
        warn('学年学期是按页面上的文字认出来的（' + clean(term.code) + '），请在「学期管理」里核对');
    }
    if (!calendar.total) {
        warn('没能用教学周历确定总周数，暂按 ' + totalWeeks + ' 周填写；节次时间用的是本校固定的 ' +
            PERIOD_TIMES.length + ' 节。请在「学期管理」里核对');
    } else {
        if (calendar.total > MAX_WEEK) {
            warn('教学周历排到第 ' + calendar.total + ' 周，总周数最多记 ' + MAX_WEEK + ' 周，请在「学期管理」里核对');
        }
        warn('节次时间用的是本校固定的 ' + PERIOD_TIMES.length + ' 节，不是从教务读到的，请在「学期管理」里核对');
    }

    if (stats.parity > 0) {
        warn('课表里有 ' + stats.parity + ' 处周次带「单」或「双」标记（如 1-16周(双)），已只保留单周或双周，请核对');
    }
    if (stats.bothParity > 0) {
        warn('课表里有 ' + stats.bothParity + ' 处周次单双都写了（如「' + stats.bothSample + '」），按每周都上处理，请核对');
    }
    if (stats.notes.length) {
        warn('有 ' + stats.noted + ' 条安排的周次带说明或写法不常见，请核对是哪几周上课，如：' + stats.notes.join('、'));
    }
    if (stats.serial > 0) {
        warn('课表里有 ' + stats.serial + ' 处括号里只有数字（如 (1)）：那是序号不是周次，已忽略');
    }
    if (stats.serialOnly > 0) {
        warn('有 ' + stats.serialOnly + ' 条安排的周次只写了括号里的序号（如 (1)），看不出哪几周上课，没有导入');
    }
    if (stats.rowFallback > 0) {
        warn('有 ' + stats.rowFallback + ' 条安排教务没写节次，已按所在行标的节次放入，请核对');
    }
    if (dropped > 0) {
        warn('课表里有 ' + dropped + ' 条安排没能读出来（' + dropDetail() + '），没有导入' +
            (sampleText ? '（如' + sampleText + '）' : '') + '，请在教务页面核对');
    }
    if (stats.partial > 0) {
        warn('有 ' + stats.partial + ' 处只读出了一部分安排，少了：' + stats.partialSamples.join('、') +
            '。请在「编辑课程」里补上');
    }
    if (stats.shifted) {
        warn('课表里有的行格数和星期那一行对不上，请核对每门课是星期几');
    }
    if (stats.more) {
        warn('有的格子里写了两份课程内容，只读了第一份，请核对有没有漏课');
    }
    if (columnFallback) {
        warn('课表里没找到星期那一行，已按每行最后 7 格对应周一到周日，请核对导入结果');
    }
    if (maxWeek > baseWeeks) {
        warn('课表里最晚的课在第 ' + maxWeek + ' 周，学期总周数已从 ' + baseWeeks + ' 周改为 ' + totalWeeks +
            ' 周，请在「学期管理」里核对');
    }
    if (maxPeriod > PERIOD_TIMES.length) {
        warn('课表里用到了第 ' + maxPeriod + ' 节，本校固定节次时间只到第 ' + PERIOD_TIMES.length +
            ' 节，后面几节没有上下课时间，请在「学期管理」里补上');
    }
    if (stats.clipped.length) {
        warn('有的课周次超过第 ' + MAX_WEEK + ' 周，超出的周没有导入（如「' + stats.clipped.join('」「') + '」）');
    }

    return JSON.stringify({
        specVersion: 1,
        kind: 'schedule',
        ocrAssisted: false,
        warnings: warnings,
        terms: [
            {
                name: termName,
                firstDay: firstDay,
                totalWeeks: totalWeeks,
                periodTimes: PERIOD_TIMES,
                courses: courses
            }
        ]
    });
})()
