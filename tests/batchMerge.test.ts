import { describe, it, expect } from "vitest";
import { analyzeDayMerge, applyDayMerge, BatchCandidate } from "../src/batchMerge";
import { parseDayContent } from "../src/parser";
import { RecordsFileManager, VaultLike } from "../src/recordsFile";
import { UndoStack } from "../src/undoStack";
import { undoLast } from "../src/punchIn";
import { DEFAULT_SETTINGS } from "../src/settings";

function makeMemVault(initial: Record<string, string> = {}): VaultLike & { files: Record<string, string> } {
  const files: Record<string, string> = { ...initial };
  return {
    files,
    async exists(p) { return p in files; },
    async read(p) { return files[p] ?? ""; },
    async write(p, c) { files[p] = c; },
    async createFolder() {},
  };
}

describe("batchMerge", () => {
  it("detects duplicates, overlaps, and past-day open ing segments", () => {
    const existingContent = [
      "- [ ] 00:00 - 01:00 看视频",
      "- [ ] 19:40 - ing 通勤",
    ].join("\n");
    const existing = parseDayContent(existingContent, []);

    const candidates: BatchCandidate[] = [
      { id: "c1", date: "2026-11-1", start: "00:00", end: "01:00", activity: "看视频" },
      { id: "c2", date: "2026-11-1", start: "00:30", end: "01:30", activity: "打游戏" },
      { id: "c3", date: "2026-11-1", start: "19:30", end: "20:30", activity: "学习" },
    ];

    const analysis = analyzeDayMerge("2026-11-1", candidates, existing, "2026-11-7");
    expect(analysis.candidates.find(c => c.id === "c1")?.status).toBe("duplicate");
    expect(analysis.candidates.find(c => c.id === "c2")?.status).toBe("overlap");
    expect(analysis.candidates.find(c => c.id === "c3")?.status).toBe("ok");
    expect(analysis.openIngSegments).toHaveLength(1);
    expect(analysis.openIngSegments[0].activity).toBe("通勤");
  });

  it("applies overwrite, skip, and ing deletion cleanly in ascending order", () => {
    const existingContent = [
      "- [ ] 00:00 - 01:00 看视频",
      "- [ ] 19:40 - ing 通勤",
    ].join("\n");

    const candidates: BatchCandidate[] = [
      { id: "c1", date: "2026-11-1", start: "00:00", end: "01:00", activity: "打游戏" },
      { id: "c2", date: "2026-11-1", start: "19:30", end: "20:30", activity: "学习" },
      { id: "c3", date: "2026-11-1", start: "23:30", end: "24:00", activity: "写日记" },
    ];

    const merged = applyDayMerge(existingContent, candidates, {
      actions: { c1: "overwrite", c2: "write", c3: "write" },
      ingResolutions: { 1: { action: "delete" } },
    });

    expect(merged).toBe(
      [
        "- [ ] 00:00 - 01:00 打游戏",
        "- [ ] 19:30 - 20:30 学习",
        "- [ ] 23:30 - 24:00 写日记",
      ].join("\n") + "\n",
    );
  });

  it("supports closing a historical ing segment with a user-supplied end time", () => {
    const existingContent = "- [ ] 19:40 - ing 通勤\n";
    const candidates: BatchCandidate[] = [
      { id: "c1", date: "2026-11-1", start: "20:00", end: "21:00", activity: "学习" },
    ];
    const merged = applyDayMerge(existingContent, candidates, {
      actions: { c1: "write" },
      ingResolutions: { 0: { action: "close", endTime: "20:00" } },
    });
    expect(merged).toBe(
      "- [ ] 19:40 - 20:00 通勤\n- [ ] 20:00 - 21:00 学习\n",
    );
  });

  it("restores multiple files atomically in a single undoLast call", async () => {
    const vault = makeMemVault({
      "反省日志/时间记录/2026-10-24 时间记录.md": "- [ ] 21:00 - 21:20 坐公交\n",
      "反省日志/时间记录/2026-10-25 时间记录.md": "",
    });
    const mgr = new RecordsFileManager(vault, DEFAULT_SETTINGS);
    const undo = new UndoStack();

    undo.push({
      filePath: "反省日志/时间记录/2026-10-24 时间记录.md",
      beforeLines: ["- [ ] 21:00 - 21:20 坐公交", ""],
      extraFiles: [
        { filePath: "反省日志/时间记录/2026-10-25 时间记录.md", beforeLines: [""] },
      ],
      description: "Batch backfill 2 days",
      timestamp: Date.now(),
    });

    await mgr.writeDayContent("2026-10-24", "- [ ] 21:00 - 21:20 坐公交\n- [ ] 23:30 - 24:00 看视频\n");
    await mgr.writeDayContent("2026-10-25", "- [ ] 00:00 - 01:00 看视频\n");

    const ok = await undoLast(mgr, undo);
    expect(ok).toBe(true);
    expect(vault.files["反省日志/时间记录/2026-10-24 时间记录.md"]).toBe("- [ ] 21:00 - 21:20 坐公交\n");
    expect(vault.files["反省日志/时间记录/2026-10-25 时间记录.md"]).toBe("");
  });
});
