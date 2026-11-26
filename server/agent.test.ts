import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { ChatMessage } from "../shared/chat.ts";
import { createAgent, type ModelCaller, type ModelReply, type ModelRequest } from "./agent.ts";
import { createJsonTaskStore } from "./task-store.ts";

const TODAY = "2026-11-25";

/** 按顺序回放脚本化的模型响应，同时记录每次请求，方便断言提示词和工具返回值。 */
function scriptedCaller(responses: ModelReply[], seen: ModelRequest[] = []): ModelCaller {
  let index = 0;
  return async (request) => {
    seen.push(request);
    const response = responses[Math.min(index, responses.length - 1)];
    index += 1;
    return response;
  };
}

/** 一次「调用工具再收尾」的完整往返。 */
function toolTurn(name: string, args: unknown, reply: string): ModelReply[] {
  return [
    {
      content: null,
      toolCalls: [
        {
          id: `call_${name}_${Math.random().toString(36).slice(2)}`,
          name,
          arguments: JSON.stringify(args),
        },
      ],
    },
    { content: reply, toolCalls: [] },
  ];
}

async function withAgent(t: TestContext, caller: ModelCaller) {
  const directory = await mkdtemp(join(tmpdir(), "xiaoming-agent-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const tasks = createJsonTaskStore(join(directory, "tasks.json"));
  const agent = createAgent({ tasks, callModel: caller, today: TODAY });
  let history: ChatMessage[] = [];

  async function say(text: string) {
    history = [...history, { role: "user", content: text }];
    const answer = await agent.reply(history);
    history = [...history, { role: "assistant", content: answer }];
    return answer;
  }

  return { tasks, agent, say };
}

test("走完 README 里的验收对话，清单状态逐步正确", async (t) => {
  const responses = [
    ...toolTurn("create_tasks", { items: [{ title: "买牛奶" }] }, "好，买牛奶记上了。"),
    ...toolTurn("create_tasks", { items: [{ title: "取快递" }] }, "取快递也加上了，现在两条待办。"),
    ...toolTurn("list_tasks", { status: "all" }, "你有两条任务：买牛奶和取快递，都还没做。"),
    ...toolTurn("complete_tasks", { refs: ["牛奶"] }, "买牛奶标成完成了，取快递还在。"),
    ...toolTurn("delete_tasks", { refs: ["取快递"] }, "取快递删掉了，只剩那条已完成的买牛奶。"),
    ...toolTurn("list_tasks", { status: "all" }, "现在只剩已完成的买牛奶。"),
  ];
  const seen: ModelRequest[] = [];
  const { tasks, say } = await withAgent(t, scriptedCaller(responses, seen));

  await say("帮我记一下买牛奶");
  assert.deepEqual(
    tasks.list().map((task) => task.title),
    ["买牛奶"],
  );

  await say("再记一条取快递");
  assert.equal(tasks.list().length, 2);

  const third = await say("我有哪些任务？");
  assert.match(third, /两条任务/);
  // 第 3 轮会调用两次模型：第一次只有用户消息，第二次带着 list_tasks 的工具返回值。
  const listResult = seen[5].messages.at(-1);
  assert.equal(listResult?.role, "tool");
  assert.match(listResult?.content ?? "", /买牛奶/, "工具应该把完整清单交回给模型");
  assert.match(listResult?.content ?? "", /取快递/);

  await say("牛奶买好了");
  assert.deepEqual(
    tasks.list().map((task) => [task.title, task.done]),
    [
      ["买牛奶", true],
      ["取快递", false],
    ],
  );

  await say("取快递这条删掉吧");
  assert.deepEqual(
    tasks.list().map((task) => [task.title, task.done]),
    [["买牛奶", true]],
  );

  const final = await say("再给我看看清单");
  assert.match(final, /买牛奶/);
});

test("系统提示里带着当前清单和今天的日期", async (t) => {
  const seen: ModelRequest[] = [];
  const { tasks, say } = await withAgent(
    t,
    scriptedCaller([{ content: "在的。", toolCalls: [] }], seen),
  );
  tasks.create("买牛奶");

  await say("在吗");

  assert.match(seen[0].system, /2026-11-25/);
  assert.match(seen[0].system, /当前清单/);
  assert.match(seen[0].system, /买牛奶/);
  assert.match(seen[0].system, /绝不能替用户猜着改/);
});

test("模型不调用工具时只用它的原文回复，清单不受影响", async (t) => {
  const { tasks, say } = await withAgent(
    t,
    scriptedCaller([{ content: "我是小明，可以帮你记待办。", toolCalls: [] }]),
  );
  const answer = await say("你能做什么");

  assert.equal(answer, "我是小明，可以帮你记待办。");
  assert.equal(tasks.list().length, 0);
});

test("模型一直调用工具时，到上限后用工具结果收尾，不会死循环", async (t) => {
  const caller: ModelCaller = async () => ({
    content: null,
    toolCalls: [{ id: "loop", name: "create_tasks", arguments: '{"items":[{"title":"买牛奶"}]}' }],
  });
  const directory = await mkdtemp(join(tmpdir(), "xiaoming-loop-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const tasks = createJsonTaskStore(join(directory, "tasks.json"));
  const agent = createAgent({ tasks, callModel: caller, today: TODAY, maxSteps: 2 });

  const answer = await agent.reply([{ role: "user", content: "帮我记一下买牛奶" }]);

  assert.match(answer, /已加入|本来就在清单里/);
  assert.equal(tasks.list().length, 1);
});

test("模型参数是坏 JSON 时按空参数处理，返回可读提示", async (t) => {
  const caller: ModelCaller = async () => ({
    content: null,
    toolCalls: [{ id: "bad", name: "create_tasks", arguments: "{不是 JSON" }],
  });
  const directory = await mkdtemp(join(tmpdir(), "xiaoming-badjson-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const tasks = createJsonTaskStore(join(directory, "tasks.json"));
  const agent = createAgent({ tasks, callModel: caller, today: TODAY, maxSteps: 1 });

  const answer = await agent.reply([{ role: "user", content: "帮我记一下买牛奶" }]);
  assert.match(answer, /参数不完整/);
  assert.equal(tasks.list().length, 0);
});

test("没配 DeepSeek key 时给出配置提示，而不是抛出异常", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "xiaoming-nokey-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const tasks = createJsonTaskStore(join(directory, "tasks.json"));
  const agent = createAgent({ tasks, today: TODAY });
  const previous = process.env.DEEPSEEK_API_KEY;
  delete process.env.DEEPSEEK_API_KEY;
  t.after(() => {
    if (previous !== undefined) process.env.DEEPSEEK_API_KEY = previous;
  });

  const answer = await agent.reply([{ role: "user", content: "你好" }]);
  assert.match(answer, /DEEPSEEK_API_KEY/);
});
