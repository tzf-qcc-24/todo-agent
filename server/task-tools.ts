import { randomUUID } from "node:crypto";
import { z } from "zod";
import { parseDeadline } from "./dates.ts";
import { matchTask, normalizeText, scoreTitle } from "./task-matching.ts";
import type { Priority, Task, TaskStore } from "./task-store.ts";
import { describeTask, renderList } from "./task-view.ts";

export interface ToolContext {
  tasks: TaskStore;
  /** YYYY-MM-DD，由调用方注入，测试里可以固定。 */
  today: string;
}

export interface ToolResult {
  ok: boolean;
  /** 回给模型看的执行结果，顺便决定要不要追问。 */
  text: string;
}

const titleSchema = z.string().trim().min(1).max(200);
const prioritySchema = z.enum(["low", "medium", "high"]);

const createSchema = z.object({
  items: z
    .array(
      z.object({
        title: titleSchema,
        priority: prioritySchema.optional(),
        deadline: z.string().trim().min(1).optional(),
      }),
    )
    .min(1)
    .max(20),
});

const listSchema = z.object({
  status: z.enum(["all", "todo", "done"]).optional(),
  due: z.enum(["today", "overdue"]).optional(),
});

const refSchema = z.string().trim().min(1);
const refsSchema = z.object({ refs: z.array(refSchema).min(1).max(10) });

const updateSchema = z
  .object({
    ref: refSchema,
    title: titleSchema.optional(),
    priority: prioritySchema.optional(),
    deadline: z.string().trim().min(1).optional(),
  })
  .refine(
    (value) =>
      value.title !== undefined || value.priority !== undefined || value.deadline !== undefined,
    {
      message: "至少给出一个要改的字段。",
    },
  );

const subtaskSchema = z.object({ ref: refSchema, titles: z.array(titleSchema).min(1).max(10) });
const completeSubtaskSchema = z.object({
  ref: refSchema,
  subtasks: z.array(refSchema).min(1).max(10),
});

/** 模型偶尔会照抄中文优先级，这里统一成内部枚举。 */
export function normalizePriority(value: string | undefined): Priority | undefined {
  if (!value) return undefined;
  const text = value.normalize("NFKC").trim().toLowerCase();
  if (["high", "大", "高", "紧急", "重要", "p0", "p1"].includes(text)) return "high";
  if (["medium", "中", "一般", "普通", "p2"].includes(text)) return "medium";
  if (["low", "小", "低", "不急", "p3"].includes(text)) return "low";
  return undefined;
}

/** 把一批 ref 落到具体任务；只要有一条说不清，就整批不动，避免改到一半。 */
function resolveAll(
  ctx: ToolContext,
  refs: string[],
  options: { prefer?: "todo" | "done" } = {},
): { tasks: Task[] } | { problem: string } {
  const resolved: Task[] = [];
  const seen = new Set<string>();

  for (const ref of refs) {
    const match = matchTask(ctx.tasks.list(), ref, options);
    if (match.kind === "none") {
      const list = ctx.tasks.list();
      const hint = list.length
        ? `现在清单是：\n${renderList(list, ctx.today)}`
        : "现在清单是空的。";
      return { problem: `没有找到「${ref}」。${hint}` };
    }
    if (match.kind === "several") {
      const choices = match.candidates
        .map((task) => `「${describeTask(task, ctx.today)}」`)
        .join("、");
      return {
        problem: `「${ref}」可能指多条任务：${choices}。请先确认是哪一条，这次没有改动任何任务。`,
      };
    }
    if (seen.has(match.task.id)) continue;
    seen.add(match.task.id);
    resolved.push(match.task);
  }

  return { tasks: resolved };
}

function findDuplicates(ctx: ToolContext, title: string): Task | undefined {
  const wanted = normalizeText(title);
  return ctx.tasks.list().find((task) => !task.done && normalizeText(task.title) === wanted);
}

