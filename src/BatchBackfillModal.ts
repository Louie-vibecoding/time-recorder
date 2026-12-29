import { App, Modal, Notice } from "obsidian";
import { Segment, TimeRecorderSettings, UndoFileSnapshot } from "./types";
import { RecordsFileManager } from "./recordsFile";
import { UndoStack } from "./undoStack";
import { addDays, getTodayDateString } from "./date";
import { isOpenEnd, nowHHMM, parseHHMM } from "./time";
import { inferCategoryId } from "./categoryInfer";
import { parseBatchText, ParsedBatchSegment } from "./batchParser";
import {
  analyzeDayMerge,
  applyDayMerge,
  DayMergeAnalysis,
  OpenIngResolution,
} from "./batchMerge";
import { buildActivityFreqMap, suggestActivityCorrection } from "./activitySuggest";
import { format, t } from "./i18n";

interface PreviewRow extends ParsedBatchSegment {
  action: "write" | "skip" | "overwrite";
  conflictStatus: "ok" | "duplicate" | "overlap";
  overlapDetail?: string;
}

/** 将 YYYY-M-D 转为 HTML <input type="date"> 所需的 YYYY-MM-DD */
function toHtmlDate(d: string): string {
  const parts = d.split("-");
  if (parts.length !== 3) return d;
  return `${parts[0]}-${parts[1].padStart(2, "0")}-${parts[2].padStart(2, "0")}`;
}

/** 将 HTML YYYY-MM-DD 转为插件数据层铁律 YYYY-M-D（不补零） */
function fromHtmlDate(d: string): string {
  const parts = d.split("-");
  if (parts.length !== 3) return d;
  return `${parseInt(parts[0], 10)}-${parseInt(parts[1], 10)}-${parseInt(parts[2], 10)}`;
}

export class BatchBackfillModal extends Modal {
  private baseDate: string;
  private rawText = "";
  private stage: "input" | "preview" = "input";

  private rows: PreviewRow[] = [];
  private detectedDate?: string;
  private analyses = new Map<string, DayMergeAnalysis>();
  private ingResolutions = new Map<string, Record<number, OpenIngResolution>>();
  private historyFreq = new Map<string, number>();

  constructor(
    app: App,
    private settings: TimeRecorderSettings,
    private recordsFile: RecordsFileManager,
    private undoStack: UndoStack,
    private onSaved?: () => void,
    initialDate?: string,
  ) {
    super(app);
    this.baseDate = initialDate ?? getTodayDateString();
  }

  async onOpen() {
    this.contentEl.addClass("tr-batch-modal");
    await this.render();
  }

  onClose() {
    this.contentEl.empty();
  }

  private async render() {
    this.contentEl.empty();
    if (this.stage === "input") {
      await this.renderInputStage();
    } else {
      this.renderPreviewStage();
    }
  }

  private async renderInputStage() {
    const { contentEl } = this;
    contentEl.createEl("h3", { text: t("batchTitle"), cls: "tr-batch-title" });

    // 基准日期选择行
    const dateRow = contentEl.createDiv({ cls: "tr-batch-date-row" });
    dateRow.createEl("label", { text: t("batchDateLabel") });

    const navWrap = dateRow.createDiv({ cls: "tr-batch-date-controls" });
    const prevBtn = navWrap.createEl("button", { text: "‹" });
    const dateInput = navWrap.createEl("input", {
      type: "date",
      cls: "tr-batch-date-input",
    });
    dateInput.value = toHtmlDate(this.baseDate);
    const nextBtn = navWrap.createEl("button", { text: "›" });

    const statusHint = contentEl.createDiv({ cls: "tr-batch-day-hint" });
    const refreshDayHint = async () => {
      try {
        const day = await this.recordsFile.readDayRecord(this.baseDate);
        const closed = day.segments.filter(s => !isOpenEnd(s.end));
        if (day.segments.length === 0) {
          statusHint.setText(t("batchDayEmpty"));
        } else {
          const lastEnd = closed.length > 0 ? closed[closed.length - 1].end : day.segments[day.segments.length - 1].start;
          statusHint.setText(format(t("batchDayHasRecords"), {
            count: String(day.segments.length),
            lastEnd,
          }));
        }
      } catch {
        statusHint.setText(t("batchDayEmpty"));
      }
    };

    prevBtn.addEventListener("click", () => {
      this.baseDate = addDays(this.baseDate, -1);
      dateInput.value = toHtmlDate(this.baseDate);
      void refreshDayHint();
    });
    nextBtn.addEventListener("click", () => {
      this.baseDate = addDays(this.baseDate, 1);
      dateInput.value = toHtmlDate(this.baseDate);
      void refreshDayHint();
    });
    dateInput.addEventListener("change", () => {
      if (dateInput.value) {
        this.baseDate = fromHtmlDate(dateInput.value);
        void refreshDayHint();
      }
    });
    await refreshDayHint();

    // 多行文本输入区
    const textarea = contentEl.createEl("textarea", {
      cls: "tr-batch-textarea",
      attr: { rows: "7", placeholder: t("batchInputPlaceholder") },
    });
    textarea.value = this.rawText;
    textarea.addEventListener("input", () => {
      this.rawText = textarea.value;
    });

    // 底部按钮
    const footer = contentEl.createDiv({ cls: "tr-form-buttons" });
    const cancelBtn = footer.createEl("button", { text: t("cancel") });
    cancelBtn.addEventListener("click", () => this.close());

    const parseBtn = footer.createEl("button", {
      text: t("batchParseBtn"),
      cls: "mod-cta",
    });
    parseBtn.addEventListener("click", () => void this.runParseAndPreview());
  }

