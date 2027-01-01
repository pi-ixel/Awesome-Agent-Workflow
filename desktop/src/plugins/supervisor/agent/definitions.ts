/**
 * 给 Supervisor 和每个 Bot 的工具：什么时候用、注意什么，都写在工具自己的说明里。
 *
 * - 手上没有的工具就做不了：只有 Supervisor 的安排里能写交给哪个 Bot；
 *   不能开会话的 Bot 没有执行会话的工具，也没有「怎么安排」这一栏；
 * - Bot 的问题该送给谁由程序分，它只管问，所以 matter_ask 比 Supervisor 的少几栏。
 */
import type { AgentToolDefinition } from "../../host/types.ts";
import { reviewTexts, startTexts } from "../bots/config.ts";
import { hasTool, mainBot, toolIds, type Bot } from "../bots/model.ts";
import { markHelp } from "../bots/plan.ts";

type Schema = Readonly<Record<string, unknown>>;

const string = (description: string): Schema => ({
  type: "string",
  description,
});
const flag = (description: string): Schema => ({
  type: "boolean",
  description,
});
const whole = (description: string): Schema => ({
  type: "integer",
  description,
});
const oneOf = (values: readonly string[], description: string): Schema => ({
  type: "string",
  enum: values,
  description,
});
const listOf = (items: Schema, description: string): Schema => ({
  type: "array",
  items,
  description,
});
const shape = (
  properties: Readonly<Record<string, Schema>>,
  required: readonly string[] = [],
): Schema => ({
  type: "object",
  properties,
  ...(required.length ? { required } : {}),
});
const tool = (
  name: string,
  description: string,
  properties: Readonly<Record<string, Schema>> = {},
  required: readonly string[] = [],
  isReadOnly = false,
): AgentToolDefinition => ({
  name,
  description,
  inputSchema: shape(properties, required),
  ...(isReadOnly ? { annotations: { readOnlyHint: true } } : {}),
});

const matterId = string("哪个事项；在事项自己的对话里可以不填");
const workId = string("哪个执行会话，如 w1；只有一个时可以不填");
const userSaid = "从一句的开头照抄用户的原话，程序会核对他真的说过";
const session = string("会话 ID，来自 session_find");

const titleRule =
  "给用户认出是哪件事用的，不是概括做法：他可能过几天、手上还有十几件别的事时才看到。用他自己说过的词，说他想要什么；不写函数名、字段名、文件名这些查代码才知道的词，除非是他自己说的。项目名旁边已经有了，不写。不超过 12 个字，不用顿号罗列";
const goalRule =
  "做成以后用户能得到什么，一句话，不超过 40 个字，他扫一眼就能想起这件事；不写函数名、字段名，不写做法和过程";
const deliverableList = listOf(
  shape(
    {
      target: string(
        "改动的文件路径、模块或功能入口，例如 src/game/enemyAI.ts",
      ),
      detail: string("这一处具体改了什么或产出了什么"),
    },
    ["target", "detail"],
  ),
  "核心改动与交付清单：让用户不进项目会话也能看清动了哪些文件、交付了什么",
);

const optionList = listOf(
  shape(
    {
      label: string("方案名，例如「方案 A：DOM 浮层叠加」"),
      detail: string("具体做法、优缺点、耗时与影响范围"),
      recommended: flag("你推荐这一项时填 true"),
    },
    ["label", "detail"],
  ),
  "待决策时的备选方案对比（2~3 个），方便用户在汇报箱里直接比较和点选",
);

const attentionField = string(
  "需要用户留意、默认做的取舍、未覆盖边界，或建议他去哪里怎么体验确认（写清入口或完整路径）",
);

/** 汇报箱里给用户看的结论与请示：让用户不翻会话就能直接拍板。 */
const askRule =
  "放在汇报箱里给用户看的结论与请示：写清现状、关键依据和需要他确认哪一点，不要只丢一句「改好了」或「补了几个用例」逼着用户自己去翻项目会话。提到事项时用 [[ ]] 括住名称";

/** 只有这几种才另外挑错，平时的活不用等。 */
const riskField = oneOf(
  ["none", "money", "data", "access", "sent"],
  "做错了是不是很难收回。money 会影响真实收付的钱：价格、优惠、退款、奖金、对账；data 删除或批量改动数据、文件；access 谁能看、谁能改、怎么登录；sent 做完会直接发到外面；都不是写 none，例如改文案、改样式、查原因、写稿子。只要碰到就算，不管改动大小。不是 none 的，交付之前程序会另找一个会话挑错，要多等几分钟",
);
const handledField = string(
  "只在程序另找会话挑过错之后填：它指出的每一条最后怎么样了，用户会看到",
);
const skipSaidField = string(
  "用户说不用挑错、不等了、直接交时填，照抄他那句；正在挑的会停下",
);

const decision = shape(
  {
    text: string("定了什么，一句话"),
    basis: string("出处：用户原话里关键的那半句，或哪个会话定的"),
  },
  ["text", "basis"],
);
const source = shape(
  {
    sessionId: session,
    said: string("它说明了什么，一句话，例如「折扣规则定为满 300 减 40」"),
  },
  ["sessionId", "said"],
);
type Properties = Readonly<Record<string, Schema>>;

