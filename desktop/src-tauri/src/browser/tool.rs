use serde_json::{Map, Value, json};

#[derive(Clone, Copy)]
enum FieldKind {
    String,
    Number,
    Boolean,
    Object,
}

struct Field {
    name: &'static str,
    kind: FieldKind,
    required: bool,
}

const fn string(name: &'static str, required: bool) -> Field {
    Field {
        name,
        kind: FieldKind::String,
        required,
    }
}
const fn number(name: &'static str) -> Field {
    Field {
        name,
        kind: FieldKind::Number,
        required: false,
    }
}
const fn object(name: &'static str, required: bool) -> Field {
    Field {
        name,
        kind: FieldKind::Object,
        required,
    }
}

const fn boolean(name: &'static str, required: bool) -> Field {
    Field {
        name,
        kind: FieldKind::Boolean,
        required,
    }
}

pub(super) fn defaults_to_selected(name: &str) -> bool {
    matches!(
        name,
        "browser_click"
            | "browser_press"
            | "browser_wait"
            | "browser_snapshot"
            | "browser_diagnostics"
            | "browser_scroll"
            | "browser_fill"
            | "browser_screenshot"
    )
}
fn fields(name: &str) -> Option<&'static [Field]> {
    const TAB: &[Field] = &[string("tabId", true), object("expect", false), number("timeoutMs")];
    const SNAPSHOT: &[Field] = &[
        string("tabId", true),
        string("selector", false),
        number("depth"),
        number("maxChars"),
    ];
    const SCREENSHOT: &[Field] = &[
        string("tabId", true),
        boolean("includeImage", false),
        number("quality"),
    ];
    const NONE: &[Field] = &[];
    const OPEN: &[Field] = &[string("url", false), string("approvalId", false), object("expect", false), number("timeoutMs")];
    const NAVIGATE: &[Field] = &[string("tabId", true), string("url", true), string("approvalId", false), object("expect", false), number("timeoutMs")];
    const SELECT: &[Field] = &[
        string("tabId", true),
        string("selector", true),
        string("value", true),
    ];
    const FRAME: &[Field] = &[
        string("tabId", true),
        string("selector", true),
    ];
    const GET_TEXT: &[Field] = &[
        string("tabId", true),
        string("selector", false),
        number("maxChars"),
    ];
    const CLICK: &[Field] = &[
        string("tabId", true),
        string("selector", true),
        boolean("observe", false),
        object("expect", false),
        number("timeoutMs"),
    ];
    const FILL: &[Field] = &[
        string("tabId", true),
        string("selector", true),
        string("value", true),
        object("expect", false),
        number("timeoutMs"),
    ];
    const SCROLL: &[Field] = &[string("tabId", true), number("deltaX"), number("deltaY"), object("expect", false), number("timeoutMs")];
    const PRESS: &[Field] = &[string("tabId", true), string("key", true), object("expect", false), number("timeoutMs")];
    const SUBMIT: &[Field] = &[
        string("tabId", true),
        string("selector", true),
        string("approvalId", false),
        object("expect", false),
        number("timeoutMs"),
    ];
    const VISIBILITY: &[Field] = &[boolean("visible", true)];
    const SCRIPT: &[Field] = &[
        string("tabId", true),
        string("script", true),
        string("approvalId", false),
        object("expect", false),
        number("timeoutMs"),
    ];
    const UPLOAD: &[Field] = &[
        string("tabId", true),
        string("selector", true),
        string("path", true),
        string("approvalId", false),
        object("expect", false),
        number("timeoutMs"),
    ];
    const DIALOG: &[Field] = &[
        string("tabId", true),
        string("dialogId", true),
        boolean("accept", true),
        string("promptText", false),
        object("expect", false),
        number("timeoutMs"),
    ];
    const WAIT: &[Field] = &[
        string("tabId", true),
        string("selector", false),
        number("timeoutMs"),
        object("expect", false),
    ];
    Some(match name {
        "browser_open" => OPEN,
        "browser_request_control" => TAB,
        "browser_handoff" | "browser_diagnostics" => TAB,
        "browser_snapshot" => SNAPSHOT,
        "browser_screenshot" => SCREENSHOT,
        "browser_list_tabs" | "browser_dialogs" | "browser_capabilities" => NONE,
        "browser_handle_dialog" => DIALOG,
        "browser_wait" => WAIT,
        "browser_locate" => CLICK,
        "browser_navigate" => NAVIGATE,
        "browser_select_tab" | "browser_close_tab" | "browser_back" | "browser_forward"
        | "browser_reload" | "browser_stop" => TAB,
        "browser_click" => CLICK,
        "browser_fill" => FILL,
        "browser_select" => SELECT,
        "browser_frame" => FRAME,
        "browser_get_text" => GET_TEXT,
        "browser_scroll" => SCROLL,
        "browser_press" => PRESS,
        "browser_submit" => SUBMIT,
        "browser_set_visibility" => VISIBILITY,
        "browser_execute_script" => SCRIPT,
        "browser_upload" => UPLOAD,
        _ => return None,
    })
}