  private async runParseAndPreview() {
    if (!this.rawText.trim()) {
      new Notice(t("batchEmptyInput"));
      return;
    }

    const today = getTodayDateString();
    const now = nowHHMM();

    // 读基准日已有记录，拿末段结束时间作为单调递增锚点
    let existingLastEnd: string | undefined;
    try {
      const baseDay = await this.recordsFile.readDayRecord(this.baseDate);
      const closed = baseDay.segments.filter(s => !isOpenEnd(s.end));
      if (closed.length > 0) {
        existingLastEnd = closed[closed.length - 1].end;
      }
    } catch {
      /* ignore */
    }

    const parsed = parseBatchText(this.rawText, {
      baseDate: this.baseDate,
      todayDate: today,
      nowHHMM: now,
      existingLastEnd,
    });
    this.detectedDate = parsed.detectedDate;

    // 读取近 30 天历史记录构建私人活动词库（用于错字一键建议）
    const recentContents: string[] = [];
    for (let d = 0; d < 30; d++) {
      const dt = addDays(today, -d);
      try {
        const c = await this.recordsFile.readDayContent(dt);
        if (c) recentContents.push(c);
      } catch {
        /* ignore */
      }
    }
    this.historyFreq = buildActivityFreqMap(recentContents);

    // 按日期做冲突 & 历史 ing 检测
    this.analyses.clear();
    this.ingResolutions.clear();

    const dates = Array.from(new Set(parsed.segments.map(s => s.date)));
    const rows: PreviewRow[] = [];

    for (const dt of dates) {
      let existingSegs: Segment[] = [];
      try {
        const day = await this.recordsFile.readDayRecord(dt);
        existingSegs = day.segments;
      } catch {
        /* ignore */
      }
      const daySegs = parsed.segments.filter(s => s.date === dt);
      const analysis = analyzeDayMerge(dt, daySegs, existingSegs, today);
      this.analyses.set(dt, analysis);

      const defaultIngRes: Record<number, OpenIngResolution> = {};
      for (const ingSeg of analysis.openIngSegments) {
        defaultIngRes[ingSeg.lineNumber] = { action: "keep" };
      }
      this.ingResolutions.set(dt, defaultIngRes);

      for (const seg of daySegs) {
        const ca = analysis.candidates.find(c => c.id === seg.id);
        const status = ca?.status ?? "ok";
        const overlapDetail = ca?.overlappingExisting
          ?.map(e => `${e.start}-${e.end} ${e.activity}`)
          .join(" / ");
        rows.push({
          ...seg,
          conflictStatus: status,
          overlapDetail,
          action: status === "ok" ? "write" : "skip",
        });
      }
    }

    this.rows = rows;
    this.stage = "preview";
    this.renderPreviewStage();
  }

