import assert from "node:assert/strict";
import { test } from "node:test";
import { matchTask, scoreTitle, stripActionPhrases } from "./task-matching.ts";
import type { Task } from "./task-store.ts";

function makeTask(id: string, title: string, done = false): Task {
  return { id, title, done };
}

test("剥掉动作词后只剩任务本身的描述", () => {
  assert.equal(stripActionPhrases("牛奶买好了"), "牛奶买");
  assert.equal(stripActionPhrases("取快递这条删掉吧"), "取快递");
  assert.equal(stripActionPhrases("洗衣服洗好了"), "洗衣服");
  assert.equal(stripActionPhrases("帮我记一下买牛奶"), "买牛奶");
});

test("按字集合重合度打分，能容忍语序差异", () => {
  assert.equal(scoreTitle("牛奶买好了", "买牛奶"), 1);
  assert.ok(scoreTitle("买菜", "买牛奶") < 0.5);
  assert.ok(scoreTitle("快递", "取快递") > 0.8);
  assert.equal(scoreTitle("", "买牛奶"), 0);
});

test("能从一句话里认出对应的那条任务", () => {
  const tasks = [makeTask("a", "买牛奶"), makeTask("b", "取快递")];
  const match = matchTask(tasks, "牛奶买好了");
  assert.equal(match.kind, "one");
  if (match.kind === "one") assert.equal(match.task.title, "买牛奶");

  const removed = matchTask(tasks, "取快递这条删掉吧");
  assert.equal(removed.kind, "one");
  if (removed.kind === "one") assert.equal(removed.task.title, "取快递");

  assert.equal(matchTask(tasks, "交房租").kind, "none");
  assert.equal(matchTask([makeTask("c", "买菜"), makeTask("d", "买牛奶")], "买菜").kind, "one");
});

test("相似任务不止一条时返回候选，交给对话层追问", () => {
  const tasks = [makeTask("a", "买牛奶"), makeTask("b", "买牛奶两箱")];
  const match = matchTask(tasks, "牛奶");
  assert.equal(match.kind, "several");
  if (match.kind === "several") assert.equal(match.candidates.length, 2);
});

test("完成操作优先挑未完成任务，恢复操作优先挑已完成任务", () => {
  const tasks = [makeTask("a", "交房租", true), makeTask("b", "交房租", false)];
  const forComplete = matchTask(tasks, "交房租", { prefer: "todo" });
  assert.equal(forComplete.kind, "one");
  if (forComplete.kind === "one") assert.equal(forComplete.task.done, false);

  const forReopen = matchTask(tasks, "交房租", { prefer: "done" });
  assert.equal(forReopen.kind, "one");
  if (forReopen.kind === "one") assert.equal(forReopen.task.done, true);
});

test("订购号可以按完整 id 或前几位定位任务", () => {
  const tasks = [makeTask("6f2c8a91-1111-2222-3333-444455556666", "买牛奶")];
  assert.equal(matchTask(tasks, "6f2c8a91-1111-2222-3333-444455556666").kind, "one");
  assert.equal(matchTask(tasks, "6f2c").kind, "one");
});

test("只说「弄好了」且只剩一条待办时，指向那条待办", () => {
  const tasks = [makeTask("a", "买牛奶"), makeTask("b", "取快递", true)];
  const match = matchTask(tasks, "弄好了");
  assert.equal(match.kind, "one");
  if (match.kind === "one") assert.equal(match.task.title, "买牛奶");

  assert.equal(
    matchTask([makeTask("a", "买牛奶"), makeTask("b", "取快递")], "弄好了").kind,
    "none",
  );
});
