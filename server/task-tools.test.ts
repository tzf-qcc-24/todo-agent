import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createJsonTaskStore } from "./task-store.ts";
import { runTool, type ToolContext } from "./task-tools.ts";

const TODAY = "2026-11-25";

async function withContext(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "xiaoming-tools-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const tasks = createJsonTaskStore(join(directory, "tasks.json"));
  const context: ToolContext = { tasks, today: TODAY };
  return { context, tasks };
}

test("创建任务会把标题、优先级和到期日一起存下来", async (t) => {
  const { context, tasks } = await withContext(t);
  const result = runTool(context, "create_tasks", {
    items: [
      { title: "交房租", priority: "high", deadline: "明天" },
      { title: "取快递", deadline: "本周五" },
    ],
  });

  assert.equal(result.ok, true);
  assert.match(result.text, /已加入 2 条/);

  const stored = tasks.list();
  assert.deepEqual(
    stored.map((task) => [task.title, task.priority, task.deadline]),
    [
      ["交房租", "high", "2026-11-26"],
      ["取快递", undefined, "2026-11-27"],
    ],
  );
});

test("同一件事重复说不会在清单里加两条", async (t) => {
  const { context, tasks } = await withContext(t);
  assert.equal(runTool(context, "create_tasks", { items: [{ title: "买牛奶" }] }).ok, true);

  const again = runTool(context, "create_tasks", { items: [{ title: " 买牛奶 " }] });
  assert.equal(again.ok, false);
  assert.match(again.text, /本来就在清单里/);
  assert.equal(tasks.list().length, 1);
});

test("日期说法看不懂时拒绝创建，而不是存个坏日期", async (t) => {
  const { context, tasks } = await withContext(t);
  const result = runTool(context, "create_tasks", {
    items: [{ title: "报销", deadline: "下周八" }],
  });

  assert.equal(result.ok, false);
  assert.match(result.text, /没看懂/);
  assert.equal(tasks.list().length, 0);
});

test("任务可能指多条时整批不动，等用户确认", async (t) => {
  const { context, tasks } = await withContext(t);
  runTool(context, "create_tasks", { items: [{ title: "买牛奶" }, { title: "买牛奶两箱" }] });

  const result = runTool(context, "complete_tasks", { refs: ["牛奶"] });
  assert.equal(result.ok, false);
  assert.match(result.text, /可能指多条任务/);
  assert.deepEqual(
    tasks.list().map((task) => task.done),
    [false, false],
  );
});

test("完成、重复完成、重新打开的行为", async (t) => {
  const { context, tasks } = await withContext(t);
  runTool(context, "create_tasks", { items: [{ title: "买牛奶" }, { title: "取快递" }] });

  assert.equal(runTool(context, "complete_tasks", { refs: ["牛奶买好了"] }).ok, true);
  assert.deepEqual(
    tasks.list().map((task) => task.done),
    [true, false],
  );

  const twice = runTool(context, "complete_tasks", { refs: ["牛奶"] });
  assert.match(twice.text, /早就是完成状态/);

  assert.equal(runTool(context, "reopen_tasks", { refs: ["牛奶"] }).ok, true);
  assert.deepEqual(
    tasks.list().map((task) => task.done),
    [false, false],
  );
});

test("找不到任务时不报错崩溃，也不改任何数据", async (t) => {
  const { context, tasks } = await withContext(t);
  runTool(context, "create_tasks", { items: [{ title: "买牛奶" }] });

  const missing = runTool(context, "complete_tasks", { refs: ["交房租"] });
  assert.equal(missing.ok, false);
  assert.match(missing.text, /没有找到「交房租」/);

  const removed = runTool(context, "delete_tasks", { refs: ["交房租"] });
  assert.equal(removed.ok, false);
  assert.equal(tasks.list().length, 1);
});