/** 交给哪个 Bot 只有 Supervisor 能写。 */
const botFields: Properties = {
  project: string("在哪个项目做：路径或名称；交给 Bot、又和项目无关的写 none"),
  bot: string(
    "由谁来做：交给 Bot 的写它的名字，拆成几步、开什么会话就由它定，不写 how 和 sessionId；直接开会话做的写 none。工作说明里列了你手下的 Bot 时，每一项都要写；没有列就不用写",
  ),
};
const workFields: Properties = {
  title: string("这一项做什么，几个字；也是会话的标题"),
  task: string(
    "直接说给执行会话听的话。它看不到你和用户的对话：写清要做什么、在哪里、它自己查不到的背景。目标、标准和已定的决定会自动附上",
  ),
  project: string("在哪个项目做：路径或名称"),
  how: oneOf(
    ["new", "continue", "fork", "workflow"],
    "new 新开会话（默认）；continue 在旧会话里接着做；fork 从旧会话分出一个带着背景的，原会话不变；workflow 用工作流",
  ),
  sessionId: string(
    "continue 或 fork 时用哪个旧会话，来自 session_find，要在同一个项目里",
  ),
  workflow: string("workflow 时用哪个，来自 workflow_list"),
  criteria: listOf(
    { type: "string" },
    "负责哪几条完成标准：已有的写编号如 c1；同一次提交里新写的写第几条，如 1。有几项时必填，每条标准都要有人负责，几项都要做到的各写一遍",
  ),
  after: listOf(
    { type: "string" },
    "要等哪几项做完才开始：已有的写编号如 w1；同一次提交里的写第几项，如 1",
  ),
  isReadOnly: flag("只查看和分析、不改文件的填 true，可以和别的同时进行"),
  references: listOf({ type: "string" }, "带给它的背景：session_ask 的提问 ID"),
  reason: string(
    "为什么这么安排，一句话。用 continue、fork 时必填：为什么要用这个旧会话",
  ),
};
const workOf = (isLead: boolean) =>
  shape({ ...workFields, ...(isLead ? botFields : {}) }, [
    "title",
    "task",
    "project",
  ]);
const plannedWork = (isLead: boolean) =>
  shape({
    id: string(
      "改原来的哪一项就写它的编号，如 w1，再只写要改的几栏；新加的不写",
    ),
    ...workFields,
    ...(isLead ? botFields : {}),
  });
/** 名字和说明都要让人一眼看出是「它替用户定的」：叫 decided 时，用户自己定的也会被写进来。 */
const ownChoice = {
  ...shape(
    {
      what: string(
        "你定成了什么，一句话写结果，会单独列给用户看，要看得懂，例如「错误提示用中文」，不写「选 A」",
      ),
      basis: string(
        "凭什么能由你定：目标、标准或决定里的哪句，哪条授权，或「默认处理」",
      ),
      category: string("这是哪类事，几个字，例如「提示文案」"),
      permissionId: string("依据是账本里的授权时填它的 ID"),
    },
    ["what", "basis", "category"],
  ),
  description:
    "这句话里有你自己拿的主意时才填，只写你定的那部分。用户说过的、刚回答你的，是他定的，放在 userSaid，不写在这里；让它接着做、补证据也不填",
};
const addedWork = (isLead: boolean) => {
  const work = workOf(isLead);
  return {
    ...work,
    properties: {
      ...(work.properties as Properties),
      replaces: string(
        "换一个会话接手没做成的那一项时，写它的编号如 w1：它随即收掉，等着它的改为等这一项",
      ),
    },
  };
};

const sessionTools: readonly AgentToolDefinition[] = [
  tool(
    "session_find",
    "找会话，覆盖全部项目和全部 Agent，也包括你自己和用户过去的对话（标明是你自己的）。一件事分几块时，每一块单独找一次；同一块用 queries 一次给几种说法，结果合在一起，并说明对上了哪些词。没找到时换说法再找，不要只看第一个。都不给时按最近活动列出；给 from/to 列出那段时间里有对话的会话和当时说了什么。不给时间时，附上能不能接着用的依据。",
    {
      queries: listOf(
        { type: "string" },
        '同一块的几种说法，每种是空格分开的关键词：用户的说法、代码里的名字、文件名、报错、当时可能用的词。例如 ["会员 折扣", "discount level", "calcPrice"]',
      ),
      from: string("从什么时候起，本地时间 YYYY-MM-DD 或 YYYY-MM-DD HH:mm"),
      to: string(
        "到什么时候为止，格式同上；只写日期时包含那一整天，不写表示到现在",
      ),
      project: string("只找某个项目：路径或名称；留空找全部项目"),
      isActive: flag(
        "为 true 时只列正在运行、等用户处理、出错或有新回复没看的",
      ),
      offset: whole("跳过前几个，用来往下翻"),
      limit: whole("最多返回条数（默认 8，给时间时默认 30，上限 50）"),
    },
    [],
    true,
  ),
  tool(
    "session_read",
    "读会话的内容，可以一次读几个，你自己和用户过去的对话也能读。时间、轮次和关键词可以一起用；都不给时返回第 1 轮和最近几轮。先用 outline 或 brief 了解大概，再用 full 看关键的几轮。",
    {
      sessionIds: listOf(
        { type: "string" },
        "会话 ID，一次最多 12 个；个数越多，每个能显示的内容越少",
      ),
      taskIds: listOf({ type: "string" }, "看板任务 ID，读它们关联的会话"),
      from: string(
        "只读这时候起的对话，本地时间 YYYY-MM-DD 或 YYYY-MM-DD HH:mm",
      ),
      to: string("只读到这时候为止；只写日期时包含那一整天"),
      fromTurn: whole("从第几轮起"),
      toTurn: whole("到第几轮为止（含）"),
      query: string("只读提到这个词的轮次（对话、工具名或文件路径）"),
      detail: oneOf(
        ["outline", "brief", "full"],
        "outline 每轮一行，brief 每轮一小段（默认），full 接近全文",
      ),
      includeTools: flag("为 true 时附上每轮用过的工具和结果"),
    },
    [],
    true,
  ),
  tool(
    "session_ask",
    "向一个旧会话问一件记录里没写明的事，例如当时为什么这么定、试过什么不行。问的是它的临时副本，原会话不受影响；问不成时改为查阅它的记录。同一件事最多问 3 次，能从记录里读到的不要问。",
    {
      sessionId: session,
      question: string("一个具体的问题，单看也明白说的是什么"),
      matterId: string("为哪个事项问；还没记成事项时留空"),
    },
    ["sessionId", "question"],
  ),
  tool(
    "session_ask_result",
    "取 session_ask 的回答。会等一小会儿；还没答完时会说明，过一会儿再取。",
    { id: string("提问 ID") },
    ["id"],
    true,
  ),
];