function createTasks(ctx: ToolContext, payload: z.infer<typeof createSchema>): ToolResult {
  const created: string[] = [];
  const skipped: string[] = [];
  const failed: string[] = [];

  for (const item of payload.items) {
    if (findDuplicates(ctx, item.title)) {
      skipped.push(item.title);
      continue;
    }
    const deadline = item.deadline ? parseDeadline(ctx.today, item.deadline) : undefined;
    if (item.deadline && !deadline) {
      failed.push(`${item.title}（日期「${item.deadline}」没看懂）`);
      continue;
    }
    const priority = normalizePriority(item.priority);
    const task = ctx.tasks.create(item.title, {
      ...(priority ? { priority } : {}),
      ...(deadline ? { deadline } : {}),
    });
    created.push(describeTask(task, ctx.today));
  }

  const lines: string[] = [];
  if (created.length) lines.push(`已加入 ${created.length} 条：${created.join("；")}`);
  if (skipped.length) lines.push(`这几条本来就在清单里，没有重复添加：${skipped.join("、")}`);
  if (failed.length) lines.push(`这几条没记上：${failed.join("、")}，需要换个日期说法。`);

  return { ok: created.length > 0, text: lines.join("\n") || "没有可执行的内容。" };
}

function setDone(ctx: ToolContext, refs: string[], done: boolean): ToolResult {
  const resolved = resolveAll(ctx, refs, { prefer: done ? "todo" : "done" });
  if ("problem" in resolved) return { ok: false, text: resolved.problem };

  const changed: string[] = [];
  const already: string[] = [];
  for (const task of resolved.tasks) {
    if (task.done === done) {
      already.push(task.title);
      continue;
    }
    const updated = ctx.tasks.update(task.id, { done });
    if (updated) changed.push(updated.title);
  }

  const verb = done ? "标记为已完成" : "重新打开";
  const lines: string[] = [];
  if (changed.length) lines.push(`已${verb}：${changed.join("、")}`);
  if (already.length) {
    lines.push(
      done
        ? `这几条早就是完成状态：${already.join("、")}`
        : `这几条本来就是待办：${already.join("、")}`,
    );
  }
  const remaining = ctx.tasks.list().filter((task) => !task.done).length;
  lines.push(done ? `还剩 ${remaining} 条没做。` : `现在还有 ${remaining} 条待办。`);
  return { ok: true, text: lines.join("\n") };
}

function deleteTasks(ctx: ToolContext, refs: string[]): ToolResult {
  const resolved = resolveAll(ctx, refs, { prefer: "todo" });
  if ("problem" in resolved) return { ok: false, text: resolved.problem };

  const removed: string[] = [];
  for (const task of resolved.tasks) {
    if (ctx.tasks.remove(task.id)) removed.push(task.title);
  }
  return {
    ok: true,
    text: `已删除：${removed.join("、")}。还剩 ${ctx.tasks.list().length} 条任务。`,
  };
}

function updateTask(ctx: ToolContext, payload: z.infer<typeof updateSchema>): ToolResult {
  const resolved = resolveAll(ctx, [payload.ref], { prefer: "todo" });
  if ("problem" in resolved) return { ok: false, text: resolved.problem };
  const task = resolved.tasks[0];

  const changes: Parameters<TaskStore["update"]>[1] = {};
  if (payload.title) changes.title = payload.title;
  if (payload.priority) {
    const priority = normalizePriority(payload.priority);
    if (!priority)
      return { ok: false, text: `优先级「${payload.priority}」不支持，只能是低、中、高。` };
    changes.priority = priority;
  }
  if (payload.deadline) {
    const deadline = parseDeadline(ctx.today, payload.deadline);
    if (!deadline)
      return {
        ok: false,
        text: `日期「${payload.deadline}」没看懂，可以说成今天、明天、本周五或 12月3日。`,
      };
    changes.deadline = deadline;
  }

  const updated = ctx.tasks.update(task.id, changes);
  if (!updated) return { ok: false, text: "这条任务已经不在了，可能刚被删掉。" };
  return { ok: true, text: `已更新为：${describeTask(updated, ctx.today)}。` };
}

function addSubtasks(ctx: ToolContext, payload: z.infer<typeof subtaskSchema>): ToolResult {
  const resolved = resolveAll(ctx, [payload.ref], { prefer: "todo" });
  if ("problem" in resolved) return { ok: false, text: resolved.problem };
  const task = resolved.tasks[0];

  const existing = task.subtasks ?? [];
  const added = payload.titles
    .filter((title) => !existing.some((item) => normalizeText(item.title) === normalizeText(title)))
    .map((title) => ({ id: randomUUID().slice(0, 8), title, done: false }));

  if (added.length === 0)
    return { ok: true, text: `「${task.title}」下面已经有这些子任务了，没有重复添加。` };

  const updated = ctx.tasks.update(task.id, { subtasks: [...existing, ...added] });
  if (!updated) return { ok: false, text: "这条任务已经不在了，可能刚被删掉。" };
  return {
    ok: true,
    text: `「${task.title}」新增子任务：${added.map((item) => item.title).join("、")}。`,
  };
}

