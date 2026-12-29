/**
 * One time segment from a daily record.
 * end="ing" means "open" (still in progress); legacy files may use "00:00".
 */
export interface Segment {
  start: string;      // "08:30"
  end: string;        // "10:00" | "ing"(进行中) | "24:00"(真午夜) | 旧 "00:00"(进行中, 兼容)
  activity: string;   // "学习obsidian"
  categoryId: string; // inferred id (e.g., "study")
  lineNumber: number; // 0-indexed line in the source .md file
}

/** A whole day's record (the parsed contents of one .md file). */
export interface DayRecord {
  date: string;       // "2026-6-17"
  filePath: string;   // "反省日志/时间记录/2026-6-17 时间记录.md"
  segments: Segment[];
}

/** 界面语言。数据层格式（文件名/records 行）永不随语言变。 */
export type Lang = "zh" | "en" | "ja" | "ko";

/** 语言设置："auto" = 跟随 Obsidian 界面语言。 */
export type LanguageSetting = "auto" | Lang;

/** A category in the 9-grid selector. */
export interface Category {
  id: string;         // "study"
  name: string;       // "学习"
  emoji: string;      // "📚"
  aliases: string[];  // 关键词；活动名包含任一即命中本类（跟分类走，用户可编辑）
}

/** Plugin settings, persisted to data.json. */
export interface TimeRecorderSettings {
  version: number;
  language: LanguageSetting; // 界面语言；"auto" = 跟随 Obsidian（1.0.4 及之前的唯一行为）
  recordsFolder: string;     // "反省日志/时间记录"
  templatePath: string;      // "反省日志/时间记录/timer template.md"
  flashNotePath: string;     // 闪记目标笔记；"" = 未配置（点击时弹选择器）
  categories: Category[];
}

/** Snapshot of one file before a write, used by UndoEntry. */
export interface UndoFileSnapshot {
  filePath: string;
  beforeLines: string[];
}

/** A single undo step. Supports multi-file atomic restore (e.g., cross-midnight batch backfill). */
export interface UndoEntry {
  filePath: string;
  beforeLines: string[];     // full file lines snapshot before the change
  extraFiles?: UndoFileSnapshot[];
  description: string;       // human-readable, e.g., "Punched in 学习 at 16:05"
  timestamp: number;
}
