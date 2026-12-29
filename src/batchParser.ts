import { addDays, parseDateString } from "./date";
import { formatHHMM, parseHHMM } from "./time";

export type ParsedSegmentFlag =
  | "self-corrected"
  | "future-end"
  | "duration-inferred";

export interface BatchParseOptions {
  baseDate: string;          // "YYYY-M-D"
  todayDate: string;         // "YYYY-M-D"
  nowHHMM: string;           // "HH:MM"
  existingLastEnd?: string;  // 基准日已有记录的末段结束时间，如 "12:30"
}

export interface ParsedBatchSegment {
  id: string;
  date: string;              // "YYYY-M-D"
  start: string;             // "HH:MM"
  end: string;               // "HH:MM" | "24:00" | "ing"
  activity: string;
  flags: ParsedSegmentFlag[];
  note?: string;
}

export interface BatchParseResult {
  segments: ParsedBatchSegment[];
  detectedDate?: string;     // 原文开头检测到与 baseDate 不同的日期
  unparsedSnippets: string[];
}

type PeriodKind = "early" | "morning" | "noon" | "afternoon" | "evening";

interface RawTimeToken {
  startIdx: number;
  endIdx: number;
  raw: string;
  hour: number;
  minute: number;
  period?: PeriodKind;
  hasExplicit24h: boolean;
}

interface RawInterval {
  startTok: RawTimeToken;
  endTok?: RawTimeToken;
  durationMin?: number;
  actStartIdx: number;
  actEndIdx: number;
  inlineActivity?: string; // 如「0点32分睡觉睡到早上8点半」
  flags: ParsedSegmentFlag[];
  note?: string;
  explicitDaySwitch?: number; // 若区间前刚出现明确次日日期
}

const PERIOD_MAP: Record<string, PeriodKind> = {
  "凌晨": "early",
  "半夜": "early",
  "夜里": "early",
  "早上": "morning",
  "早晨": "morning",
  "上午": "morning",
  "中午": "noon",
  "下午": "afternoon",
  "傍晚": "evening",
  "晚上": "evening",
};

const PERIOD_PATTERN = "(?:凌晨|半夜|夜里|早上|早晨|上午|中午|下午|傍晚|晚上)";
const FILLER_CHARS = "嗯呃哦啊哈哎唉";
const FILLER_SEP = `[\\s，,。、；;：:！？!?${FILLER_CHARS}]*`;

/** 解析中文/阿拉伯/混写数字（0–59），支持「十十一点」「4十五」「三十五」「两」「零」。 */
export function parseCnOrArNumber(raw: string): number {
  let s = raw.trim();
  if (!s) return NaN;
  // 折叠口吃重复「十十」→「十」
  s = s.replace(/十{2,}/g, "十");
  if (/^\d+$/.test(s)) return parseInt(s, 10);

  // 半转写混写，如「4十五」→ 45、「3十」→ 30
  const mixMatch = s.match(/^(\d)十([一二两三四五六七八九\d])?$/);
  if (mixMatch) {
    const tens = parseInt(mixMatch[1], 10) * 10;
    const ones = mixMatch[2] ? digitVal(mixMatch[2]) : 0;
    return isNaN(ones) ? NaN : tens + ones;
  }

  if (s === "零" || s === "〇") return 0;
  if (s === "十") return 10;

  if (s.includes("十")) {
    const [left, right] = s.split("十");
    const tens = left === "" ? 1 : digitVal(left);
    const ones = right === "" ? 0 : digitVal(right);
    if (isNaN(tens) || isNaN(ones)) return NaN;
    return tens * 10 + ones;
  }

  return digitVal(s);
}

function digitVal(ch: string): number {
  if (/^\d+$/.test(ch)) return parseInt(ch, 10);
  const map: Record<string, number> = {
    "零": 0, "〇": 0, "一": 1, "二": 2, "两": 2, "三": 3,
    "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9,
  };
  return ch in map ? map[ch] : NaN;
}

