// Integration tests: real Express app + REAL PostgreSQL (the project's database/schema.sql + seed.sql),
// with Supabase Auth/Storage replaced by in-memory fakes. Run with:
//   $env:TEST_DATABASE_URL='postgresql://postgres@127.0.0.1:15440/studypath_test'; $env:STUDYPATH_TEST_DB_CONFIRM='studypath_test'; npm test
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import http from "node:http";
import { randomBytes } from "node:crypto";
import pg from "pg";
import type { AddressInfo } from "node:net";
import type { makeFakes } from "./helpers/fakes.js";
import {
  assertDisposableTestDatabaseUrl,
  assertDisposableTestPool,
} from "./helpers/test-database-safety.js";

const URL = assertDisposableTestDatabaseUrl(process.env.TEST_DATABASE_URL);
const skip = URL ? false : "set TEST_DATABASE_URL to run integration tests";

// A tiny OpenAI-compatible server so the assistant's success path is tested without a real key.
let aiServer,
  aiHits = 0,
  aiFail = false;
if (!skip) {
  aiServer = http.createServer((req, res) => {
    aiHits++;
    if (aiFail) {
      res.writeHead(500);
      return res.end("{}");
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        choices: [
          {
            message: {
              content: "Bayes theorem relates conditional probabilities.",
            },
          },
        ],
      }),
    );
  });
  await new Promise<void>((r) => aiServer.listen(0, "127.0.0.1", r));
  process.env.AI_API_URL = `http://127.0.0.1:${(aiServer.address() as AddressInfo).port}/chat`;
  process.env.AI_API_KEY = "test-key";
  process.env.AI_DAILY_LIMIT = "3";
  process.env.CHAT_ENCRYPTION_KEYS = `v1:${randomBytes(32).toString("base64")}`;
  process.env.CHAT_ENCRYPTION_ACTIVE_VERSION = "v1";
  process.env.NODE_ENV = "test";
  process.env.DATABASE_URL = URL;
  process.env.DATABASE_SSL = "false";
}

let base: string,
  server: http.Server,
  pool: pg.Pool,
  fakes: ReturnType<typeof makeFakes>;
const PDF = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF");

async function call(
  method: string,
  path: string,
  {
    token,
    body,
    form,
  }: { token?: string; body?: Record<string, unknown>; form?: BodyInit } = {},
) {
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body) headers["Content-Type"] = "application/json";
  const res = await fetch(base + "/api" + path, {
    method,
    headers,
    body: form ?? (body ? JSON.stringify(body) : undefined),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}
const fileForm = (
  name: string,
  buf: Buffer,
  extra: Record<string, string> = {},
) => {
  const f = new FormData();
  f.append("file", new Blob([Uint8Array.from(buf)]), name);
  for (const [k, v] of Object.entries(extra)) f.append(k, v);
  return f;
};

async function signUp(
  name: string,
  { admin = false }: { admin?: boolean } = {},
) {
  const email = `${name}@test.dev`;
  let r = await call("POST", "/auth/register", {
    body: { username: name, email, password: "passw0rdX!" },
  });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const beforeVerify = await pool.query(
    "select is_verified from users where email=$1",
    [email],
  );
  assert.equal(beforeVerify.rows[0].is_verified, false);
  assert.ok(
    fakes.otpRequests.some(
      (otp) =>
        otp.email === email &&
        otp.type === "signup" &&
        /^\d{6}$/.test(otp.code),
    ),
  );
  r = await call("POST", "/auth/login", {
    body: { email, password: "passw0rdX!" },
  });
  assert.equal(r.status, 403, "login before verification must be refused");
  assert.equal(r.data.error, "Please verify your e-mail first");
  r = await call("POST", "/auth/verify", { body: { email, code: "123456" } });
  assert.equal(r.status, 200);
  const afterVerify = await pool.query(
    "select is_verified from users where email=$1",
    [email],
  );
  assert.equal(afterVerify.rows[0].is_verified, true);
  r = await call("POST", "/auth/login", {
    body: { email, password: "passw0rdX!" },
  });
  assert.equal(r.status, 200);
  if (admin)
    await pool.query(`update users set role='admin' where email=$1`, [email]);
  const me = (await call("GET", "/me", { token: r.data.token })).data;
  return {
    token: r.data.token,
    refresh: r.data.refresh_token,
    id: me.id,
    email,
    me,
  };
}
const U: Record<string, any> = {};

before(async () => {
  if (skip) return;
  pool = new pg.Pool({ connectionString: URL, max: 4 });
  await assertDisposableTestPool(pool, URL);
  const { __setPoolForTests } = await import("../src/db.js");
  __setPoolForTests(pool);
  const { resetIntegrationDatabase } =
    await import("./helpers/reset-integration-database.js");
  await resetIntegrationDatabase(pool);
  const { createApp } = await import("../src/app.js");
  const { makeFakes } = await import("./helpers/fakes.js");
  fakes = makeFakes(pool);
  server = createApp(fakes).listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  server?.close();
  aiServer?.close();
  await pool?.end();
});

test("health, auth guard and error shape", { skip }, async () => {
  assert.equal((await call("GET", "/health")).status, 200);
  assert.equal((await call("GET", "/health/db")).status, 200);
  assert.equal((await call("GET", "/me")).status, 401);
  assert.equal((await call("GET", "/ai/conversations")).status, 401);
  assert.equal((await call("POST", "/ai")).status, 401);
  assert.equal((await call("GET", "/me", { token: "garbage" })).status, 401);
  assert.equal(
    (await call("GET", "/nope")).status,
    401,
    "unknown API paths do not reveal anything without a session",
  );
  assert.equal((await fetch(base + "/elsewhere")).status, 404);
  const badJson = await fetch(base + "/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{bad",
  });
  assert.equal(badJson.status, 400);
  assert.equal(
    (await badJson.json()).error,
    "Invalid JSON body",
    "parser internals are not echoed",
  );
});

test(
  "public landing returns cached static goals and at most six public course fields without a token",
  { skip },
  async () => {
    const res = await fetch(base + "/api/public/landing");
    assert.equal(res.status, 200);
    assert.match(res.headers.get("cache-control") || "", /public, max-age=60/);
    const data = await res.json();
    assert.equal(
      data.tagline,
      "If it can make Batman study, it can get you through finals. Are you ready to master every topic ?",
    );
    assert.deepEqual(
      data.goals.map((goal) => goal.icon),
      ["clock", "phone", "target", "chart", "trophy"],
    );
    assert.ok(data.popularCourses.length <= 6);
    for (const course of data.popularCourses) {
      assert.deepEqual(Object.keys(course).sort(), ["id", "slug", "title"]);
    }
  },
);

test(
  "public landing returns an empty course list when there are no active courses",
  { skip },
  async () => {
    const { rows: active } = await pool.query(
      "select id from courses where is_active",
    );
    try {
      await pool.query("update courses set is_active = false where is_active");
      const res = await fetch(base + "/api/public/landing");
      assert.equal(res.status, 200);
      assert.deepEqual((await res.json()).popularCourses, []);
    } finally {
      if (active.length) {
        await pool.query(
          "update courses set is_active = true where id = any($1::bigint[])",
          [active.map((course) => course.id)],
        );
      }
    }
  },
);

test(
  "public landing returns a clean 503 when its database query fails",
  { skip },
  async () => {
    const { createApp } = await import("../src/app.js");
    const failingServer = createApp({
      ...fakes,
      publicRows: async () => {
        throw new Error("database secret");
      },
    }).listen(0);
    await new Promise((resolve) => failingServer.once("listening", resolve));
    try {
      const res = await fetch(
        `http://127.0.0.1:${(failingServer.address() as AddressInfo).port}/api/public/landing`,
      );
      assert.equal(res.status, 503);
      const body = await res.json();
      assert.deepEqual(Object.keys(body), ["error"]);
      assert.doesNotMatch(body.error, /database secret|select|stack/i);
    } finally {
      await new Promise<void>((resolve, reject) =>
        failingServer.close((err) => (err ? reject(err) : resolve())),
      );
    }
  },
);

