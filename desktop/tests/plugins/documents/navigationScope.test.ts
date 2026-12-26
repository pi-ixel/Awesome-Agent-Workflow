import { it, expect, vi } from "vitest";
import { waitFor } from "@testing-library/react";
import { navigationScope } from "../../../src/plugins/host/filesystem/codeNavigation.ts";
import type { NativeInvoke } from "../../../src/plugins/host/adapters/invoke.ts";
import { watchScope } from "../../../src/plugins/documents/codeNavigation/watch.ts";
it("rejects a late bind and releases the previous generation before reusing a session", async () => {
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
      input: { op: string; session?: string; id?: string; root: string };
    };
    calls.push(input.op + ":" + (input.id ?? input.session));
    if (calls.length === 1) await delayed;
    return { session: input.id, root: input.root } as T;
  };
  const binding = navigationScope(call);
  const session = (id: string) => ({
    project: "D:/demo",
    root: "D:/demo",
    agent: "a",
    id,
  });
  binding.select(session("one"));
  await waitFor(() => expect(calls).toEqual(["bind:one"]));
  binding.select(session("two"));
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
it("hands off only a bound ticket and releases it when replacement fails", async () => {
  const calls: {op:string; previous?:string; session?:string}[] = [];
  const scope = navigationScope(<T,>(_command:string,args?: Parameters<NativeInvoke>[1]) => {
    const {input} = args as {input: {op:string; previous?:string; session?:string}};
    calls.push(input);
    if(input.previous) return Promise.reject(new Error("authorization changed"));
    return Promise.resolve({session:"native-1",root:"D:/demo"} as T);
  });
  const project = {agent:"a",project:"D:/demo",root:"D:/demo"};
  scope.select({...project,id:"one"});
  await waitFor(()=>expect(scope.getSnapshot()).toBeDefined());
  const before=scope.getSnapshot()!;
  scope.select({...project,id:"two"});
  expect(before.current()).toBe(false);
  await waitFor(()=>expect(calls.length).toBe(3));
  expect(calls[1]).toMatchObject({op:"bind",previous:"native-1"});
  expect(calls[2]).toMatchObject({op:"release",session:"native-1"});
  expect(scope.getSnapshot()).toBeUndefined();
});