  private renderPreviewStage() {
    const { contentEl } = this;
    contentEl.empty();

    contentEl.createEl("h3", { text: t("batchTitle"), cls: "tr-batch-title" });

    // 若检测到原文日期与当前基准日期不同，提供一键切换
    if (this.detectedDate && this.detectedDate !== this.baseDate) {
      const banner = contentEl.createDiv({ cls: "tr-batch-banner tr-batch-banner-info" });
      const switchBtn = banner.createEl("button", {
        text: format(t("batchDetectedDate"), { date: this.detectedDate }),
        cls: "tr-batch-chip-btn",
      });
      switchBtn.addEventListener("click", () => {
        this.baseDate = this.detectedDate!;
        void this.runParseAndPreview();
      });
    }

    if (this.rows.length === 0) {
      contentEl.createDiv({ text: t("batchNoResult"), cls: "tr-batch-empty-msg" });
      const footer = contentEl.createDiv({ cls: "tr-form-buttons" });
      const backBtn = footer.createEl("button", { text: t("batchBackBtn") });
      backBtn.addEventListener("click", () => {
        this.stage = "input";
        void this.render();
      });
      return;
    }

    const dates = Array.from(new Set(this.rows.map(r => r.date)));
    contentEl.createDiv({
      text: format(t("batchSummaryHeader"), {
        count: String(this.rows.length),
        days: String(dates.length),
      }),
      cls: "tr-batch-day-hint",
    });

    const listEl = contentEl.createDiv({ cls: "tr-batch-preview-list" });

    for (const dt of dates) {
      const dayRows = this.rows.filter(r => r.date === dt);
      const group = listEl.createDiv({ cls: "tr-batch-day-group" });
      group.createDiv({
        text: format(t("batchDayGroupTitle"), { date: dt, count: String(dayRows.length) }),
        cls: "tr-batch-group-title",
      });

      // 历史未结束 ing 告警卡片
      const analysis = this.analyses.get(dt);
      const resMap = this.ingResolutions.get(dt) ?? {};
      if (analysis && analysis.openIngSegments.length > 0) {
        for (const ingSeg of analysis.openIngSegments) {
          this.renderIngWarningCard(group, dt, ingSeg, resMap);
        }
      }

      for (const row of dayRows) {
        this.renderPreviewRow(group, row);
      }
    }

    // 底部操作栏
    const writeCount = this.rows.filter(r => r.action !== "skip").length;
    const footer = contentEl.createDiv({ cls: "tr-form-buttons tr-batch-footer" });
    const backBtn = footer.createEl("button", { text: t("batchBackBtn") });
    backBtn.addEventListener("click", () => {
      this.stage = "input";
      void this.render();
    });

    const confirmBtn = footer.createEl("button", {
      text: format(t("batchConfirmBtn"), { count: String(writeCount) }),
      cls: "mod-cta",
    });
    if (writeCount === 0) confirmBtn.setAttribute("disabled", "true");
    confirmBtn.addEventListener("click", () => void this.commitWrite());
  }

  private renderIngWarningCard(
    parent: HTMLElement,
    date: string,
    ingSeg: Segment,
    resMap: Record<number, OpenIngResolution>,
  ) {
    const card = parent.createDiv({ cls: "tr-batch-ing-card" });
    card.createDiv({
      text: format(t("batchIngWarn"), { start: ingSeg.start, activity: ingSeg.activity }),
      cls: "tr-batch-ing-text",
    });

    const cur = resMap[ingSeg.lineNumber] ?? { action: "keep" };
    const controls = card.createDiv({ cls: "tr-batch-ing-actions" });

    const delBtn = controls.createEl("button", {
      text: t("batchIngDelete"),
      cls: cur.action === "delete" ? "mod-cta" : "",
    });
    delBtn.addEventListener("click", () => {
      resMap[ingSeg.lineNumber] = { action: "delete" };
      this.ingResolutions.set(date, resMap);
      this.renderPreviewStage();
    });

    const closeBtn = controls.createEl("button", {
      text: t("batchIngClose"),
      cls: cur.action === "close" ? "mod-cta" : "",
    });
    closeBtn.addEventListener("click", () => {
      const defEnd = cur.action === "close" ? cur.endTime : "24:00";
      resMap[ingSeg.lineNumber] = { action: "close", endTime: defEnd };
      this.ingResolutions.set(date, resMap);
      this.renderPreviewStage();
    });

    if (cur.action === "close") {
      const endInput = controls.createEl("input", {
        type: "text",
        cls: "tr-batch-time-input",
        attr: { placeholder: "HH:MM" },
      });
      endInput.value = cur.endTime;
      endInput.addEventListener("change", () => {
        resMap[ingSeg.lineNumber] = { action: "close", endTime: endInput.value.trim() || "24:00" };
        this.ingResolutions.set(date, resMap);
      });
    }

    const keepBtn = controls.createEl("button", {
      text: t("batchIngKeep"),
      cls: cur.action === "keep" ? "mod-cta" : "",
    });
    keepBtn.addEventListener("click", () => {
      resMap[ingSeg.lineNumber] = { action: "keep" };
      this.ingResolutions.set(date, resMap);
      this.renderPreviewStage();
    });
  }