/** 从文本中提取所有显式日期引用（如 10-15、10月20号、十月十七号、二十一号）。 */
function findDateMentions(
  text: string,
  baseDate: string,
): Array<{ start: number; end: number; date: string; raw: string }> {
  const base = parseDateString(baseDate);
  if (!base) return [];
  const year = base.getFullYear();
  const baseMonth = base.getMonth() + 1;

  const out: Array<{ start: number; end: number; date: string; raw: string }> = [];

  // 1) X月Y号 / X月Y日（支持阿拉伯与汉字）
  const monthDayRe =
    /(\d{1,2}|十[一二]?|[一二三四五六七八九])月(\d{1,2}|[一二三]?十[一二三四五六七八九]?|[一二三四五六七八九])[号日]/g;
  let m: RegExpExecArray | null;
  while ((m = monthDayRe.exec(text)) !== null) {
    const mo = parseCnOrArNumber(m[1]);
    const d = parseCnOrArNumber(m[2]);
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
      out.push({ start: m.index, end: m.index + m[0].length, date: `${year}-${mo}-${d}`, raw: m[0] });
    }
  }

  // 2) 开头样式 MM-DD 或 M-D（不能紧接冒号或「点」，避免误判时间）
  const dashDateRe = /(?:^|[\s\n])(\d{1,2})[-./](\d{1,2})(?=(?:\s|时间记录|的|$))/g;
  while ((m = dashDateRe.exec(text)) !== null) {
    const mo = parseInt(m[1], 10);
    const d = parseInt(m[2], 10);
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
      const lead = m[0].length - `${m[1]}-${m[2]}`.length;
      const start = m.index + lead;
      out.push({ start, end: m.index + m[0].length, date: `${year}-${mo}-${d}`, raw: m[0].trim() });
    }
  }

  // 3) 仅日：开头出现「二十一号」「21号」（仅在前 25 字符内、未被 X月Y号 覆盖时）
  const dayOnlyRe = /(\d{1,2}|[一二三]?十[一二三四五六七八九]?|[一二三四五六七八九])[号日]/g;
  while ((m = dayOnlyRe.exec(text)) !== null) {
    if (m.index > 25) break;
    const overlaps = out.some(x => m!.index < x.end && m!.index + m![0].length > x.start);
    if (overlaps) continue;
    const d = parseCnOrArNumber(m[1]);
    if (d >= 1 && d <= 31) {
      out.push({
        start: m.index,
        end: m.index + m[0].length,
        date: `${year}-${baseMonth}-${d}`,
        raw: m[0],
      });
    }
  }

  out.sort((a, b) => a.start - b.start);
  return out;
}

/** 扫描文本中全部时间点 Token（按出现位置升序）。 */
function scanTimeTokens(text: string): RawTimeToken[] {
  const tokens: RawTimeToken[] = [];

  // 可选时段词（允许重复如「下午下午」「早上早上」、可选「的」、偶发错字「四」如「晚上四10:45」、区间内乱插句号如「下午。6:50」）
  const periodPrefix = `(?:(?:${PERIOD_PATTERN})(?:[\\s，,。、${FILLER_CHARS}]*的?)*)*`;
  // 冒号时间：如 10:20、1:40、08:30
  const colonCore = `(\\d{1,2})[:：](\\d{2})`;
  // 点时间：允许数字与「点」之间夹语气词/顿号（如「九、呃、点」），分钟支持半/刻/阿拉伯/汉字/混写
  const hourCore = `(\\d{1,2}|二十[一二三四]?|十{1,2}[一二三四五六七八九]?|[零〇两一二三四五六七八九])`;
  const minCore = `(?:半|三刻|一刻|(?:\\d十[一二两三四五六七八九]?|\\d{1,2}(?!\\d?点)|[一二三四五]?十[一二三四五六七八九]?|[零〇一二两三四五六七八九]{1,2}(?!点))分?(?:钟)?)`;
  const dianCore = `${hourCore}(?:[、，,\\s${FILLER_CHARS}]*)点(?:钟)?(?:${minCore})?`;

  const combinedRe = new RegExp(
    `(${periodPrefix})(?:[\\s。，,、${FILLER_CHARS}]*四?(?=[\\d]))?(?:${colonCore}|${dianCore})`,
    "g",
  );

  let m: RegExpExecArray | null;
  while ((m = combinedRe.exec(text)) !== null) {
    const full = m[0];
    const periodStr = m[1] ?? "";
    // 从 periodStr 取最后一个时段词（如「晚上呃，下午5点」→ 下午）
    let period: PeriodKind | undefined;
    const pMatches = periodStr.match(new RegExp(PERIOD_PATTERN, "g"));
    if (pMatches && pMatches.length > 0) {
      period = PERIOD_MAP[pMatches[pMatches.length - 1]];
    }

    let hour: number;
    let minute = 0;
    let hasExplicit24h = false;

    if (m[2] !== undefined && m[3] !== undefined) {
      // 冒号格式
      hour = parseInt(m[2], 10);
      minute = parseInt(m[3], 10);
      if (hour >= 13 || (hour === 0 && m[2].length === 2)) hasExplicit24h = true;
    } else {
      // X点Y分格式
      const hRaw = m[4];
      hour = parseCnOrArNumber(hRaw);
      if (hour >= 13) hasExplicit24h = true;

      // 提取「点(钟)」后面的分钟部分
      const afterDian = full.slice(full.lastIndexOf("点") + 1).replace(/^钟/, "");
      if (afterDian) {
        if (afterDian === "半") {
          minute = 30;
        } else if (afterDian === "一刻") {
          minute = 15;
        } else if (afterDian === "三刻") {
          minute = 45;
        } else {
          const minClean = afterDian.replace(/分钟?$/, "");
          const parsedMin = parseCnOrArNumber(minClean);
          if (!isNaN(parsedMin) && parsedMin >= 0 && parsedMin <= 59) {
            minute = parsedMin;
          }
        }
      }
    }

    if (isNaN(hour) || hour < 0 || hour > 24 || minute < 0 || minute > 59) continue;
    if (hour === 24 && minute > 0) continue;

    // 过滤样本 12 开头「这条是10:2010月25号」：冒号时间紧贴数字+月时视为杂音
    const afterChar = text.slice(m.index + full.length, m.index + full.length + 4);
    if (m[2] !== undefined && /^\d{1,2}月/.test(afterChar)) {
      continue;
    }

    tokens.push({
      startIdx: m.index,
      endIdx: m.index + full.length,
      raw: full,
      hour,
      minute,
      period,
      hasExplicit24h,
    });
  }

  return tokens;
}

