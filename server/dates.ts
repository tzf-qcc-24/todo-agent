/** 日期都按 YYYY-MM-DD 字符串处理，避免把时区差异带进「今天到期」这类判断。 */

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const WEEKDAY_NAMES = ["日", "一", "二", "三", "四", "五", "六"];

export function todayIso(now: Date = new Date()): string {
  const year = now.getFullYear();
  const month = now.getMonth() + 1;
  const day = now.getDate();
  return `${year}-${pad(month)}-${pad(day)}`;
}

function pad(value: number): string {
  return value.toString().padStart(2, "0");
}

function isIsoDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
}

export function addDays(iso: string, days: number): string {
  const stamp = Date.parse(`${iso}T00:00:00Z`) + days * MS_PER_DAY;
  return new Date(stamp).toISOString().slice(0, 10);
}

/** 0 是周日，6 是周六。 */
export function weekdayOf(iso: string): number {
  return new Date(`${iso}T00:00:00Z`).getUTCDay();
}

/**
 * 把口语日期换成具体日期。
 *
 * 只有「今天 / 明天 / 后天 / 本周X / 下周X / X月X日」这类说法会被换算；
 * 换不出来就返回 undefined，调用方保留用户原话，不要让智能体自己瞎补日期。
 */
export function parseDeadline(today: string, input: string | undefined): string | undefined {
  if (!input) return undefined;
  const text = input.normalize("NFKC").trim();
  if (!text) return undefined;

  if (isIsoDate(text)) return text;

  const relative: Record<string, number> = { 今天: 0, 明天: 1, 后天: 2, 大后天: 3, 昨天: -1 };
  if (text in relative) return addDays(today, relative[text]);

  const dayMatch = text.match(/(?:(\d{1,2})\s*月\s*(\d{1,2})\s*[日号])/u);
  if (dayMatch) {
    const month = Number(dayMatch[1]);
    const day = Number(dayMatch[2]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      const candidate = `${today.slice(0, 4)}-${pad(month)}-${pad(day)}`;
      if (isIsoDate(candidate)) return candidate;
    }
  }

  const weekMatch = text.match(/(这|本|下|下个)?\s*(?:周|星期|礼拜)\s*([一二三四五六日天])/u);
  if (weekMatch) {
    const target = WEEKDAY_NAMES.indexOf(weekMatch[2].replace("天", "日"));
    const current = weekdayOf(today);
    if (target >= 0) {
      let delta = (target - current + 7) % 7;
      if (weekMatch[1]?.startsWith("下")) delta += 7;
      if (!weekMatch[1] && delta === 0) delta = 0;
      return addDays(today, delta);
    }
  }

  if (text === "本周" || text === "这周") return addDays(today, (6 - weekdayOf(today) + 7) % 7);
  if (text === "下周") return addDays(today, ((6 - weekdayOf(today) + 7) % 7) + 7);

  return undefined;
}

/** 给用户看的日期：近几天用口语，远一点用「X月X日」。 */
export function describeDeadline(deadline: string, today: string): string {
  const diff = Math.round(
    (Date.parse(`${deadline}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / MS_PER_DAY,
  );
  if (diff < 0) return `已逾期 ${deadline}`;
  if (diff === 0) return "今天到期";
  if (diff === 1) return "明天到期";
  if (diff === 2) return "后天到期";
  return `${Number(deadline.slice(5, 7))}月${Number(deadline.slice(8, 10))}日到期`;
}
