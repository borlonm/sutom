// Smoke test against a running site (the Docker image in CI, or `npm start` locally with a fresh database).
//   node ci/smoke-test.mjs http://localhost:4200                  first run: plays through the main features
//   node ci/smoke-test.mjs http://localhost:4200 --after-restart  after a restart: the data is still there
// Expects SUTOM_SOURCE_MOT=locale (no request to the official site) and an empty database for the first run.
import assert from "node:assert/strict";

const base = process.argv[2] ?? "http://localhost:4200";
const afterRestart = process.argv.includes("--after-restart");
const ADMIN = { pseudo: "SmokeAdmin", motDePasse: "smoke-test-password" };

class Client {
  cookie = undefined;

  async request(method, path, body) {
    const response = await fetch(base + path, {
      method,
      headers: {
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(this.cookie ? { Cookie: this.cookie } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const setCookie = response.headers.get("set-cookie");
    if (setCookie) this.cookie = setCookie.split(";")[0];
    const text = await response.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      json = text;
    }
    return { status: response.status, headers: response.headers, body: json };
  }
  get(path) {
    return this.request("GET", path);
  }
  post(path, body = {}) {
    return this.request("POST", path, body);
  }
}

async function step(name, check) {
  try {
    await check();
    console.log(`ok    ${name}`);
  } catch (error) {
    console.error(`FAIL  ${name}\n${error.stack ?? error}`);
    process.exitCode = 1;
    throw error;
  }
}

async function firstRun() {
  const visitor = new Client();
  const admin = new Client();
  const friend = new Client();
  let group;

  await step("home page is served with security headers and no inline script", async () => {
    const page = await visitor.get("/");
    assert.equal(page.status, 200);
    assert.match(page.body, /SUTOM/);
    assert.match(page.headers.get("content-security-policy") ?? "", /script-src 'self'/);
    assert.doesNotMatch(page.body, /<script(?![^>]*\bsrc=)[^>]*>/);
  });

  await step("game scripts are in the image", async () => {
    for (const path of ["/start.js", "/js/main.js", "/node_modules/requirejs/require.js", "/jeu.css"]) {
      assert.equal((await visitor.get(path)).status, 200, path);
    }
  });

  await step("word files are never served", async () => {
    assert.equal((await visitor.get("/mots/abc.txt")).status, 404);
  });

  await step("API health", async () => {
    assert.deepEqual((await visitor.get("/api/sante")).body, { ok: true });
  });

  await step("first account needs no invite, opens a session", async () => {
    const created = await admin.post("/api/comptes", ADMIN);
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal((await admin.get("/api/moi")).body.joueur.pseudo, ADMIN.pseudo);
  });

  await step("group creation gives an invite code", async () => {
    const created = await admin.post("/api/groupes", { nom: "Smoke test" });
    assert.equal(created.status, 201);
    group = created.body.groupe;
    assert.ok(group.codeInvitation);
  });

  await step("sign-up is refused without a valid invite, accepted with one", async () => {
    assert.equal((await friend.post("/api/comptes", { pseudo: "SmokeFriend", motDePasse: "smoke-test-password" })).status, 403);
    const created = await friend.post("/api/comptes", { pseudo: "SmokeFriend", motDePasse: "smoke-test-password", codeInvitation: group.codeInvitation });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.deepEqual(
      (await friend.get("/api/groupes")).body.groupes.map((g) => g.id),
      [group.id]
    );
  });

  await step("today's grid, start, a guess", async () => {
    const grid = await admin.get("/api/parties/aujourdhui");
    assert.equal(grid.status, 200, JSON.stringify(grid.body));
    assert.ok(grid.body.longueur >= 6);
    assert.equal(grid.body.mot, undefined); // never sent before it is found
    assert.equal((await admin.post("/api/parties/aujourdhui/commencer")).status, 200);
    const guess = await admin.post("/api/parties/aujourdhui/essais", { mot: grid.body.premiereLettre + "Z".repeat(grid.body.longueur - 1) });
    assert.equal(guess.status, 400); // not in the dictionary
  });

  await step("no grid before the first one", async () => {
    assert.equal((await visitor.get("/api/parties/1999-01-01")).status, 404);
  });

  await step("failed logins are limited", async () => {
    const bot = new Client();
    const statuses = [];
    for (let i = 0; i < 11; i++) statuses.push((await bot.post("/api/session", { pseudo: "Nobody" + i, motDePasse: "wrong-password" })).status);
    assert.deepEqual(statuses.slice(0, 10), Array(10).fill(401));
    assert.equal(statuses[10], 429);
  });
}

async function secondRun() {
  await step("accounts and groups survive a restart", async () => {
    const admin = new Client();
    const login = await admin.post("/api/session", ADMIN);
    assert.equal(login.status, 200, JSON.stringify(login.body));
    const groups = (await admin.get("/api/groupes")).body.groupes;
    assert.equal(groups.length, 1);
    assert.equal(groups[0].nom, "Smoke test");
  });
}

try {
  await (afterRestart ? secondRun() : firstRun());
  console.log("Smoke test passed");
} catch {
  process.exitCode = 1;
}