function completeSubtasks(
  ctx: ToolContext,
  payload: z.infer<typeof completeSubtaskSchema>,
): ToolResult {
  const resolved = resolveAll(ctx, [payload.ref], { prefer: "todo" });
  if ("problem" in resolved) return { ok: false, text: resolved.problem };
  const task = resolved.tasks[0];
  const subtasks = task.subtasks ?? [];
  if (subtasks.length === 0) return { ok: false, text: `「${task.title}」下面还没有子任务。` };

  const next = subtasks.map((item) => ({ ...item }));
  const matched: string[] = [];
  const missing: string[] = [];

  for (const phrase of payload.subtasks) {
    const best = next
      .map((item) => ({ item, score: scoreTitle(phrase, item.title) }))
      .filter((entry) => entry.score >= 0.55)
      .sort((left, right) => right.score - left.score)[0];

    if (!best) {
      missing.push(phrase);
      continue;
    }
    if (!best.item.done) {
      best.item.done = true;
      matched.push(best.item.title);
    }
  }

  if (matched.length === 0) {
    const hint = missing.length
      ? `没有找到「${missing.join("、")}」。`
      : "这些子任务已经是完成状态。";
    return {
      ok: false,
      text: `「${task.title}」${hint}当前子任务是：${subtasks.map((item) => item.title).join("、")}。`,
    };
  }

  const updated = ctx.tasks.update(task.id, { subtasks: next });
  if (!updated) return { ok: false, text: "这条任务已经不在了，可能刚被删掉。" };

  const doneCount = next.filter((item) => item.done).length;
  const finished = doneCount === next.length && next.length > 0;
  if (finished && !updated.done) ctx.tasks.update(task.id, { done: true });

  return {
    ok: true,
    text: `「${task.title}」完成了 ${matched.join("、")}，子任务进度 ${doneCount}/${next.length}。${finished ? "全部子任务都完成，这条任务也一并标成已完成。" : ""}${missing.length ? `没找到：${missing.join("、")}。` : ""}`,
  };
}

function listTasks(ctx: ToolContext, payload: z.infer<typeof listSchema>): ToolResult {
  return { ok: true, text: renderList(ctx.tasks.list(), ctx.today, payload) };
}

function clearCompleted(ctx: ToolContext): ToolResult {
  const tasks = ctx.tasks.list();
  const closed = tasks.filter((task) => task.done);
  if (closed.length === 0) return { ok: true, text: "没有已完成的任务需要清理。" };

  for (const task of closed) ctx.tasks.remove(task.id);
  return {
    ok: true,
    text: `清掉了 ${closed.length} 条已完成的任务：${closed.map((task) => task.title).join("、")}。`,
  };
}

/** 工具名到实现的映射；新增工具时同时补上 TOOL_SPECS 和这里的处理函数。 */
export function runTool(ctx: ToolContext, name: string, rawArguments: unknown): ToolResult {
  switch (name) {
    case "create_tasks": {
      const parsed = createSchema.safeParse(rawArguments);
      if (!parsed.success)
        return { ok: false, text: "创建任务的参数不完整，需要至少一个标题（不超过 200 字）。" };
      return createTasks(ctx, parsed.data);
    }
    case "list_tasks": {
      const parsed = listSchema.safeParse(rawArguments ?? {});
      if (!parsed.success) return { ok: false, text: "查看任务的参数不合法。" };
      return listTasks(ctx, parsed.data);
    }
    case "complete_tasks": {
      const parsed = refsSchema.safeParse(rawArguments);
      if (!parsed.success) return { ok: false, text: "完成任务需要提供至少一个任务描述。" };
      return setDone(ctx, parsed.data.refs, true);
    }
    case "reopen_tasks": {
      const parsed = refsSchema.safeParse(rawArguments);
      if (!parsed.success) return { ok: false, text: "重新打开任务需要提供至少一个任务描述。" };
      return setDone(ctx, parsed.data.refs, false);
    }
    case "delete_tasks": {
      const parsed = refsSchema.safeParse(rawArguments);
      if (!parsed.success) return { ok: false, text: "删除任务需要提供至少一个任务描述。" };
      return deleteTasks(ctx, parsed.data.refs);
    }
    case "update_task": {
      const parsed = updateSchema.safeParse(rawArguments);
      if (!parsed.success) return { ok: false, text: "修改任务需要说明要改哪一条、改成什么。" };
      return updateTask(ctx, parsed.data);
    }
    case "add_subtasks": {
      const parsed = subtaskSchema.safeParse(rawArguments);
      if (!parsed.success) return { ok: false, text: "拆子任务需要说明是拆哪条任务、拆成哪几步。" };
      return addSubtasks(ctx, parsed.data);
    }
    case "complete_subtasks": {
      const parsed = completeSubtaskSchema.safeParse(rawArguments);
      if (!parsed.success) return { ok: false, text: "完成子任务需要说明是哪条任务下的哪一步。" };
      return completeSubtasks(ctx, parsed.data);
    }
    case "clear_completed": {
      return clearCompleted(ctx);
    }
    default:
      return { ok: false, text: `没有名为 ${name} 的工具。` };
  }
}

