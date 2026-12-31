import { describe, expect, it } from "vitest";
import { RecorderSession } from "@atomy/backend";

function sessionAt(clock: { now: number }): RecorderSession {
  return new RecorderSession({ now: () => clock.now });
}

/** The recorder only ever asks a page for its frames; this has none. */
const detachedPage = { frames: () => [] } as never;

async function recording(clock: { now: number }): Promise<RecorderSession> {
  const session = sessionAt(clock);
  session.configure(["http://127.0.0.1:5174"], "http://127.0.0.1:5174/login");
  session.noteNavigation("http://127.0.0.1:5174/login", "doc-0");
  await session.start(detachedPage);
  return session;
}

function gesture(session: RecorderSession, name: string): void {
  session.handleRawEvent({
    sessionId: session.sessionId,
    documentId: "doc-0",
    frameUrl: "http://127.0.0.1:5174/login",
    sequence: 1,
    type: "click",
    target: { tag: "button", matchCount: 1, role: "button", name },
  });
}

/** The seeded opening navigation is the recording's start, not an operation. */
function navigations(session: RecorderSession): readonly string[] {
  return session
    .steps()
    .filter((entry) => entry.step.kind === "action" && entry.step.action === "goto")
    .map((entry) => entry.step.value ?? "")
    .filter((value) => value !== "http://127.0.0.1:5174/login");
}

describe("telling a typed address from a caused navigation (NAV-01, ST-5.2)", () => {
  it("keeps a click and the redirects it causes as one action", async () => {
    const clock = { now: 1_000 };
    const session = await recording(clock);

    gesture(session, "Sign in");
    clock.now += 40;
    session.noteNavigation("http://127.0.0.1:5174/authorise", "doc-1");
    clock.now += 60;
    session.noteNavigation("http://127.0.0.1:5174/dashboard", "doc-2");

    // One click, one step. Neither hop in the redirect chain is an operation.
    expect(navigations(session)).toEqual([]);
    expect(session.steps().map((entry) => entry.step.action)).toEqual(["goto", "click"]);
  });

  it("records an address entered with no gesture behind it as its own step", async () => {
    const clock = { now: 1_000 };
    const session = await recording(clock);

    gesture(session, "Sign in");
    clock.now += 40;
    session.noteNavigation("http://127.0.0.1:5174/dashboard", "doc-1");

    // The analyst types an address a few seconds later.
    clock.now += 4_000;
    session.noteNavigation("http://127.0.0.1:5174/customers", "doc-2");

    expect(navigations(session)).toEqual(["http://127.0.0.1:5174/customers"]);
  });

  it("does not credit one gesture to two separate navigations", async () => {
    const clock = { now: 1_000 };
    const session = await recording(clock);

    gesture(session, "Sign in");
    clock.now += 40;
    session.noteNavigation("http://127.0.0.1:5174/dashboard", "doc-1");
    clock.now += 3_000;
    session.noteNavigation("http://127.0.0.1:5174/customers", "doc-2");
    clock.now += 3_000;
    session.noteNavigation("http://127.0.0.1:5174/orders", "doc-3");

    expect(navigations(session)).toEqual([
      "http://127.0.0.1:5174/customers",
      "http://127.0.0.1:5174/orders",
    ]);
  });

  it("never records a navigation the page started, however late it comes", async () => {
    const clock = { now: 1_000 };
    const session = await recording(clock);

    gesture(session, "Sign in");
    for (const page of ["authorise", "callback", "dashboard"]) {
      clock.now += 5_000;
      session.noteNavigation(`http://127.0.0.1:5174/${page}`, page, true);
    }
    expect(navigations(session)).toEqual([]);

    clock.now += 5_000;
    session.noteNavigation("http://127.0.0.1:5174/customers", "typed");
    expect(navigations(session)).toEqual(["http://127.0.0.1:5174/customers"]);
  });

  it("starts a fresh recording with no gesture carried over from the last one", async () => {
    const clock = { now: 1_000 };
    const session = await recording(clock);

    gesture(session, "Sign in");
    await session.finish(null);

    clock.now += 1_000;
    await session.start(detachedPage);
    clock.now += 1_000;
    session.noteNavigation("http://127.0.0.1:5174/customers", "doc-9");

    expect(navigations(session)).toEqual(["http://127.0.0.1:5174/customers"]);
  });
});
