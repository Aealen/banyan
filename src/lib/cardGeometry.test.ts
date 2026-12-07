/// <reference types="node" />
/**
 * 卡片几何尺寸（cardGeometry）的纯函数测试。
 *
 * 运行：
 *   node <esbuild> src/lib/cardGeometry.test.ts --bundle --platform=node \
 *     --format=cjs --outfile=<临时目录>/cardGeometry.test.cjs
 *   node --test <临时目录>/cardGeometry.test.cjs
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  cardSizeFor,
  FOLDER_CARD_SIZE,
  NOTE_CARD_SIZE,
  REFERENCE_CARD_SIZE,
  VERSION_CARD_SIZE,
} from "./cardGeometry.ts";
import type { WorkspaceData } from "./workspace.ts";

function data(partial: Partial<WorkspaceData>): WorkspaceData {
  return {
    files: [],
    boards: {},
    folderBoards: {},
    versions: {},
    routes: {},
    notes: {},
    marks: {},
    adopted: {},
    references: [],
    missing: [],
    dismissed: [],
    ...partial,
  };
}

test("四类卡片常量与约定尺寸一致", () => {
  assert.deepEqual(FOLDER_CARD_SIZE, { width: 190, height: 112 });
  assert.deepEqual(VERSION_CARD_SIZE, { width: 214, height: 180 });
  assert.deepEqual(REFERENCE_CARD_SIZE, { width: 256, height: 76 });
  assert.deepEqual(NOTE_CARD_SIZE, { width: 220, height: 136 });
});

test("cardSizeFor 按便签 > 版本 > 文件分类，未知 id 兜底文件", () => {
  const subject = data({
    notes: { n1: { text: "短便签", target: null, dir: "plans" } },
    versions: { v1: { route: "r", number: 1, source: null, title: "", summary: "" } },
  });
  assert.deepEqual(cardSizeFor("n1", subject), NOTE_CARD_SIZE);
  assert.deepEqual(cardSizeFor("v1", subject), VERSION_CARD_SIZE);
  assert.deepEqual(cardSizeFor("f1", subject), REFERENCE_CARD_SIZE);
  assert.deepEqual(cardSizeFor("ghost", subject), REFERENCE_CARD_SIZE);
});

test("长正文便签的估算高度随字数增长，不低于基础高度", () => {
  const short = data({ notes: { n1: { text: "短", target: null, dir: "plans" } } });
  const long = data({
    notes: {
      n2: {
        text: "这一段便签正文相当长，需要换很多行来展示，估算高度必须随之增大。".repeat(2),
        target: null,
        dir: "plans",
      },
    },
  });
  const shortSize = cardSizeFor("n1", short);
  const longSize = cardSizeFor("n2", long);
  assert.deepEqual(shortSize, NOTE_CARD_SIZE);
  assert.equal(longSize.width, NOTE_CARD_SIZE.width);
  assert.ok(longSize.height > shortSize.height, "长正文便签应更高");
  // 英文按半宽计，同样长度不应高于中文。
  const latin = data({
    notes: { n3: { text: "ab".repeat(60), target: null, dir: "plans" } },
  });
  assert.ok(cardSizeFor("n3", latin).height <= longSize.height);
});