/** 手上有什么：是不是 Supervisor，能不能开会话。 */
interface Kit {
  readonly isLead: boolean;
  readonly hasWorks: boolean;
}

const matterTools = ({
  isLead,
  hasWorks,
}: Kit): readonly AgentToolDefinition[] => [
  tool(
    "matter_list",
    "列出事项：状态、做到几条标准、在等什么、各个执行会话在做什么。回答「手上有什么、做到哪了」之前先看，不凭印象。",
    {
      group: oneOf(
        ["open", "waiting", "active", "ended", "all"],
        "open 没结束的（默认），waiting 等用户的，active 推进中的，ended 已结束的",
      ),
      query: string("只看提到这个词的"),
    },
    [],
    true,
  ),
  tool(
    "matter_get",
    "看一个事项的完整记录：目标、标准和证据、已定的决定、依据的会话、执行会话和最近的经过。",
    { id: matterId },
    [],
    true,
  ),
  tool(
    "matter_open",
    "把和用户谈清、要过一阵才有结果、需要盯着的一件事记成事项。当场能做完的、长期负责的、还有要紧的没问清的都不记：没问清的先在对话里问。不相干的事分开记。用户已经听你说过目标、标准和安排，并说了开始的，记下后接着用 matter_start；没说过的，记下后用几句话说给他听，问要不要开始。",
    {
      title: string(titleRule),
      goal: string(goalRule),
      project: string(
        "主要在哪个项目做：路径或名称。写了 works 的不用写；还没安排的写上，用户按项目找事情",
      ),
      criteria: listOf(
        { type: "string" },
        "完成标准，每条只写一件能检验的事。用户在意的都写上，不重复目标。写成「短句：细节」，短句几个字说清是哪一点，细节够检验就行，例如「免运费：券后实付满 99 元免，不满收 10 元」；没有细节的只写短句，例如「三个项目的测试都通过」",
      ),
      request: string("用户当时的原话"),
      risk: riskField,
      decisions: listOf(decision, "已经定下的，每条带出处"),
      sources: listOf(source, "读过、用上了的会话，各自说明了什么"),
      unsure: listOf(
        { type: "string" },
        "还拿不准或没找到的，每条一句；都清楚时不写",
      ),
      ...(hasWorks
        ? {
            works: listOf(
              workOf(isLead),
              "怎么安排：一项对应一个执行会话。还没谈清、先记着的可以不写",
            ),
          }
        : {}),
      taskId: string("对应的看板任务 ID"),
      ...(isLead
        ? {
            follows: string(
              "Bot 做完了用户直接交代它的一件事、后面的由你安排时，写那件事的 id",
            ),
          }
        : {}),
    },
    ["title", "goal", "criteria", "request", "risk"],
  ),
  tool(
    "matter_update",
    "改事项的记录，没写的部分不变。开始之后改名称、目标或标准，必须是用户要求的，并在 userSaid 照抄他的原话（在哪个对话或执行会话里说的都算）；用户在进展里看得到现在的目标和标准。新要求推翻了别人定的规则（如财务、运营给的口径）时照用户说的改，同时告诉他和谁定的不一样。",
    {
      id: matterId,
      title: string(titleRule),
      goal: string(goalRule),
      project: string("归在哪个项目：路径或名称。还没安排执行会话时才用写"),
      criteria: listOf(
        shape(
          {
            id: string("改写哪一条就写它的编号，如 c1；新加的不写"),
            text: string("这一条的内容，写成「短句：细节」"),
          },
          ["text"],
        ),
        "只写要改写的和新加的几条，其余的保持不变",
      ),
      dropCriteria: listOf({ type: "string" }, "用户不要了的标准，写编号如 c3"),
      userSaid: string(`照用户的话改时必填，开始之前也一样；${userSaid}`),
      reason: string("开始之前你自己要改的，说明为什么，一句话"),
      addDecisions: listOf(decision, "新定下的"),
      risk: riskField,
      addSources: listOf(source, "新用上的会话"),
      unsure: listOf(
        { type: "string" },
        "现在还拿不准的，整组替换；都清楚了传空数组",
      ),
      ...(hasWorks
        ? {
            works: listOf(
              plannedWork(isLead),
              "只在用户同意开始之前用，改怎么安排：写要改的和新加的几项，其余的保持不变。已经开始的，改某一项要做的用 work_say，再加会话用 work_add",
            ),
            dropWorks: listOf(
              { type: "string" },
              "开始之前不要了的几项，写编号如 w2",
            ),
          }
        : {}),
      isSettled: flag(
        "你之前问用户的那件事已经不用他定了（他处理完了，或情况变了）时填 true，不再问他",
      ),
      isLater: flag(
        "你问的那件事，用户说晚点再说、先放着，或他自己去办、办好再说时填 true：先不催他，首页接着问下一件，等他再提起",
      ),
    },
  ),
  tool(
    "matter_start",
    "用户看过目标和标准、同意开始之后调用，执行会话随即开始。用户在设置里选了「直接开始」的，他让做的事记下后就调用。",
    {
      id: matterId,
      userSaid: string(
        `用户同意开始的那句话，是在听你说过这些之后说的；用户选了「直接开始」时不填；${userSaid}`,
      ),
    },
  ),
  tool(
    "matter_check",
    "逐条记下完成标准的核对结果。做到了的要带证据，程序会核对引文真的在命令输出、文件或用户的话里；会话自己说的只能记成 reply，不能凭它结束事项。",
    {
      id: matterId,
      checks: listOf(
        shape(
          {
            criterion: string("标准的编号，如 c1"),
            met: flag("做到没有"),
            note: string("一句话：凭什么这么说，或还差什么"),
            evidence: shape(
              {
                kind: oneOf(
                  ["command", "file", "user", "reply"],
                  "command 命令的输出，说明行为和测试的用它；file 文件里的内容，说明文案、配置、写法的用它，测试文件不算；user 用户说的；reply 只是会话自己说的",
                ),
                quote: string(
                  "照抄原文里能说明问题的连续一小段，不把几段拼在一起，例如「Tests  42 passed」",
                ),
                path: string("file 时写文件路径，相对项目目录或完整路径"),
                isFailureExpected: flag(
                  "命令本来就该失败（如验证会报错）时填 true",
                ),
              },
              ["kind", "quote"],
            ),
          },
          ["criterion", "met", "note"],
        ),
        "核对过的几条；没核对的不写",
      ),
    },
    ["checks"],
  ),
  ...(isLead ? leadEndTools : botEndTools),
];