/** 检查两时间点之间的文本是否为纯区间连接符（允许乱插标点、语气词、重复「到」、半截时段词与半截未说完数字）。 */
function isConnectorGap(gap: string): boolean {
  const cleaned = gap
    .replace(new RegExp(`[\\s，,。、；;！？!?${FILLER_CHARS}]`, "g"), "")
    .replace(new RegExp(`${PERIOD_PATTERN}的?`, "g"), "");
  if (!cleaned) return false;
  return /^(?:到+|至|~+|～+|-+|—+|–+|晚?到+)(?:[一二两三四五六七八九十零\d]{1,2})?$/.test(cleaned);
}

/** 检查间隙是否为「仅标点/语气词/重复时段词/『就是』」，无实质活动名。 */
function isFillerOnlyGap(gap: string): boolean {
  const cleaned = gap
    .replace(new RegExp(`[\\s，,。、；;！？!?${FILLER_CHARS}]`, "g"), "")
    .replace(/^(?:然后|就是|可能|大概|吧)+/, "")
    .replace(new RegExp(`${PERIOD_PATTERN}的?`, "g"), "");
  return cleaned === "";
}

/** 检查间隙是否含显式改口连接（如「再到」「是到」「不是」）。 */
function isCorrectionConnectorGap(gap: string): boolean {
  const cleaned = gap.replace(new RegExp(`[\\s，,。、；;！？!?${FILLER_CHARS}]`, "g"), "");
  return /^(?:再到|是到|改成|改为|不是|吧不是)/.test(cleaned) || /不是/.test(cleaned);
}

/** 轻量时长解析：如「洗漱了半小时」「吃早饭20分钟」「学习了1个半小时」。 */
function parseDurationAfterTime(
  slice: string,
): { durationMin: number; activity: string; matchEndOffset: number } | null {
  const durRe =
    /(?:半个?小时|(\d+|[一二两三四五六])个?半小时|(\d+|[一二两三四五六])个?小时|(\d+|十[一二三四五六七八九]?|[二三四五]十[一二三四五六七八九]?|[一二三四五六七八九])分钟)/;
  const m = slice.match(durRe);
  if (!m || m.index === undefined) return null;

  let mins = 0;
  const matched = m[0];
  if (matched.startsWith("半")) {
    mins = 30;
  } else if (m[1]) {
    mins = parseCnOrArNumber(m[1]) * 60 + 30;
  } else if (m[2]) {
    mins = parseCnOrArNumber(m[2]) * 60;
  } else if (m[3]) {
    mins = parseCnOrArNumber(m[3]);
  }
  if (isNaN(mins) || mins <= 0 || mins > 720) return null;

  const before = slice.slice(0, m.index).replace(/了$/, "").trim();
  const after = slice.slice(m.index + matched.length).trim();
  const actRaw = before || after;
  if (!actRaw) return null;
  return {
    durationMin: mins,
    activity: actRaw,
    matchEndOffset: m.index + matched.length,
  };
}