test(
  "registration -> e-mail code -> login; chosen username replaces the trigger suffix",
  { skip },
  async () => {
    U.alice = await signUp("alice_1");
    U.bob = await signUp("bob_2");
    U.root = await signUp("root_admin", { admin: true });
    const { clearAuthCache } = await import("../src/middleware/auth.js");
    await pool.query("update users set is_verified = false where id = $1", [
      U.alice.id,
    ]);
    clearAuthCache();
    assert.equal(
      (await call("GET", "/me", { token: U.alice.token })).status,
      403,
      "unverified accounts cannot use protected routes",
    );
    await pool.query("update users set is_verified = true where id = $1", [
      U.alice.id,
    ]);
    clearAuthCache();
    assert.equal(U.alice.me.username, "alice_1");
    assert.equal(U.alice.me.tier, "Bronze");
    assert.equal(U.alice.me.streak, 1);
    assert.equal(
      (
        await call("POST", "/auth/register", {
          body: {
            username: "ALICE_1",
            email: "x@test.dev",
            password: "passw0rdX!",
          },
        })
      ).status,
      409,
      "usernames are case-insensitive unique",
    );
    assert.equal(
      (
        await call("POST", "/auth/register", {
          body: { username: "ok_name", email: "bad", password: "passw0rdX!" },
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await call("POST", "/auth/register", {
          body: {
            username: "ok_name",
            email: "ok@test.dev",
            password: "short",
          },
        })
      ).status,
      400,
    );
    // An existing e-mail is rejected without creating another account.
    const accountCountBefore = await pool.query(
      "select count(*)::int as count from auth.users where email = $1",
      [U.alice.email],
    );
    const existingEmail = await call("POST", "/auth/register", {
      body: {
        username: "other_1",
        email: U.alice.email,
        password: "passw0rdX!",
      },
    });
    const newEmail = await call("POST", "/auth/register", {
      body: {
        username: "other_2",
        email: "new-address@test.dev",
        password: "passw0rdX!",
      },
    });
    assert.equal(existingEmail.status, 201);
    assert.deepEqual(existingEmail.data, newEmail.data);
    assert.equal(newEmail.status, 201);
    assert.equal(
      (
        await pool.query(
          "select count(*)::int as count from auth.users where email = $1",
          [U.alice.email],
        )
      ).rows[0].count,
      accountCountBefore.rows[0].count,
    );
    for (let i = 0; i < 3; i++) {
      const repeatedAttempt = await call("POST", "/auth/register", {
        body: {
          username: `repeat_existing_${i}`,
          email: U.alice.email,
          password: "passw0rdX!",
        },
      });
      assert.deepEqual(repeatedAttempt, existingEmail);
    }
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(
      fakes.signupNotices.filter((notice) => notice.email === U.alice.email)
        .length,
      3,
      "per-email throttle limits notices to three per 24 hours",
    );
    assert.equal(
      (
        await call("POST", "/auth/verify", {
          body: { email: U.alice.email, code: "000000" },
        })
      ).status,
      400,
    );
    const expiredEmail = "expired_otp@test.dev";
    assert.equal(
      (
        await call("POST", "/auth/register", {
          body: {
            username: "expired_otp",
            email: expiredEmail,
            password: "passw0rdX!",
          },
        })
      ).status,
      201,
    );
    fakes.auth.expireOtp({ email: expiredEmail });
    assert.equal(
      (
        await call("POST", "/auth/verify", {
          body: { email: expiredEmail, code: "123456" },
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await call("POST", "/auth/verify", {
          body: { email: expiredEmail, code: "000001" },
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await call("POST", "/auth/verify", {
          body: { email: expiredEmail, code: "000002" },
        })
      ).status,
      400,
    );
    const thirdWrongSignup = await call("POST", "/auth/verify", {
      body: { email: expiredEmail, code: "000003" },
    });
    assert.equal(thirdWrongSignup.status, 429);
    assert.equal(thirdWrongSignup.data.code, "VERIFICATION_LOCKED");
    assert.equal(
      (
        await call("POST", "/auth/verify", {
          body: { email: expiredEmail, code: "123456" },
        })
      ).status,
      429,
      "active lock blocks verification",
    );
    const resendHash = createHash("sha256").update(expiredEmail).digest("hex");
    const blockedResend = await call("POST", "/auth/resend", {
      body: { email: expiredEmail },
    });
    assert.equal(
      blockedResend.status,
      429,
      "initial signup starts the server-side resend cooldown",
    );
    assert.equal(blockedResend.data.code, "RESEND_COOLDOWN");
    await pool.query(
      "update auth_verification_attempts set resend_available_at = now() where email_hash = $1",
      [resendHash],
    );
    assert.equal(
      (await call("POST", "/auth/resend", { body: { email: expiredEmail } }))
        .status,
      200,
      "resend is available when the server cooldown expires",
    );
    const aliceResendHash = createHash("sha256")
      .update(U.alice.email)
      .digest("hex");
    await pool.query(
      "update auth_verification_attempts set resend_available_at = now() where email_hash = $1",
      [aliceResendHash],
    );
    const knownResend = await call("POST", "/auth/resend", {
      body: { email: U.alice.email },
    });
    const unknownResend = await call("POST", "/auth/resend", {
      body: { email: "unknown-resend@test.dev" },
    });
    assert.equal(knownResend.status, 200);
    assert.deepEqual(knownResend, unknownResend);
    const wrongPassword = await call("POST", "/auth/login", {
      body: { email: U.alice.email, password: "wrong-pass1" },
    });
    const unknownEmail = await call("POST", "/auth/login", {
      body: { email: "unknown@test.dev", password: "wrong-pass1" },
    });
    assert.equal(wrongPassword.status, 401);
    assert.deepEqual(wrongPassword.data, unknownEmail.data);
    await pool.query("update users set status = 'suspended' where id = $1", [
      U.alice.id,
    ]);
    try {
      const suspended = await call("POST", "/auth/login", {
        body: { email: U.alice.email, password: "passw0rdX!" },
      });
      assert.equal(suspended.status, 403);
    } finally {
      await pool.query("update users set status = 'active' where id = $1", [
        U.alice.id,
      ]);
    }
    const {
      rows: [sanction],
    } = await pool.query(
      `insert into user_sanctions(user_id, admin_id, type, ends_at)
     values ($1, $2, 'suspend', now() + interval '1 hour') returning id`,
      [U.alice.id, U.root.id],
    );
    try {
      assert.equal(
        (
          await call("POST", "/auth/login", {
            body: { email: U.alice.email, password: "passw0rdX!" },
          })
        ).status,
        403,
      );
    } finally {
      await pool.query("delete from user_sanctions where id=$1", [sanction.id]);
    }
    const rf = await call("POST", "/auth/refresh", {
      body: { refresh_token: U.alice.refresh },
    });
    assert.equal(rf.status, 200);
    assert.ok(rf.data.token);
    const failedRefresh = await call("POST", "/auth/refresh", {
      body: { refresh_token: "not-a-real-refresh-token" },
    });
    assert.equal(failedRefresh.status, 401);
    assert.deepEqual(failedRefresh.data, {
      error: "Session expired, please sign in again",
    });

    const knownForgot = await call("POST", "/auth/forgot", {
      body: { email: U.alice.email },
    });
    const unknownForgot = await call("POST", "/auth/forgot", {
      body: { email: "unknown-forgot@test.dev" },
    });
    assert.equal(knownForgot.status, 200);
    assert.deepEqual(knownForgot, unknownForgot);
    assert.ok(
      fakes.otpRequests.some(
        (otp) =>
          otp.email === U.alice.email &&
          otp.type === "recovery" &&
          /^\d{6}$/.test(otp.code),
      ),
    );
    assert.equal(
      (
        await call("POST", "/auth/reset", {
          body: {
            email: U.alice.email,
            code: "000001",
            password: "Newpass123!",
          },
        })
      ).status,
      400,
    );

    assert.equal(
      (
        await call("POST", "/auth/reset", {
          body: {
            email: U.alice.email,
            code: "000002",
            password: "Newpass123!",
          },
        })
      ).status,
      400,
    );

    const thirdWrongRecovery = await call("POST", "/auth/reset", {
      body: { email: U.alice.email, code: "000003", password: "Newpass123!" },
    });
    assert.equal(thirdWrongRecovery.status, 429);
    assert.equal(thirdWrongRecovery.data.code, "VERIFICATION_LOCKED");

    const recoveryHash = createHash("sha256")
      .update(`reset:${U.alice.email}`)
      .digest("hex");
    await pool.query(
      `update auth_verification_attempts
        set locked_until = now(), failed_attempts = 0
      where email_hash = $1`,
      [recoveryHash],
    );

    const signupCodeOnRecovery = await call("POST", "/auth/reset", {
      body: { email: U.alice.email, code: "123456", password: "Newpass123!" },
    });
    assert.equal(
      signupCodeOnRecovery.status,
      400,
      "a signup OTP must not be accepted as a recovery OTP",
    );

    const recoveryResendHash = createHash("sha256")
      .update(`reset:${U.alice.email}`)
      .digest("hex");
    await pool.query(
      "update auth_verification_attempts set resend_available_at = now() where email_hash = $1",
      [recoveryResendHash],
    );
    assert.equal(
      (await call("POST", "/auth/forgot", { body: { email: U.alice.email } }))
        .status,
      200,
    );
    const recoveryCode = fakes.otpRequests
      .slice()
      .reverse()
      .find(
        (otp) => otp.email === U.alice.email && otp.type === "recovery",
      )?.code;
    assert.ok(recoveryCode);
    assert.equal(
      (
        await call("POST", "/auth/reset", {
          body: {
            email: U.alice.email,
            code: recoveryCode,
            password: "Newpass123!",
          },
        })
      ).status,
      200,
    );
    assert.equal(fakes.otpVerifications.at(-1).type, "recovery");
    assert.equal(
      (
        await call("POST", "/auth/reset", {
          body: {
            email: U.alice.email,
            code: recoveryCode,
            password: "Newpass123!",
          },
        })
      ).status,
      400,
      "a successful recovery code cannot be reused",
    );
  },
);

test(
  "reset locks are separate and clear after a valid code",
  { skip },
  async () => {
    const email = "reset_lock@test.dev";
    const attemptKey = createHash("sha256")
      .update(`reset:${email}`)
      .digest("hex");
    try {
      await call("POST", "/auth/register", {
        body: { full_name: "Reset Lock", email, password: "passw0rdX!" },
      });
      await call("POST", "/auth/forgot", { body: { email } });
      const statuses = [];
      for (let i = 0; i < 3; i++) {
        statuses.push(
          (
            await call("POST", "/auth/reset", {
              body: { email, code: "000000", password: "Newpass123!" },
            })
          ).status,
        );
      }
      assert.deepEqual(statuses, [400, 400, 429]);
      await pool.query(
        "update auth_verification_attempts set locked_until = now() - interval '1 second' where email_hash = $1",
        [attemptKey],
      );
      const recoveryCode = fakes.otpRequests
        .slice()
        .reverse()
        .find((otp) => otp.email === email && otp.type === "recovery")?.code;
      assert.ok(recoveryCode);
      assert.equal(
        (
          await call("POST", "/auth/reset", {
            body: { email, code: recoveryCode, password: "Newpass123!" },
          })
        ).status,
        200,
      );
      assert.equal(
        (
          await pool.query(
            "select 1 from auth_verification_attempts where email_hash = $1",
            [attemptKey],
          )
        ).rowCount,
        0,
      );
    } finally {
      const { deleteEmptyTestUsers } =
        await import("./helpers/delete-empty-test-users.js");
      await deleteEmptyTestUsers(pool, fakes.auth, [email]);
    }
  },
);

test(
  "verification locks after three incorrect codes and clears after a valid code",
  { skip },
  async () => {
    const email = "verify_lock@test.dev";
    const attemptKey = createHash("sha256").update(email).digest("hex");
    try {
      const registration = await call("POST", "/auth/register", {
        body: { full_name: "Verify Lock", email, password: "passw0rdX!" },
      });
      assert.equal(registration.status, 201);
      const statuses = [];
      for (let i = 0; i < 3; i++)
        statuses.push(
          (
            await call("POST", "/auth/verify", {
              body: { email, code: "000000" },
            })
          ).status,
        );
      assert.deepEqual(statuses, [400, 400, 429]);
      assert.equal(
        (
          await call("POST", "/auth/verify", {
            body: { email, code: "123456" },
          })
        ).status,
        429,
      );
      await pool.query(
        "update auth_verification_attempts set locked_until = now() - interval '1 second' where email_hash = $1",
        [attemptKey],
      );
      assert.equal(
        (
          await call("POST", "/auth/verify", {
            body: { email, code: "123456" },
          })
        ).status,
        200,
      );
      assert.equal(
        (
          await pool.query(
            "select 1 from auth_verification_attempts where email_hash = $1",
            [attemptKey],
          )
        ).rowCount,
        0,
      );
    } finally {
      const { deleteEmptyTestUsers } =
        await import("./helpers/delete-empty-test-users.js");
      await deleteEmptyTestUsers(pool, fakes.auth, [email]);
    }
  },
);

test(
  "verification codes are single-use, resend invalidates older codes, and concurrent verification succeeds once",
  { skip },
  async () => {
    const email = "otp_replay@test.dev";
    const emailHash = createHash("sha256").update(email).digest("hex");
    try {
      assert.equal(
        (
          await call("POST", "/auth/register", {
            body: { full_name: "OTP Replay", email, password: "passw0rdX!" },
          })
        ).status,
        201,
      );

      const originalCode = fakes.otpRequests
        .slice()
        .reverse()
        .find((otp) => otp.email === email && otp.type === "signup")?.code;
      assert.ok(originalCode);
      await pool.query(
        "update auth_verification_attempts set resend_available_at = now() where email_hash = $1",
        [emailHash],
      );
      assert.equal(
        (await call("POST", "/auth/resend", { body: { email } })).status,
        200,
      );

      const currentCode = fakes.otpRequests
        .slice()
        .reverse()
        .find((otp) => otp.email === email && otp.type === "signup")?.code;
      assert.ok(currentCode);
      assert.notEqual(currentCode, originalCode);
      assert.equal(
        (
          await call("POST", "/auth/verify", {
            body: { email, code: originalCode },
          })
        ).status,
        400,
        "resending invalidates the previously issued code",
      );

      const results = await Promise.all([
        call("POST", "/auth/verify", { body: { email, code: currentCode } }),
        call("POST", "/auth/verify", { body: { email, code: currentCode } }),
      ]);
      assert.deepEqual(
        results.map((result) => result.status).sort(),
        [200, 400],
      );
      assert.equal(
        (
          await call("POST", "/auth/verify", {
            body: { email, code: currentCode },
          })
        ).status,
        400,
        "a successful verification code cannot be reused",
      );
    } finally {
      const { deleteEmptyTestUsers } =
        await import("./helpers/delete-empty-test-users.js");
      await deleteEmptyTestUsers(pool, fakes.auth, [email]);
    }
  },
);

test(
  "concurrent registrations cannot claim the same username",
  { skip },
  async () => {
    const username = "race_user";
    const emails = ["race_user_a@test.dev", "race_user_b@test.dev"];
    try {
      const results = await Promise.all(
        emails.map((email) =>
          call("POST", "/auth/register", {
            body: { username, email, password: "passw0rdX!" },
          }),
        ),
      );
      assert.deepEqual(
        results.map((result) => result.status).sort(),
        [201, 409],
      );
      const { rows } = await pool.query(
        "select count(*)::int as count from users where username=$1",
        [username],
      );
      assert.equal(rows[0].count, 1);
      const { rows: authRows } = await pool.query(
        "select count(*)::int as count from auth.users where email = any($1)",
        [emails],
      );
      assert.equal(authRows[0].count, 1, "the losing signup is cleaned up");
    } finally {
      const { deleteEmptyTestUsers } =
        await import("./helpers/delete-empty-test-users.js");
      await deleteEmptyTestUsers(pool, fakes.auth, emails);
    }
  },
);

test("profile: edit, 60-word bio limit, theme, sharing", { skip }, async () => {
  const t = U.alice.token;

  assert.equal(
    (
      await call("PATCH", "/me", {
        token: t,
        body: { bio: "word ".repeat(61) },
      })
    ).status,
    400,
  );
  const r = await call("PATCH", "/me", {
    token: t,
    body: {
      full_name: "Alice Student",
      username: "alice_custom",
      bio: "CSE student",
      status: "Busy",
      theme: "dark",
      sharing: true,
    },
  });
  assert.equal(r.status, 200);
  assert.deepEqual(
    [r.data.bio, r.data.status, r.data.theme, r.data.sharing],
    ["CSE student", "Busy", "dark", true],
  );
  assert.deepEqual(
    [r.data.full_name, r.data.username],
    ["Alice Student", "alice_custom"],
  );
  const invalidPartial = await call("PATCH", "/me", {
    token: t,
    body: { full_name: "Should not save", bio: "word ".repeat(61) },
  });
  assert.equal(invalidPartial.status, 400);
  assert.equal(
    (await call("GET", "/me", { token: t })).data.full_name,
    "Alice Student",
  );
  assert.equal(
    (await call("PATCH", "/me", { token: t, body: { theme: "neon" } })).status,
    400,
  );
  assert.equal(
    (await call("PATCH", "/me", { token: t, body: { sharing: "yes" } })).status,
    400,
  );
  await call("PATCH", "/me", { token: t, body: { sharing: false } });
  await call("PATCH", "/me", { token: t, body: { username: "alice_1" } });
});

test("settings: change password and e-mail with code", { skip }, async () => {
  const t = U.bob.token;
  assert.equal(
    (
      await call("POST", "/me/password", {
        token: t,
        body: { password: "newpass123!", confirm: "different1" },
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await call("POST", "/me/password", {
        token: t,
        body: {
          current_password: "wrong-password",
          password: "newpass123!",
          confirm: "newpass123!",
        },
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await call("POST", "/me/password", {
        token: t,
        body: {
          current_password: "passw0rdX!",
          password: "newpass123!",
          confirm: "newpass123!",
        },
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await call("POST", "/me/email", {
        token: t,
        body: { email: "bob_new@test.dev", confirm: "bob_new@test.dev" },
      })
    ).data.needs_code,
    true,
  );
  assert.equal(
    (
      await call("POST", "/me/email/confirm", {
        token: t,
        body: { email: "bob_new@test.dev", code: "000000" },
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await call("POST", "/me/email/confirm", {
        token: t,
        body: { email: "bob_new@test.dev", code: "123456" },
      })
    ).status,
    200,
  );
  assert.equal(
    (await call("GET", "/me", { token: t })).data.email,
    "bob_new@test.dev",
    "trigger synced public.users.email",
  );
});

test(
  "courses: popular tiles, detail with creator + related topics, My Courses",
  { skip },
  async () => {
    const t = U.alice.token;
    const pop = (await call("GET", "/courses", { token: t })).data;
    assert.equal(pop.length, 6);
    assert.equal(pop[0].title, "DSA");
    const ps = (await call("GET", "/courses?all=1&q=probab", { token: t }))
      .data;
    assert.equal(ps.length, 1);
    const d = (await call("GET", `/courses/${ps[0].id}`, { token: t })).data;
    assert.ok(d.playlists.length >= 2 && d.playlists[0].creator);
    assert.ok(d.related.map((x) => x.topic).includes("Tchebysheff Theorem"));
    assert.equal(
      (await call("POST", `/my-courses/${ps[0].id}`, { token: t })).status,
      200,
    );
    assert.equal(
      (await call("POST", `/my-courses/${ps[0].id}`, { token: t })).status,
      200,
      "idempotent",
    );
    assert.equal(
      (await call("GET", "/my-courses", { token: t })).data.length,
      1,
    );
    assert.equal(
      (await call("POST", "/my-courses/999999", { token: t })).status,
      404,
    );
    assert.equal((await call("GET", "/courses/abc", { token: t })).status, 400);
    U.playlist = d.playlists[0].id;
    U.course = ps[0].id;
    await call("DELETE", `/my-courses/${ps[0].id}`, { token: t });
    assert.equal(
      (await call("GET", "/my-courses", { token: t })).data.length,
      0,
    );
  },
);

test(
  "Q&A: ask, full-text search, multiple answers, notification, edit/delete rights",
  { skip },
  async () => {
    const a = U.alice.token,
      b = U.bob.token;
    const q = await call("POST", `/playlists/${U.playlist}/questions`, {
      token: a,
      body: {
        title: "Bayes theorem example?",
        body: "Can someone show a worked example of Bayes rule with two urns?",
      },
    });
    assert.equal(q.status, 201);
    assert.equal(
      (
        await call("POST", `/playlists/${U.playlist}/questions`, {
          token: a,
          body: { title: "  ", body: "x" },
        })
      ).status,
      400,
    );
    const hits = (
      await call(
        "GET",
        `/playlists/${U.playlist}/questions?q=${encodeURIComponent("bayes urns")}`,
        { token: b },
      )
    ).data;
    assert.equal(hits.length, 1);
    assert.equal(hits[0].username, "alice_1");
    assert.equal(hits[0].answers, 0);
    assert.equal(
      (
        await call("GET", `/playlists/${U.playlist}/questions?q=zebra`, {
          token: b,
        })
      ).data.length,
      0,
    );

    assert.equal(
      (
        await call("POST", `/questions/${q.data.id}/answers`, {
          token: b,
          body: { body: "Use total probability first." },
        })
      ).status,
      201,
    );
    assert.equal(
      (
        await call("POST", `/questions/${q.data.id}/answers`, {
          token: a,
          body: { body: "Thanks, got it" },
        })
      ).status,
      400,
      "no answering your own question",
    );
    const full = (await call("GET", `/questions/${q.data.id}`, { token: b }))
      .data;
    assert.equal(full.answers.length, 1);
    assert.equal(full.question.username, "alice_1");
    assert.equal(
      (
        await call("GET", `/playlists/${U.playlist}/questions?q=bayes`, {
          token: b,
        })
      ).data[0].answers,
      1,
      "answer_count trigger",
    );

    const notes = (await call("GET", "/notifications", { token: a })).data;
    assert.equal(
      notes.filter((n) => n.type === "new_answer").length,
      1,
      "only the OTHER user triggers a notification",
    );
    assert.equal(
      (
        await call("PATCH", `/questions/${q.data.id}`, {
          token: b,
          body: { title: "hijack" },
        })
      ).status,
      404,
    );
    assert.equal(
      (
        await call("PATCH", `/questions/${q.data.id}`, {
          token: a,
          body: { title: "Bayes theorem worked example?" },
        })
      ).status,
      200,
    );
    assert.equal(
      (await call("DELETE", `/questions/${q.data.id}`, { token: b })).status,
      404,
      "cannot delete someone else's question",
    );
    U.question = q.data.id;
    U.answerB = full.answers.find((x) => x.username === "bob_2").id;
  },
);

test(
  "books: catalogue dedup, sharing visibility, request -> accept -> send -> save -> rate -> rank",
  { skip },
  async () => {
    const a = U.alice.token,
      b = U.bob.token;
    const item = (
      await call("POST", "/items", {
        token: b,
        body: { kind: "book", title: "Discrete Mathematics", author: "Rosen" },
      })
    ).data;
    const dup = (
      await call("POST", "/items", {
        token: a,
        body: { kind: "book", title: "discrete mathematics", author: "ROSEN" },
      })
    ).data;
    assert.equal(dup.id, item.id, "same book -> one shared catalogue row");
    assert.equal(
      (
        await pool.query(
          `select count(*)::int n from resources where type='book'`,
        )
      ).rows[0].n,
      1,
    );
    assert.equal(
      (await call("GET", "/items?kind=book", { token: b })).data.length,
      1,
    );

    let s = (await call("GET", "/items/search?kind=book&q=rosen", { token: a }))
      .data;
    assert.equal(s.length, 0, "owner has sharing OFF -> not listed");
    await call("PATCH", "/me", { token: b, body: { sharing: true } });
    s = (await call("GET", "/items/search?kind=book&q=rosen", { token: a }))
      .data;
    assert.equal(s.length, 1);
    assert.equal(s[0].username, "bob_2");
    assert.equal(s[0].tier, "Bronze");
    assert.equal(s[0].owner_id, U.bob.id);

    assert.equal(
      (
        await call("POST", "/requests", {
          token: a,
          body: { resource_id: item.id, owner_id: U.alice.id },
        })
      ).status,
      400,
      "cannot request from yourself",
    );
    const rq = await call("POST", "/requests", {
      token: a,
      body: { resource_id: item.id, owner_id: U.bob.id },
    });
    assert.equal(rq.status, 201);
    assert.equal(
      (
        await call("POST", "/requests", {
          token: a,
          body: { resource_id: item.id, owner_id: U.bob.id },
        })
      ).status,
      409,
      "no duplicate open request",
    );
    const rid = rq.data.id;
    assert.equal(
      (await call("GET", "/requests?dir=to", { token: b })).data[0].username,
      "alice_1",
    );
    assert.equal(
      (await call("GET", "/requests?dir=from", { token: a })).data[0].status,
      "pending",
    );
    assert.ok(
      (await call("GET", "/notifications", { token: b })).data.some(
        (n) => n.type === "resource_request",
      ),
    );

    assert.equal(
      (
        await call("PATCH", `/requests/${rid}`, {
          token: a,
          body: { action: "accept" },
        })
      ).status,
      403,
      "requester cannot accept",
    );
    assert.equal(
      (
        await call("POST", `/requests/${rid}/send`, {
          token: b,
          form: fileForm("book.pdf", PDF),
        })
      ).status,
      409,
      "cannot send before accepting",
    );
    assert.equal(
      (
        await call("PATCH", `/requests/${rid}`, {
          token: b,
          body: { action: "accept" },
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await call("PATCH", `/requests/${rid}`, {
          token: b,
          body: { action: "reject" },
        })
      ).status,
      409,
      "no longer pending",
    );

    assert.equal(
      (
        await call("POST", `/requests/${rid}/send`, {
          token: b,
          form: fileForm("evil.pdf", Buffer.from("MZ\x90\x00bad")),
        })
      ).status,
      400,
      "disguised executable",
    );
    assert.equal(
      (
        await call("POST", `/requests/${rid}/send`, {
          token: b,
          form: fileForm("tool.exe", Buffer.from("MZ")),
        })
      ).status,
      400,
    );
    const before = fakes.storage.objects.size;
    assert.equal(
      (await call("POST", `/requests/${rid}/send`, { token: b })).status,
      400,
      "a file is required",
    );
    assert.equal(
      fakes.storage.objects.size,
      before,
      "rejected uploads leave nothing in storage",
    );
    assert.equal(
      (
        await call("POST", `/requests/${rid}/send`, {
          token: a,
          form: fileForm("book.pdf", PDF),
        })
      ).status,
      404,
      "only the owner can send",
    );
    assert.equal(
      (
        await call("POST", `/requests/${rid}/send`, {
          token: b,
          form: fileForm("book.pdf", PDF),
        })
      ).status,
      200,
    );
    assert.equal(
      (await call("GET", "/requests?dir=from", { token: a })).data[0].status,
      "sent",
    );

    const chat = (await call("GET", `/messages/${U.bob.id}`, { token: a }))
      .data;
    assert.equal(chat.length, 1);
    assert.equal(chat[0].request_id, rid);
    assert.match(chat[0].attachment, /^https:\/\/storage\.test\//);
    assert.equal(chat[0].attachment_name, "book.pdf");

    assert.equal(
      (await call("POST", `/requests/${rid}/save`, { token: b })).status,
      409,
      "only the requester can save",
    );
    assert.equal(
      (await call("POST", `/requests/${rid}/save`, { token: a })).status,
      200,
    );
    assert.equal(
      (await call("GET", "/items?kind=book", { token: a })).data[0].has_file,
      true,
    );

    assert.equal(
      (
        await call("POST", `/requests/${rid}/rate`, {
          token: b,
          body: { right: true },
        })
      ).status,
      404,
      "only the requester rates",
    );
    assert.equal(
      (
        await call("POST", `/requests/${rid}/rate`, {
          token: a,
          body: { right: "maybe" },
        })
      ).status,
      400,
    );
    const rate = await call("POST", `/requests/${rid}/rate`, {
      token: a,
      body: { right: true },
    });
    assert.equal(rate.status, 200);
    assert.equal(
      rate.data.points_delta,
      15,
      "+10 right, +5 for sending within the hour",
    );
    assert.equal(
      (
        await call("POST", `/requests/${rid}/rate`, {
          token: a,
          body: { right: false },
        })
      ).status,
      409,
      "one rating per request",
    );
    const bob = (await call("GET", "/me", { token: b })).data;
    assert.equal(bob.points, 15);
    assert.equal(
      (await pool.query("select count(*)::int n from membership_events"))
        .rows[0].n,
      1,
    );
    assert.equal(
      (await call("GET", "/requests?dir=from", { token: a })).data[0].status,
      "fulfilled",
    );
    assert.equal(
      (await call("GET", "/connections", { token: a })).data[0].username,
      "bob_2",
    );

    // tier transitions come from membership_tiers (50 -> Silver, 150 -> Golden)
    await pool.query(
      `insert into resource_requests(requester_id,owner_id,resource_id,status,responded_at,sent_at,rating,rated_at)
                    values ($1,$2,$3,'fulfilled',now()-interval '2 days',now()-interval '1 day','right',now())`,
      [U.alice.id, U.bob.id, item.id],
    );
    const rr2 = (await pool.query("select max(id) id from resource_requests"))
      .rows[0].id;
    await pool.query(
      `insert into membership_events(owner_id,request_id,accuracy,response_seconds,accuracy_points,speed_bonus,points_delta) values ($1,$2,'right',86400,10,30,40)`,
      [U.bob.id, rr2],
    );
    assert.equal((await call("GET", "/me", { token: b })).data.tier, "Silver");
    await call("PATCH", "/me", { token: b, body: { sharing: false } });
  },
);

test(
  "wrong rating subtracts points and never drops below zero",
  { skip },
  async () => {
    const a = U.alice.token,
      b = U.bob.token;
    await call("PATCH", "/me", { token: b, body: { sharing: true } });
    const it = (
      await call("POST", "/items", {
        token: b,
        body: {
          kind: "paper",
          title: "Attention Is All You Need",
          author: "Vaswani",
          field: "AI/ML",
        },
      })
    ).data;
    const rid = (
      await call("POST", "/requests", {
        token: a,
        body: { resource_id: it.id, owner_id: U.bob.id },
      })
    ).data.id;
    await call("PATCH", `/requests/${rid}`, {
      token: b,
      body: { action: "accept" },
    });
    await call("POST", `/requests/${rid}/send`, {
      token: b,
      form: fileForm("p.pdf", PDF),
    });
    assert.equal(
      (
        await call("POST", `/requests/${rid}/rate`, {
          token: a,
          body: { right: false },
        })
      ).data.points_delta,
      -10,
    );
    assert.equal((await call("GET", "/me", { token: b })).data.points, 45);
    assert.equal(
      (await call("GET", "/items?kind=paper", { token: b })).data[0].field,
      "AI/ML",
    );
    // owner reject + requester cancel paths
    const it2 = (
      await call("POST", "/items", {
        token: b,
        body: { kind: "book", title: "Another Book", author: "X" },
      })
    ).data;
    const r2 = (
      await call("POST", "/requests", {
        token: a,
        body: { resource_id: it2.id, owner_id: U.bob.id },
      })
    ).data.id;
    assert.equal(
      (
        await call("PATCH", `/requests/${r2}`, {
          token: a,
          body: { action: "cancel" },
        })
      ).status,
      200,
    );
    const r3 = (
      await call("POST", "/requests", {
        token: a,
        body: { resource_id: it2.id, owner_id: U.bob.id },
      })
    ).data.id;
    assert.equal(
      (
        await call("PATCH", `/requests/${r3}`, {
          token: b,
          body: { action: "reject" },
        })
      ).status,
      200,
    );
    assert.ok(
      (await call("GET", "/notifications", { token: a })).data.some(
        (n) => n.type === "request_rejected",
      ),
    );
    await call("PATCH", "/me", { token: b, body: { sharing: false } });
  },
);

test(
  "messaging: inbox, attachments, unread, search, blocking",
  { skip },
  async () => {
    const a = U.alice.token,
      b = U.bob.token;
    assert.equal(
      (await call("GET", "/users/search?q=bob", { token: a })).data[0].username,
      "bob_2",
    );
    assert.equal(
      (await call("GET", `/users/search?q=bob_new@test.dev`, { token: a })).data
        .length,
      1,
      "exact e-mail finds the user",
    );
    assert.equal(
      (
        await call("POST", `/messages/${U.alice.id}`, {
          token: a,
          body: { body: "hi me" },
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await call("POST", `/messages/${U.bob.id}`, {
          token: a,
          body: { body: "" },
        })
      ).status,
      400,
    );
    // First message to someone I am not connected with = a message request (one message only) that they must accept.
    const first = await call("POST", `/messages/${U.bob.id}`, {
      token: a,
      body: { body: "Hello, can I have your cse2109 note?" },
    });
    assert.equal(first.status, 201);
    const state = (
      await call("GET", `/conversations/${U.bob.id}`, { token: a })
    ).data;
    if (state.status === "pending") {
      assert.equal(state.i_started, true);
      assert.equal(
        (
          await call("POST", `/messages/${U.bob.id}`, {
            token: a,
            body: { body: "second" },
          })
        ).status,
        409,
        "only one message until accepted",
      );
      assert.equal(
        (await call("GET", "/inbox", { token: b })).data.length,
        0,
        "a waiting request is not in the inbox",
      );
      const waiting = (
        await call("GET", "/message-requests?dir=to", { token: b })
      ).data;
      assert.equal(waiting.length, 1);
      assert.equal(waiting[0].username, "alice_1");
      const requestMessages = (
        await call("GET", `/messages/${U.bob.id}`, { token: a })
      ).data;
      assert.equal(
        requestMessages[0].delivery_state,
        "delivered",
        "loading the recipient's request list delivers the first message",
      );
      assert.equal(
        (await call("GET", "/message-requests?dir=from", { token: a })).data
          .length,
        1,
      );
      assert.equal(
        (
          await call("PATCH", `/message-requests/${U.alice.id}`, {
            token: a,
            body: { action: "accept" },
          })
        ).status,
        403,
        "the sender cannot accept their own request",
      );
      assert.equal(
        (
          await call("PATCH", `/message-requests/${U.alice.id}`, {
            token: b,
            body: { action: "accept" },
          })
        ).status,
        200,
      );
      assert.equal(
        (await call("GET", "/message-requests?dir=to", { token: b })).data
          .length,
        0,
        "an accepted request disappears from the recipient's list",
      );
      assert.equal(
        (await call("GET", "/message-requests?dir=from", { token: a })).data
          .length,
        0,
        "an accepted request disappears from the sender's list",
      );
    }
    assert.equal(
      (
        await call("POST", `/messages/${U.bob.id}`, {
          token: a,
          form: fileForm("note.pdf", PDF, { body: "here" }),
        })
      ).status,
      201,
    );
    assert.equal(
      (
        await call("POST", `/messages/${U.bob.id}`, {
          token: a,
          form: fileForm("x.exe", Buffer.from("MZ")),
        })
      ).status,
      400,
    );
    const sentMessages = (
      await call("GET", `/messages/${U.bob.id}`, { token: a })
    ).data;
    assert.equal(
      sentMessages.find((m) => m.body === "here")?.delivery_state,
      "sent",
      "a persisted message stays sent until the recipient fetches it",
    );
    await call("GET", "/inbox", { token: b });
    const deliveredMessages = (
      await call("GET", `/messages/${U.bob.id}`, { token: a })
    ).data;
    assert.equal(
      deliveredMessages.find((m) => m.body === "here")?.delivery_state,
      "delivered",
    );
    assert.equal(
      (
        await call("POST", `/messages/${U.alice.id}`, {
          token: b,
          body: { body: "sure, sending it" },
        })
      ).status,
      201,
      "the receiver can reply after accepting",
    );
    const seenMessages = (
      await call("GET", `/messages/${U.bob.id}`, { token: a })
    ).data;
    assert.equal(
      seenMessages.find((m) => m.body === "here")?.delivery_state,
      "seen",
      "a recipient reply advances the read receipt",
    );
    const inbox = (await call("GET", "/inbox", { token: b })).data;
    assert.equal(inbox[0].username, "alice_1");
    assert.equal(inbox.length, 1, "one row per conversation");
    const msgs = (await call("GET", `/messages/${U.alice.id}`, { token: b }))
      .data;
    assert.ok(msgs.length >= 3);
    assert.ok(msgs.some((m) => m.attachment));
    assert.equal(
      (await call("GET", "/inbox", { token: a })).data[0].unread,
      true,
    );
    assert.equal(
      (await call("GET", "/inbox", { token: b })).data[0].unread,
      false,
      "reading marks the chat as read",
    );
    assert.equal(
      (await call("GET", `/messages/${U.root.id}`, { token: b })).data.length,
      0,
    );
    assert.equal(
      (await call("GET", `/messages/${U.bob.id}`, { token: U.root.token })).data
        .length,
      0,
      "third parties never see a conversation",
    );

    // block: no messages, no requests, hidden from sharing search, unblock restores
    await call("PATCH", "/me", { token: b, body: { sharing: true } });
    assert.equal(
      (await call("POST", `/blocks/${U.alice.id}`, { token: b })).status,
      200,
    );
    assert.equal(
      (
        await call("POST", `/messages/${U.bob.id}`, {
          token: a,
          body: { body: "still there?" },
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await call("POST", `/messages/${U.alice.id}`, {
          token: b,
          body: { body: "hey" },
        })
      ).status,
      403,
      "blocking is symmetric",
    );
    assert.equal(
      (await call("GET", "/items/search?kind=book&q=rosen", { token: a })).data
        .length,
      0,
    );
    assert.equal(
      (await call("GET", "/blocks", { token: b })).data[0].username,
      "alice_1",
    );
    await call("DELETE", `/blocks/${U.alice.id}`, { token: b });
    assert.equal(
      (
        await call("POST", `/messages/${U.bob.id}`, {
          token: a,
          body: { body: "back again" },
        })
      ).status,
      201,
    );
    assert.equal(
      (await call("POST", `/blocks/${U.bob.id}`, { token: U.bob.token }))
        .status,
      400,
    );
    await call("PATCH", "/me", { token: b, body: { sharing: false } });
  },
);

test(
  "notes: paper/colour, lecture numbering, upload, to-do list",
  { skip },
  async () => {
    const t = U.alice.token;
    const n1 = (
      await call("POST", "/notes", {
        token: t,
        body: { collection: "CSE 3109", paper: "grid", color: "peach" },
      })
    ).data;
    const n2 = (
      await call("POST", "/notes", {
        token: t,
        body: { collection: "  CSE   3109 ", paper: "plain", color: "blue" },
      })
    ).data;
    assert.deepEqual(
      [n1.title, n2.title, n2.lecture_no],
      ["Lecture_1", "Lecture_2", 2],
      "numbering + collection name normalised",
    );
    assert.equal(
      (
        await call("POST", "/notes", {
          token: t,
          body: { collection: "CSE 3109", paper: "wood" },
        })
      ).status,
      400,
    );
    const list = (
      await call("GET", "/notes?collection=CSE%203109", { token: t })
    ).data;
    assert.deepEqual(
      list.map((x) => x.color),
      ["peach", "blue"],
    );
    assert.equal(list[0].paper, "grid");
    assert.equal(
      (
        await call("PUT", `/notes/${n1.id}`, {
          token: t,
          body: { content: "Lecture 2 of cse3109" },
        })
      ).status,
      200,
    );
    assert.equal(
      (await call("GET", `/notes/${n1.id}`, { token: t })).data.content,
      "Lecture 2 of cse3109",
    );

    // Move note to another collection
    assert.equal(
      (
        await call("PUT", `/notes/${n1.id}`, {
          token: t,
          body: { collection: "STAT 3107" },
        })
      ).status,
      200,
    );
    assert.equal(
      (await call("GET", `/notes/${n1.id}`, { token: t })).data.collection,
      "STAT 3107",
    );
    // Move it back
    await call("PUT", `/notes/${n1.id}`, {
      token: t,
      body: { collection: "CSE 3109" },
    });

    // Rename collection
    assert.equal(
      (
        await call("PATCH", "/notes/collections/CSE%203109", {
          token: t,
          body: { name: "CSE 3109 - Advanced" },
        })
      ).status,
      200,
    );
    assert.equal(
      (await call("GET", `/notes/${n1.id}`, { token: t })).data.collection,
      "CSE 3109 - Advanced",
    );
    // Rename back
    await call("PATCH", "/notes/collections/CSE%203109%20-%20Advanced", {
      token: t,
      body: { name: "CSE 3109" },
    });

    assert.equal(
      (await call("GET", `/notes/${n1.id}`, { token: U.bob.token })).status,
      404,
      "notes are private",
    );
    assert.equal(
      (
        await call("PUT", `/notes/${n1.id}`, {
          token: U.bob.token,
          body: { content: "x" },
        })
      ).status,
      404,
    );
    const up = await call("POST", "/notes/upload", {
      token: t,
      form: fileForm("slides.pdf", PDF, { collection: "STAT 3107" }),
    });
    assert.equal(up.status, 201);
    const opened = (await call("GET", `/notes/${up.data.id}`, { token: t }))
      .data;
    assert.match(opened.file_url, /^https:\/\/storage\.test\//);
    assert.equal(opened.collection, "STAT 3107");
    assert.equal(
      (await call("GET", "/notes/collections", { token: t })).data.length,
      2,
    );
    assert.equal(
      (await call("GET", "/notes?q=slides", { token: t })).data.length,
      1,
    );
    assert.equal(
      (
        await call("POST", "/notes/upload", {
          token: t,
          form: fileForm("bad.pdf", Buffer.from("nope"), { collection: "X" }),
        })
      ).status,
      400,
    );
    const big = Buffer.concat([
      Buffer.from("%PDF-1.4\n"),
      Buffer.alloc(21 * 1024 * 1024),
    ]);
    assert.equal(
      (
        await call("POST", "/notes/upload", {
          token: t,
          form: fileForm("huge.pdf", big, { collection: "X" }),
        })
      ).status,
      413,
      "20 MB limit",
    );

    assert.equal(
      (await call("POST", "/todos", { token: t, body: { text: " " } })).status,
      400,
    );
    const t1 = (
      await call("POST", "/todos", {
        token: t,
        body: { text: "Read Lecture2 of cse3109" },
      })
    ).data;
    await call("POST", "/todos", {
      token: t,
      body: { text: "Complete the os1 lab" },
    });
    let todos = (await call("GET", "/todos", { token: t })).data;
    assert.equal(todos.length, 2);
    assert.equal(todos[0].done, false);
    assert.equal(
      (await call("PATCH", `/todos/${t1.id}`, { token: t })).data.done,
      true,
    );
    assert.equal(
      (await call("PATCH", `/todos/${t1.id}`, { token: U.bob.token })).status,
      404,
    );
    // yesterday's tasks are not shown: that is the "reset at 12 am"
    await pool.query(
      `update todo_tasks set task_date = task_date - 1 where id = $1`,
      [t1.id],
    );
    assert.equal((await call("GET", "/todos", { token: t })).data.length, 1);
    todos = (
      await call("POST", "/todos/schedule", {
        token: t,
        body: { tasks: ["A", "B", "C"] },
      })
    ).data;
    assert.deepEqual(
      todos.map((x) => x.text),
      ["A", "B", "C"],
    );
    assert.equal((await call("GET", "/todos", { token: t })).data.length, 3);
  },
);

test(
  "reminder job notifies once, only users with unfinished tasks at local 23:xx",
  { skip },
  async () => {
    const { todoReminders } = await import("../src/jobs/index.js");
    const hour = (
      await pool.query(
        `select extract(hour from now() at time zone 'Asia/Dhaka')::int h`,
      )
    ).rows[0].h;
    // pick a zone whose local hour is 23 right now
    const tz = (
      await pool.query(
        `select name from pg_timezone_names where extract(hour from now() at time zone name) = 23 and name !~ '^(posix|Etc|SystemV)' limit 1`,
      )
    ).rows[0]?.name;
    assert.ok(tz, `some time zone is at 23:xx (Dhaka hour is ${hour})`);
    await pool.query(`update user_profiles set timezone=$2 where user_id=$1`, [
      U.alice.id,
      tz,
    ]);
    await call("POST", "/todos", {
      token: U.alice.token,
      body: { text: "unfinished" },
    });
    assert.equal(await todoReminders(), 1);
    assert.equal(await todoReminders(), 0, "not repeated within 20 hours");
    assert.ok(
      (await call("GET", "/notifications", { token: U.alice.token })).data.some(
        (n) => n.type === "todo_reset_reminder",
      ),
    );
    await pool.query(
      `update user_profiles set timezone='Asia/Dhaka' where user_id=$1`,
      [U.alice.id],
    );
  },
);

test(
  "AI assistant: success, daily quota, failure refunds quota, clear",
  { skip },
  async () => {
    const t = U.alice.token;
    assert.equal(
      (await call("POST", "/ai", { token: t, body: { question: "" } })).status,
      400,
    );
    const ok = await call("POST", "/ai", {
      token: t,
      body: {
        question: "Explain Bayes's theorem",
        history: [{ role: "user", content: "ignored client history" }],
      },
    });
    assert.equal(ok.status, 200);
    assert.match(ok.data.answer, /Bayes/);
    const conversationId = ok.data.conversation_id;
    const stored = await pool.query(
      "select id, encrypted_content, nonce, authentication_tag, encryption_version from ai_messages order by id",
    );
    const r = await call("PATCH", "/me", {
      token: t,
      body: {
        full_name: "Alice Student",
        username: "alice_custom",
        bio: "CSE student",
        status: "Busy",
        theme: "dark",
        sharing: true,
      },
    });
    assert.equal(r.status, 200);
    assert.deepEqual(
      [r.data.bio, r.data.status, r.data.theme, r.data.sharing],
      ["CSE student", "Busy", "dark", true],
    );
    assert.deepEqual(
      [r.data.full_name, r.data.username],
      ["Alice Student", "alice_custom"],
    );
    const invalidPartial = await call("PATCH", "/me", {
      token: t,
      body: { full_name: "Should not save", bio: "word ".repeat(61) },
    });
    assert.equal(invalidPartial.status, 400);
    assert.equal(
      (await call("GET", "/me", { token: t })).data.full_name,
      "Alice Student",
    );
    assert.equal(
      (await call("PATCH", "/me", { token: t, body: { theme: "neon" } }))
        .status,
      400,
    );
    assert.equal(
      (await call("PATCH", "/me", { token: t, body: { sharing: "yes" } }))
        .status,
      400,
    );
    await call("PATCH", "/me", { token: t, body: { sharing: false } });
    await call("PATCH", "/me", { token: t, body: { username: "alice_1" } });
  },
);

test("settings: change password and e-mail with code", { skip }, async () => {
  const t = U.bob.token;
  assert.equal(
    (
      await call("POST", "/me/password", {
        token: t,
        body: { password: "Newpass123!", confirm: "different1" },
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await call("POST", "/me/password", {
        token: t,
        body: {
          current_password: "wrong-password",
          password: "Newpass123!",
          confirm: "Newpass123!",
        },
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await call("POST", "/me/password", {
        token: t,
        body: {
          current_password: "passw0rdX!",
          password: "Newpass123!",
          confirm: "Newpass123!",
        },
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await call("POST", "/me/email", {
        token: t,
        body: { email: "bob_new@test.dev", confirm: "bob_new@test.dev" },
      })
    ).data.needs_code,
    true,
  );
  assert.equal(
    (
      await call("POST", "/me/email/confirm", {
        token: t,
        body: { email: "bob_new@test.dev", code: "000000" },
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await call("POST", "/me/email/confirm", {
        token: t,
        body: { email: "bob_new@test.dev", code: "123456" },
      })
    ).status,
    200,
  );
  assert.equal(
    (await call("GET", "/me", { token: t })).data.email,
    "bob_new@test.dev",
    "trigger synced public.users.email",
  );
});

test(
  "courses: popular tiles, detail with creator + related topics, My Courses",
  { skip },
  async () => {
    const t = U.alice.token;
    const pop = (await call("GET", "/courses", { token: t })).data;
    assert.equal(pop.length, 6);
    assert.equal(pop[0].title, "DSA");
    const ps = (await call("GET", "/courses?all=1&q=probab", { token: t }))
      .data;
    assert.equal(ps.length, 1);
    const d = (await call("GET", `/courses/${ps[0].id}`, { token: t })).data;
    assert.ok(d.playlists.length >= 2 && d.playlists[0].creator);
    assert.ok(d.related.map((x) => x.topic).includes("Tchebysheff Theorem"));
    assert.equal(
      (await call("POST", `/my-courses/${ps[0].id}`, { token: t })).status,
      200,
    );
    assert.equal(
      (await call("POST", `/my-courses/${ps[0].id}`, { token: t })).status,
      200,
      "idempotent",
    );
    assert.equal(
      (await call("GET", "/my-courses", { token: t })).data.length,
      1,
    );
    assert.equal(
      (await call("POST", "/my-courses/999999", { token: t })).status,
      404,
    );
    assert.equal((await call("GET", "/courses/abc", { token: t })).status, 400);
    U.playlist = d.playlists[0].id;
    U.course = ps[0].id;
    await call("DELETE", `/my-courses/${ps[0].id}`, { token: t });
    assert.equal(
      (await call("GET", "/my-courses", { token: t })).data.length,
      0,
    );
  },
);

test(
  "Q&A: ask, full-text search, multiple answers, notification, edit/delete rights",
  { skip },
  async () => {
    const a = U.alice.token,
      b = U.bob.token;
    const q = await call("POST", `/playlists/${U.playlist}/questions`, {
      token: a,
      body: {
        title: "Bayes theorem example?",
        body: "Can someone show a worked example of Bayes rule with two urns?",
      },
    });
    assert.equal(q.status, 201);
    assert.equal(
      (
        await call("POST", `/playlists/${U.playlist}/questions`, {
          token: a,
          body: { title: "  ", body: "x" },
        })
      ).status,
      400,
    );
    const hits = (
      await call(
        "GET",
        `/playlists/${U.playlist}/questions?q=${encodeURIComponent("bayes urns")}`,
        { token: b },
      )
    ).data;
    assert.equal(hits.length, 1);
    assert.equal(hits[0].username, "alice_1");
    assert.equal(hits[0].answers, 0);
    assert.equal(
      (
        await call("GET", `/playlists/${U.playlist}/questions?q=zebra`, {
          token: b,
        })
      ).data.length,
      0,
    );

    assert.equal(
      (
        await call("POST", `/questions/${q.data.id}/answers`, {
          token: b,
          body: { body: "Use total probability first." },
        })
      ).status,
      201,
    );
    assert.equal(
      (
        await call("POST", `/questions/${q.data.id}/answers`, {
          token: a,
          body: { body: "Thanks, got it" },
        })
      ).status,
      400,
      "no answering your own question",
    );
    const full = (await call("GET", `/questions/${q.data.id}`, { token: b }))
      .data;
    assert.equal(full.answers.length, 1);
    assert.equal(full.question.username, "alice_1");
    assert.equal(
      (
        await call("GET", `/playlists/${U.playlist}/questions?q=bayes`, {
          token: b,
        })
      ).data[0].answers,
      1,
      "answer_count trigger",
    );

    const notes = (await call("GET", "/notifications", { token: a })).data;
    assert.equal(
      notes.filter((n) => n.type === "new_answer").length,
      1,
      "only the OTHER user triggers a notification",
    );
    assert.equal(
      (
        await call("PATCH", `/questions/${q.data.id}`, {
          token: b,
          body: { title: "hijack" },
        })
      ).status,
      404,
    );
    assert.equal(
      (
        await call("PATCH", `/questions/${q.data.id}`, {
          token: a,
          body: { title: "Bayes theorem worked example?" },
        })
      ).status,
      200,
    );
    assert.equal(
      (await call("DELETE", `/questions/${q.data.id}`, { token: b })).status,
      404,
      "cannot delete someone else's question",
    );
    U.question = q.data.id;
    U.answerB = full.answers.find((x) => x.username === "bob_2").id;
  },
);

test(
  "books: catalogue dedup, sharing visibility, request -> accept -> send -> save -> rate -> rank",
  { skip },
  async () => {
    const a = U.alice.token,
      b = U.bob.token;
    const item = (
      await call("POST", "/items", {
        token: b,
        body: { kind: "book", title: "Discrete Mathematics", author: "Rosen" },
      })
    ).data;
    const dup = (
      await call("POST", "/items", {
        token: a,
        body: { kind: "book", title: "discrete mathematics", author: "ROSEN" },
      })
    ).data;
    assert.equal(dup.id, item.id, "same book -> one shared catalogue row");
    assert.equal(
      (
        await pool.query(
          `select count(*)::int n from resources where type='book'`,
        )
      ).rows[0].n,
      1,
    );
    assert.equal(
      (await call("GET", "/items?kind=book", { token: b })).data.length,
      1,
    );

    let s = (await call("GET", "/items/search?kind=book&q=rosen", { token: a }))
      .data;
    assert.equal(s.length, 0, "owner has sharing OFF -> not listed");
    await call("PATCH", "/me", { token: b, body: { sharing: true } });
    s = (await call("GET", "/items/search?kind=book&q=rosen", { token: a }))
      .data;
    assert.equal(s.length, 1);
    assert.equal(s[0].username, "bob_2");
    assert.equal(s[0].tier, "Bronze");
    assert.equal(s[0].owner_id, U.bob.id);

    assert.equal(
      (
        await call("POST", "/requests", {
          token: a,
          body: { resource_id: item.id, owner_id: U.alice.id },
        })
      ).status,
      400,
      "cannot request from yourself",
    );
    const rq = await call("POST", "/requests", {
      token: a,
      body: { resource_id: item.id, owner_id: U.bob.id },
    });
    assert.equal(rq.status, 201);
    assert.equal(
      (
        await call("POST", "/requests", {
          token: a,
          body: { resource_id: item.id, owner_id: U.bob.id },
        })
      ).status,
      409,
      "no duplicate open request",
    );
    const rid = rq.data.id;
    assert.equal(
      (await call("GET", "/requests?dir=to", { token: b })).data[0].username,
      "alice_1",
    );
    assert.equal(
      (await call("GET", "/requests?dir=from", { token: a })).data[0].status,
      "pending",
    );
    assert.ok(
      (await call("GET", "/notifications", { token: b })).data.some(
        (n) => n.type === "resource_request",
      ),
    );

    assert.equal(
      (
        await call("PATCH", `/requests/${rid}`, {
          token: a,
          body: { action: "accept" },
        })
      ).status,
      403,
      "requester cannot accept",
    );
    assert.equal(
      (
        await call("POST", `/requests/${rid}/send`, {
          token: b,
          form: fileForm("book.pdf", PDF),
        })
      ).status,
      409,
      "cannot send before accepting",
    );
    assert.equal(
      (
        await call("PATCH", `/requests/${rid}`, {
          token: b,
          body: { action: "accept" },
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await call("PATCH", `/requests/${rid}`, {
          token: b,
          body: { action: "reject" },
        })
      ).status,
      409,
      "no longer pending",
    );

    assert.equal(
      (
        await call("POST", `/requests/${rid}/send`, {
          token: b,
          form: fileForm("evil.pdf", Buffer.from("MZ\x90\x00bad")),
        })
      ).status,
      400,
      "disguised executable",
    );
    assert.equal(
      (
        await call("POST", `/requests/${rid}/send`, {
          token: b,
          form: fileForm("tool.exe", Buffer.from("MZ")),
        })
      ).status,
      400,
    );
    const before = fakes.storage.objects.size;
    assert.equal(
      (await call("POST", `/requests/${rid}/send`, { token: b })).status,
      400,
      "a file is required",
    );
    assert.equal(
      fakes.storage.objects.size,
      before,
      "rejected uploads leave nothing in storage",
    );
    assert.equal(
      (
        await call("POST", `/requests/${rid}/send`, {
          token: a,
          form: fileForm("book.pdf", PDF),
        })
      ).status,
      404,
      "only the owner can send",
    );
    assert.equal(
      (
        await call("POST", `/requests/${rid}/send`, {
          token: b,
          form: fileForm("book.pdf", PDF),
        })
      ).status,
      200,
    );
    assert.equal(
      (await call("GET", "/requests?dir=from", { token: a })).data[0].status,
      "sent",
    );

    const chat = (await call("GET", `/messages/${U.bob.id}`, { token: a }))
      .data;
    assert.equal(chat.length, 1);
    assert.match(chat[0].attachment, /^https:\/\/storage\.test\//);
    assert.equal(chat[0].attachment_name, "book.pdf");

    assert.equal(
      (await call("POST", `/requests/${rid}/save`, { token: b })).status,
      409,
      "only the requester can save",
    );
    assert.equal(
      (await call("POST", `/requests/${rid}/save`, { token: a })).status,
      200,
    );
    assert.equal(
      (await call("GET", "/items?kind=book", { token: a })).data[0].has_file,
      true,
    );

    assert.equal(
      (
        await call("POST", `/requests/${rid}/rate`, {
          token: b,
          body: { right: true },
        })
      ).status,
      404,
      "only the requester rates",
    );
    assert.equal(
      (
        await call("POST", `/requests/${rid}/rate`, {
          token: a,
          body: { right: "maybe" },
        })
      ).status,
      400,
    );
    const rate = await call("POST", `/requests/${rid}/rate`, {
      token: a,
      body: { right: true },
    });
    assert.equal(rate.status, 200);
    assert.equal(
      rate.data.points_delta,
      15,
      "+10 right, +5 for sending within the hour",
    );
    assert.equal(
      (
        await call("POST", `/requests/${rid}/rate`, {
          token: a,
          body: { right: false },
        })
      ).status,
      409,
      "one rating per request",
    );
    const bob = (await call("GET", "/me", { token: b })).data;
    assert.equal(bob.points, 15);
    assert.equal(
      (await pool.query("select count(*)::int n from membership_events"))
        .rows[0].n,
      1,
    );
    assert.equal(
      (await call("GET", "/requests?dir=from", { token: a })).data[0].status,
      "fulfilled",
    );
    assert.equal(
      (await call("GET", "/connections", { token: a })).data[0].username,
      "bob_2",
    );

    // tier transitions come from membership_tiers (50 -> Silver, 150 -> Golden)
    await pool.query(
      `insert into resource_requests(requester_id,owner_id,resource_id,status,responded_at,sent_at,rating,rated_at)
                    values ($1,$2,$3,'fulfilled',now()-interval '2 days',now()-interval '1 day','right',now())`,
      [U.alice.id, U.bob.id, item.id],
    );
    const rr2 = (await pool.query("select max(id) id from resource_requests"))
      .rows[0].id;
    await pool.query(
      `insert into membership_events(owner_id,request_id,accuracy,response_seconds,accuracy_points,speed_bonus,points_delta) values ($1,$2,'right',86400,10,30,40)`,
      [U.bob.id, rr2],
    );
    assert.equal((await call("GET", "/me", { token: b })).data.tier, "Silver");
    await call("PATCH", "/me", { token: b, body: { sharing: false } });
  },
);

test(
  "wrong rating subtracts points and never drops below zero",
  { skip },
  async () => {
    const a = U.alice.token,
      b = U.bob.token;
    await call("PATCH", "/me", { token: b, body: { sharing: true } });
    const it = (
      await call("POST", "/items", {
        token: b,
        body: {
          kind: "paper",
          title: "Attention Is All You Need",
          author: "Vaswani",
          field: "AI/ML",
        },
      })
    ).data;
    const rid = (
      await call("POST", "/requests", {
        token: a,
        body: { resource_id: it.id, owner_id: U.bob.id },
      })
    ).data.id;
    await call("PATCH", `/requests/${rid}`, {
      token: b,
      body: { action: "accept" },
    });
    await call("POST", `/requests/${rid}/send`, {
      token: b,
      form: fileForm("p.pdf", PDF),
    });
    assert.equal(
      (
        await call("POST", `/requests/${rid}/rate`, {
          token: a,
          body: { right: false },
        })
      ).data.points_delta,
      -10,
    );
    assert.equal((await call("GET", "/me", { token: b })).data.points, 45);
    assert.equal(
      (await call("GET", "/items?kind=paper", { token: b })).data[0].field,
      "AI/ML",
    );
    // owner reject + requester cancel paths
    const it2 = (
      await call("POST", "/items", {
        token: b,
        body: { kind: "book", title: "Another Book", author: "X" },
      })
    ).data;
    const r2 = (
      await call("POST", "/requests", {
        token: a,
        body: { resource_id: it2.id, owner_id: U.bob.id },
      })
    ).data.id;
    assert.equal(
      (
        await call("PATCH", `/requests/${r2}`, {
          token: a,
          body: { action: "cancel" },
        })
      ).status,
      200,
    );
    const r3 = (
      await call("POST", "/requests", {
        token: a,
        body: { resource_id: it2.id, owner_id: U.bob.id },
      })
    ).data.id;
    assert.equal(
      (
        await call("PATCH", `/requests/${r3}`, {
          token: b,
          body: { action: "reject" },
        })
      ).status,
      200,
    );
    assert.ok(
      (await call("GET", "/notifications", { token: a })).data.some(
        (n) => n.type === "request_rejected",
      ),
    );
    await call("PATCH", "/me", { token: b, body: { sharing: false } });
  },
);

test(
  "messaging: inbox, attachments, unread, search, blocking",
  { skip },
  async () => {
    const a = U.alice.token,
      b = U.bob.token;
    assert.equal(
      (await call("GET", "/users/search?q=bob", { token: a })).data[0].username,
      "bob_2",
    );
    assert.equal(
      (await call("GET", `/users/search?q=bob_new@test.dev`, { token: a })).data
        .length,
      1,
      "exact e-mail finds the user",
    );
    assert.equal(
      (
        await call("POST", `/messages/${U.alice.id}`, {
          token: a,
          body: { body: "hi me" },
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await call("POST", `/messages/${U.bob.id}`, {
          token: a,
          body: { body: "" },
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await call("POST", `/messages/${U.bob.id}`, {
          token: a,
          body: { body: "Hello, can I have your cse2109 note?" },
        })
      ).status,
      201,
    );
    assert.equal(
      (
        await call("POST", `/messages/${U.bob.id}`, {
          token: a,
          form: fileForm("note.pdf", PDF, { body: "here" }),
        })
      ).status,
      201,
    );
    assert.equal(
      (
        await call("POST", `/messages/${U.bob.id}`, {
          token: a,
          form: fileForm("x.exe", Buffer.from("MZ")),
        })
      ).status,
      400,
    );
    const inbox = (await call("GET", "/inbox", { token: b })).data;
    assert.equal(inbox[0].username, "alice_1");
    assert.equal(inbox[0].unread, true);
    assert.equal(inbox.length, 1, "one row per conversation");
    const msgs = (await call("GET", `/messages/${U.alice.id}`, { token: b }))
      .data;
    assert.ok(msgs.length >= 3);
    assert.ok(msgs.some((m) => m.attachment));
    assert.equal(
      (await call("GET", "/inbox", { token: b })).data[0].unread,
      false,
      "reading marks the chat as read",
    );
    assert.equal(
      (await call("GET", `/messages/${U.root.id}`, { token: b })).data.length,
      0,
    );
    assert.equal(
      (await call("GET", `/messages/${U.bob.id}`, { token: U.root.token })).data
        .length,
      0,
      "third parties never see a conversation",
    );

    // block: no messages, no requests, hidden from sharing search, unblock restores
    await call("PATCH", "/me", { token: b, body: { sharing: true } });
    assert.equal(
      (await call("POST", `/blocks/${U.alice.id}`, { token: b })).status,
      200,
    );
    assert.equal(
      (
        await call("POST", `/messages/${U.bob.id}`, {
          token: a,
          body: { body: "still there?" },
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await call("POST", `/messages/${U.alice.id}`, {
          token: b,
          body: { body: "hey" },
        })
      ).status,
      403,
      "blocking is symmetric",
    );
    assert.equal(
      (await call("GET", "/items/search?kind=book&q=rosen", { token: a })).data
        .length,
      0,
    );
    assert.equal(
      (await call("GET", "/blocks", { token: b })).data[0].username,
      "alice_1",
    );
    await call("DELETE", `/blocks/${U.alice.id}`, { token: b });
    assert.equal(
      (
        await call("POST", `/messages/${U.bob.id}`, {
          token: a,
          body: { body: "back again" },
        })
      ).status,
      201,
    );
    assert.equal(
      (await call("POST", `/blocks/${U.bob.id}`, { token: U.bob.token }))
        .status,
      400,
    );
    await call("PATCH", "/me", { token: b, body: { sharing: false } });
  },
);

test(
  "notes: paper/colour, lecture numbering, upload, to-do list",
  { skip },
  async () => {
    const t = U.alice.token;
    const n1 = (
      await call("POST", "/notes", {
        token: t,
        body: { collection: "CSE 3109", paper: "grid", color: "peach" },
      })
    ).data;
    const n2 = (
      await call("POST", "/notes", {
        token: t,
        body: { collection: "  CSE   3109 ", paper: "plain", color: "blue" },
      })
    ).data;
    assert.deepEqual(
      [n1.title, n2.title, n2.lecture_no],
      ["Lecture_1", "Lecture_2", 2],
      "numbering + collection name normalised",
    );
    assert.equal(
      (
        await call("POST", "/notes", {
          token: t,
          body: { collection: "CSE 3109", paper: "wood" },
        })
      ).status,
      400,
    );
    const list = (
      await call("GET", "/notes?collection=CSE%203109", { token: t })
    ).data;
    assert.deepEqual(
      list.map((x) => x.color),
      ["peach", "blue"],
    );
    assert.equal(list[0].paper, "grid");
    assert.equal(
      (
        await call("PUT", `/notes/${n1.id}`, {
          token: t,
          body: { content: "Lecture 2 of cse3109" },
        })
      ).status,
      200,
    );
    assert.equal(
      (await call("GET", `/notes/${n1.id}`, { token: t })).data.content,
      "Lecture 2 of cse3109",
    );

    // Move note to another collection
    assert.equal(
      (
        await call("PUT", `/notes/${n1.id}`, {
          token: t,
          body: { collection: "STAT 3107" },
        })
      ).status,
      200,
    );
    assert.equal(
      (await call("GET", `/notes/${n1.id}`, { token: t })).data.collection,
      "STAT 3107",
    );
    // Move it back
    await call("PUT", `/notes/${n1.id}`, {
      token: t,
      body: { collection: "CSE 3109" },
    });

    // Rename collection
    assert.equal(
      (
        await call("PATCH", "/notes/collections/CSE%203109", {
          token: t,
          body: { name: "CSE 3109 - Advanced" },
        })
      ).status,
      200,
    );
    assert.equal(
      (await call("GET", `/notes/${n1.id}`, { token: t })).data.collection,
      "CSE 3109 - Advanced",
    );
    // Rename back
    await call("PATCH", "/notes/collections/CSE%203109%20-%20Advanced", {
      token: t,
      body: { name: "CSE 3109" },
    });

    assert.equal(
      (await call("GET", `/notes/${n1.id}`, { token: U.bob.token })).status,
      404,
      "notes are private",
    );
    assert.equal(
      (
        await call("PUT", `/notes/${n1.id}`, {
          token: U.bob.token,
          body: { content: "x" },
        })
      ).status,
      404,
    );
    const up = await call("POST", "/notes/upload", {
      token: t,
      form: fileForm("slides.pdf", PDF, { collection: "STAT 3107" }),
    });
    assert.equal(up.status, 201);
    const opened = (await call("GET", `/notes/${up.data.id}`, { token: t }))
      .data;
    assert.match(opened.file_url, /^https:\/\/storage\.test\//);
    assert.equal(opened.collection, "STAT 3107");
    assert.equal(
      (await call("GET", "/notes/collections", { token: t })).data.length,
      2,
    );
    assert.equal(
      (await call("GET", "/notes?q=slides", { token: t })).data.length,
      1,
    );
    assert.equal(
      (
        await call("POST", "/notes/upload", {
          token: t,
          form: fileForm("bad.pdf", Buffer.from("nope"), { collection: "X" }),
        })
      ).status,
      400,
    );
    const big = Buffer.concat([
      Buffer.from("%PDF-1.4\n"),
      Buffer.alloc(21 * 1024 * 1024),
    ]);
    assert.equal(
      (
        await call("POST", "/notes/upload", {
          token: t,
          form: fileForm("huge.pdf", big, { collection: "X" }),
        })
      ).status,
      413,
      "20 MB limit",
    );

    assert.equal(
      (await call("POST", "/todos", { token: t, body: { text: " " } })).status,
      400,
    );
    const t1 = (
      await call("POST", "/todos", {
        token: t,
        body: { text: "Read Lecture2 of cse3109" },
      })
    ).data;
    await call("POST", "/todos", {
      token: t,
      body: { text: "Complete the os1 lab" },
    });
    let todos = (await call("GET", "/todos", { token: t })).data;
    assert.equal(todos.length, 2);
    assert.equal(todos[0].done, false);
    assert.equal(
      (await call("PATCH", `/todos/${t1.id}`, { token: t })).data.done,
      true,
    );
    assert.equal(
      (await call("PATCH", `/todos/${t1.id}`, { token: U.bob.token })).status,
      404,
    );
    // yesterday's tasks are not shown: that is the "reset at 12 am"
    await pool.query(
      `update todo_tasks set task_date = task_date - 1 where id = $1`,
      [t1.id],
    );
    assert.equal((await call("GET", "/todos", { token: t })).data.length, 1);
    todos = (
      await call("POST", "/todos/schedule", {
        token: t,
        body: { tasks: ["A", "B", "C"] },
      })
    ).data;
    assert.deepEqual(
      todos.map((x) => x.text),
      ["A", "B", "C"],
    );
    assert.equal((await call("GET", "/todos", { token: t })).data.length, 3);
  },
);

test(
  "reminder job notifies once, only users with unfinished tasks at local 23:xx",
  { skip },
  async () => {
    const { todoReminders } = await import("../src/jobs/index.js");
    const hour = (
      await pool.query(
        `select extract(hour from now() at time zone 'Asia/Dhaka')::int h`,
      )
    ).rows[0].h;
    // pick a zone whose local hour is 23 right now
    const tz = (
      await pool.query(
        `select name from pg_timezone_names where extract(hour from now() at time zone name) = 23 and name !~ '^(posix|Etc|SystemV)' limit 1`,
      )
    ).rows[0]?.name;
    assert.ok(tz, `some time zone is at 23:xx (Dhaka hour is ${hour})`);
    await pool.query(`update user_profiles set timezone=$2 where user_id=$1`, [
      U.alice.id,
      tz,
    ]);
    await call("POST", "/todos", {
      token: U.alice.token,
      body: { text: "unfinished" },
    });
    assert.equal(await todoReminders(), 1);
    assert.equal(await todoReminders(), 0, "not repeated within 20 hours");
    assert.ok(
      (await call("GET", "/notifications", { token: U.alice.token })).data.some(
        (n) => n.type === "todo_reset_reminder",
      ),
    );
    await pool.query(
      `update user_profiles set timezone='Asia/Dhaka' where user_id=$1`,
      [U.alice.id],
    );
  },
);

test(
  "AI assistant: success, daily quota, failure refunds quota, clear",
  { skip },
  async () => {
    const t = U.alice.token;
    assert.equal(
      (await call("POST", "/ai", { token: t, body: { question: "" } })).status,
      400,
    );
    const ok = await call("POST", "/ai", {
      token: t,
      body: {
        question: "Explain Bayes's theorem",
        history: [{ role: "user", content: "ignored client history" }],
      },
    });
    assert.equal(ok.status, 200);
    assert.match(ok.data.answer, /Bayes/);
    const conversationId = ok.data.conversation_id;
    const stored = await pool.query(
      "select id, encrypted_content, nonce, authentication_tag, encryption_version from ai_messages order by id",
    );
    assert.equal(stored.rowCount, 2);
    assert.ok(
      stored.rows.every(
        (message) =>
          Buffer.isBuffer(message.encrypted_content) &&
          message.nonce.length === 12 &&
          message.authentication_tag.length === 16 &&
          message.encryption_version === "v1",
      ),
    );
    assert.ok(
      stored.rows.every(
        (message) =>
          !message.encrypted_content.includes(
            Buffer.from("Explain Bayes's theorem"),
          ),
      ),
    );
    assert.ok(
      stored.rows.every(
        (message) =>
          !message.encrypted_content.includes(
            Buffer.from("Bayes theorem relates conditional probabilities."),
          ),
      ),
    );
    assert.equal(
      (
        await pool.query(`select count(*)::int n from information_schema.columns
    where table_schema=current_schema() and table_name='ai_messages' and column_name='content'`)
      ).rows[0].n,
      0,
    );

    const ownConversation = await call(
      "GET",
      `/ai/conversations/${conversationId}`,
      { token: t },
    );
    assert.equal(ownConversation.status, 200);
    assert.equal(
      ownConversation.data.messages[0].content,
      "Explain Bayes's theorem",
    );
    assert.equal(
      (await call("GET", "/ai/conversations", { token: t })).data.length,
      1,
    );
    const rename = await call("PATCH", `/ai/conversations/${conversationId}`, {
      token: t,
      body: { title: "Bayes theorem review" },
    });
    assert.equal(rename.status, 200);
    assert.equal(rename.data.title, "Bayes theorem review");
    const messageId = ownConversation.data.messages[0].id;
    const bob = U.bob.token;
    assert.equal(
      (await call("GET", `/ai/conversations/${conversationId}`, { token: bob }))
        .status,
      404,
    );
    assert.equal(
      (
        await call("PATCH", `/ai/conversations/${conversationId}`, {
          token: bob,
          body: { title: "Unauthorized rename" },
        })
      ).status,
      404,
    );
    assert.equal(
      (await call("GET", `/ai/messages/${messageId}`, { token: bob })).status,
      404,
    );
    assert.equal(
      (
        await call("POST", "/ai", {
          token: bob,
          body: { question: "not yours", conversation_id: conversationId },
        })
      ).status,
      404,
    );
    assert.equal(
      (
        await call("PATCH", `/ai/messages/${messageId}`, {
          token: bob,
          body: { content: "unauthorized" },
        })
      ).status,
      404,
    );
    assert.equal(
      (await call("DELETE", `/ai/messages/${messageId}`, { token: bob }))
        .status,
      404,
    );
    assert.equal(
      (
        await call("DELETE", `/ai/conversations/${conversationId}`, {
          token: bob,
        })
      ).status,
      404,
    );
    assert.equal(
      (
        await call("PATCH", `/ai/messages/${messageId}`, {
          token: t,
          body: { content: "Corrected question" },
        })
      ).status,
      200,
    );
    assert.equal(
      (await call("GET", `/ai/messages/${messageId}`, { token: t })).data
        .content,
      "Corrected question",
    );
    aiFail = true;
    const f = await call("POST", "/ai", {
      token: t,
      body: { question: "again", conversation_id: conversationId },
    });
    assert.equal(f.status, 503);
    assert.match(f.data.error, /unavailable/);
    assert.equal(
      (await pool.query("select count(*)::int n from ai_messages")).rows[0].n,
      2,
      "AI failures do not store plaintext or partial messages",
    );
    aiFail = false;
    const used = (
      await pool.query(
        "select request_count from ai_usage_daily where user_id=$1",
        [U.alice.id],
      )
    ).rows[0].request_count;
    assert.equal(used, 1, "the failed call did not use up quota");
    await call("POST", "/ai", { token: t, body: { question: "two" } });
    await call("POST", "/ai", { token: t, body: { question: "three" } });
    assert.equal(
      (await call("POST", "/ai", { token: t, body: { question: "four" } }))
        .status,
      429,
      "daily limit (3) enforced",
    );
    assert.equal(
      (
        await call("DELETE", `/ai/conversations/${conversationId}`, {
          token: t,
        })
      ).status,
      200,
    );
    // CHANGED LINE (was: call('DELETE', '/ai/conversation', { token: t })):
    assert.equal(
      (
        await call("DELETE", "/ai/conversations", {
          token: t,
          body: { confirm: true },
        })
      ).status,
      200,
    );
    assert.equal(
      (await pool.query("select count(*)::int n from ai_messages")).rows[0].n,
      0,
    );
  },
);

test(
  "moderation: report -> admin removes / suspends; audit trail; permissions",
  { skip },
  async () => {
    const a = U.alice.token,
      b = U.bob.token,
      root = U.root.token;
    assert.equal(
      (await call("GET", "/admin/reports", { token: a })).status,
      403,
    );
    assert.equal(
      (
        await call("POST", "/reports", {
          token: a,
          body: {
            kind: "answer",
            target_id: U.answerB,
            reason: "inappropriate",
          },
        })
      ).status,
      201,
    );
    assert.equal(
      (
        await call("POST", "/reports", {
          token: a,
          body: { kind: "user", target_id: U.alice.id, reason: "self" },
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await call("POST", "/reports", {
          token: a,
          body: { kind: "message", target_id: 99999, reason: "nope" },
        })
      ).status,
      404,
    );
    const q = (await call("GET", "/admin/reports", { token: root })).data;
    assert.equal(q.length, 1);
    assert.equal(q[0].kind, "answer");
    assert.equal(q[0].reporter, "alice_1");

    assert.equal(
      (
        await call("POST", `/admin/reports/${q[0].id}`, {
          token: root,
          body: { action: "remove" },
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await call("POST", `/admin/reports/${q[0].id}`, {
          token: root,
          body: { action: "dismiss" },
        })
      ).status,
      409,
      "already handled",
    );
    assert.equal(
      (await call("GET", `/questions/${U.question}`, { token: a })).data.answers
        .length,
      0,
      "removed answer hidden",
    );
    assert.equal(
      (
        await call("GET", `/playlists/${U.playlist}/questions?q=bayes`, {
          token: a,
        })
      ).data[0].answers,
      0,
      "count trigger follows removal",
    );

    await call("POST", "/reports", {
      token: a,
      body: { kind: "user", target_id: U.bob.id, reason: "spam in chat" },
    });
    const r2 = (await call("GET", "/admin/reports", { token: root })).data[0];
    assert.equal(
      (
        await call("POST", `/admin/reports/${r2.id}`, {
          token: root,
          body: { action: "remove" },
        })
      ).status,
      400,
      'a user cannot be "removed"',
    );
    assert.equal(
      (
        await call("POST", `/admin/reports/${r2.id}`, {
          token: root,
          body: { action: "suspend", note: "spam" },
        })
      ).status,
      200,
    );
    assert.equal(
      (await call("GET", "/me", { token: b })).status,
      403,
      "suspended users are locked out immediately",
    );
    assert.equal(
      (
        await call("POST", "/auth/login", {
          body: { email: "bob_new@test.dev", password: "Newpass123!" },
        })
      ).status,
      403,
    );

    const users = (await call("GET", "/admin/users?q=bob", { token: root }))
      .data;
    assert.equal(users[0].status, "suspended");
    assert.equal(
      (
        await call("PATCH", `/admin/users/${U.bob.id}`, {
          token: root,
          body: { status: "active" },
        })
      ).status,
      200,
    );
    assert.equal(
      (await call("GET", "/me", { token: b })).status,
      200,
      "unsuspend closes the sanction too",
    );
    assert.equal(
      (
        await call("PATCH", `/admin/users/${U.root.id}`, {
          token: root,
          body: { role: "student" },
        })
      ).status,
      400,
      "cannot demote yourself",
    );

    const st = (await call("GET", "/admin/stats", { token: root })).data;
    assert.ok(st.users >= 3 && st.requests >= 3);
    const log = (await call("GET", "/admin/audit", { token: root })).data;
    assert.ok(
      log.some((l) => l.action === "report_suspend") &&
        log.some((l) => l.action === "report_remove"),
    );
  },
);

test("admin: course / playlist / topic management", { skip }, async () => {
  const root = U.root.token;
  const c = await call("POST", "/admin/courses", {
    token: root,
    body: { title: "Compiler Design", category: "Computer Science" },
  });
  assert.equal(c.status, 201);
  assert.equal(c.data.slug, "compiler-design");
  const c2 = await call("POST", "/admin/courses", {
    token: root,
    body: { title: "Compiler Design" },
  });
  assert.equal(c2.status, 201);
  assert.notEqual(c2.data.slug, "compiler-design", "slug collision handled");
  assert.equal(
    (
      await call("POST", `/admin/courses/${c.data.id}/playlists`, {
        token: root,
        body: {
          title: "Lex & Parse",
          creator: "Neso Academy",
          url: "ftp://nope",
        },
      })
    ).status,
    400,
  );
  const p = await call("POST", `/admin/courses/${c.data.id}/playlists`, {
    token: root,
    body: {
      title: "Lex & Parse",
      creator: "Neso Academy",
      url: "https://www.youtube.com/playlist?list=abc",
    },
  });
  assert.equal(p.status, 201);
  assert.equal(
    (
      await call("POST", `/admin/courses/${c.data.id}/playlists`, {
        token: root,
        body: {
          title: "Dup",
          creator: "Neso Academy",
          url: "https://www.youtube.com/playlist?list=abc",
        },
      })
    ).status,
    409,
    "same url twice in a course",
  );
  assert.equal(
    (
      await call("POST", `/admin/courses/${c.data.id}/topics`, {
        token: root,
        body: { name: "LL(1)" },
      })
    ).status,
    201,
  );
  assert.equal(
    (await call("GET", `/courses/${c.data.id}`, { token: U.alice.token })).data
      .related[0].topic,
    "LL(1)",
  );
  assert.equal(
    (
      await call("PATCH", `/admin/courses/${c.data.id}`, {
        token: root,
        body: { is_active: false },
      })
    ).status,
    200,
  );
  assert.equal(
    (await call("GET", `/courses/${c.data.id}`, { token: U.alice.token }))
      .status,
    404,
    "inactive courses are hidden",
  );
  assert.equal(
    (await call("DELETE", `/admin/courses/${c2.data.id}`, { token: root }))
      .status,
    200,
  );
  assert.equal(
    (
      await call("POST", "/admin/courses", {
        token: U.alice.token,
        body: { title: "Nope" },
      })
    ).status,
    403,
  );
});

test(
  "orphan file cleanup removes unreferenced files from storage",
  { skip },
  async () => {
    const { cleanupOrphanFiles, processNormalDeletions } =
      await import("../src/jobs/index.js");
    const key = `${U.alice.id}/orphan.pdf`;
    fakes.storage.objects.set(key, PDF);
    const {
      rows: [f],
    } = await pool.query(
      `insert into files(owner_id, original_name, storage_key, mime_type, size_bytes, storage_provider, created_at) values ($1,'o.pdf',$2,'application/pdf',10,'supabase', now()-interval '3 days') returning id`,
      [U.alice.id, key],
    );
    assert.ok((await cleanupOrphanFiles()) >= 1);
    assert.ok(
      (await processNormalDeletions(async (_provider, objectKey) => {
        await fakes.storage.remove([objectKey]);
      })) >= 1,
    );
    assert.equal(fakes.storage.objects.has(key), false);
    assert.ok(
      (await pool.query("select deleted_at from files where id=$1", [f.id]))
        .rows[0].deleted_at,
    );
    // files that ARE referenced (chat attachment, saved book) must survive
    assert.equal(
      (
        await pool.query(
          `select count(*)::int n from files where deleted_at is null`,
        )
      ).rows[0].n > 0,
      true,
    );
  },
);

test(
  "deleting a sender keeps a file the receiver already saved",
  { skip },
  async () => {
    const {
      rows: [r],
    } = await pool.query(
      `
    select f.id as file_id, f.owner_id, f.storage_key
      from user_resources ur
      join files f on f.id = ur.file_id
     where ur.user_id = $1 and f.owner_id <> $1 and f.deleted_at is null
     limit 1
  `,
      [U.alice.id],
    );
    assert.ok(r, "a receiver-saved file owned by another test user must exist");
    assert.ok(
      Object.values(U).some((user) => user.id === r.owner_id),
      "the saved file sender must be a test account",
    );

    const { processNormalDeletions, processStorageAccountCleanup } =
      await import("../src/jobs/index.js");
    const {
      rows: [lease],
    } = await pool.query(
      "select * from public.start_storage_account_deletion($1,$2,$3)",
      [r.owner_id, "saved-file-account-deletion-test", 300],
    );
    assert.ok(lease);
    await pool.query("select public.create_account_cleanup_work($1,$2,$3,$4)", [
      r.owner_id,
      lease.lease_owner,
      lease.lease_generation,
      lease.lease_token,
    ]);
    await processStorageAccountCleanup(fakes.auth);
    assert.ok(
      (await processNormalDeletions(async (_provider, objectKey) => {
        await fakes.storage.remove([objectKey]);
      })) >= 1,
    );
    await processStorageAccountCleanup(fakes.auth);

    const kept = await pool.query(
      "select id, owner_id, deleted_at from files where id = $1",
      [r.file_id],
    );
    assert.equal(
      kept.rowCount,
      1,
      "the saved file row survives account deletion",
    );
    assert.equal(kept.rows[0].owner_id, null);
    assert.equal(kept.rows[0].deleted_at, null);
    assert.equal(
      fakes.storage.objects.has(r.storage_key),
      true,
      "the provider object remains available to the receiver",
    );
  },
);

test(
  "streak: +1 on consecutive days, reset after a gap, unchanged on repeat calls the same day",
  { skip },
  async () => {
    const id = U.alice.id,
      t = U.alice.token;
    const set = async (daysAgo, streak) => {
      await pool.query("delete from user_activity_days where user_id=$1", [id]);
      if (daysAgo !== null)
        await pool.query(
          `insert into user_activity_days values ($1, (now() at time zone 'Asia/Dhaka')::date - $2::int)`,
          [id, daysAgo],
        );
      await pool.query(
        "update user_profiles set streak_current=$2, streak_best=$3 where user_id=$1",
        [id, streak, 40],
      );
    };
    await set(1, 5);
    assert.equal((await call("GET", "/me", { token: t })).data.streak, 6);
    assert.equal(
      (await call("GET", "/me", { token: t })).data.streak,
      6,
      "second call today changes nothing",
    );
    await set(3, 9);
    const gap = (await call("GET", "/me", { token: t })).data;
    assert.equal(gap.streak, 1);
    assert.equal(gap.streak_best, 40, "best streak is kept");
    await set(null, 0);
    assert.equal((await call("GET", "/me", { token: t })).data.streak, 1);
    await set(1, 40);
    assert.equal((await call("GET", "/me", { token: t })).data.streak_best, 41);
  },
);
