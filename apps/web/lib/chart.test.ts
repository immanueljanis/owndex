import assert from "node:assert/strict";
import { test } from "node:test";
import { chartOf, nearestPoint, shortDate } from "./chart.ts";

test("chart: x follows time, y follows price, high at the top and low at the bottom", () => {
  const shape = chartOf([[0, 10], [50, 20], [100, 15]], 100, 100, 0);
  assert.equal(shape?.line, "M0.0 100.0 L50.0 0.0 L100.0 50.0");
  assert.equal(shape?.area, "M0.0 100.0 L50.0 0.0 L100.0 50.0 L100 100 L0 100Z");
  assert.equal(shape?.up, true);
  assert.deepEqual([shape?.first, shape?.last], [[0, 10], [100, 15]]);
});

test("chart: points out of order sort by time and a falling line is not up", () => {
  const shape = chartOf([[100, 5], [0, 10]], 100, 100, 0);
  assert.equal(shape?.line, "M0.0 0.0 L100.0 100.0");
  assert.equal(shape?.up, false);
});

test("chart: a flat line sits in the middle and bad or too few points give null", () => {
  assert.equal(chartOf([[0, 7], [10, 7]], 100, 80, 6)?.line, "M0.0 40.0 L100.0 40.0");
  assert.equal(chartOf([]), null);
  assert.equal(chartOf([[0, 1]]), null);
  assert.equal(chartOf([[5, 1], [5, 2]]), null);
  assert.equal(chartOf([[0, 1], [10, NaN], [20, Infinity]]), null);
  assert.equal(chartOf([[0, 1], [10, NaN], [20, 3]], 100, 100, 0)?.line, "M0.0 100.0 L100.0 0.0");
});

test("chart: the end dates read as month, day and year", () => {
  assert.equal(shortDate(Date.UTC(2025, 11, 14)), "Dec 14, 2025");
});

test("chart: the drawn points keep their data, and the nearest point follows the pointer", () => {
  const shape = chartOf([[0, 10], [50, 20], [100, 15]], 100, 100, 0)!;
  assert.deepEqual(shape.points, [
    { x: 0, y: 100, ts: 0, usd: 10 },
    { x: 50, y: 0, ts: 50, usd: 20 },
    { x: 100, y: 50, ts: 100, usd: 15 },
  ]);
  assert.deepEqual([-20, 24, 26, 74, 76, 140].map((x) => nearestPoint(shape.points, x)?.usd), [10, 10, 20, 20, 15, 15]);
  assert.equal(nearestPoint([], 5), null);
});