const stringArray = { type: "array", items: { type: "string" } } as const;

/** 交给 DeepSeek 的工具清单。描述里写清楚什么时候用、ref 传什么，能明显减少瞎调。 */
export const TOOL_SPECS = [
  {
    type: "function" as const,
    function: {
      name: "create_tasks",
      description:
        "把用户要记的事情加入清单。一次可以加多条。标题用用户的原话，不要自己改写或补全。",
      parameters: {
        type: "object",
        properties: {
          items: {
            type: "array",
            minItems: 1,
            items: {
              type: "object",
              properties: {
                title: { type: "string", description: "任务标题，用户原话，不超过 200 字" },
                priority: {
                  type: "string",
                  enum: ["low", "medium", "high"],
                  description: "优先级，用户明确说了才填",
                },
                deadline: {
                  type: "string",
                  description: "到期日，YYYY-MM-DD；用户说今天、明天、周五时要自己换算",
                },
              },
              required: ["title"],
            },
          },
        },
        required: ["items"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "list_tasks",
      description: "查看清单。用户问有哪些任务、还剩什么、今天有什么到期时使用。",
      parameters: {
        type: "object",
        properties: {
          status: { type: "string", enum: ["all", "todo", "done"], description: "默认 all" },
          due: {
            type: "string",
            enum: ["today", "overdue"],
            description: "只看今天到期或已逾期的任务",
          },
        },
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "complete_tasks",
      description: "把任务标记为已完成。用户说事情做完了、买好了、搞定了时使用。",
      parameters: {
        type: "object",
        properties: {
          refs: {
            ...stringArray,
            description:
              "指向任务的说法，直接用用户原话的片段，比如「牛奶」「取快递」，不要编造 id",
          },
        },
        required: ["refs"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "reopen_tasks",
      description: "把已完成的任务改回待办，用于「还没做完」「标记错了」这类纠正。",
      parameters: {
        type: "object",
        properties: { refs: { ...stringArray, description: "指向任务的说法，用用户原话片段" } },
        required: ["refs"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "delete_tasks",
      description: "从清单里彻底删除任务，不可恢复。用户说删掉、不要了、去掉时使用。",
      parameters: {
        type: "object",
        properties: { refs: { ...stringArray, description: "指向任务的说法，用用户原话片段" } },
        required: ["refs"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "update_task",
      description: "改一条任务的标题、优先级或到期日。只改其中一项时其余两项不用填。",
      parameters: {
        type: "object",
        properties: {
          ref: { type: "string", description: "指向任务的说法，用用户原话片段" },
          title: { type: "string", description: "新的标题" },
          priority: { type: "string", enum: ["low", "medium", "high"] },
          deadline: { type: "string", description: "新的到期日，YYYY-MM-DD" },
        },
        required: ["ref"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "add_subtasks",
      description: "给一条任务拆子任务。用户说这件事要分几步做时使用。",
      parameters: {
        type: "object",
        properties: {
          ref: { type: "string", description: "父任务的说法，用用户原话片段" },
          titles: { ...stringArray, description: "子任务标题，每一步一条" },
        },
        required: ["ref", "titles"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "complete_subtasks",
      description: "完成某条任务下面的某一步。全部子任务完成时父任务会自动标成已完成。",
      parameters: {
        type: "object",
        properties: {
          ref: { type: "string", description: "父任务的说法，用用户原话片段" },
          subtasks: { ...stringArray, description: "子任务的说法，用用户原话片段" },
        },
        required: ["ref", "subtasks"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "clear_completed",
      description: "一次性清掉所有已完成的任务。用户说把完成的都清理掉时使用。",
      parameters: { type: "object", properties: {} },
    },
  },
];
