import { describe, it, expect } from "vitest";
import { parseBatchText, parseCnOrArNumber } from "../src/batchParser";

function simplify(res: ReturnType<typeof parseBatchText>) {
  return res.segments.map(s => `${s.date} ${s.start}-${s.end} ${s.activity}`);
}

function simplifyTimes(res: ReturnType<typeof parseBatchText>) {
  return res.segments.map(s => `${s.date} ${s.start}-${s.end}`);
}

describe("parseCnOrArNumber", () => {
  it("parses Arabic, Chinese, stuttered, and mixed numbers", () => {
    expect(parseCnOrArNumber("0")).toBe(0);
    expect(parseCnOrArNumber("零")).toBe(0);
    expect(parseCnOrArNumber("两")).toBe(2);
    expect(parseCnOrArNumber("十")).toBe(10);
    expect(parseCnOrArNumber("十十一点".replace("点", ""))).toBe(11);
    expect(parseCnOrArNumber("4十五")).toBe(45);
    expect(parseCnOrArNumber("三十五")).toBe(35);
    expect(parseCnOrArNumber("二十四")).toBe(24);
  });
});

describe("parseBatchText — 19 real samples regression", () => {
  it("Sample 1: hand-typed with date prefix and trailing meta sentence", () => {
    const text = `10-16 早上0点-8点 睡觉
8点-8点半 洗漱
8点半-9点20分 做家务
9点20分-9点45分 通勤
9点45分-10点10分 做家务
10点10分-10点35分 通勤c
尝试写入吧！`;
    const res = parseBatchText(text, {
      baseDate: "2026-10-16",
      todayDate: "2026-10-16",
      nowHHMM: "12:36",
    });
    expect(simplifyTimes(res)).toEqual([
      "2026-10-16 00:00-08:00",
      "2026-10-16 08:00-08:30",
      "2026-10-16 08:30-09:20",
      "2026-10-16 09:20-09:45",
      "2026-10-16 09:45-10:10",
      "2026-10-16 10:10-10:35",
    ]);
    expect(res.segments[0].activity).toBe("睡觉");
    expect(res.segments[5].activity).not.toContain("尝试写入");
  });

  it("Sample 2: date detection, inline activity, missing connector, 24:00", () => {
    const text = `10-15时间记录
0点32分睡觉睡到早上8点半
早上8点半到9点洗漱
9点到9点半早饭
9点半到10点做家务
10点到10点35分骑自行车通勤
10点35分到13点45分工作
13点45分到下午6点半工作
18点半到19点半通勤
19点半到22点 boa livehouse音乐会
22点22点45分 打车回家
22点45分到23点30分 做家务
23点30分到24点 洗澡`;
    const res = parseBatchText(text, {
      baseDate: "2026-10-15",
      todayDate: "2026-10-16",
      nowHHMM: "13:45",
      existingLastEnd: "00:32",
    });
    expect(simplifyTimes(res)).toEqual([
      "2026-10-15 00:32-08:30",
      "2026-10-15 08:30-09:00",
      "2026-10-15 09:00-09:30",
      "2026-10-15 09:30-10:00",
      "2026-10-15 10:00-10:35",
      "2026-10-15 10:35-13:45",
      "2026-10-15 13:45-18:30",
      "2026-10-15 18:30-19:30",
      "2026-10-15 19:30-22:00",
      "2026-10-15 22:00-22:45",
      "2026-10-15 22:45-23:30",
      "2026-10-15 23:30-24:00",
    ]);
    expect(res.segments[0].activity).toBe("睡觉");
    expect(res.segments[8].activity).toBe("boa livehouse音乐会");
    expect(res.segments[9].activity).toBe("打车回家");

    // When opened on 10-16, detectedDate should catch 10-15
    const resWrongDay = parseBatchText(text, {
      baseDate: "2026-10-16",
      todayDate: "2026-10-16",
      nowHHMM: "13:45",
    });
    expect(resWrongDay.detectedDate).toBe("2026-10-15");
  });

  it("Sample 3: zero punctuation, mixed numerals (4十五), 再->在, future-end flag", () => {
    const text =
      "美国早上10点三十五分到下午下午一点15都在工作下午一点15到下午一点4十五分在午饭下午一点四十五分到下午两点十五分再通勤下午两点十五分到晚上8点再工作晚上8点到晚上8点半再吃晚饭晚上8点半到晚上10点半再工作";
    const res = parseBatchText(text, {
      baseDate: "2026-10-16",
      todayDate: "2026-10-16",
      nowHHMM: "22:21",
      existingLastEnd: "10:35",
    });
    expect(simplify(res)).toEqual([
      "2026-10-16 10:35-13:15 工作",
      "2026-10-16 13:15-13:45 午饭",
      "2026-10-16 13:45-14:15 通勤",
      "2026-10-16 14:15-20:00 工作",
      "2026-10-16 20:00-20:30 吃晚饭",
      "2026-10-16 20:30-22:30 工作",
    ]);
    expect(res.segments[5].flags).toContain("future-end");
  });

  it("Sample 4: cross-midnight, spoken self-correction, stuttered 十十一点", () => {
    const text =
      "十点半到，嗯，十一点半是在写日记，然后十一点半到十二点钟是骑自行车回家，十一呃零点到一点在洗澡，一点到两点在看视频，这等于过一度到。今天也就是十月十七号了，十月十七号的两点到，呃，对不起，说错了，可能是一点到两点半在看视频，两点半到早上十点钟在睡觉，早上十点到早上十点半在洗漱，早上十点半到早上十一点在吃早饭，早上十十一点到早上十二点半在看视频。";
    const res = parseBatchText(text, {
      baseDate: "2026-10-16",
      todayDate: "2026-10-17",
      nowHHMM: "12:38",
      existingLastEnd: "22:30",
    });
    expect(simplify(res)).toEqual([
      "2026-10-16 22:30-23:30 写日记",
      "2026-10-16 23:30-24:00 骑自行车回家",
      "2026-10-17 00:00-01:00 洗澡",
      "2026-10-17 01:00-02:30 看视频",
      "2026-10-17 02:30-10:00 睡觉",
      "2026-10-17 10:00-10:30 洗漱",
      "2026-10-17 10:30-11:00 吃早饭",
      "2026-10-17 11:00-12:30 看视频",
    ]);
  });

  it("Sample 5: Sogou misplaced periods, ~ connector, half-spoken 7点吃晚饭", () => {
    const text =
      "12点半~1点钟吃午饭，1点钟~1点半做家务，1点半~2点骑自行车，2点~5点比赛，5点~5点半通勤，骑自行车5点半~6点洗澡，6点~7点看视频。7点吃晚饭，7点~7点半吃晚饭，7点半到。9点钟看视频，9点~9点半。做家务9点半~10点。打车";
    const res = parseBatchText(text, {
      baseDate: "2026-10-17",
      todayDate: "2026-10-17",
      nowHHMM: "21:59",
      existingLastEnd: "12:30",
    });
    expect(simplifyTimes(res)).toEqual([
      "2026-10-17 12:30-13:00",
      "2026-10-17 13:00-13:30",
      "2026-10-17 13:30-14:00",
      "2026-10-17 14:00-17:00",
      "2026-10-17 17:00-17:30",
      "2026-10-17 17:30-18:00",
      "2026-10-17 18:00-19:00",
      "2026-10-17 19:00-19:30",
      "2026-10-17 19:30-21:00",
      "2026-10-17 21:00-21:30",
      "2026-10-17 21:30-22:00",
    ]);
    expect(res.segments[10].flags).toContain("future-end");
  });

  it("Sample 6: day-only date prefix, inline chatter, repeated end time", () => {
    const text =
      "二十一号的话，首先是凌晨的零点到三点，其实上，呃，我在看视频，对不起，我不有点不乖了哈。然后三点到八点半在睡觉，八点半到九点钟在学习，九点钟到九点十五分在洗漱，九点十五分到九点四十五分在吃早饭，九点四十五分到早上十点十五分。嗯，在通勤自行车，早上十点十五分到早上，呃，到中午十二点半在工作，中午十二点半到中午十二点四十分在上厕所，中午十二点四十分到一点，下午一点钟在通勤骑自行车。";
    const res = parseBatchText(text, {
      baseDate: "2026-10-21",
      todayDate: "2026-10-21",
      nowHHMM: "13:08",
    });
    expect(simplifyTimes(res)).toEqual([
      "2026-10-21 00:00-03:00",
      "2026-10-21 03:00-08:30",
      "2026-10-21 08:30-09:00",
      "2026-10-21 09:00-09:15",
      "2026-10-21 09:15-09:45",
      "2026-10-21 09:45-10:15",
      "2026-10-21 10:15-12:30",
      "2026-10-21 12:30-12:40",
      "2026-10-21 12:40-13:00",
    ]);
    expect(res.segments[0].activity).toBe("看视频");
  });

  it("Sample 7: complex 不是 self-correction + empty interval overwrite", () => {
    const text =
      "10月20号的话，早上0点~7点半在睡觉，早上7点半~8点在洗漱，早上8点到。9点在看视频，呃，早上9点~9点半在做家务，早上9点半~10:20在通勤，嗯，早上10:20~下午1:40在工作，下午1:40~下午2点。在吃午饭，下午2点~下午2点半在游戏下午2点半到下午。6:50在工作，晚上6:50~晚上7:20在吃晚饭，晚上7:20~晚上8:20。呃，在通勤骑自行车，晚上8:20~晚上9点钟，呃，在看视频和女朋友一起，然后晚上9点~晚上10点在做家务，晚上10点~晚上10点半打车回家，晚上10点半~晚上11点半，晚上11点吧，不是11点半~晚上11点是在洗澡，晚上11点~晚上12点。晚上十一点到晚上十一点半在看视频，晚上十一点半到晚上十二点再呃，做写日记，谢谢嗯";
    const res = parseBatchText(text, {
      baseDate: "2026-10-20",
      todayDate: "2026-10-21",
      nowHHMM: "13:11",
    });
    expect(res.segments).toHaveLength(17);
    expect(res.segments[14]).toMatchObject({ start: "22:30", end: "23:00", activity: "洗澡" });
    expect(res.segments[15]).toMatchObject({ start: "23:00", end: "23:30", activity: "看视频" });
    expect(res.segments[16]).toMatchObject({ start: "23:30", end: "24:00", activity: "写日记" });
  });

  it("Sample 8: 7点~晚上7点~晚上9点 repeated start + 在在洗澡", () => {
    const text =
      "嗯，7点~晚上7点~晚上9点是在嗯比赛，然后晚上9点~晚上10点钟在通勤坐地铁回家，晚上10点~晚上11点在和女朋友视频通话，晚上11点~晚上11点半在在洗澡晚上十一点半到晚上十二点再做时间记录";
    const res = parseBatchText(text, {
      baseDate: "2026-10-22",
      todayDate: "2026-10-24",
      nowHHMM: "21:00",
      existingLastEnd: "19:00",
    });
    expect(simplify(res)).toEqual([
      "2026-10-22 19:00-21:00 比赛",
      "2026-10-22 21:00-22:00 通勤坐地铁回家",
      "2026-10-22 22:00-23:00 和女朋友视频通话",
      "2026-10-22 23:00-23:30 洗澡",
      "2026-10-22 23:30-24:00 做时间记录",
    ]);
  });

  it("Sample 9: A到B到C self-correction + 晚上十二点到晚上一点 midnight overflow", () => {
    const text =
      "嗯，十月二十三号的凌晨零点到凌晨一点在看视频，一点到八点半在睡觉，八点半到九点半在做家务，九点半到九点四十五分在洗漱，九点四十五分到十点半到十点四十五分在通勤。十点四十五分到十一点四十五分在工作，十一点四十五分到呃十二点十分在通勤打车，十二点十分到呃下午一点四十分在吃午饭，下午一点四十分到下午两点在通勤打车回公司，下午两点到下午。六点半在工作，晚上六点半到晚上呃七点十分在吃晚饭，晚上七点十分到晚上七点半在工作，晚上七点半到晚上八点半在通勤坐地铁回家，晚上八点半到晚上。九点半在做家务，晚上九点半到晚上十点半在和女朋友通话，晚上十点半到晚上十一点半在洗澡，晚上十一点半到晚上十二点在做时间记录，晚上十二点到晚上一点在看视频。";
    const res = parseBatchText(text, {
      baseDate: "2026-10-23",
      todayDate: "2026-10-24",
      nowHHMM: "21:03",
    });
    expect(res.segments).toHaveLength(18);
    expect(res.segments[4]).toMatchObject({ start: "09:45", end: "10:45", activity: "通勤" });
    expect(res.segments[4].flags).toContain("self-corrected");
    expect(res.segments[17]).toMatchObject({
      date: "2026-10-24",
      start: "00:00",
      end: "01:00",
      activity: "看视频",
    });
  });

  it("Sample 10: 再到 / 是到 / contradictory period words", () => {
    const text =
      "呃，凌晨1点~凌晨1点半在看视频，凌晨1点半~凌晨5点半昏睡过去，凌晨5点半~凌晨10点半，再到早上10点半在睡觉，早上10点半~早上11点在洗漱，早上11点~早上11点半在做家务，早上11点半到早上。12点再打车，早上12点~下午1:10，是到下午1:20再和爸妈吃午饭。下午1:20到。下午1:40在上厕所，下午1:40到下午呃2点在骑自行车。下午2点到下午。4:20在比赛下午4:20到下午。5点在坐地铁，下午5点，晚上5点~晚上7点在和女朋友吃晚饭，晚上7点~晚上8点做。地铁回家，晚上8点到。晚上9点在家洗澡，晚上9点~晚上9:10再坐公交车去女朋友那边";
    const res = parseBatchText(text, {
      baseDate: "2026-10-24",
      todayDate: "2026-10-24",
      nowHHMM: "21:08",
      existingLastEnd: "01:00",
    });
    expect(res.segments).toHaveLength(15);
    expect(res.segments[2]).toMatchObject({ start: "05:30", end: "10:30", activity: "睡觉" });
    expect(res.segments[6]).toMatchObject({ start: "12:00", end: "13:20", activity: "和爸妈吃午饭" });
    expect(res.segments[11]).toMatchObject({ start: "17:00", end: "19:00", activity: "和女朋友吃晚饭" });
    expect(res.segments[14]).toMatchObject({ start: "21:00", end: "21:10" });
    expect(res.segments[14].flags).toContain("future-end");
  });

  it("Sample 11: leading meta with time + mid-text date switch to next day", () => {
    const text =
      "呃，接着补，嗯，九点二十分之后的记录嘛，然后九点二十分到十点是做家务，十点到十一点半是和女朋友，呃，就玩耍，十一点半到十二点是看视频，然后十月二十五号的零点到凌晨一点。嗯，是看视频。凌晨一点到凌晨两点也是在看视频。凌晨两点到早上十点十五分是，哦、呃，睡觉。";
    const res = parseBatchText(text, {
      baseDate: "2026-10-24",
      todayDate: "2026-10-26",
      nowHHMM: "13:59",
      existingLastEnd: "21:20",
    });
    expect(simplifyTimes(res)).toEqual([
      "2026-10-24 21:20-22:00",
      "2026-10-24 22:00-23:30",
      "2026-10-24 23:30-24:00",
      "2026-10-25 00:00-01:00",
      "2026-10-25 01:00-02:00",
      "2026-10-25 02:00-10:15",
    ]);
  });

  it("Sample 12: leading noise 10:2010月25号, 晚上四10:45, slip 11:20->11:00->12:00, overflow", () => {
    const text =
      "这条是10:2010月25号的记录，10月25号我是用搜狗语音来呃输入的，首先10月25号的话，从早上10:15~早上11点呃洗漱，然后早上11点~早上12点是做家务，早上12点~早上12点半是通勤回家，早上12点半~中午1点是在吃午饭蛋包饭啊，中午1点~下午2点是在通勤坐地铁。下午2点~下午5点是在比赛，下午5点~下午5:15在上厕所，下午5:15到，呃，下午6:20是在通行，坐地铁回家，呃，晚上6:20到。晚上7点是在洗澡，晚上7点~晚上7点半在吃晚饭，晚上7点半到晚上。8点半，嗯，在看视频，谷爱凌晚上8点半到。晚上9点在通勤坐打车去餐厅，晚上9点~晚上10:15是在嗯吃第二顿晚饭，就是火锅。呃，晚上10:15~晚上10:45啊，谢谢，谢谢，嗯，打车回家，晚上四10:45~晚上11:20再做家务，晚上11:20到。晚上11点晚到晚上12点是在呃洗。谢谢时间记录，晚上十二点到晚上十二点二十分在洗漱。那这是十月二十六号的记录了，已经到了";
    const res = parseBatchText(text, {
      baseDate: "2026-10-25",
      todayDate: "2026-10-26",
      nowHHMM: "14:02",
      existingLastEnd: "10:15",
    });
    expect(res.segments).toHaveLength(17);
    expect(res.segments[0]).toMatchObject({ date: "2026-10-25", start: "10:15", end: "11:00" });
    expect(res.segments[14]).toMatchObject({ date: "2026-10-25", start: "22:45", end: "23:20" });
    expect(res.segments[15]).toMatchObject({ date: "2026-10-25", start: "23:20", end: "24:00" });
    expect(res.segments[16]).toMatchObject({
      date: "2026-10-26",
      start: "00:00",
      end: "00:20",
      activity: "洗漱",
    });
  });

  it("Sample 13: filler inside number (九、呃、点), 24h+12h repeat, 到到", () => {
    const text =
      "十月二十六号凌晨，呃零点二十分到早上的七点半在睡觉，早上七点半到早上八点钟在和女朋友缠绵，早上七点、呃、早上八点钟到早上八点半在做家务，早上八点半到早上嗯九、呃、点在洗漱，早上九点到早上九点四十五分在通勤骑自行车到公司，早上九点四十五分到早上。十点十分在吃早饭，早上十点十分到到十三点五十分，就是下午一点五十分是在工作，下午一点五十分到下午两点在上厕所。";
    const res = parseBatchText(text, {
      baseDate: "2026-10-26",
      todayDate: "2026-10-26",
      nowHHMM: "14:04",
      existingLastEnd: "00:20",
    });
    expect(simplify(res)).toEqual([
      "2026-10-26 00:20-07:30 睡觉",
      "2026-10-26 07:30-08:00 和女朋友缠绵",
      "2026-10-26 08:00-08:30 做家务",
      "2026-10-26 08:30-09:00 洗漱",
      "2026-10-26 09:00-09:45 通勤骑自行车到公司",
      "2026-10-26 09:45-10:10 吃早饭",
      "2026-10-26 10:10-13:50 工作",
      "2026-10-26 13:50-14:00 上厕所",
    ]);
  });

  it("Sample 14: half-spoken 十, 到到到, empty interval overwrite", () => {
    const text =
      "这是用 Cloud 输入，然后我们先来记录十月二十八号的情况吧。嗯，十月二十八号我们，嗯，零点到一点在看视频，一点到八点在睡觉，八点到，嗯，八点半在学习，八点半到九点在洗漱，九点到九点半在做家务，九点半到十，嗯，十点四十五分在通勤骑自行车，十点四十五分到。嗯，下午的一点半在工作，下午一点半到下午两点半在学习，下午两点半到到到晚上呃七点半在工作，晚上七点半到晚上八点。在玩游戏，晚上八点到晚上九点，晚上八点到晚上八点半在通勤骑自行车，晚上八点半到晚上，嗯、呃，九点半在吃晚饭，晚上九点半到晚上十点半在洗澡，晚上十点半到晚上十点四十五分在和女朋友聊天，晚上十点四十五分到晚上十一点在做时间记录。";
    const res = parseBatchText(text, {
      baseDate: "2026-10-28",
      todayDate: "2026-10-28",
      nowHHMM: "22:59",
    });
    expect(res.segments).toHaveLength(15);
    expect(res.segments[5]).toMatchObject({ start: "09:30", end: "10:45", activity: "通勤骑自行车" });
    expect(res.segments[10]).toMatchObject({ start: "20:00", end: "20:30", activity: "通勤骑自行车" });
    expect(res.segments[14]).toMatchObject({ start: "22:45", end: "23:00", activity: "做时间记录" });
  });

  it("Sample 15: Sogou colon + ~ + 到 mix, trailing 12点 = 24:00", () => {
    const text =
      "下午2点~下午2:45在吃午饭，下午2:45到，嗯，晚上的7点都在工作。晚上7点~晚上7:10再吃晚饭，晚上7:10~晚上7点半再通勤骑自行车，晚上7点半~晚上8:45。在打牌，晚上8:45~晚上9点半。嗯，在通勤骑自行车，晚上9点半~晚上10:10在洗澡，晚上10:10~晚上10点半在洗漱，晚上10点半到。呃，晚上11点半在刷视频，晚上11点半~12点在做实践记录";
    const res = parseBatchText(text, {
      baseDate: "2026-10-26",
      todayDate: "2026-10-28",
      nowHHMM: "23:02",
      existingLastEnd: "14:00",
    });
    expect(res.segments).toHaveLength(10);
    expect(res.segments[0]).toMatchObject({ start: "14:00", end: "14:45", activity: "吃午饭" });
    expect(res.segments[9]).toMatchObject({ start: "23:30", end: "24:00", activity: "做实践记录" });
  });

  it("Sample 16: empty interval overwrite, 早上早上, midnight overflow", () => {
    const text =
      "凌晨0点~凌晨1点在看视频，凌晨1点到。早上8点在睡觉，早上8点~早上8点半在。嗯，刷视频，早上8点半~早上9点在学习，早上9点~早上9点半在洗漱，早上9点半~早上10点在吃早饭，早上10点~早上11点，呃，早上早上10点~早上10:15在打车，早上10:15到。早上嗯到中午的1点半都在工作。中午1点半~下午2点半在吃午饭，下午2点半到晚上的6:50在工作，晚上6:50~7:20在吃晚饭，晚上7:20~晚上8点半在通勤骑自行车，晚上8点半到晚上。9点半在做家务，晚上9点半~晚上11点半在和女朋友聊天晚上11点半~晚上12点在写日记，晚上12点~凌晨1点。在玩游戏";
    const res = parseBatchText(text, {
      baseDate: "2026-10-27",
      todayDate: "2026-10-28",
      nowHHMM: "23:06",
    });
    expect(res.segments).toHaveLength(16);
    expect(res.segments[6]).toMatchObject({ start: "10:00", end: "10:15", activity: "打车" });
    expect(res.segments[7]).toMatchObject({ start: "10:15", end: "13:30", activity: "工作" });
    expect(res.segments[15]).toMatchObject({
      date: "2026-10-28",
      start: "00:00",
      end: "01:00",
      activity: "玩游戏",
    });
  });

  it("Sample 17: period self-correction 晚上呃，下午5点 + preserves 等卡牌", () => {
    const text =
      "下午2:15~下午4点是在等卡牌，下午4点~下午5点是坐地铁回家，晚上呃，下午5点~下午6点是嗯洗澡，下午6点~下午7点是在看视频，下午7点~下午7点半在吃晚饭。下午7点半到，下午8点半在看视频。晚上八点半到晚上九点再骑自行车。晚上九点到晚上十点再做家务。晚上十点到晚上十二点再和女朋友约会";
    const res = parseBatchText(text, {
      baseDate: "2026-10-31",
      todayDate: "2026-11-7",
      nowHHMM: "13:42",
      existingLastEnd: "14:15",
    });
    expect(simplify(res)).toEqual([
      "2026-10-31 14:15-16:00 等卡牌",
      "2026-10-31 16:00-17:00 坐地铁回家",
      "2026-10-31 17:00-18:00 洗澡",
      "2026-10-31 18:00-19:00 看视频",
      "2026-10-31 19:00-19:30 吃晚饭",
      "2026-10-31 19:30-20:30 看视频",
      "2026-10-31 20:30-21:00 骑自行车",
      "2026-10-31 21:00-22:00 做家务",
      "2026-10-31 22:00-24:00 和女朋友约会",
    ]);
  });

  it("Sample 18: English/Chinese mix 查AI, 到呃晚上呃到, preserves 理卡台 for suggester", () => {
    const text =
      "呃，是搜狗输入法输入，然后呃凌晨0点~凌晨1点在呃写日记，呃，凌晨1点~早上8点半在睡觉，早上8点半~早上9点在洗漱，早上9点~早上10点在查AI早上10点~早上11点在做家务，早上11点到，嗯。早上11点半再通勤回家早上11点半~早上12点半在理卡台，早上12点半到，呃。到下午1点半在通勤坐地铁，下午1点半~下午1:45在吃午饭，下午1:45到呃晚上呃到下午5:15在比赛";
    const res = parseBatchText(text, {
      baseDate: "2026-11-1",
      todayDate: "2026-11-7",
      nowHHMM: "13:47",
    });
    expect(simplify(res)).toEqual([
      "2026-11-1 00:00-01:00 写日记",
      "2026-11-1 01:00-08:30 睡觉",
      "2026-11-1 08:30-09:00 洗漱",
      "2026-11-1 09:00-10:00 查AI",
      "2026-11-1 10:00-11:00 做家务",
      "2026-11-1 11:00-11:30 通勤回家",
      "2026-11-1 11:30-12:30 理卡台",
      "2026-11-1 12:30-13:30 通勤坐地铁",
      "2026-11-1 13:30-13:45 吃午饭",
      "2026-11-1 13:45-17:15 比赛",
    ]);
  });

  it("Sample 19: leading reply with 中午, 5点 晚上5:15~, ~0点 => 24:00", () => {
    const text =
      "是的，中午是在理卡牌，然后5点 晚上5:15~晚上6点在洗澡，晚上6点~晚上7点在看视频，晚上7点~晚上7点半在吃晚饭，晚上7点半到呃晚上8点半在学习，然后晚上8点半~晚上8点45分在骑自行车。晚上8:45~晚上9点半在呃做家务，晚上9点半~晚上10点半在学习，晚上10点半~晚上11点半在打游戏，晚上11点半~0点是在呃写日记";
    const res = parseBatchText(text, {
      baseDate: "2026-11-1",
      todayDate: "2026-11-7",
      nowHHMM: "13:52",
      existingLastEnd: "17:15",
    });
    expect(simplify(res)).toEqual([
      "2026-11-1 17:15-18:00 洗澡",
      "2026-11-1 18:00-19:00 看视频",
      "2026-11-1 19:00-19:30 吃晚饭",
      "2026-11-1 19:30-20:30 学习",
      "2026-11-1 20:30-20:45 骑自行车",
      "2026-11-1 20:45-21:30 做家务",
      "2026-11-1 21:30-22:30 学习",
      "2026-11-1 22:30-23:30 打游戏",
      "2026-11-1 23:30-24:00 写日记",
    ]);
  });

  it("supports lightweight duration expressions without breaking range syntax", () => {
    const text = "早上8点半洗漱了半小时，9点吃早饭20分钟，9点20分到10点半工作";
    const res = parseBatchText(text, {
      baseDate: "2026-12-29",
      todayDate: "2026-12-29",
      nowHHMM: "18:00",
    });
    expect(simplify(res)).toEqual([
      "2026-12-29 08:30-09:00 洗漱",
      "2026-12-29 09:00-09:20 吃早饭",
      "2026-12-29 09:20-10:30 工作",
    ]);
    expect(res.segments[0].flags).toContain("duration-inferred");
    expect(res.segments[1].flags).toContain("duration-inferred");
  });
});