/** 将时间点序列配对为区间列表，同时处理高频自我更正。 */
function buildRawIntervals(text: string, tokens: RawTimeToken[]): RawInterval[] {
  const intervals: RawInterval[] = [];
  let i = 0;

  while (i < tokens.length) {
    const t0 = tokens[i];
    const t1 = tokens[i + 1];

    if (!t1) {
      // 最后一个孤立时间点：尝试轻量时长表达（如「8点半洗漱了半小时」）
      const tailSlice = text.slice(t0.endIdx);
      const dur = parseDurationAfterTime(tailSlice);
      if (dur) {
        intervals.push({
          startTok: t0,
          durationMin: dur.durationMin,
          actStartIdx: t0.endIdx,
          actEndIdx: text.length,
          inlineActivity: dur.activity,
          flags: ["duration-inferred"],
        });
      }
      break;
    }

    const gap01 = text.slice(t0.endIdx, t1.startIdx);

    // 1) 样本 8「7点~晚上7点~晚上9点」：t0 与 t1 同 12h 钟点，且 t1 后紧跟连接符到 t2 → 丢弃 t0
    if (
      i + 2 < tokens.length &&
      isConnectorGap(gap01) &&
      same12hClock(t0, t1) &&
      isConnectorGap(text.slice(t1.endIdx, tokens[i + 2].startIdx))
    ) {
      i++;
      continue;
    }

    // 2) 样本 10/13/19「下午5点，晚上5点~晚上7点」「早上七点、呃、早上八点钟到…」「5点 晚上5:15~…」
    //    t0 后无连接符、仅有填充/标点，而 t1 是下一段起点 → 丢弃半截 t0
    if (
      i + 2 < tokens.length &&
      isFillerOnlyGap(gap01) &&
      isConnectorGap(text.slice(t1.endIdx, tokens[i + 2].startIdx))
    ) {
      i++;
      continue;
    }

    // 3) 正常连接符区间：t0 (到|~|-) t1
    if (isConnectorGap(gap01)) {
      let endIdxToken = i + 1;
      const flags: ParsedSegmentFlag[] = [];
      let note: string | undefined;

      // 检查是否紧跟「改口结束时间」：
      // 3a) 样本 9「9:45 到 10:30 到 10:45」/ 样本 12「11:20 到 11:00 晚到 12:00」
      // 3b) 样本 10「12:00 ~ 1:10，是到 1:20」/「5:30 ~ 10:30，再到早上 10:30」
      // 3c) 样本 6「12:40 到 一点，下午一点钟」/ 样本 13「十三点五十分，就是下午一点五十分」
      // 3d) 样本 7「10:30 ~ 11:30，晚上11点吧，不是11点半~晚上11点」
      while (endIdxToken + 1 < tokens.length) {
        const curEnd = tokens[endIdxToken];
        const nextTok = tokens[endIdxToken + 1];
        const nextGap = text.slice(curEnd.endIdx, nextTok.startIdx);

        // 样本 7「晚上11点吧，不是11点半~晚上11点」
        if (isCorrectionConnectorGap(nextGap)) {
          // 如果 nextTok 后还有 ~ T_final，连跳到 T_final
          if (
            endIdxToken + 2 < tokens.length &&
            isConnectorGap(text.slice(nextTok.endIdx, tokens[endIdxToken + 2].startIdx))
          ) {
            endIdxToken += 2;
          } else {
            endIdxToken += 1;
          }
          flags.push("self-corrected");
          note = "已按改口取后者结束时间";
          continue;
        }

        // 双「到」：A 到 B 到 C（且 C 后不是纯连接符，避免吞掉下一段起点）
        if (isConnectorGap(nextGap)) {
          const afterNextIsConn =
            endIdxToken + 2 < tokens.length &&
            isConnectorGap(text.slice(nextTok.endIdx, tokens[endIdxToken + 2].startIdx));
          if (!afterNextIsConn) {
            endIdxToken += 1;
            flags.push("self-corrected");
            note = "已按「A到B到C」改口取后者";
            continue;
          }
        }

        // 复述同一时间：如「到一点，下午一点钟」「十三点五十分，就是下午一点五十分」
        if (isFillerOnlyGap(nextGap) && same12hClock(curEnd, nextTok)) {
          const afterNextIsConn =
            endIdxToken + 2 < tokens.length &&
            isConnectorGap(text.slice(nextTok.endIdx, tokens[endIdxToken + 2].startIdx));
          if (!afterNextIsConn) {
            endIdxToken += 1;
            continue;
          }
        }

        // 样本 7 特例：「晚上10点半~晚上11点半，晚上11点吧，不是11点半~晚上11点是在洗澡」
        // curEnd=11:30, nextTok=11:00, gap="，", nextTok 后是 "吧，不是"
        if (
          isFillerOnlyGap(nextGap) &&
          endIdxToken + 2 < tokens.length &&
          isCorrectionConnectorGap(text.slice(nextTok.endIdx, tokens[endIdxToken + 2].startIdx))
        ) {
          endIdxToken += 1;
          continue;
        }

        break;
      }

      const endTok = tokens[endIdxToken];
      const actEndIdx =
        endIdxToken + 1 < tokens.length ? tokens[endIdxToken + 1].startIdx : text.length;

      intervals.push({
        startTok: t0,
        endTok,
        actStartIdx: endTok.endIdx,
        actEndIdx,
        flags: dedupeFlags(flags),
        note,
      });
      i = endIdxToken + 1;
      continue;
    }

    // 4) 样本 2 兼容：「0点32分睡觉睡到早上8点半」（活动夹在两时间中间，结尾带「到」）
    const inlineMatch = gap01.match(/^([^\n，,。]{1,8}?)到$/);
    if (inlineMatch) {
      const actRaw = inlineMatch[1].replace(/[睡吃看做玩洗坐骑写打]$/, (ch) =>
        inlineMatch[1].length > 1 ? "" : ch,
      );
      const actEndIdx = i + 2 < tokens.length ? tokens[i + 2].startIdx : text.length;
      intervals.push({
        startTok: t0,
        endTok: t1,
        actStartIdx: t1.endIdx,
        actEndIdx,
        inlineActivity: actRaw || inlineMatch[1],
        flags: [],
      });
      i += 2;
      continue;
    }

    // 5) 样本 2 兼容：漏连接符「22点22点45分 打车回家」（两时间紧邻、无文字、后者晚于前者）
    if (/^\s*$/.test(gap01) && !same12hClock(t0, t1)) {
      const afterT1IsConn =
        i + 2 < tokens.length && isConnectorGap(text.slice(t1.endIdx, tokens[i + 2].startIdx));
      if (!afterT1IsConn) {
        const actEndIdx = i + 2 < tokens.length ? tokens[i + 2].startIdx : text.length;
        intervals.push({
          startTok: t0,
          endTok: t1,
          actStartIdx: t1.endIdx,
          actEndIdx,
          flags: [],
        });
        i += 2;
        continue;
      }
    }

    // 6) 轻量时长表达（如「8点半洗漱了半小时，9点~10点工作」）
    const dur = parseDurationAfterTime(gap01);
    if (dur) {
      intervals.push({
        startTok: t0,
        durationMin: dur.durationMin,
        actStartIdx: t0.endIdx,
        actEndIdx: t1.startIdx,
        inlineActivity: dur.activity,
        flags: ["duration-inferred"],
      });
      i += 1;
      continue;
    }

    // 7) 孤立时间点（如样本 5「7点吃晚饭，7点~7点半吃晚饭」或样本 11「接着补九点二十分之后的记录嘛」）→ 跳过
    i += 1;
  }

  return intervals;
}