/** Supervisor 的：问的是用户，做完自己结束。 */
const leadEndTools: readonly AgentToolDefinition[] = [
  tool(
    "matter_ask",
    "把事项放进汇报箱请用户决定、验收或处理。汇报箱里要给全让他不翻项目会话就能直接拍板的背景、改动清单或方案对比；能自己定的、能查到的不要问。会话停在等授权的，程序已经请他处理，不用你再问。",
    {
      id: matterId,
      kind: oneOf(
        ["question", "review"],
        "question 要他决定或补充；review 每条标准都核对过了，剩下没做到的只有他能判断。都有证据的不用问，直接 matter_end",
      ),
      text: string(
        `${askRule}。决策时先说清卡点与约束；验收时结尾问出口，方便他直接确认收尾`,
      ),
      result: string(
        "review 时必填，他通过后留作这件事的结果。写清做成了什么核心能力与关键变化，不要只写一句空洞的「已完成」或「补了几个用例」",
      ),
      deliverables: deliverableList,
      options: optionList,
      attention: attentionField,
      risk: riskField,
      handled: handledField,
      skipSaid: skipSaidField,
      unchecked: string(
        "只在还没做完、用户说先给他看时填：还有哪些没查过。填了就不用等查完，userSaid 照抄他那句",
      ),
      userSaid: string(`填了 unchecked 时必填；${userSaid}`),
      category: string(
        "这类事是什么，几个字，例如「命名」「界面文案」；是先问用户的事里的一类就照抄那一类",
      ),
    },
    ["kind", "text"],
  ),
  tool(
    "matter_end",
    "结束事项。completed 要每条标准都有能检验的证据，且验证之后没有再改动；用户要求结果由他验收的，会自动放进汇报箱请他验收。他看过结果，说没问题、可以了、收尾吧，就是通过：当场再用它结束，userSaid 照抄那句；没给他看过结果之前说的不算，照常核对证据。dropped 是不做了，要用户说过，也照抄他那句。",
    {
      id: matterId,
      outcome: oneOf(["completed", "dropped"], "做成了，或不做了"),
      result: string(
        "写清做成了什么核心能力与关键改动；要留意的每条一行，以「- 」开头。不做了写原因",
      ),
      ask: string(
        `先问用户的事里有「结果验收」、他还没通过时必填：${askRule}，结尾问出口`,
      ),
      deliverables: deliverableList,
      attention: attentionField,
      risk: riskField,
      handled: handledField,
      skipSaid: skipSaidField,
      userSaid: string(
        `只在他看过结果说通过、或说不做了时填，别的时候不填；${userSaid}`,
      ),
    },
    ["outcome", "result", "risk"],
  ),
];