test("删除任务后清单里不再有它", async (t) => {
  const { context, tasks } = await withContext(t);
  runTool(context, "create_tasks", { items: [{ title: "买牛奶" }, { title: "取快递" }] });

  const result = runTool(context, "delete_tasks", { refs: ["取快递这条删掉吧"] });
  assert.equal(result.ok, true);
  assert.deepEqual(
    tasks.list().map((task) => task.title),
    ["买牛奶"],
  );
});

test("子任务全部完成时父任务自动完成", async (t) => {
  const { context, tasks } = await withContext(t);
  runTool(context, "create_tasks", { items: [{ title: "准备答辩" }] });
  runTool(context, "add_subtasks", { ref: "答辩", titles: ["做 PPT", "写讲稿", "彩排"] });

  assert.equal(tasks.list()[0].subtasks?.length, 3);

  assert.equal(runTool(context, "complete_subtasks", { ref: "答辩", subtasks: ["PPT"] }).ok, true);
  assert.equal(tasks.list()[0].done, false);

  const finishing = runTool(context, "complete_subtasks", {
    ref: "答辩",
    subtasks: ["讲稿", "彩排"],
  });
  assert.equal(finishing.ok, true);
  assert.match(finishing.text, /这条任务也一并标成已完成/);
  assert.equal(tasks.list()[0].done, true);
});

test("改标题、优先级和到期日", async (t) => {
  const { context, tasks } = await withContext(t);
  runTool(context, "create_tasks", { items: [{ title: "买牛奶" }] });

  const result = runTool(context, "update_task", {
    ref: "牛奶",
    title: "买两盒牛奶",
    deadline: "明天",
  });
  assert.equal(result.ok, true);
  const task = tasks.list()[0];
  assert.equal(task.title, "买两盒牛奶");
  assert.equal(task.deadline, "2026-11-26");

  const badDate = runTool(context, "update_task", { ref: "牛奶", deadline: "月底" });
  assert.equal(badDate.ok, false);
});

test("清单按状态和到期日筛选", async (t) => {
  const { context } = await withContext(t);
  runTool(context, "create_tasks", {
    items: [
      { title: "今天要交的表", deadline: "今天" },
      { title: "上周就该交的表", deadline: "昨天" },
      { title: "买牛奶", deadline: "今天" },
    ],
  });
  runTool(context, "complete_tasks", { refs: ["买牛奶"] });

  assert.match(runTool(context, "list_tasks", { due: "today" }).text, /今天要交的表/);
  assert.doesNotMatch(runTool(context, "list_tasks", { due: "today" }).text, /上周就该交的表/);
  assert.match(runTool(context, "list_tasks", { due: "overdue" }).text, /上周就该交的表/);

  const open = runTool(context, "list_tasks", { status: "todo" }).text;
  assert.match(open, /还要做 2 条/);
  assert.doesNotMatch(open, /买牛奶/);

  assert.equal(runTool(context, "list_tasks", { status: "done" }).text.includes("买牛奶"), true);
});

test("清空已完成任务只删已完成的那些", async (t) => {
  const { context, tasks } = await withContext(t);
  runTool(context, "create_tasks", { items: [{ title: "买牛奶" }, { title: "取快递" }] });
  runTool(context, "complete_tasks", { refs: ["牛奶"] });

  const result = runTool(context, "clear_completed", {});
  assert.equal(result.ok, true);
  assert.deepEqual(
    tasks.list().map((task) => task.title),
    ["取快递"],
  );
});

test("未知工具名和坏参数都只返回错误文本，不抛异常", async (t) => {
  const { context } = await withContext(t);
  assert.match(runTool(context, "drop_database", {}).text, /没有名为/);
  assert.equal(runTool(context, "create_tasks", { items: [] }).ok, false);
  assert.equal(runTool(context, "complete_tasks", { refs: [] }).ok, false);
  assert.equal(runTool(context, "update_task", { ref: "牛奶" }).ok, false);
});
