import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchWithRetry, isTimeoutError } from "../src/core/fetch-with-retry.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

function timeoutError(): Error {
  const err = new Error("The operation was aborted due to timeout");
  err.name = "TimeoutError";
  return err;
}

describe("fetchWithRetry", () => {
  it("retries after a timeout and returns the successful response", async () => {
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      (async () => {
        calls++;
        if (calls === 1) throw timeoutError();
        return new Response("ok", { status: 200 });
      }) as typeof fetch
    );
    const res = await fetchWithRetry("https://example.com/x", {}, { backoffMs: 1 });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("ok");
    expect(calls).toBe(2);
  });

  it("retries on 503 then succeeds", async () => {
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      (async () => {
        calls++;
        if (calls === 1) return new Response("busy", { status: 503 });
        return new Response("ok", { status: 200 });
      }) as typeof fetch
    );
    const res = await fetchWithRetry("https://example.com/x", {}, { backoffMs: 1 });
    expect(res.status).toBe(200);
    expect(calls).toBe(2);
  });

  it("throws after exhausting attempts on repeated timeouts", async () => {
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      (async () => {
        calls++;
        throw timeoutError();
      }) as typeof fetch
    );
    await expect(fetchWithRetry("https://example.com/x", {}, { backoffMs: 1 })).rejects.toMatchObject({
      name: "TimeoutError",
    });
    expect(calls).toBe(2);
  });

  it("does not retry non-transient errors", async () => {
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      (async () => {
        calls++;
        throw new Error("boom");
      }) as typeof fetch
    );
    await expect(fetchWithRetry("https://example.com/x", {}, { backoffMs: 1 })).rejects.toThrow("boom");
    expect(calls).toBe(1);
  });

  it("isTimeoutError recognizes abort/timeout names only", () => {
    expect(isTimeoutError(timeoutError())).toBe(true);
    expect(isTimeoutError(new Error("x"))).toBe(false);
    expect(isTimeoutError(undefined)).toBe(false);
  });
});