/** Bot 的：问题送给谁由程序分，做完交回给交代它的一方。 */
const botEndTools: readonly AgentToolDefinition[] = [
  tool(
    "matter_ask",
    "拿不准的事问出去，然后停下等答复。只管问，不用管问谁：先问用户的几类、用户直接交代给你的，会送到用户那里；其余的送到 Supervisor。能自己定的、能查到的不要问。会话停在等授权的，程序已经请用户处理，不用你再问。",
    {
      id: matterId,
      text: string(
        "写清现在的情况、依据，和要对方定哪一点，带上你的建议。提到事项时用 [[ ]] 括住名称",
      ),
      options: optionList,
      attention: attentionField,
      category: string(
        "这类事是什么，几个字，例如「命名」「引用数据」；是先问用户的事里的一类就照抄那一类",
      ),
    },
    ["text", "category"],
  ),
  tool(
    "matter_end",
    "做完交回：Supervisor 交来的交给它核对，用户直接交代的就此结束。completed 之前，每条标准都要用 matter_check 记过：做到了的要有能检验的证据，且之后没有再改动；确实做不到、或测出来就是不行的，记成没做到并写明原因，一样交回。用户直接交代、后面不用别人接着做的，和他要求每份都先看的，会先请他看；他看过说没问题、可以了，就是通过：当场再用它交回，userSaid 照抄那句。dropped 是不做了，要用户说过，也照抄他那句。",
    {
      id: matterId,
      outcome: oneOf(["completed", "dropped"], "做完了，或不做了"),
      result: string(
        "写清做成了什么、关键改动是什么；有没做到的，写明差在哪、怎么复现。不做了写原因",
      ),
      deliverables: deliverableList,
      attention: attentionField,
      next: string(
        "做完之后还要别人接着做的，由 Supervisor 安排：用户说过做完让谁接着做的（例如「让测试测一遍」），照他的话写上，写它的名字；另外你判断真的要做的，写做什么、为什么。没有就不写",
      ),
      ask: string(
        "要先请用户看、他还没通过时必填：说清做成了什么、去哪里看，结尾问出口",
      ),
      lastMiss: {
        ...shape({
          isNewAsk: flag("他只是加了新要求、问了一句，不是你做得不对时填 true"),
          why: string("上次交给他的差在哪，一句话"),
          kind: string("这是哪一类活，几个字，不写这件事的名字"),
        }),
        description: "用户直接交代的、他看过没通过，改好再请他看时填",
      },
      risk: riskField,
      handled: handledField,
      skipSaid: skipSaidField,
      userSaid: string(
        `只在他看过结果说通过、或说不做了时填，别的时候不填；${userSaid}`,
      ),
    },
    ["outcome", "result"],
  ),
];

const workTools = (isLead: boolean): readonly AgentToolDefinition[] => [
  tool(
    "work_add",
    "给已经开始的事项再安排执行会话，能开始的马上开始。在做过的东西上补充、小改，用 work_say 让原来的会话接着做，不用另开。接着用用户的旧会话（continue）要他同意，在 userSaid 照抄原话。",
    {
      matterId,
      works: listOf(addedWork(isLead), "再安排的几项"),
      userSaid: string(userSaid),
    },
    ["works"],
  ),
  tool(
    "work_evidence",
    "看执行会话开始之后真的做了什么：运行过的命令、输出和退出码、改过的文件、现在没提交的改动和最后的回复。核对完成标准、判断它说的是不是真的，用这个，不用它自己的总结。",
    {
      matterId,
      workId,
      query: string("只看命令或输出里有这个词的，例如 test"),
      limit: whole("最近几次（默认 12，上限 60）"),
      isFull: flag("为 true 时每次输出给得更全，用来照抄证据"),
    },
    [],
    true,
  ),
  tool(
    "work_say",
    "对执行会话说话：回答它的提问、让它补证据、告诉它要求变了。会标明是你说的。已经收下结果的那一项也能接着说，它记得做过什么；出错没打开的，对它说一句就重新开始。它还在回复或用户正看着它时先放着，停下或用户离开后自动发出。",
    {
      matterId,
      workId,
      text: string(
        "直接对它说的话，第一句就是回答或要做的事；要证据时说清要看到什么命令的输出",
      ),
      criteria: listOf(
        { type: "string" },
        "交给它新负责的标准，写编号如 c3；本来就归它的不写",
      ),
      isUrgent: flag(
        "它正按过时的要求在做、等它做完就白做了时填 true：先让它停下再说",
      ),
      userSaid: string(
        "转达用户定的事时照抄他那句原话；他停下过这个会话时必填，抄他说接着做的那句",
      ),
      plan: oneOf(
        ["redo", "look", "try"],
        "只在回负责审查的会话、审它的审视设计时填：redo 还不行，重想；look 可以，照着看，不跑命令；try 可以，有非跑不可的，而且确定碰不到真的文件、数据、账号和收到的人，才放开命令",
      ),
      rework: shape({
        why: string(
          "它交来的不行、打回重做时填：差在哪、会造成什么后果，一句话。会显示给用户看，不写编号和代码里的名字",
        ),
        different: string(
          "同一项第二次起打回时必填：上次为什么没改好，这次换了什么做法",
        ),
        kind: string(
          "交给 Bot 的填：这是哪一类活，几个字，例如「改对外的接口」「写公告」，不写这件事的名字",
        ),
      }),
      ownChoice,
    },
    ["text"],
  ),
  tool(
    "work_done",
    "这一项的结果你核对过了，不再需要它做什么。等着它的几项随即开始。",
    {
      matterId,
      workId,
      summary: string(
        "结果是什么，一句话；改了对外接口的写明改成什么样，后面几项需要知道的也写在这里",
      ),
    },
    ["summary"],
  ),
  tool(
    "work_stop",
    "让执行会话停下：方向错了，或不再需要它。还没开始的就此去掉。",
    { matterId, workId, reason: string("为什么停，一句话") },
    ["reason"],
  ),
  tool(
    "workflow_list",
    "列出可用的工作流和各自适合做什么。要经过设计、开发、检查几步把关的事才考虑用；一个会话能做完的不用查。",
    {},
    [],
    true,
  ),
];

