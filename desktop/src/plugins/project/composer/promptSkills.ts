import { createStore } from "zustand/vanilla";
import type { ReadonlySnapshot } from "../../../shared/state/readonlySnapshot.ts";

export interface PromptSkillContext {
  readonly workspacePath: string;
  readonly cwd: string;
  readonly isCurrent: () => boolean;
}

export interface PreparedSkillPrompt {
  readonly text: string;
  readonly release?: () => Promise<void>;
}

export interface PromptSkill {
  readonly command: string;
  readonly description: string;
  prepare(
    text: string,
    context: PromptSkillContext,
  ): Promise<PreparedSkillPrompt> | undefined;
}

export interface PromptSkills extends ReadonlySnapshot<readonly PromptSkill[]> {
  register(skill: PromptSkill): () => void;
}

export function createPromptSkills(): PromptSkills {
  const store = createStore<readonly PromptSkill[]>(() => []);
  return {
    getState: store.getState,
    getInitialState: store.getInitialState,
    subscribe: store.subscribe,
    register(skill) {
      if (store.getState().some(({ command }) => command === skill.command))
        throw new Error(`会话技能命令重复：${skill.command}`);
      store.setState((skills) => [...skills, skill], true);
      return () =>
        store.setState(
          (skills) => skills.filter((item) => item !== skill),
          true,
        );
    },
  };
}