  private renderPreviewRow(parent: HTMLElement, row: PreviewRow) {
    const catId = inferCategoryId(row.activity, this.settings.categories);
    const cat = this.settings.categories.find(c => c.id === catId);
    const isOther = catId === "other";
    const isConflict = row.conflictStatus === "overlap";
    const isDup = row.conflictStatus === "duplicate";
    const isWarn =
      isOther ||
      row.flags.includes("self-corrected") ||
      row.flags.includes("future-end");

    const rowCls = [
      "tr-batch-row",
      isConflict ? "tr-batch-row-error" : isWarn ? "tr-batch-row-warn" : "",
      row.action === "skip" ? "tr-batch-row-skipped" : "",
    ]
      .filter(Boolean)
      .join(" ");

    const card = parent.createDiv({ cls: rowCls });

    // 第一行：起止时间 + 分类徽章 + 删除
    const topLine = card.createDiv({ cls: "tr-batch-row-top" });

    const startInput = topLine.createEl("input", {
      type: "text",
      cls: "tr-batch-time-input",
    });
    startInput.value = row.start;
    startInput.addEventListener("change", () => {
      row.start = startInput.value.trim();
    });

    topLine.createSpan({ text: "-", cls: "tr-batch-dash" });

    const endInput = topLine.createEl("input", {
      type: "text",
      cls: "tr-batch-time-input",
    });
    endInput.value = row.end;
    endInput.addEventListener("change", () => {
      row.end = endInput.value.trim();
    });

    const catBadge = topLine.createSpan({
      cls: isOther ? "tr-batch-cat-badge tr-batch-cat-other" : "tr-batch-cat-badge",
      text: cat ? `${cat.emoji} ${cat.name}` : `❓ ${t("otherName")}`,
    });

    const delBtn = topLine.createEl("button", {
      text: "×",
      cls: "tr-batch-del-btn",
    });
    delBtn.addEventListener("click", () => {
      this.rows = this.rows.filter(r => r.id !== row.id);
      this.renderPreviewStage();
    });

    // 第二行：活动名输入框
    const actInput = card.createEl("input", {
      type: "text",
      cls: "tr-batch-act-input",
    });
    actInput.value = row.activity;
    actInput.addEventListener("input", () => {
      row.activity = actInput.value;
      const newCatId = inferCategoryId(row.activity, this.settings.categories);
      const newCat = this.settings.categories.find(c => c.id === newCatId);
      catBadge.setText(newCat ? `${newCat.emoji} ${newCat.name}` : `❓ ${t("otherName")}`);
      catBadge.toggleClass("tr-batch-cat-other", newCatId === "other");
    });

    // 第三行：标签提示 & 快捷交互芯片
    const chips = card.createDiv({ cls: "tr-batch-chips" });

    // 私人历史词库错字一键建议
    const suggestion = suggestActivityCorrection(row.activity, this.historyFreq);
    if (suggestion) {
      const sugBtn = chips.createEl("button", {
        text: format(t("batchSuggestChip"), { word: suggestion }),
        cls: "tr-batch-chip-btn tr-batch-chip-suggest",
      });
      sugBtn.addEventListener("click", () => {
        row.activity = suggestion;
        this.renderPreviewStage();
      });
    }

    if (row.flags.includes("self-corrected")) {
      chips.createSpan({ text: `🟡 ${t("batchFlagCorrected")}`, cls: "tr-batch-tag" });
    }
    if (row.flags.includes("duration-inferred")) {
      chips.createSpan({ text: `⏱ ${t("batchFlagDuration")}`, cls: "tr-batch-tag" });
    }
    if (row.flags.includes("future-end") && row.end !== "ing") {
      chips.createSpan({ text: `🟡 ${t("batchFlagFuture")}`, cls: "tr-batch-tag" });
      const ingBtn = chips.createEl("button", {
        text: t("batchToIng"),
        cls: "tr-batch-chip-btn",
      });
      ingBtn.addEventListener("click", () => {
        row.end = "ing";
        this.renderPreviewStage();
      });
    }
    if (isOther) {
      chips.createSpan({ text: `🟡 ${t("batchFlagOther")}`, cls: "tr-batch-tag" });
    }

    if (isDup) {
      chips.createSpan({ text: `⚪ ${t("batchDupNote")}`, cls: "tr-batch-tag" });
    }

    if (isConflict) {
      chips.createSpan({
        text: `🔴 ${format(t("batchOverlapNote"), { detail: row.overlapDetail ?? "" })}`,
        cls: "tr-batch-tag tr-batch-tag-error",
      });
      const skipBtn = chips.createEl("button", {
        text: t("batchActSkip"),
        cls: row.action === "skip" ? "tr-batch-chip-btn mod-cta" : "tr-batch-chip-btn",
      });
      skipBtn.addEventListener("click", () => {
        row.action = "skip";
        this.renderPreviewStage();
      });
      const ovBtn = chips.createEl("button", {
        text: t("batchActOverwrite"),
        cls: row.action === "overwrite" ? "tr-batch-chip-btn mod-cta" : "tr-batch-chip-btn",
      });
      ovBtn.addEventListener("click", () => {
        row.action = "overwrite";
        this.renderPreviewStage();
      });
    }
  }

