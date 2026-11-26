import type { Task } from "./task-store.ts";

/**
 * 用户描述任务时常常带着动作和语气词，比如「牛奶买好了」「取快递这条删掉吧」。
 * 这些词对匹配任务名没有信息量，先剥掉再比。
 * 顺序很重要：长的短语必须排在短的短语前面，否则「买好了」会被「好了」抢先切碎。
 */
const ACTION_PHRASES = [
  "帮我记一下",
  "帮我记一下这条",
  "帮我记",
  "帮我加一条",
  "记一下",
  "记一条",
  "加一条",
  "新增一条",
  "已经完成了",
  "已经弄完",
  "已经做好",
  "已经",
  "标记为已完成",
  "标记为完成",
  "标记成已完成",
  "标记完成",
  "标为完成",
  "改成已完成",
  "完成了",
  "完成",
  "搞定了",
  "搞定",
  "弄完了",
  "弄完",
  "弄好",
  "做完了",
  "做完",
  "办完了",
  "办完",
  "收拾好了",
  "收拾好",
  "洗好了",
  "洗好",
  "写完了",
  "写完",
  "看完了",
  "看完",
  "吃完了",
  "吃完",
  "交了",
  "好了",
  "完了",
  "删掉这条",
  "删掉",
  "删除",
  "删了",
  "去掉",
  "移除",
  "撤掉",
  "清掉",
  "不要了",
  "别要了",
  "取消完成",
  "重新打开",
  "改回待办",
  "恢复成待办",
  "恢复",
  "还没做完",
  "那条",
  "这条",
  "那个",
  "这个",
  "这些事情",
  "这件事",
  "事情",
  "任务",
  "麻烦",
  "帮我把",
  "请把",
  "一下",
  "吧",
  "呢",
  "吗",
  "啊",
  "哦",
  "了",
  "的",
  "把",
];

const ID_PATTERN = /^[0-9a-f]{4,}$/;

/** 统一大小写、全半角，并去掉空格与标点，避免「买 牛奶」和「买牛奶」被当成两条。 */
export function normalizeText(input: string): string {
  return input
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, "");
}

/** 剥掉动作词与语气词，只留下描述任务的实词。 */
export function stripActionPhrases(input: string): string {
  let text = normalizeText(input);
  for (const phrase of ACTION_PHRASES) {
    const target = normalizeText(phrase);
    if (target) text = text.split(target).join("");
  }
  return text;
}

function charOverlap(left: string, right: string): number {
  if (!left || !right) return 0;
  const a = new Set(left);
  const b = new Set(right);
  let shared = 0;
  for (const char of a) if (b.has(char)) shared += 1;
  return (2 * shared) / (a.size + b.size);
}

/**
 * 给一条任务和一句用户描述打分，1 表示完全一致。
 *
 * 中文任务名很短，按字集合重合度算比逐字比对更能容忍语序差异：
 * 「牛奶买」和「买牛奶」字集合完全重合，得分 1；「买菜」只能得 0.29，会被阈值挡掉。
 */
export function scoreTitle(query: string, title: string): number {
  const q = stripActionPhrases(query);
  const t = normalizeText(title);
  if (!q || !t) return 0;
  if (q === t) return 1;

  const shorter = q.length <= t.length ? q : t;
  const longer = q.length <= t.length ? t : q;
  if (shorter.length >= 2 && longer.includes(shorter)) {
    return 0.8 + (0.15 * shorter.length) / longer.length;
  }

  return charOverlap(q, t);
}

export type TaskMatch =
  | { kind: "one"; task: Task }
  | { kind: "several"; candidates: Task[] }
  | { kind: "none" };

export interface MatchOptions {
  /** 完成类操作偏爱未完成任务，恢复类操作偏爱已完成任务。 */
  prefer?: "todo" | "done";
}

const CANDIDATE_THRESHOLD = 0.55;
const TOP_CANDIDATES = 5;

function byPreference(options: MatchOptions) {
  return (left: Task, right: Task) => {
    if (options.prefer === "done") return Number(right.done) - Number(left.done);
    return Number(left.done) - Number(right.done);
  };
}

/** 找出所有名字接近的任务，按匹配度排序；供「批量完成」这类操作使用。 */
export function rankTasks(tasks: Task[], reference: string, options: MatchOptions = {}): Task[] {
  const raw = normalizeText(reference);
  const direct = tasks.filter((task) => task.id === reference.trim());
  if (direct.length === 1) return direct;

  if (ID_PATTERN.test(raw)) {
    const byId = tasks.filter((task) => normalizeText(task.id).startsWith(raw));
    if (byId.length >= 1) return byId;
  }

  return tasks
    .map((task) => ({ task, score: scoreTitle(reference, task.title) }))
    .filter((entry) => entry.score >= CANDIDATE_THRESHOLD)
    .sort((left, right) => right.score - left.score || byPreference(options)(left.task, right.task))
    .slice(0, TOP_CANDIDATES)
    .map((entry) => entry.task);
}

/**
 * 把一句用户描述落到唯一一条任务上。
 * 命中多条时返回候选，让对话层去追问，而不是替用户猜——删错一条真任务的代价太高。
 */
export function matchTask(tasks: Task[], reference: string, options: MatchOptions = {}): TaskMatch {
  const ranked = rankTasks(tasks, reference, options);
  if (ranked.length === 0) {
    // 用户只说「弄好了」「那条」时，参考短语几乎被剥空了，不足以指向任何任务名。
    // 这种情况下如果清单里只剩一条待办，认它就是最合理的选择。
    if (stripActionPhrases(reference).length <= 1) {
      const open = tasks.filter((task) => !task.done);
      if (open.length === 1) return { kind: "one", task: open[0] };
    }
    return { kind: "none" };
  }

  const [first, second] = ranked;
  const firstScore = scoreTitle(reference, first.title);
  const secondScore = second ? scoreTitle(reference, second.title) : 0;
  const clearlyBest = ranked.length === 1 || firstScore >= 1 || firstScore - secondScore >= 0.25;

  return clearlyBest ? { kind: "one", task: first } : { kind: "several", candidates: ranked };
}