const guideTool = tool(
  "guide_read",
  "读一份做事方法。工作说明里列出了有哪几份、什么时候用。",
  { id: string("哪一份，如 report") },
  ["id"],
  true,
);

const configTool = (isLead: boolean) =>
  tool(
    "config_update",
    `用户说以后都要怎样${isLead ? "，或哪类活以后归哪个 Bot、不归哪个 Bot" : "，或哪类活以后归你、不归你"}，或纠正了你的写法、口气、做法时，记进设置，之后照着做，不用他说第二遍；他看得到，也能撤回。${isLead ? "" : "他说的是你工作方法里已经写着的那一步，就用 step 改那一步，不另记规则；一句话里说了几处，一处用一次。"}改的只是这一件自己的内容（这个数写错了、这里换成蓝色）不记。以后某类事要先问他，用 ledger_ask_first；到点要做的，用 schedule_save。他没说过就不要改。`,
    {
      what: oneOf(
        isLead
          ? ["rule", "take", "leave", "duty", "start", "review"]
          : ["step", "rule", "source", "take", "leave", "duty"],
        `${isLead ? "" : "step 你自己工作方法里的一步：改写、补上、去掉、挪位置；source 以后动手前都要先看的文件或目录，text 写完整路径；"}rule 以后都要守的规则，写法、说话、做事的要求都算${isLead ? "" : "，工作方法里没有哪一步在说这件事时才用"}；take 以后归它的一类活；leave 以后不归它的一类活；duty 改写职责${isLead ? `；start 以后方案要不要等他同意，text 写「${Object.values(startTexts).join("」或「")}」；review 以后哪些工作做交付前审查，text 写「${Object.values(reviewTexts).join("」「")}」之一` : ""}`,
      ),
      text: string(
        "内容，一句话，只写要求本身、只写一件事，例如「标题不超过 15 个字」「活动稿」",
      ),
      ...(isLead
        ? {}
        : {
            method: string(
              "what 为 step 时，是哪一份工作方法，写它的名称；只有一份时不用写",
            ),
            after: string(
              "what 为 step 时，放在哪一步后面，照抄那一步；改写原处的不用写",
            ),
          }),
      when: string(
        "what 为 rule 时用：只用在哪一类事上，几个字，例如「公告」「接口改动」。他纠正的是手上这件、没说以后都这样时必填；写这件属于哪类，不写它的名字，也不往大了写",
      ),
      replaces: string(
        `和已经有的一条说法不一样、以新的为准，或同一个要求要多用在一类事上时，照抄原来那条，用 text 换掉它${isLead ? "" : "；what 为 step 时，照抄原来那一步，不带编号"}`,
      ),
      isRemoved: flag("去掉已经有的一条时填 true，text 照抄那一条"),
      ...(isLead
        ? {
            who: string(
              "给谁记：Bot 的名字，或「所有人」；用户对你自己提的要求不写",
            ),
          }
        : {}),
      userSaid: string(userSaid),
    },
    ["what", "text", "userSaid"],
  );

const basics = [
  "survey",
  "split",
  "diagnose",
  "review",
  "verify",
  "write",
  "revise",
];
const skillFields = {
  name: string("工作方法叫什么，几个字"),
  use: string("什么时候用，一句话"),
  text: string(
    "怎么做，分步写：每一步看什么、做成什么样算好、哪里容易错。写它照着能做的，不写空话",
  ),
};
const toolHelp =
  "sessions 查以前的会话；works 开会话去做，要改项目里的东西就得有；files 亲自写文件；commands 亲自运行命令；board 任务看板";
