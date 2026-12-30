import type { AgentSkillIsolation } from "../../registry/adapterTypes.ts";
import { asRecord } from "../../../../shared/valueGuards.ts";

const canonical = (path: string) =>
  path.replaceAll("\\", "/").replace(/\/$/, "").toLowerCase();
export const icodeSkillIsolation: AgentSkillIsolation = {
  provider: "icode",
  launch(base, configuration) {
    return {
      ...base,
      command: [...base.command, "--agent", configuration.profile],
      extraEnv: { ...base.extraEnv, ...configuration.environment },
    };
  },
  async verify(request, sessionId, expected, modelId) {
    const runtime = asRecord(
      await request("_chrys/session_runtime", { sessionId }),
    );
    if (runtime?.modelProfileId !== modelId)
      throw new Error("iCode 实际模型与固定配置不一致");
    const raw = asRecord(await request("_skills/list", { sessionId }));
    const details = raw?.skillDetails;
    if (!Array.isArray(details))
      throw new Error("iCode 未返回可验证的技能来源");
    if (!expected && details.length === 0) return;
    const skill = asRecord(details[0]);
    if (
      !expected ||
      details.length !== 1 ||
      skill?.name !== expected.name ||
      typeof skill.source !== "string" ||
      canonical(skill.source) !== canonical(expected.path)
    )
      throw new Error("iCode 实际加载的技能与指定快照不一致，本次验证已终止");
  },
};
