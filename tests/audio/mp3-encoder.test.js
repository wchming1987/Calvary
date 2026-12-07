import { test } from "node:test";
import assert from "node:assert/strict";
import { floatTo16, encodeMp3 } from "../../static/audio/mp3-encoder.js";

test("floatTo16 静音 0 映射为 0", () => {
  const out = floatTo16(new Float32Array([0]));
  assert.equal(out[0], 0);
});

test("floatTo16 满幅 1.0 / -1.0 映射为 Int16 正负满量程", () => {
  const out = floatTo16(new Float32Array([1.0, -1.0]));
  assert.equal(out[0], 32767);   //  0x7fff
  assert.equal(out[1], -32768);  // -0x8000
});

test("floatTo16 超界输入饱和钳制，不发生整数溢出", () => {
  const out = floatTo16(new Float32Array([2, -2]));
  assert.equal(out[0], 32767);
  assert.equal(out[1], -32768);
});

test("floatTo16 正负极性符号相反", () => {
  const out = floatTo16(new Float32Array([0.5, -0.5]));
  // 0.5 * 0x7fff = 16383.5，Int16 取整为 16383；-0.5 * 0x8000 = -16384
  assert.equal(out[0], 16383);
  assert.equal(out[1], -16384);
  assert.ok(out[0] > 0 && out[1] < 0);
});

test("floatTo16 返回 Int16Array 且长度与输入一致", () => {
  const input = new Float32Array([0, 0.25, -0.25, 1, -1]);
  const out = floatTo16(input);
  assert.ok(out instanceof Int16Array);
  assert.equal(out.length, input.length);
});

test("floatTo16 NaN 显式归零（静音），不产生非整数脏值", () => {
  const out = floatTo16(new Float32Array([NaN, 0.5]));
  assert.equal(out[0], 0);
  assert.equal(out[1], 16383); // 相邻正常值不受影响
});

// 以下校验均在 loadLamejs() 之前抛出，node 环境无浏览器全局也能稳定复现
test("encodeMp3 拦截超过双声道（含非整数/零声道），不进入 lamejs 加载", async () => {
  for (const channels of [0, 3, 1.5]) {
    await assert.rejects(
      () => encodeMp3({ numberOfChannels: channels, sampleRate: 44100 }),
      /仅支持单声道或立体声音频/
    );
  }
});

test("encodeMp3 拦截非法采样率", async () => {
  for (const sampleRate of [0, -44100, 44100.5, NaN]) {
    await assert.rejects(
      () => encodeMp3({ numberOfChannels: 1, sampleRate }),
      /无效的采样率/
    );
  }
});

test("encodeMp3 拦截非法比特率", async () => {
  const buffer = { numberOfChannels: 1, sampleRate: 44100 };
  for (const kbps of [0, -128, 128.5, NaN]) {
    await assert.rejects(() => encodeMp3(buffer, kbps), /无效的 MP3 比特率/);
  }
});