function same12hClock(a: RawTimeToken, b: RawTimeToken): boolean {
  return a.hour % 12 === b.hour % 12 && a.minute === b.minute;
}

function dedupeFlags(flags: ParsedSegmentFlag[]): ParsedSegmentFlag[] {
  return Array.from(new Set(flags));
}

/** 清洗单段活动名：剥离前导介词、填充词与尾随元话语。 */
export function cleanActivityText(raw: string): string {
  let s = raw.trim();
  if (!s) return "";

  // 去掉首尾换行后的明显元话语（如样本 1「通勤c\n尝试写入吧！」）
  const lines = s.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (lines.length > 1) {
    const filtered = lines.filter(l => !isMetaSentence(l));
    s = (filtered.length > 0 ? filtered[0] : lines[0]).trim();
  }

  // 去掉句中明显插话（样本 6「其实上，呃，我在看视频，对不起，我不有点不乖了哈」）
  s = s.replace(/对不起[，,。]?\s*(?:说错了|我不有点不乖了哈|[^，,。]{0,12})/g, "");
  s = s.replace(/其实上[，,。、\s嗯呃]*/g, "");
  s = s.replace(/这等于过一度到[。，,]*/g, "");
  s = s.replace(/今天也就是[^，,。]{2,8}[号日]了[，,。]*/g, "");
  s = s.replace(/那这是[^，,。]{2,12}记录了[，,。]*/g, "");
  s = s.replace(/已经到了[，,。]*$/g, "");
  s = s.replace(/谢谢[，,。、\s嗯呃]*(?:谢谢[，,。、\s嗯呃]*)?/g, "");
  // 去掉句尾夹带的次日日期前缀（样本 11「……看视频，然后十月二十五号的」）
  s = s.replace(/[，,。、\s]*然后?[，,。、\s]*(?:\d{1,2}|十[一二]?|[一二三四五六七八九])月(?:\d{1,2}|[一二三]?十[一二三四五六七八九]?|[一二三四五六七八九])[号日]的?[，,。、\s]*$/g, "");
  // 去掉句尾悬空「然后」「晚上/早上」残片
  s = s.replace(/[，,。、\s]*(?:然后|可能|大概)+[，,。、\s]*$/g, "");

  // 清理前导标点、语气词与介词（「是在」「都在」「在」「再」「是」「我」）
  for (let pass = 0; pass < 4; pass++) {
    s = s.replace(new RegExp(`^[\\s，,。、；;：:！？!?${FILLER_CHARS}]+`), "");
    s = s.replace(/^(?:然后|就是|我在|我|也是在|是在|都在|正在|在在|在|再|是)+/, "");
    s = s.replace(new RegExp(`^[\\s，,。、；;：:！？!?${FILLER_CHARS}]+`), "");
  }

  // 去掉活动名中间的纯语气词「，呃，」「，嗯，」「、呃、」
  s = s.replace(new RegExp(`[，,、\\s]*[${FILLER_CHARS}]+[，,、\\s]*`, "g"), "");

  // 去掉尾部标点、语气词及停顿后的半截孤立数字（如样本 4「骑自行车回家，十一」）
  s = s.replace(new RegExp(`[\\s，,。、；;：:！？!?${FILLER_CHARS}]+$`), "");
  s = s.replace(/[，,、\s]+(?:[一二两三四五六七八九十零]{1,3}|\d{1,2})$/, "");
  s = s.replace(new RegExp(`[\\s，,。、；;：:！？!?${FILLER_CHARS}]+$`), "");
  // 去掉「谢谢嗯」等常见尾噪
  s = s.replace(/^(?:做)(?=[写看吃洗睡打骑坐玩])/, ""); // 「做写日记」→「写日记」，保留「做家务」「做时间记录」

  return s.trim();
}

