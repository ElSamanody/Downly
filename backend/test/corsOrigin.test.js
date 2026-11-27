const test = require("node:test");
const assert = require("node:assert/strict");
const {
  DEFAULT_FRONTEND_ORIGIN,
  resolveFrontendOrigin,
} = require("../src/utils/corsOrigin");

test("keeps the localhost frontend origin as the default and accepts an exact configured origin", () => {
  assert.equal(resolveFrontendOrigin(""), DEFAULT_FRONTEND_ORIGIN);
  assert.equal(resolveFrontendOrigin("https://downly.example"), "https://downly.example");
});

test("rejects wildcard, non-HTTP, and non-origin CORS values", () => {
  for (const origin of ["*", "ftp://downly.example", "https://downly.example/path"]) {
    assert.throws(() => resolveFrontendOrigin(origin), /FRONTEND_ORIGIN/);
  }
});
