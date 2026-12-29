import { describe, it, expect } from "vitest";
import { buildActivityFreqMap, suggestActivityCorrection } from "../src/activitySuggest";

describe("activitySuggest", () => {
  it("suggests 1-char typo fixes from personal history without overriding known words", () => {
    const history = [
      "- [ ] 11:30 - 12:30 理卡牌\n- [ ] 23:30 - 24:00 做时间记录\n",
      "- [ ] 14:15 - 16:00 等卡牌\n- [ ] 23:30 - 24:00 做时间记录\n",
    ];
    const freq = buildActivityFreqMap(history);

    expect(suggestActivityCorrection("理卡台", freq)).toBe("理卡牌");
    expect(suggestActivityCorrection("做实践记录", freq)).toBe("做时间记录");
    // Already exists in history -> never disturb
    expect(suggestActivityCorrection("等卡牌", freq)).toBeNull();
    // Unrelated word -> null
    expect(suggestActivityCorrection("查AI", freq)).toBeNull();
  });
});