pub fn validate_tool_arguments(name: &str, arguments: &Value) -> Result<(), String> {
    let fields = fields(name).ok_or("TOOL_NOT_SUPPORTED")?;
    let object = arguments.as_object().ok_or("INVALID_ARGUMENT")?;
    for key in object.keys() {
        if !fields.iter().any(|field| field.name == key) {
            return Err("INVALID_ARGUMENT".into());
        }
    }
    for field in fields {
        let value = object.get(field.name);
        if field.required && value.is_none() {
            return Err("INVALID_ARGUMENT".into());
        }
        let Some(value) = value else { continue };
        let valid = match field.kind {
            FieldKind::String => value.as_str().is_some_and(|text| {
                (field.name == "value" || !text.is_empty()) && text.len() <= 16_384
            }),
            FieldKind::Number => value
                .as_f64()
                .is_some_and(|number| number.is_finite() && number.abs() <= 1_000_000.0),
            FieldKind::Boolean => value.is_boolean(),
        FieldKind::Object => value.is_object(),
        };
        if !valid {
            return Err("INVALID_ARGUMENT".into());
        }
    }
    Ok(())
}

const PUBLISHED_TOOLS: &[&str] = &[
    "browser_open",
    "browser_request_control",
    "browser_handoff",
    "browser_list_tabs",
    "browser_dialogs",
    "browser_handle_dialog",
    "browser_snapshot",
    "browser_navigate",
    "browser_click",
    "browser_fill",
    "browser_select",
    "browser_frame",
    "browser_get_text",
    "browser_scroll",
    "browser_press",
    "browser_submit",
    "browser_screenshot",
    "browser_set_visibility",
    "browser_execute_script",
    "browser_upload",
    "browser_diagnostics",
    "browser_capabilities",
    "browser_select_tab",
    "browser_close_tab",
    "browser_back",
    "browser_forward",
    "browser_reload",
    "browser_stop",
    "browser_wait",
    "browser_locate",
];

fn description(name: &str) -> &'static str {
    match name {
        "browser_open" => {
            "为当前会话新建浏览器标签。本机 HTML 走受限预览，按会话权限处理。没有可用任务标签、需要保留原页或并排查看时使用。"
        }
        "browser_request_control" => "请求获得指定标签的 Agent 控制权",
        "browser_handoff" => "从指定标签将本会话浏览器交还用户，用户可在面板恢复 Agent 操作",
        "browser_list_tabs" => "列出当前会话的标签与页面状态",
        "browser_dialogs" => "查看当前会话中等待处理的网页对话框",
        "browser_handle_dialog" => "确认或取消指定的网页对话框",
        "browser_snapshot" => "读取页面紧凑可访问性语义树及交互引用（如 @e1、@e2）。大页面请传 selector（局部区域）或 depth/maxChars 控量，避免重复拉全页",
        "browser_navigate" => {
            "在当前会话打开目标地址。普通网页优先复用指定标签，本机 HTML 在受限预览标签打开。"
        }
        "browser_click" => {
            "点击页面元素（@e1 或 CSS）。可省略 tabId 使用当前标签。弹窗结果见 openedTabs、blockedPopups 和 failedPopups，弹窗失败时勿重复点击。observe=true 等待异步请求并附带增量变化"
        }
        "browser_fill" => {
            "为页面输入控件填写内容（支持 @e1 引用或 CSS 选择器，原生 CDP 输入兼容 React/Vue）"
        }
        "browser_select" => "选择原生 <select> 下拉框选项（按可见文本或 option value 匹配）",
        "browser_frame" => "切换后续操作的 iframe 上下文（传 CSS 选择器切入 iframe，传 \"main\" 切回主文档）",
        "browser_get_text" => "只读获取页面或指定元素的纯文本内容（免审批、极轻量，适合读取正文/报错文案/表格内容/核对结果）",
        "browser_scroll" => "滚动指定标签的页面视口",
        "browser_press" => "向指定标签发送按键",
        "browser_screenshot" => "截取指定标签视口（默认 JPEG 压缩控体积；仅在需要视觉检查时使用，读页面状态优先用 browser_snapshot 或 browser_execute_script）",
        "browser_set_visibility" => "切换浏览器面板的可见状态",
        "browser_diagnostics" => "读取指定标签的浏览器诊断信息",
        "browser_capabilities" => "读取当前实例有效工具、限制和恢复文档",
        "browser_execute_script" => {
            "执行受限页面脚本；缺少 approvalId 时创建审批并等待决策，批准后在同一调用内执行，超时返回 APPROVAL_REQUIRED，需携带同一 approvalId 重试"
        }
        "browser_submit" => {
            "提交表单；缺少 approvalId 时创建审批并等待决策，超时返回 APPROVAL_REQUIRED，需携带同一 approvalId 重试"
        }
        "browser_upload" => {
            "上传文件；缺少 approvalId 时创建审批并等待决策，超时返回 APPROVAL_REQUIRED，需携带同一 approvalId 重试"
        }
        "browser_select_tab" => "选择当前会话后续操作的标签",
        "browser_close_tab" => "关闭当前会话的指定标签",
        "browser_back" => "后退到上一页",
        "browser_forward" => "前进到下一页",
        "browser_reload" => "刷新当前页面",
        "browser_stop" => "停止当前页面加载",
        "browser_wait" => "在有界时间内等待异步渲染元素（传 selector）或固定时长（传 timeoutMs），点击触发异步菜单/弹窗后优先用 selector 等待挂载",
        "browser_locate" => "严格定位唯一且可操作的页面元素",
        _ => "",
    }
}

