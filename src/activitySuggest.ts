import { parseDayContent } from "./parser";

/**
 * 统计近期时间记录中各活动名的出现频次（纯函数）。
 * 用于为批量补录预览提供「私人历史词库」错字一键建议，不自动改写用户原文。
 */
export function buildActivityFreqMap(dayContents: string[]): Map<string, number> {
  const freq = new Map<string, number>();
  for (const content of dayContents) {
    if (!content) continue;
    const segs = parseDayContent(content, []);
    for (const seg of segs) {
      const act = seg.activity.trim();
      if (!act) continue;
      freq.set(act, (freq.get(act) ?? 0) + 1);
    }
  }
  return freq;
}

/**
 * 为生僻/未见过的活动名寻找最可能的私人历史词库建议：
 * - 若活动名在历史记录中出现过（哪怕 1 次），不打扰，返回 null。
 * - 仅匹配「字数相同、长度 >= 2、恰好差 1 个字符」的历史词（如「理卡台」→「理卡牌」、「做实践记录」→「做时间记录」）。
 * - 长度 == 2 时要求历史频次 >= 2，减少误报；长度 >= 3 时频次 >= 1 即可提示。
 */
export function suggestActivityCorrection(
  activity: string,
  freqMap: Map<string, number>,
): string | null {
  const act = activity.trim();
  if (act.length < 2) return null;
  if ((freqMap.get(act) ?? 0) > 0) return null;

  const minCount = act.length <= 2 ? 2 : 1;
  const maxDiff = act.length >= 5 ? 2 : 1;
  let bestWord: string | null = null;
  let bestScore = -1;

  for (const [candidate, count] of freqMap.entries()) {
    if (count < minCount) continue;
    if (candidate.length !== act.length) continue;
    const diff = hammingDistance(act, candidate);
    if (diff >= 1 && diff <= maxDiff) {
      if (diff === 2 && count < 2) continue;
      // Prefer fewer differing chars, then higher frequency
      const score = (3 - diff) * 10000 + count;
      if (score > bestScore) {
        bestScore = score;
        bestWord = candidate;
      }
    }
  }
  return bestWord;
}

function hammingDistance(a: string, b: string): number {
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      diff++;
      if (diff > 2) return diff;
    }
  }
  return diff;
}
