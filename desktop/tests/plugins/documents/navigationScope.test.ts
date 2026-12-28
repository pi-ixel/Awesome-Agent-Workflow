import { it, expect, vi } from "vitest";
import { waitFor } from "@testing-library/react";
import { navigationScope } from "../../../src/plugins/host/filesystem/codeNavigation.ts";
import type { NativeInvoke } from "../../../src/plugins/host/adapters/invoke.ts";
import { watchScope } from "../../../src/plugins/documents/codeNavigation/watch.ts";
it("rejects a late bind and releases the previous generation before switching projects", async () => {
  const calls: string[] = [];
  let resume!: () => void;
  const delayed = new Promise<void>((done) => {
    resume = done;
  });
  const call: NativeInvoke = async <T>(
    _command: string,
    args?: Parameters<NativeInvoke>[1],
  ) => {
    const { input } = args as {
      input: { op: string; session?: string; project?: string; root: string };
    };
    calls.push(input.op + ":" + (input.project ?? input.session));
    if (calls.length === 1) await delayed;
    return { session: input.project, root: input.root } as T;
  };
  const binding = navigationScope(call);
  const project = (name: string) => ({ project: name, root: "D:/" + name });
  binding.select(project("one"));
  await waitFor(() => expect(calls).toEqual(["bind:one"]));
  binding.select(project("two"));
  resume();
  await waitFor(() => expect(binding.getSnapshot()).toBeDefined());
  expect(calls).toEqual(["bind:one", "release:one", "bind:two"]);
  const old = binding.getSnapshot()!;
  binding.select();
  expect(old.current()).toBe(false);
  expect(binding.getSnapshot()).toBeUndefined();
  await waitFor(() => expect(calls.at(-1)).toBe("release:two"));
});
it("shares one watcher and releases it after the last subscriber", async () => {
  const stop = vi.fn();
  const docs = { watch: vi.fn(() => Promise.resolve(stop)) };
  const [a, b] = await Promise.all([
    watchScope(docs, "D:/demo", vi.fn()),
    watchScope(docs, "D:/demo", vi.fn()),
  ]);
  expect(docs.watch).toHaveBeenCalledTimes(1);
  a();
  expect(stop).not.toHaveBeenCalled();
  b();
  b();
  expect(stop).toHaveBeenCalledTimes(1);
});
it("releases the old ticket when project replacement fails", async () => {
  const calls: {op:string; project?:string; session?:string}[] = [];
  const scope = navigationScope(<T,>(_command:string,args?: Parameters<NativeInvoke>[1]) => {
    const {input} = args as {input: {op:string; project?:string; session?:string}};
    calls.push(input);
    if(input.project === "D:/other") return Promise.reject(new Error("authorization changed"));
    return Promise.resolve({session:"native-1",root:"D:/demo"} as T);
  });
  const project = {project:"D:/demo",root:"D:/demo"};
  scope.select(project);
  await waitFor(()=>expect(scope.getSnapshot()).toBeDefined());
  const before=scope.getSnapshot()!;
  scope.select({project:"D:/other",root:"D:/other"});
  expect(before.current()).toBe(false);
  await waitFor(()=>expect(calls.length).toBe(3));
  expect(calls[1]).toMatchObject({op:"bind",project:"D:/other"});
  expect(calls[2]).toMatchObject({op:"release",session:"native-1"});
  expect(scope.getSnapshot()).toBeUndefined();
});

it("keeps the primary project when a linked directory is unavailable", async () => {
  const calls: unknown[] = [];
  const scope = navigationScope(<T,>(_command: string, args?: Parameters<NativeInvoke>[1]) => {
    const { input } = args as { input: { related: string[] } };
    calls.push(input);
    if (input.related.length) return Promise.reject(new Error("missing folder"));
    return Promise.resolve({ session: "ticket", root: "D:/demo" } as T);
  });
  const project = { project: "D:/demo", root: "D:/demo", related: ["D:/missing"] };
  scope.select(project);
  await waitFor(() => expect(scope.getSnapshot()?.root).toBe(project.root));
  scope.select(project);
  expect(calls).toEqual([
    { op: "bind", ...project },
    { op: "bind", ...project, related: [] },
  ]);
});

it("permits flags before binding but gates storage reads and drops late responses on release", async () => {
  const calls: unknown[] = [];
  const scope = navigationScope(<T,>(_command: string, args?: Parameters<NativeInvoke>[1]) => {
    const { input } = args as { input: { op: string } };
    calls.push(input);
    return Promise.resolve({ session: "local", root: "D:/demo", mask: 14 } as T);
  });
  await expect(scope.settings("status")).rejects.toThrow();
  await expect(scope.settings("clear")).rejects.toThrow();
  expect(calls).toEqual([]);
  await scope.settings("flags", 14);
  expect(calls).toEqual([{ op: "settings", action: "flags", mask: 14 }]);
  scope.select({ project: "D:/demo", root: "D:/demo" });
  await waitFor(() => expect(scope.getSnapshot()).toBeDefined());
  const pending = scope.settings("status");
  scope.select();
  await expect(pending).rejects.toThrow();
  expect(calls[2]).toMatchObject({ op: "settings", action: "status", session: "local" });
});

it("background indexing is scoped to the live grant without collecting or flushing drafts", async () => {
  const calls: unknown[] = [];
  const scope = navigationScope(<T,>(_command: string, args?: Parameters<NativeInvoke>[1]) => {
    const { input } = args as { input: { op: string } };
    calls.push(input);
    return Promise.resolve((input.op === "bind"
      ? { session: "local", root: "D:/demo" }
      : { phase: "idle", planned: 0, indexed: 0, analyzed: 0, elapsedMs: 0 }) as T);
  });
  const drafts = vi.fn(() => [{ docId: "1", path: "D:/demo/T.java", bufferVersion: 9, text: "private" }]);
  scope.provideDrafts(drafts);
  scope.select({ project: "D:/demo", root: "D:/demo" });
  await waitFor(() => expect(scope.getSnapshot()).toBeDefined());
  const call = scope.getSnapshot()!.indexProgress!;
  await call("indexStart");
  await call("indexStatus");
  await call("indexCancel");
  expect(drafts).not.toHaveBeenCalled();
  expect(calls.slice(1)).toEqual(["indexStart", "indexStatus", "indexCancel"].map(
    (op) => ({ op, root: "D:/demo", session: "local" }),
  ));
  const pending = call("indexStatus");
  scope.select();
  await expect(pending).rejects.toThrow();
  await expect(call("indexStart")).rejects.toThrow();
  expect(calls).toHaveLength(6); // bind + 4 scoped calls + release
});
