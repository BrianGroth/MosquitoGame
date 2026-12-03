const test = require("node:test");
const assert = require("node:assert/strict");
const { create, clean, STAGES, stageConfig } = require("../progression.js");
function memory() {
  let data = {};
  return { getItem: (k) => data[k] || null, setItem: (k, v) => (data[k] = v) };
}
const result = (overrides = {}) => ({
  score: 235,
  streak: 5,
  webs: 0,
  bites: 0,
  friends: 0,
  friendliesSeen: 2,
  ...overrides,
});
test("stage medals union across retries, records never decrease, unlock on clear", () => {
  const p = create(memory());
  let first = p.complete(3, result({ bites: 1, webs: 1 }), false);
  assert.deepEqual(first.earned, [true, false, true]);
  assert.equal(p.data.unlocked, 4);
  let retry = p.complete(3, result({ score: 100, bites: 0, webs: 0 }), false);
  assert.deepEqual(retry.record.medals, [true, true, true]);
  assert.equal(retry.record.score, 235);
  assert.equal(retry.newBest, false);
  assert.deepEqual(retry.newMedals, [false, true, false]);
});
test("assist progression unlocks stages but does not alter standard records", () => {
  const p = create(memory());
  p.complete(1, result(), true);
  assert.equal(p.data.unlocked, 2);
  assert.ok(p.data.records["assist:1"]);
  assert.equal(p.data.records["normal:1"], undefined);
});
test("achievements are awarded once and cannot be farmed by completion replay", () => {
  const p = create(memory());
  assert.deepEqual(p.event("swat", 1), ["first"]);
  assert.deepEqual(p.event("swat", 1), []);
  assert.ok(p.complete(1, result(), false).awards.includes("gentle"));
  assert.equal(p.complete(1, result(), false).awards.includes("gentle"), false);
  p.complete(2, result(), false);
  assert.ok(p.data.achievements.includes("sunset"));
  assert.deepEqual(p.data.completed, [1, 2]);
});
test("web lifetime achievements cross threshold exactly once and persist", () => {
  const storage = memory(),
    p = create(storage);
  assert.deepEqual(p.event("web"), ["silk"]);
  for (let i = 1; i < 24; i++) p.event("web");
  assert.deepEqual(p.event("web"), ["designer"]);
  assert.deepEqual(p.event("web"), []);
  assert.equal(create(storage).data.lifetime.webs, 26);
});
test("all 36 standard medals unlock mastery; assist completion cannot", () => {
  const p = create(memory());
  for (let n = 1; n <= STAGES.length; n++)
    p.complete(n, result({ streak: 30, webs: 5 }), true);
  assert.ok(p.data.achievements.includes("picnic"));
  assert.ok(!p.data.achievements.includes("master"));
  for (let n = 1; n <= STAGES.length; n++)
    p.complete(n, result({ streak: 30, webs: 5 }), false);
  assert.ok(p.data.achievements.includes("master"));
  assert.equal(p.data.active, STAGES.length);
});
test("storage denial preserves playable session and communicates failure", () => {
  const p = create({
    getItem: () => null,
    setItem: () => {
      throw Error("denied");
    },
  });
  p.complete(1, result(), false);
  assert.equal(p.data.unlocked, 2);
  assert.match(p.warning(), /session/);
});
test("corrupt and future saves are not silently overwritten", () => {
  let writes = 0;
  for (const raw of ["{broken", '{"version":99}']) {
    const p = create({ getItem: () => raw, setItem: () => writes++ });
    p.event("swat", 1);
    assert.ok(p.warning());
  }
  assert.equal(writes, 0);
});
test("restoration validates counters, bounds and cosmetic entitlements", () => {
  const p = clean({
    version: 1,
    unlocked: 999,
    active: -3,
    settings: { sound: "yes", effect: "gold", title: "Master Naturalist" },
    records: {
      "normal:1": { score: -1, streak: 3, medals: [true, "yes", false] },
    },
    achievements: ["fake"],
    lifetime: { swats: -9, webs: 20 },
    completed: [1, 1, 99],
  });
  assert.equal(p.unlocked, 1);
  assert.equal(p.settings.sound, true);
  assert.equal(p.settings.effect, "classic");
  assert.equal(p.settings.title, "Lorie’s field journal");
  assert.deepEqual(p.records["normal:1"].medals, [true, false, false]);
  assert.deepEqual(p.completed, [1]);
  assert.equal(p.lifetime.swats, 0);
});
test("every technique medal is possible within its stage quota", () => {
  STAGES.forEach((s, i) => {
    if (s.goal === "streak" || s.goal === "web")
      assert.ok(s.target <= stageConfig(i + 1, false).quota);
  });
});