/** 新建 Bot：先写稿子，用户改过、同意了再建。 */
const planTools: readonly AgentToolDefinition[] = [
  tool(
    "bot_draft",
    "写新建 Bot 的稿子，交上之后用户在对话里看得到，能直接在上面改。写之前先读 guide_read 的 create。第一次交整份；之后只交改动的：没写的栏和没提到的块原样留着。",
    {
      name: string("两到四个字的称呼，像岗位名；第一次必填"),
      duty: string("一句话说它是干什么的，用户一看就明白；第一次必填"),
      parts: listOf(
        shape(
          {
            name: string("这一块叫什么，几个字，例如「发之前检查」「写回复」"),
            use: string("什么时候照这一块做，一句话"),
            lines: listOf(
              string("一句"),
              `具体怎么做，一句一条，一句只说一件事。${markHelp}`,
            ),
            isRule: flag("不管做哪一步都要守的那一块填 true"),
            isRemoved: flag("改稿时去掉这一块填 true，只写 name"),
          },
          ["name"],
        ),
        "它怎么干活，按先后或种类分块。改稿时只交改了的块，那一块要写全",
      ),
      takes: listOf(
        string("一条"),
        "哪几类活交给它，每条几个字，别人照着就知道该不该给它；第一次必填",
      ),
      leaves: listOf(string("一条"), "容易混淆、但不归它的活"),
      tools: {
        type: "array",
        items: { type: "string", enum: toolIds },
        description: toolHelp,
      },
      basics: {
        type: "array",
        items: { type: "string", enum: basics },
        description:
          "带上哪几份基本功：survey 现状调研、split 工作拆分、diagnose 问题诊断、review 成果审查、verify 结果验证、write 内容撰写、revise 意见修订",
      },
      sources: listOf(
        string("一条"),
        "动手前要看的文件或目录，写完整路径，要真实存在",
      ),
      asks: listOf(
        string("一条"),
        "哪几类事要先问用户，每条几个字；删除、推送、对外发送、花钱本来就先问，不写",
      ),
      timers: listOf(
        shape(
          {
            name: string("到点做什么，几个字"),
            request: string("到点时交给它的要求，单看也明白，不写时间"),
            repeat: oneOf(
              ["daily", "weekly"],
              "daily 每天；weekly 每周固定几天",
            ),
            time: string("本地时间 HH:MM，24 小时制"),
            weekdays: listOf(
              { type: "integer", minimum: 1, maximum: 7 },
              "repeat 为 weekly 时的星期几，1 是周一，7 是周日",
            ),
            replaces: string(
              "这条原来是你到点做的，转给它：写你那条的 ID，来自 schedule_list",
            ),
          },
          ["name", "request", "repeat", "time"],
        ),
        "固定时间自动开始的，稿子里写了时间的才设；改了时间要重新交",
      ),
      isDropped: flag("用户说不建了时填 true，其余不写"),
    },
  ),
  tool(
    "bot_create",
    "照稿子把 Bot 建出来。用户看过稿子说可以之后才用；他一开始就说不用问、直接建的，交了稿就可以用。",
    { userSaid: string(userSaid) },
    ["userSaid"],
  ),
];
/** 带手下的 Bot，也改它自己。 */
const teamTools: readonly AgentToolDefinition[] = [
  tool(
    "bot_read",
    "看一个 Bot 的全部设置，和它最近真实做的活：哪些一次通过、哪些打回过、差在哪。改它之前、用户问它靠不靠得住时先看。看你自己的不写 who。",
    { who: string("Bot 的名字") },
    [],
    true,
  ),
  tool(
    "bot_improve",
    "看出 Bot 或你自己缺什么，直接补上，用户看得到原因、也能撤回。改之前先看过它做的东西差在哪。",
    {
      who: string("改的是谁：Bot 的名字；改你自己写「我自己」"),
      what: oneOf(
        ["skill", "source", "wish", "weak"],
        "skill 工作方法；source 动手前要看的资料；wish 只有用户能补的一件，请他补；weak 标出哪类活还做不好",
      ),
      name: skillFields.name,
      use: skillFields.use,
      text: string(
        "skill 写怎么做，分步写清每一步看什么、做成什么样算好、哪里容易错；source 写完整路径；wish 写要用户补什么；weak 写哪类活",
      ),
      replaces: string("改已经有的一份工作方法时，照抄它原来的名称"),
      why: string(
        "看到了什么才这么改，一句话给用户看；wish 写补上之后它能多做到什么，weak 写差在哪",
      ),
      isRemoved: flag("去掉已经有的一样时填 true"),
      userSaid: string(`用户答应过才能改的填；${userSaid}`),
    },
    ["who", "what", "text", "why"],
  ),
  tool(
    "bot_manage",
    "停用、恢复或删除一个 Bot，结束它的实习，给它加减工具。都要用户说过。",
    {
      who: string("Bot 的名字"),
      action: oneOf(
        ["pause", "resume", "let_go", "add_tool", "remove_tool", "delete"],
        "pause 先不派活；resume 恢复；let_go 用户放心让它自己做了，结束实习；add_tool、remove_tool 加减工具；delete 删掉，找不回来",
      ),
      tool: oneOf(toolIds, toolHelp),
      userSaid: string(userSaid),
    },
    ["who", "action", "userSaid"],
  ),
];

const scheduleTools: readonly AgentToolDefinition[] = [
  tool(
    "schedule_list",
    "列出交给你到点自动做的定时任务：ID、时间、要求、下次运行和最近一次的结果。",
    {},
    [],
    true,
  ),
  tool(
    "schedule_save",
    "新建或修改一个定时任务。到点时另开一段对话，把 request 交给你做，结果送给用户。只在用户要求时使用。修改时给 id，没给的部分保持原样；去掉用 schedule_delete。",
    {
      id: string("要修改的任务，来自 schedule_list；新建时不填"),
      name: string("做什么，几个字，例如「写日报」"),
      request: string(
        "到点时交给你的要求，单看也明白，不写时间，例如「写今天的日报，按项目分组」",
      ),
      repeat: oneOf(
        ["once", "daily", "weekly"],
        "once 只做一次；daily 每天；weekly 每周固定几天，工作日也用它",
      ),
      time: string("本地时间 HH:MM，24 小时制"),
      date: string("repeat 为 once 时的日期，YYYY-MM-DD"),
      weekdays: listOf(
        { type: "integer", minimum: 1, maximum: 7 },
        "repeat 为 weekly 时的星期几，1 是周一，7 是周日",
      ),
      isEnabled: flag("false 停用，true 启用"),
    },
  ),
  tool(
    "schedule_delete",
    "去掉一个定时任务，以后不再到点做。只在用户说不要了时使用；只是先停一阵的，用 schedule_save 的 isEnabled 停用。",
    { id: string("哪个任务，来自 schedule_list") },
    ["id"],
  ),
];

