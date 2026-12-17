import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const server = fs.readFileSync(new URL("../server.mjs", import.meta.url), "utf8");

test("global request exclusion feeds request APIs, Info Pulse, and director reports", () => {
  assert.match(server, /import \{requestsVisibleGlobally,requestsVisibleToSession\} from '\.\/mis-request-visibility\.mjs'/);
  assert.match(server, /const visiblePayload=\(\)=>requestsVisibleToSession\(siteVisible\(rows\),req\.session\)/);
  // The Dashboard snapshots apply the same exclusion to every role and site variant.
  assert.match(server, /build:\(\)=>requestsVisibleToSession\(siteVisible\(served\.value\),req\.session\)/);
  assert.match(server, /requestsVisibleToSession\(scopeInfoPulseRequests\(rows,scope\),authorization\.session\)/);
  assert.match(server, /requests:await attachDailyRemarks\(requestsVisibleGlobally\(requestRows\)\)/);
});
