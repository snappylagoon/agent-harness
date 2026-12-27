import { describe, expect, test } from "bun:test";

import { HARNESS_NAME as NAME } from "@agent-harness/core/Identity";

import { DesktopLaunch, desktopLaunchState, otherDesktopOwner, DesktopCleanupMode, planDesktopCleanup, descendantsOf, instanceProcessesOf, staleOf, stopInstanceProcesses, stopStaleDesktop } from "../../scripts/StopStaleDesktop";
import type { Running } from "../../scripts/StopStaleDesktop";


const win = (...parts: string[]): string => parts.join("\\");
const ROOT = win("C:", "Work", NAME);
const TARGET = win(ROOT, "apps", `${NAME}-app`, "src-tauri", "target");
const API = `${NAME}-api.exe`;
const APP = `${NAME}-app.exe`;
const one = (id: number, name: string, path: string | null, command: string | null = null): Running => ({ id, name, path, command });
const vite = (root: string): string => `node "${win(root, "apps", `${NAME}-app`, "node_modules", "vite", "bin", "vite.js")}"`;

describe("which processes are stale", () => {
  test.each([
    ["the sidecar of the debug build", one(1, API, win(TARGET, "debug", API)), true],
    ["the app of the debug build", one(2, APP, win(TARGET, "debug", APP)), true],
    ["the normal outer launcher of the debug build", one(14, "normal-outer.exe", win(TARGET, "debug", "managed", "abc", "normal-outer.exe")), true],
    ["the managed runtime of the debug build", one(15, "bun.exe", win(TARGET, "debug", "managed", "abc", "runtime", "bun.exe")), true],
    ["a managed runtime of another checkout", one(16, "bun.exe", win("C:", "Other", NAME, "apps", `${NAME}-app`, "src-tauri", "target", "debug", "managed", "abc", "runtime", "bun.exe")), false],
    ["the sidecar of the release build", one(3, API, win(TARGET, "release", API)), true],
    ["the same path in another case or with slashes", one(4, API, `c:/work/${NAME.replace("a", "A")}/apps/${NAME}-app/src-tauri/target/debug/${API}`), true],
    ["the Vite server of the app", one(5, "node.exe", null, vite(ROOT)), true],
    ["a surviving sidecar with hidden executable metadata", one(11, API, null, `"${win(TARGET, "debug", API)}" --fixture`), true],
    ["an unquoted sidecar executable token", one(12, API, null, `${win(TARGET, "debug", API)} --fixture`), true],
    ["a same-named foreign executable mentioning this checkout", one(13, API, null, `"C:\\Other\\${API}" "${win(TARGET, "debug", API)}"`), false],
    ["an app of another checkout", one(6, APP, win("C:", "Other", NAME, "apps", `${NAME}-app`, "src-tauri", "target", "debug", APP)), false],
    ["a test build outside the checkout", one(7, APP, win("C:", "Temp", "ah-e2e", "tauri-target", "debug", APP)), false],
    ["a Vite server of another folder", one(8, "node.exe", null, 'node "C:\Other\app\node_modules\vite\bin\vite.js"'), false],
    ["another program of the checkout's target", one(9, "build_script_build.exe", win(TARGET, "debug", "build", "x", "build_script_build.exe")), false],
    ["a process with no path or command", one(10, "System", null), false],
  ])("%s: %p", (_what, process, expected) => {
    expect(staleOf([process], ROOT, 999)).toEqual(expected ? [process] : []);
  });

  test("the process that asks is never stopped", () => {
    const own = one(77, API, win(TARGET, "debug", API));
    expect(staleOf([own], ROOT, 77)).toEqual([]);
  });
});

test("shutdown rescans late children and ignores already-exited stop races", () => {
  const app = one(1, APP, win(TARGET, 'debug', APP));
  const child = one(2, API, null, `"${win(TARGET, 'debug', API)}"`);
  const lists = [[app], [child], [], []];
  const stopped: number[] = [];
  const result = stopStaleDesktop(ROOT, { list: () => lists.shift() ?? [], stop: (process) => { stopped.push(process.id); return 'already exited'; } });
  expect(stopped).toEqual([1, 2]);
  expect(result.failed).toEqual([]);
});

test("shutdown remains bounded and reports the surviving checkout process", () => {
  const child = one(2, API, null, `"${win(TARGET, 'debug', API)}"`);
  const foreign = one(3, API, win('C:', 'Other', API));
  const stopped: number[] = [];
  const result = stopStaleDesktop(ROOT, { list: () => [child, foreign], stop: (process) => { stopped.push(process.id); return 'denied'; } });
  expect(stopped).toEqual([2, 2, 2]);
  expect(result.stopped).toEqual([]);
  expect(result.failed.map(one => ({ id: one.process.id, why: one.why }))).toEqual([{ id: 2, why: 'denied' }]);
});