  private async commitWrite() {
    const activeRows = this.rows.filter(r => r.action !== "skip");
    if (activeRows.length === 0) {
      new Notice(t("batchWriteNothing"));
      return;
    }

    // 校验所有待写行的时间格式（开始 < 结束，且活动非空）
    for (const r of activeRows) {
      const sMin = parseHHMM(r.start);
      if (isNaN(sMin) || !r.activity.trim()) {
        new Notice(t("batchInvalidRow"));
        return;
      }
      if (r.end !== "ing") {
        const eMin = r.end === "24:00" ? 1440 : parseHHMM(r.end);
        if (isNaN(eMin) || eMin <= sMin) {
          new Notice(t("batchInvalidRow"));
          return;
        }
      }
    }

    // 校验历史 ing 段补填的结束时间
    for (const resMap of this.ingResolutions.values()) {
      for (const res of Object.values(resMap)) {
        if (res.action === "close") {
          const eMin = res.endTime === "24:00" ? 1440 : parseHHMM(res.endTime);
          if (isNaN(eMin)) {
            new Notice(t("batchInvalidRow"));
            return;
          }
        }
      }
    }

    const dates = Array.from(new Set(activeRows.map(r => r.date)));
    const snapshots: UndoFileSnapshot[] = [];
    const mergedByDate = new Map<string, string>();

    try {
      for (const dt of dates) {
        await this.recordsFile.ensureFileExists(dt);
        const filePath = this.recordsFile.getDayFilePath(dt);
        const before = await this.recordsFile.readDayContent(dt);
        snapshots.push({ filePath, beforeLines: before.split("\n") });

        const dayRows = this.rows.filter(r => r.date === dt);
        const actions: Record<string, "write" | "skip" | "overwrite"> = {};
        for (const r of dayRows) actions[r.id] = r.action;

        const merged = applyDayMerge(before, dayRows, {
          actions,
          ingResolutions: this.ingResolutions.get(dt),
        });
        mergedByDate.set(dt, merged);
      }

      // 一次原子撤销快照：点一次撤销还原所有涉及日期文件
      if (snapshots.length > 0) {
        const [first, ...rest] = snapshots;
        this.undoStack.push({
          filePath: first.filePath,
          beforeLines: first.beforeLines,
          extraFiles: rest.length > 0 ? rest : undefined,
          description: `Batch backfill ${activeRows.length} segments (${dates.length} days)`,
          timestamp: Date.now(),
        });
      }

      for (const [dt, content] of mergedByDate.entries()) {
        await this.recordsFile.writeDayContent(dt, content);
      }

      new Notice(
        format(t("batchWriteDone"), {
          count: String(activeRows.length),
          days: String(dates.length),
        }),
      );
      this.close();
      this.onSaved?.();
    } catch (err) {
      new Notice(t("saveFailed") + (err as Error).message);
      console.error("Batch backfill failed", err);
    }
  }
}