function isMetaSentence(line: string): boolean {
  return /^(?:尝试写入|这是用|谢谢|那这是|请写入|帮我写)/.test(line.trim());
}

/** 根据时段词和当前单调游标，将一个时间点解析为距 baseDate 00:00 的绝对分钟数。 */
function resolveTimeMinutes(
  tok: RawTimeToken,
  refMin: number,
  isEnd: boolean,
  dayOffset: number,
): number {
  const { hour, minute, period, hasExplicit24h } = tok;

  if (hour === 24) {
    return (dayOffset + 1) * 1440;
  }

  // 0 点：作为结束时间且开始已过中午 → 当天 24:00（样本 19「晚上11点半~0点」）
  if (hour === 0) {
    const base0 = dayOffset * 1440 + minute;
    if (isEnd && refMin >= dayOffset * 1440 + 720) {
      return (dayOffset + 1) * 1440 + minute;
    }
    if (!isEnd && refMin >= dayOffset * 1440 + 22 * 60) {
      return (dayOffset + 1) * 1440 + minute;
    }
    return base0;
  }

  // 明确 24 小时制（13–23）
  if (hasExplicit24h) {
    const base = dayOffset * 1440 + hour * 60 + minute;
    return base < refMin - 60 ? base + 1440 : base;
  }

  // 12 点特判：可能是中午 12:mm，也可能是午夜 24:00 / 次日 00:mm
  if (hour === 12) {
    const startOfDay = dayOffset * 1440 + minute;
    const noon = dayOffset * 1440 + 12 * 60 + minute;
    const midnight = (dayOffset + 1) * 1440 + minute;
    if (period === "evening" || period === "early") {
      // 若游标已落在当日 00:00（上一段刚以 24:00 结束），「晚上十二点」即次日 00:mm 而非再跨一天
      if (!isEnd && refMin <= dayOffset * 1440 + 60) return startOfDay;
      if (isEnd && refMin <= dayOffset * 1440 + 60 && minute > 0) return startOfDay;
      return midnight;
    }
    if (refMin >= dayOffset * 1440 + 18 * 60) {
      return midnight;
    }
    return noon;
  }

  // 1–11 点：构造候选 [当日AM, 当日PM, 次日AM, 次日PM]
  const am0 = dayOffset * 1440 + hour * 60 + minute;
  const pm0 = dayOffset * 1440 + (hour + 12) * 60 + minute;
  const am1 = (dayOffset + 1) * 1440 + hour * 60 + minute;
  const pm1 = (dayOffset + 1) * 1440 + (hour + 12) * 60 + minute;

  // 显式「晚上1点」紧接在 23:00+ 或刚跨过午夜 00:00 时（样本 9「晚上十二点到晚上一点」）→ 凌晨 01:00
  if (period === "evening" && hour <= 3) {
    if (refMin >= dayOffset * 1440 + 23 * 60) return am1;
    if (dayOffset >= 1 && refMin <= dayOffset * 1440 + 60) return am0;
  }

  // 显式时段词优先（只要不明显倒退）
  const allowBack = isEnd ? 0 : 15;
  if (period === "afternoon" || period === "evening") {
    if (pm0 >= refMin - allowBack) return pm0;
    if (pm1 >= refMin - allowBack) return pm1;
  } else if (period === "noon") {
    // 「中午1点」= 13:00，「中午11点」= 11:00
    const pref = hour <= 3 ? pm0 : am0;
    if (pref >= refMin - allowBack) return pref;
  } else if (period === "early" || period === "morning") {
    if (am0 >= refMin - allowBack) return am0;
    if (am1 >= refMin - allowBack && refMin >= dayOffset * 1440 + 22 * 60) return am1;
  }

  // 无时段词或时段词字面矛盾（如「凌晨10点半」「晚上5点」）：按单调递增取最近候选
  const candidates = [am0, pm0, am1, pm1];
  for (const c of candidates) {
    if (c >= refMin - allowBack) return c;
  }
  return am1;
}