import { clearStaleRegistration, staleRegistration } from "../../scripts/StopStaleDesktop";
import type { RegistrationPorts } from "../../scripts/StopStaleDesktop";

describe("launching a built desktop", () => {
  const helper = win("C:", "managed", "owner.exe");
  test.each([
    ["released lease with lock file left behind", false, null, DesktopLaunch.Start],
    ["live owner after registration retirement", true, null, DesktopLaunch.Busy],
    ["live owner in another checkout", true, win("D:", "managed", "owner.exe"), DesktopLaunch.Busy],
    ["matching native registration", true, "\\\\?\\" + helper, DesktopLaunch.Reconnect],
  ] as const)("%s", (_, busy, program, expected) => {
    const read = () => {
      if (program === null) throw Object.assign(new Error(), { code: "ENOENT" });
      return JSON.stringify({ helper: { program } });
    };
    expect(desktopLaunchState("deployment", helper, () => busy, read)).toBe(expected);
  });
});

describe("automatic preview for another checkout", () => {
  const deployment = win("C:", "App Data", "managed-desktop", "deployment");
  const other = win("C:", "other", "debug");
  const local = win(TARGET, "debug");
  test.each([
    ["verified owner", other, deployment, 5, 5],
    ["same build", local, deployment, 5, null],
    ["another profile", other, deployment + "-other", 5, null],
    ["exited parent", other, deployment, 9, null],
  ] as const)("%s", (_, dir, target, client, expected) => {
    const app = one(5, APP, win(dir, APP));
    const owner = one(6, "owner.exe", win(dir, "managed", "gen", "owner.exe"),
      'owner.exe --desktop-client ' + client + ' 123 source "\\\\?\\' + target + '"');
    expect(otherDesktopOwner([app, { ...owner, parentId: client }], deployment, local)).toBe(expected);
  });
});

describe("a desktop registration", () => {
  const generation = "a".repeat(64);
  const nextGeneration = "b".repeat(64);
  const helper = (digest: string, directory = generation) => ({ helper: { digest, program: win("D:", "managed", directory, "owner.exe") }, resource: { owner: { pid: 5 } } });
  const install = (digest: string, directory = generation) => ({ helper: { digest }, directory });

  test.each<[string, unknown, unknown, boolean]>([
    ["another helper digest is stale", helper("aaa111aaa111aaa"), install("bbb222bbb222bbb"), true],
    ["another generation with the same helper is stale", helper("same"), install("same", nextGeneration), true],
    ["the same generation and digest are current", helper("same"), install("same"), false],
    ["no generation or digest in the registration is left alone", {}, install("x"), false],
    ["no generation or digest in the build is left alone", helper("x"), null, false],
  ])("%s", (_what, registration, installed, stale) => {
    expect(staleRegistration(registration, installed) !== null).toBe(stale);
  });

  const files = (registeredGeneration: string, running: Running[] = []) => {
    const calls: string[] = [];
    const present = new Set(["reg", "install"]);
    const ports: RegistrationPorts = {
      exists: (path) => present.has(path.endsWith("install.json") ? "install" : "reg"),
      read: (path) => (path.endsWith("install.json") ? install("same") : helper("same", registeredGeneration)),
      backup: (from, to) => void calls.push(`backup ${to}`),
      remove: (path) => void calls.push(`remove ${path}`),
      running: () => running,
    };
    return { ports, calls };
  };

  test("a stale registration is backed up and only its file removed", () => {
    const { ports, calls } = files(nextGeneration);
    const result = clearStaleRegistration(ROOT, win("C:", "Data"), ports, "STAMP");
    expect(result.cleared).toBe(true);
    expect(calls).toEqual([`backup ${win("C:", "Data", "managed-desktop", "deployment")}-backup-STAMP`, `remove ${win("C:", "Data", "managed-desktop", "deployment", "native-desktop-registration.json")}`]);
  });

  test("a matching registration is retired when its owner has exited", () => {
    const { ports, calls } = files(generation);
    expect(clearStaleRegistration(ROOT, win("C:", "Data"), ports).cleared).toBe(true);
    expect(calls.map((entry) => entry.split(" ")[0])).toEqual(["backup", "remove"]);
  });

  test.each([
    ["helper path", one(6, "owner.exe", win("D:", "managed", nextGeneration, "owner.exe"))],
    ["recorded owner PID with hidden metadata", one(5, "owner.exe", null)],
  ])("a registration with a live %s is left alone", (_name, running) => {
    for (const directory of [generation, nextGeneration]) {
      const current = running.path === null ? running : { ...running, path: helper("same", directory).helper.program };
      const { ports, calls } = files(directory, [current]);
      expect(clearStaleRegistration(ROOT, win("C:", "Data"), ports).cleared).toBe(false);
      expect(calls).toEqual([]);
    }
  });

  test("a newly published registration is preserved if it replaces the old one during backup", () => {
    const { ports, calls } = files(generation);
    let replaced = false;
    expect(clearStaleRegistration(ROOT, win("C:", "Data"), {
      ...ports,
      read: (path) => replaced && path.endsWith("native-desktop-registration.json")
        ? { ...helper("same"), resource: { owner: { pid: 70 } } }
        : ports.read(path),
      backup: () => { replaced = true; },
    }).cleared).toBe(false);
    expect(calls).toEqual([]);
  });
});

