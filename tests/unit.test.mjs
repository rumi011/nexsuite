import assert from "node:assert/strict";
import test from "node:test";
import { keys, localEnvironment } from "../scripts/env.mjs";
test("local credentials are independent and fresh on each generation", () => {
  const values = [localEnvironment(), localEnvironment()].flatMap((env) =>
    env
      .trim()
      .split("\n")
      .map((line, index) => {
        const [key, value] = line.split("=");
        assert.equal(key, keys[index]);
        assert.match(value, /^[a-f0-9]{64}$/);
        return value;
      }),
  );
  assert.equal(new Set(values).size, keys.length * 2);
});