/**
 * 主入口：将一段语音转写或手打文本解析为结构化时间段列表（纯函数）。
 */
export function parseBatchText(
  rawText: string,
  options: BatchParseOptions,
): BatchParseResult {
  const text = rawText.trim();
  if (!text) {
    return { segments: [], unparsedSnippets: [] };
  }

  const dateMentions = findDateMentions(text, options.baseDate);
  const tokens = scanTimeTokens(text);

  if (tokens.length === 0) {
    return {
      segments: [],
      detectedDate:
        dateMentions.length > 0 && dateMentions[0].date !== options.baseDate
          ? dateMentions[0].date
          : undefined,
      unparsedSnippets: [text.slice(0, 60)],
    };
  }

  // 检测开头显式日期（位于第一个时间点之前）
  let detectedDate: string | undefined;
  const firstTokIdx = tokens[0].startIdx;
  const leadingDate = dateMentions.find(d => d.end <= firstTokIdx + 2);
  if (leadingDate && leadingDate.date !== options.baseDate) {
    detectedDate = leadingDate.date;
  }

  const rawIntervals = buildRawIntervals(text, tokens);
  const nextDate = addDays(options.baseDate, 1);

  // 过滤「空活动被同起点后续段覆盖」的自我更正（样本 7、14、16）
  const cleanedIntervals: Array<RawInterval & { activity: string }> = [];
  for (let idx = 0; idx < rawIntervals.length; idx++) {
    const cur = rawIntervals[idx];
    const actRaw =
      cur.inlineActivity !== undefined
        ? cur.inlineActivity
        : text.slice(cur.actStartIdx, cur.actEndIdx);
    const activity = cleanActivityText(actRaw);

    const next = rawIntervals[idx + 1];
    if (
      !activity &&
      next &&
      same12hClock(cur.startTok, next.startTok)
    ) {
      next.flags = dedupeFlags([...next.flags, "self-corrected"]);
      next.note = next.note ?? "已跳过前面未说完的空区间";
      continue;
    }

    // 样本 4「一点到两点在看视频……对不起，说错了，可能是一点到两点半在看视频」
    const prev = cleanedIntervals[cleanedIntervals.length - 1];
    if (
      prev &&
      same12hClock(prev.startTok, cur.startTok) &&
      /对不起|说错了/.test(text.slice(prev.actStartIdx, cur.startTok.startIdx))
    ) {
      cleanedIntervals.pop();
      cur.flags = dedupeFlags([...cur.flags, "self-corrected"]);
      cur.note = "已按口头更正替换前一段";
    }

    // 检查区间之前是否刚出现明确的次日日期切换（样本 4、11）
    const prevEndIdx = prev ? prev.actEndIdx : 0;
    const midDate = dateMentions.find(
      d => d.start >= prevEndIdx && d.end <= cur.startTok.startIdx && d.date === nextDate,
    );
    if (midDate) {
      cur.explicitDaySwitch = 1;
    }

    cleanedIntervals.push({ ...cur, activity });
  }

  // 初始化单调游标
  let cursorMin = 0;
  if (options.existingLastEnd && options.existingLastEnd !== "24:00") {
    const parsed = parseHHMM(options.existingLastEnd);
    const first = cleanedIntervals[0];
    const startsAtMidnight =
      first &&
      (first.startTok.hour === 0 ||
        first.startTok.period === "early" ||
        (first.startTok.period === "morning" && first.startTok.hour <= 9 && !isNaN(parsed) && parsed > 12 * 60));
    if (!isNaN(parsed) && !startsAtMidnight) {
      cursorMin = parsed;
    }
  }

  const segments: ParsedBatchSegment[] = [];
  let segSeq = 1;
  const nowMin = parseHHMM(options.nowHHMM);

  for (const iv of cleanedIntervals) {
    if (!iv.activity) continue;

    let dayOffset = Math.floor(cursorMin / 1440);
    if (iv.explicitDaySwitch !== undefined && iv.explicitDaySwitch > dayOffset) {
      dayOffset = iv.explicitDaySwitch;
      cursorMin = Math.max(cursorMin, dayOffset * 1440);
    }

    const absStart = resolveTimeMinutes(iv.startTok, cursorMin, false, dayOffset);
    const startDayOffset = Math.floor(absStart / 1440);

    let absEnd: number;
    if (iv.durationMin !== undefined) {
      absEnd = absStart + iv.durationMin;
    } else if (iv.endTok) {
      absEnd = resolveTimeMinutes(iv.endTok, absStart + 1, true, startDayOffset);
    } else {
      continue;
    }

    if (absEnd <= absStart) continue;
    cursorMin = absEnd;

    // 跨午夜拆分（如 23:30–25:00 → 当天 23:30–24:00 + 次日 00:00–01:00）
    let segStart = absStart;
    while (segStart < absEnd) {
      const dOff = Math.floor(segStart / 1440);
      const dayBoundary = (dOff + 1) * 1440;
      const segEnd = Math.min(absEnd, dayBoundary);

      const dateStr = dOff === 0 ? options.baseDate : addDays(options.baseDate, dOff);
      const startLocal = segStart - dOff * 1440;
      const endLocal = segEnd - dOff * 1440;
      const startStr = formatHHMM(startLocal);
      const endStr = endLocal === 1440 ? "24:00" : formatHHMM(endLocal);

      const flags = [...iv.flags];
      if (
        dateStr === options.todayDate &&
        !isNaN(nowMin) &&
        endLocal > nowMin &&
        endLocal < 1440
      ) {
        flags.push("future-end");
      }

      segments.push({
        id: `batch-${segSeq++}`,
        date: dateStr,
        start: startStr,
        end: endStr,
        activity: iv.activity,
        flags: dedupeFlags(flags),
        note: iv.note,
      });

      segStart = segEnd;
    }
  }

  return {
    segments,
    detectedDate,
    unparsedSnippets: segments.length === 0 ? [text.slice(0, 60)] : [],
  };
}