describe("when the registration is checked", () => {
  test("the desktop scripts check it after the managed build is prepared, not only before", async () => {
    const scripts = (JSON.parse(await Bun.file(new URL("../../package.json", import.meta.url)).text()) as { scripts: Record<string, string> }).scripts;
    for (const name of ["app:desktop", "app:desktop:watch", "app:desktop:build"]) {
      const command = scripts[name]!;
      expect(command.indexOf("app:sidecar")).toBeLessThan(command.indexOf("StopStaleDesktop.ts --registration"));
      expect(command.indexOf("StopStaleDesktop.ts --registration")).toBeLessThan(command.indexOf("tauri"));
    }
    const localBuild = scripts["app:desktop:local:build"]!;
    expect(localBuild.indexOf("BuildManagedDesktop.ts")).toBeLessThan(localBuild.indexOf("StopStaleDesktop.ts --registration"));
  });
});

describe("an owner left by an app that is gone", () => {
  const owner = (client: number) => one(50, "owner.exe", win(TARGET, "debug", "managed", "abc", "owner.exe"), `"${win(TARGET, "debug", "managed", "abc", "owner.exe")}" --desktop-client ${client} 1 C:\\Data`);

  test.each([
    ["its app process is gone", owner(404), [], true],
    ["its app process is running", owner(404), [one(404, APP, win(TARGET, "debug", APP))], false],
    ["an owner of another checkout", one(51, "owner.exe", win("C:", "Other", NAME, "apps", `${NAME}-app`, "src-tauri", "target", "debug", "managed", "x", "owner.exe"), "owner.exe --desktop-client 404 1 C:\\Data"), [], false],
  ])("%s", (_what, process, others, stale) => {
    expect(staleOf([process, ...others], ROOT, 999).some((found) => found.id === process.id)).toBe(stale);
  });
});

describe("one parallel instance only", () => {
  const DATA = win("C:", "Roaming", "com.agentharness.desktop");
  const a = { pid: 100, dataDir: `${DATA}-a` };
  const exe = (id: number, parentId: number, command: string | null = null): Running => ({ ...one(id, APP, win(TARGET, "debug", APP), command), parentId });
  const fleet = (): Running[] => [
    { ...one(100, "bun.exe", null), parentId: 1 },
    exe(101, 100),
    exe(102, 101),
    { ...one(110, "bun.exe", null, `bun x --data ${DATA}-a\\logs`), parentId: 1 },
    { ...one(200, "bun.exe", null), parentId: 1 },
    exe(201, 200, `app ${DATA}-ab`),
    exe(300, 1, `app ${DATA}`),
    exe(301, 1),
    exe(999, 100),
  ];
  const ids = (list: Running[]): number[] => list.map((found) => found.id).sort((x, y) => x - y);
  test("selects the tree and the data folder processes of A", () => expect(ids(instanceProcessesOf(fleet(), 100, a.dataDir, 999))).toEqual([100, 101, 102, 110]));
  test("does not select instance B, the prefix-collision data folder or the default app", () => {
    const found = ids(instanceProcessesOf(fleet(), 100, a.dataDir, 999));
    for (const other of [200, 201, 300, 301]) expect(found).not.toContain(other);
  });
  test("the default data folder does not match a suffixed one", () => expect(ids(instanceProcessesOf(fleet(), 5, DATA, 999))).toEqual([300]));
  test("the stop port gets only pids of A", () => {
    let alive = fleet();
    const stopped: number[] = [];
    const result = stopInstanceProcesses(a, { list: () => alive, stop(process) { stopped.push(process.id); alive = alive.filter((found) => found.id !== process.id); return null; } });
    expect(stopped.sort((x, y) => x - y)).toEqual([100, 101, 102, 110, 999]);
    expect(ids(result.stopped)).toEqual([100, 101, 102, 110, 999]);
    expect(result.failed).toEqual([]);
  });
});