test("six chapters have two stages each and stage eight unlocks chapter five", () => {
  assert.equal(STAGES.length, 12);
  for (let i = 0; i < 12; i += 2) assert.equal(STAGES[i].chapter, STAGES[i + 1].chapter);
  const p = create(memory());
  p.complete(8, result(), false);
  assert.equal(p.data.unlocked, 9);
  assert.ok(!p.data.achievements.includes("picnic"));
});
test("old completed campaign retains records and unlocks the extension", () => {
  const p = clean({ version: 1, unlocked: 8, active: 8, completed: [1,2,3,4,5,6,7,8],
    records: { "normal:8": { score: 456, streak: 10, medals: [true,true,true] } } });
  assert.equal(p.unlocked, 9);
  assert.equal(p.records["normal:8"].score, 456);
  assert.deepEqual(p.citronella, { band: false, cleanStage: 0 });
});
test("wristband requires consecutive clean stages, persists, and is lost on sting", () => {
  const storage = memory(), p = create(storage);
  assert.equal(p.complete(1, result(), false).bandEarned, false);
  assert.equal(p.complete(1, result(), false).bandEarned, false);
  assert.equal(p.complete(2, result(), false).bandEarned, true);
  const restored = create(storage);
  assert.equal(restored.data.citronella.band, true);
  assert.equal(restored.sting(), true);
  assert.equal(create(storage).data.citronella.band, false);
  restored.complete(3, result({ bites: 1 }), false);
  assert.equal(restored.complete(4, result(), false).bandEarned, false);
  assert.equal(restored.complete(5, result(), false).bandEarned, true);
});
test("skipped stages and failed attempts break the clean run", () => {
  const p = create(memory());
  p.complete(1, result(), false);
  assert.equal(p.complete(3, result(), false).bandEarned, false);
  p.breakCleanRun();
  assert.equal(p.complete(4, result(), false).bandEarned, false);
  assert.equal(p.complete(5, result(), false).bandEarned, true);
});
test("new stage records survive reload and final stage ends progression", () => {
  const storage = memory(), p = create(storage);
  p.complete(12, result(), false);
  const restored = create(storage);
  assert.equal(restored.data.unlocked, 12);
  assert.equal(restored.data.active, 12);
  assert.equal(restored.data.records["normal:12"].score, 235);
});

test("stage one starts at the former stage three difficulty", () => {
  const c = stageConfig(1, false);
  assert.equal(c.quota, 9);
  assert.equal(c.speed, 95);
  assert.equal(c.concurrent, 3);
  assert.ok(Math.abs(c.spawnGap - 1.12) < 1e-9);
  assert.ok(Math.abs(c.biteTime - 2.04) < 1e-9);
  assert.ok(Math.abs(c.wander - 2.1) < 1e-9);
  assert.equal(c.swarmEvery, 15);
  assert.equal(c.swarmSize, 3);
  assert.equal(c.fireflies, 2);
  assert.equal(c.spiders, 1);
});
test("every later stage increases speed and quota without easing other pressure", () => {
  for (const assist of [false, true]) {
    for (let n = 2; n <= STAGES.length; n++) {
      const before = stageConfig(n - 1, assist), after = stageConfig(n, assist);
      assert.ok(after.speed > before.speed);
      assert.ok(after.quota > before.quota);
      assert.ok(after.concurrent >= before.concurrent);
      assert.ok(after.spawnGap <= before.spawnGap);
      assert.ok(after.biteTime <= before.biteTime);
      assert.ok(after.wander <= before.wander);
      assert.ok(after.swarmEvery <= before.swarmEvery);
      assert.ok(after.swarmSize >= before.swarmSize);
      assert.ok(after.spawnGap >= 0.35 && after.biteTime >= 1);
    }
  }
});
test("Gentle mode still slows the raised curve and gives longer bite timers", () => {
  for (let n = 1; n <= STAGES.length; n++) {
    const normal = stageConfig(n, false), gentle = stageConfig(n, true);
    assert.equal(gentle.speed, normal.speed * 0.72);
    assert.equal(gentle.biteTime, normal.biteTime * 1.55);
    assert.equal(gentle.quota, normal.quota);
  }
});

test("45-second Picnic records are separate by mode and never write the campaign save", () => {
  const values = new Map([["lories-picnic-v1", "untouched"]]);
  const storage = {
    getItem(key) { return values.get(key) ?? null; },
    setItem(key, value) { values.set(key, value); },
  };
  const records = require("../progression.js").quickRecords(storage);
  assert.equal(records.best(false), 0);
  assert.equal(records.record(120, false), true);
  assert.equal(records.record(110, false), false);
  assert.equal(records.record(120, false), false);
  assert.equal(records.record(90, true), true);
  assert.equal(values.get("lories-picnic-v1"), "untouched");
  const reloaded = require("../progression.js").quickRecords(storage);
  assert.equal(reloaded.best(false), 120);
  assert.equal(reloaded.best(true), 90);
});

test("quick-play records validate saved scores and work when storage is blocked", () => {
  const storage = {
    getItem() { return '{"standard":-7,"gentle":81}'; },
    setItem() { throw new Error("blocked"); },
  };
  const records = require("../progression.js").quickRecords(storage);
  assert.equal(records.best(false), 0);
  assert.equal(records.best(true), 81);
  assert.equal(records.record(NaN, false), false);
  assert.equal(records.record(3.5, false), false);
  assert.equal(records.record(45, false), true);
  assert.equal(records.best(false), 45);
});
