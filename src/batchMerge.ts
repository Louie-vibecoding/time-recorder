import { Segment } from "./types";
import { formatSegmentLine, parseDayContent } from "./parser";
import { isOpenEnd, parseHHMM } from "./time";

export interface BatchCandidate {
  id: string;
  date: string;      // "YYYY-M-D"
  start: string;     // "HH:MM"
  end: string;       // "HH:MM" | "24:00" | "ing"
  activity: string;
}

export type CandidateConflictStatus = "ok" | "duplicate" | "overlap";

export interface CandidateAnalysis {
  id: string;
  status: CandidateConflictStatus;
  overlappingExisting?: Segment[];
}

export type OpenIngResolution =
  | { action: "keep" }
  | { action: "delete" }
  | { action: "close"; endTime: string };

export interface DayMergeAnalysis {
  date: string;
  candidates: CandidateAnalysis[];
  /** 历史日期（或新段覆盖其后时段）中存在的未结束 ing 段 */
  openIngSegments: Segment[];
}

export interface DayMergeDecision {
  /** 每个候选项的处理方式：write（默认 ok）/ skip（默认 duplicate/overlap）/ overwrite（仅 overlap） */
  actions: Record<string, "write" | "skip" | "overwrite">;
  /** 按 lineNumber 指定每个 openIngSegment 的处置方式 */
  ingResolutions?: Record<number, OpenIngResolution>;
}

function segEndMin(end: string): number {
  if (end === "24:00") return 1440;
  if (isOpenEnd(end)) return 1440;
  return parseHHMM(end);
}

/** 两个闭开区间 [s1, e1) 与 [s2, e2) 是否重叠（首尾相接不算重叠） */
export function rangesOverlap(s1: number, e1: number, s2: number, e2: number): boolean {
  if (isNaN(s1) || isNaN(e1) || isNaN(s2) || isNaN(e2)) return false;
  return s1 < e2 && s2 < e1;
}

/**
 * 分析单日批量补录候选段与已有记录的关系：
 * - 完全相同段 → duplicate（默认跳过）
 * - 与已有非 ing 段重叠 → overlap（标红，由用户选跳过或覆盖）
 * - 已有未结束 ing 段：若为过去日期，或有新段落在其开始时间之后 → 收集到 openIngSegments 提示用户裁决
 */
export function analyzeDayMerge(
  date: string,
  candidates: BatchCandidate[],
  existingSegments: Segment[],
  todayDate: string,
): DayMergeAnalysis {
  const closedExisting = existingSegments.filter(s => !isOpenEnd(s.end));
  const openExisting = existingSegments.filter(s => isOpenEnd(s.end));

  const isPastDay = date !== todayDate && compareDateStr(date, todayDate) < 0;
  const maxNewEnd = candidates.reduce((acc, c) => {
    const e = segEndMin(c.end);
    return isNaN(e) ? acc : Math.max(acc, e);
  }, 0);

  const openIngSegments = openExisting.filter(seg => {
    if (isPastDay) return true;
    const sMin = parseHHMM(seg.start);
    return !isNaN(sMin) && maxNewEnd > sMin;
  });

  const results: CandidateAnalysis[] = candidates.map(c => {
    const exactDup = closedExisting.some(
      e => e.start === c.start && e.end === c.end && e.activity.trim() === c.activity.trim(),
    );
    if (exactDup) {
      return { id: c.id, status: "duplicate" };
    }

    const cs = parseHHMM(c.start);
    const ce = segEndMin(c.end);
    const overlaps = closedExisting.filter(e => {
      const es = parseHHMM(e.start);
      const ee = segEndMin(e.end);
      return rangesOverlap(cs, ce, es, ee);
    });

    if (overlaps.length > 0) {
      return { id: c.id, status: "overlap", overlappingExisting: overlaps };
    }
    return { id: c.id, status: "ok" };
  });

  return { date, candidates: results, openIngSegments };
}

/**
 * 根据用户裁决将候选段合并进已有文件内容（纯函数）：
 * - 保留非时间段行（如有）
 * - 处理历史 ing 段的删除/补结束时间
 * - 若候选段选 overwrite，移除与其重叠的已有闭区间段
 * - 全部时间段按开始时间升序排列，严格按 L17 格式输出
 */
export function applyDayMerge(
  existingContent: string,
  candidates: BatchCandidate[],
  decision: DayMergeDecision,
): string {
  const lines = existingContent === "" ? [] : existingContent.split("\n");
  const existingSegments = parseDayContent(existingContent, []);
  const segLineNumbers = new Set(existingSegments.map(s => s.lineNumber));

  // 保留原有的非时间段行（例如模板标题或注释，去掉末尾空行噪声）
  const nonSegmentLines: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!segLineNumbers.has(i) && lines[i].trim() !== "") {
      nonSegmentLines.push(lines[i]);
    }
  }

  // 先处理已有段的保留 / ing 裁决
  let keptSegments: Segment[] = [];
  for (const seg of existingSegments) {
    if (isOpenEnd(seg.end) && decision.ingResolutions?.[seg.lineNumber]) {
      const res = decision.ingResolutions[seg.lineNumber];
      if (res.action === "delete") continue;
      if (res.action === "close") {
        keptSegments.push({ ...seg, end: res.endTime });
        continue;
      }
    }
    keptSegments.push(seg);
  }

  // 应用候选段
  const toAdd: Segment[] = [];
  for (const c of candidates) {
    const act = decision.actions[c.id] ?? "write";
    if (act === "skip") continue;

    if (act === "overwrite") {
      const cs = parseHHMM(c.start);
      const ce = segEndMin(c.end);
      keptSegments = keptSegments.filter(e => {
        if (isOpenEnd(e.end)) return true;
        const es = parseHHMM(e.start);
        const ee = segEndMin(e.end);
        return !rangesOverlap(cs, ce, es, ee);
      });
    }

    toAdd.push({
      start: c.start,
      end: c.end,
      activity: c.activity.trim(),
      categoryId: "",
      lineNumber: -1,
    });
  }

  const allSegments = [...keptSegments, ...toAdd];
  allSegments.sort((a, b) => {
    const sa = parseHHMM(a.start);
    const sb = parseHHMM(b.start);
    if (sa !== sb) return sa - sb;
    return segEndMin(a.end) - segEndMin(b.end);
  });

  const formattedSegLines = allSegments.map(formatSegmentLine);
  const outLines = [...nonSegmentLines, ...formattedSegLines];
  if (outLines.length === 0) return "";
  return outLines.join("\n") + "\n";
}

function compareDateStr(a: string, b: string): number {
  const pa = a.split("-").map(Number);
  const pb = b.split("-").map(Number);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  }
  return 0;
}