fn field_description(tool: &str, field: &str) -> Option<&'static str> {
    match (tool, field) {
        ("browser_snapshot", "selector") => Some("可选 CSS 选择器，仅抓取指定区域（如 [role='dialog'] 弹窗/下拉菜单），极大减少上下文体积"),
        ("browser_snapshot", "depth") => Some("可选树深度限制（1-20）"),
        ("browser_snapshot", "maxChars") => Some("最大返回字符数（默认 12000）"),
        ("browser_click", "selector") => Some("目标元素：优先使用 browser_snapshot 返回的 @e1 引用，或标准 CSS 选择器"),
        ("browser_click", "observe") => Some("为 true 时在点击后等待异步网络请求并返回增量页面变化"),
        ("browser_fill", "selector") => Some("输入框：优先使用 @e1 引用或 CSS 选择器"),
        ("browser_select", "selector") => Some("原生 <select> 元素：支持 @e1 引用或 CSS 选择器"),
        ("browser_select", "value") => Some("要选中的选项可见文本或 value 值"),
        ("browser_frame", "selector") => Some("目标 iframe 的 CSS 选择器（如 #mce_0_ifr），传 \"main\" 切回主页面"),
        ("browser_get_text", "selector") => Some("可选 CSS 选择器或 @e1 引用；省略时读取整个 body 文本"),
        ("browser_get_text", "maxChars") => Some("最大返回字符数（默认 8000）"),
        ("browser_wait", "selector") => Some("等待该 CSS 选择器或 @ref 元素出现（异步下拉/弹窗推荐用此参数）"),
        ("browser_wait", "timeoutMs") => Some("无 selector 时等待的固定毫秒数（0-30000）"),
        ("browser_screenshot", "includeImage") => Some("是否把截图以 base64 内联返回（默认 true，JPEG 压缩）；仅落盘不读图可设 false"),
        ("browser_screenshot", "quality") => Some("JPEG 压缩质量（20-95，默认 70）"),
        _ => None,
    }
}

pub fn tool_definitions() -> Value {
    let tools = PUBLISHED_TOOLS
        .iter()
        .map(|name| {
            let mut properties = Map::new();
            let mut required = Vec::new();
            for field in fields(name).unwrap_or(&[]) {
                let kind = match field.kind {
                    FieldKind::String => "string",
                    FieldKind::Number => "number",
                    FieldKind::Boolean => "boolean",
                    FieldKind::Object => "object",
                };
                let mut schema = json!({"type":kind});
                if let Some(desc) = field_description(name, field.name) {
                    schema["description"] = json!(desc);
                }
                properties.insert(field.name.into(), schema);
                if field.required && !(field.name=="tabId" && defaults_to_selected(name)) {
                    required.push(json!(field.name));
                }
            }
            let read_only = matches!(*name, "browser_list_tabs" | "browser_dialogs" | "browser_snapshot"
                | "browser_screenshot" | "browser_diagnostics" | "browser_capabilities" | "browser_wait" | "browser_locate" | "browser_get_text");
            json!({"name":name,"description":description(name),"annotations":{"readOnlyHint":read_only},"inputSchema":{
                "type":"object","properties":properties,"required":required,"additionalProperties":false
            }})
        })
        .collect::<Vec<_>>();
    json!({"tools":tools})
}