describe("desktop cleanup planning", () => {
  const appPath = win(TARGET, "debug", APP);
  const plan = (running: Running[]) => planDesktopCleanup(running, ROOT, DesktopCleanupMode.DesktopOnly, 999);

  test.each<[string, Running, "target" | "ambiguous" | "ignored"]>([
    ["known executable", one(1, APP, appPath), "target"],
    ["hidden path with quoted executable", one(1, APP, null, `"${appPath}" --fixture`), "target"],
    ["hidden path with unquoted executable", one(1, APP, null, `${appPath} --fixture`), "target"],
    ["case and slash differences", one(1, APP.toUpperCase(), appPath.toUpperCase().replaceAll("\\", "/"), `"${appPath}"`), "target"],
    ["missing identity", one(1, APP, null), "ambiguous"],
    ["relative executable", one(1, APP, null, APP), "ambiguous"],
    ["path and command disagree", one(1, APP, appPath, `"${win("C:", "Other", APP)}"`), "ambiguous"],
    ["name and path disagree", one(1, API, appPath), "ambiguous"],
    ["app name with engine executable", one(1, APP, win(TARGET, "debug", API)), "ambiguous"],
    ["invalid pid", one(0, APP, appPath), "ambiguous"],
    ["foreign executable mentioning the checkout", one(1, APP, null, `"${win("C:", "Other", APP)}" "${appPath}"`), "ignored"],
    ["target prefix collision", one(1, APP, win(`${TARGET}-other`, "debug", APP)), "ignored"],
    ["normalized path outside target", one(1, APP, win(TARGET, "..", APP)), "ignored"],
    ["caller", one(999, APP, appPath), "ignored"],
  ])("%s", (_name, process, expected) => {
    const result = plan([process]);
    expect(result.targets.map((target) => target.process)).toEqual(expected === "target" ? [process] : []);
    expect(result.ambiguous).toEqual(expected === "ambiguous" ? [process] : []);
  });

  test("a quoted executable in a checkout with spaces has a PID-only plan", () => {
    const root = win("C:", "Work Space", NAME);
    const path = win(root, "apps", `${NAME}-app`, "src-tauri", "target", "release", APP);
    const app = one(1, APP, null, `"${path}" --data "C:/App Data"`);
    expect(planDesktopCleanup([app], root, DesktopCleanupMode.DesktopOnly, 999).targets).toEqual([{ process: app, args: ["/PID", "1", "/F"] }]);
  });

  test("duplicate pid metadata cannot authorize a desktop command", () => {
    const app = one(1, APP, appPath);
    expect(plan([app, one(1, API, win(TARGET, "debug", API))])).toMatchObject({ targets: [], ambiguous: [app] });
  });

  const fleet = (): Running[] => [
    { ...one(1, APP, appPath), parentId: 50 },
    { ...one(2, API, win(TARGET, "debug", API)), parentId: 1 },
    { ...one(3, "bun.exe", win(TARGET, "debug", "managed", "abc", "runtime", "bun.exe")), parentId: 2 },
    { ...one(4, "worker.exe", null, "worker --data C:\Data"), parentId: 1 },
    { ...one(5, "node.exe", null, vite(ROOT)), parentId: 1 },
    { ...one(50, "owner.exe", win(TARGET, "debug", "managed", "abc", "owner.exe"), "owner.exe --desktop-client 404"), parentId: 90 },
    one(51, "normal-outer.exe", win(TARGET, "debug", "managed", "abc", "normal-outer.exe")),
  ];

  test("desktop-only commands preserve engine, owner and workers despite parent links", () => {
    let alive = fleet();
    const calls: readonly string[][] = plan(alive).targets.map((target) => [...target.args]);
    // Mock taskkill, including /T semantics so a tree command would remove protected children.
    const command = (args: readonly string[]) => {
      const pid = Number(args[args.indexOf("/PID") + 1]);
      const victims = args.includes("/T") ? descendantsOf(alive, pid).map((process) => process.id) : [pid];
      alive = alive.filter((process) => !victims.includes(process.id));
    };
    calls.forEach(command);
    expect(calls).toEqual([["/PID", "1", "/F"]]);
    expect(alive.map((process) => process.id)).toEqual([2, 3, 4, 5, 50, 51]);
  });

  test("omitting the mode preserves full cleanup selection and tree commands", () => {
    const running = fleet();
    const result = planDesktopCleanup(running, ROOT);
    expect(result).toEqual(planDesktopCleanup(running, ROOT, DesktopCleanupMode.Full));
    expect(result.targets.map((target) => target.process)).toEqual(staleOf(running, ROOT));
    for (const target of result.targets) expect(target.args).toEqual(["/PID", String(target.process.id), "/T", "/F"]);
  });
});