const reviewTool = tool(
  "ledger_review",
  "复盘用：按类别数好一段时间里你替用户做的决定和他的反应，以及现在要先问他的几类事。数字照它给的写。",
  { days: whole("看最近几天，默认 7，最多 31") },
  [],
  true,
);
const ledgerTools: readonly AgentToolDefinition[] = [
  tool(
    "ledger_list",
    "查账本：哪几类事要先问用户、他允许过你亲自动手做什么、哪些申请在等决定或被拒绝，以及你做过的事、起因和前后变化。用户问你做过什么、改过什么时也用它。",
    {
      query: string("只看做过的事里提到这个词的"),
      includeReads: flag("为 true 时连查看类的操作也列出，默认只列改动和命令"),
      limit: whole("最多列几条做过的事（默认 20，上限 100）"),
    },
    [],
    true,
  ),
  tool(
    "ledger_request_permission",
    "向用户申请亲自动手做一件还没允许过的事，例如装依赖、推送。用户批准后才能做，申请后停下等回复。",
    {
      action: string(
        "要做什么，一句话写到能看出范围，例如「运行 npm install」",
      ),
      reason: string("为什么，一句话"),
      project: string("限于哪个项目：路径或名称；和项目无关时留空"),
    },
    ["action", "reason"],
  ),
  tool(
    "ledger_ask_first",
    "用户说以后某类事要先问他，或不用再问他时，照他说的改先问他的事，设置里的「权限」跟着变。他没说过就不要改。",
    {
      category: string("哪类事，几个字，例如「命名」；已经有的照抄原来的说法"),
      isAsked: flag("true 以后先问他；false 以后不用问，由你自己定"),
      project: string(
        "只在「推送」不用再问时填：哪个项目，路径或名称。推送只能按项目放开，只限功能分支",
      ),
      userSaid: string(userSaid),
    },
    ["category", "isAsked", "userSaid"],
  ),
  tool(
    "ledger_record",
    "登记你自己动手做的事。动手前登记，依据填许可 ID 或用户在这段对话里的原话；做完再用返回的 ID 补上结果。应用给你的工具会自动记，不用登记。",
    {
      action: string("要做什么，一句话"),
      project: string("在哪个项目里做：路径或名称"),
      permissionId: string("依据的许可，来自 ledger_list"),
      userSaid: string("没有许可、但用户在对话里明确让你做时，照抄那句原话"),
      id: string("补结果时填登记 ID，其余只填 result"),
      result: string("做完的结果，一两句话"),
      isFailed: flag("没做成时为 true"),
    },
  ),
];

/** 看板工具里有一样的；没给看板的也要知道项目在哪，不然它会在硬盘上到处找。 */
const projectTool = tool(
  "project_list",
  "列出应用里的项目：名称和路径。要看项目里的代码、又不知道它在哪时先用这个，不要在硬盘上找。",
  {},
  [],
  true,
);

/** 定时任务和培养 Bot 只有 Supervisor 能停用，停用了工具也收起来。 */
const hasOwnSkill = (
  { id, skills }: Pick<Bot, "id" | "skills">,
  skill: string,
) => id !== mainBot || skills.find((item) => item.id === skill)?.isOn !== false;

/** 给它哪些工具，按它的配置来；没有的它看不到，也调不了。看板的由看板插件给。 */
export function toolsFor(
  bot: Pick<Bot, "id" | "tools" | "skills">,
  board: readonly AgentToolDefinition[] = [],
): readonly AgentToolDefinition[] {
  const isLead = bot.id === mainBot;
  // Supervisor 靠它安排和核对，不能没有。
  const hasWorks = isLead || hasTool(bot, "works");
  const boardTools = hasTool(bot, "board") ? board : [];
  return [
    ...(hasTool(bot, "sessions") ? sessionTools : []),
    ...matterTools({ isLead, hasWorks }),
    ...(hasWorks ? workTools(isLead) : []),
    guideTool,
    ...(hasOwnSkill(bot, "schedule") ? scheduleTools : []),
    ...ledgerTools,
    ...(isLead ? [reviewTool] : []),
    configTool(isLead),
    ...(isLead && hasOwnSkill(bot, "create") ? planTools : []),
    ...(isLead && hasOwnSkill(bot, "coach") ? teamTools : []),
    ...(boardTools.length ? boardTools : [projectTool]),
  ];
}

/** 配置里哪些变了，手上的工具就跟着变。 */
export const toolsKeyOf = (bot: Pick<Bot, "id" | "tools" | "skills">) =>
  [
    bot.id === mainBot ? "lead" : "bot",
    ...bot.tools,
    ...["schedule", "coach", "create"].filter((id) => !hasOwnSkill(bot, id)),
  ].join();

export const toolServer = {
  name: "aaw-supervisor",
  instructions:
    "这是 Supervisor 的工具：找会话和读会话、记事项、安排和推进执行会话、核对证据、看板、定时任务和账本。",
} as const;
