use regex::Regex;
use std::collections::HashMap;
type Candidate = (Vec<u8>, &'static str, &'static str);

pub struct Terms {
    han: &'static [u8],
    by_initial: HashMap<u8, Vec<Candidate>>,
    english: HashMap<&'static str, &'static str>,
    join: Regex,
    token: Regex,
    context: Regex,
    skip: Regex,
    coroutine: Regex,
}
impl Terms {
    pub fn new() -> Self {
        let han = include_bytes!("../han.bin").as_slice();
        let mut by_initial = HashMap::new();
        for line in include_str!("../zh.tsv").lines() {
            let mut a = line.split('\t');
            let word = a.next().unwrap();
            let id: Vec<u8> = a
                .next()
                .unwrap()
                .split(',')
                .map(|s| s.parse().unwrap())
                .collect();
            by_initial
                .entry(id[0])
                .or_insert_with(Vec::new)
                .push((id, word, a.next().unwrap()));
        }
        let english = include_str!("../lex.tsv")
            .lines()
            .map(|line| line.split_once('\t').unwrap())
            .collect();
        let coroutine =
            Regex::new(r"(启动|创建|调度|挂起|唤醒)([一二两三四五六七八九十多几0-9]+个)?$")
                .unwrap();
        let join= Regex::new(r"(?i)(?-u:\b)(?:git hub|git lab|java script|type script|web view ?2|vs code|my sql|sq lite|power shell|node js|open ai)(?-u:\b)").unwrap();
        let token = Regex::new("[a-zA-Z][a-zA-Z0-9]*").unwrap();
        let context= Regex::new("代码|语言|开发|实现|重构|框架|依赖|模块|编译|构建|组件|客户端|库|包管理|镜像|部署|服务|缓存|数据库|工具|内存|容器|项目|插件|版本|驱动|应用|接口|日志|迁移").unwrap();
        let skip= Regex::new(r"(?i)^\s*[a-z][a-z0-9.]{0,32}\s+|原话|保留|保持原|不改|别改|不要|无需|命名|名字|名叫|叫做|叫作|当作|称为|字面|标识符|项目名|组件名|产品名|拼写|简称|代号|代碼|音译|翻译|字符|字符串|账号|引号|示例|[\x60\x22‘’“”「」]|(?:^|\s)ssh\s+[a-z0-9]|终端|输入命令|指令|命令行|运行|执行|参数|复制|粘贴|照写|代码块|路径|文件名|分支名|原文|原样|变量名|函数名|不要改|(?:^|[^a-z])(?:yarn|rustc|npx|deno|bun|kubectl|java|gradle|mvn|maven\s*(?:clean\s*)?(?:clean|validate|compile|test|package|verify|install|deploy)|winget|dotnet|pwsh|conda|poetry|pipx|uv|cmake|gcc|ruby|brew|sudo|systemctl|psql|dir|set|find|type|copy)(?:$|[^a-z])").unwrap();
        Self {
            han,
            by_initial,
            english,
            coroutine,
            join,
            token,
            context,
            skip,
        }
    }
    pub fn protected(&self, s: &str) -> bool {
        self.skip.is_match(s)
    }
    pub fn fix(&self, s: &str) -> String {
        if s.is_ascii() || s.len() > 2048 {
            return s.into();
        }
        let mut out = String::new();
        let chars: Vec<_> = s
            .char_indices()
            .chain(std::iter::once((s.len(), '\0')))
            .collect();
        let keys: Vec<_> = chars
            .iter()
            .map(|&(_, c)| {
                self.han
                    .get((c as usize).wrapping_sub(0x4e00))
                    .copied()
                    .unwrap_or(0)
            })
            .collect();
        let mut i = 0;
        while i + 1 < chars.len() {
            if let Some(group) = self.by_initial.get(&keys[i]) {
                let mut best = None;
                for (ids, word, ctx) in group {
                    let end = i + ids.len();
                    if end >= chars.len() || &keys[i..end] != ids {
                        continue;
                    }
                    let orig = &s[chars[i].0..chars[end].0];
                    // 不凭单个技术词覆盖品牌、日常词和有独立含义的同音词。
                    if orig == "携程"
                        && !(self.coroutine.is_match(&s[..chars[i].0])
                            && !["订单", "酒店", "机票", "旅行", "客户端"]
                                .iter()
                                .any(|w| s.contains(w)))
                    {
                        continue;
                    }
                    if orig == *word
                        || protected_word(orig)
                        || (word.chars().count() <= 2
                            && !word.chars().zip(orig.chars()).any(|(x, y)| x == y))
                    {
                        continue;
                    }
                    let left = &s[chars[i.saturating_sub(7)].0..chars[i].0];
                    let right = &s[chars[end].0..chars[(end + 7).min(chars.len() - 1)].0];
                    if !ctx
                        .split(' ')
                        .any(|k| left.contains(k) || right.contains(k))
                    {
                        continue;
                    }
                    if best.is_some() {
                        best = None;
                        break;
                    }
                    best = Some((end, *word));
                }
                if let Some((end, w)) = best {
                    out.push_str(w);
                    i = end;
                    continue;
                }
            }
            out.push(chars[i].1);
            i += 1;
        }
        if !self.context.is_match(&out) {
            return out;
        }
        let out = self.join.replace_all(&out, |c: &regex::Captures| {
            self.english
                .get(c[0].replace(" ", "").to_lowercase().as_str())
                .copied()
                .unwrap_or(&c[0])
                .to_string()
        });
        let mut result = String::new();
        let mut pos = 0;
        for m in self.token.find_iter(&out) {
            // 保留有大小写信息的项目名，不对任意标识符做模糊替换。
            let k = m.as_str();
            if self.english.contains_key(k) {
                continue;
            }
            let key = match k {
                "githab" | "githup" | "githob" => "github",
                "dockor" | "doker" | "dcker" => "docker",
                "rediss" | "redies" => "redis",
                "pyton" | "pythn" | "pyython" => "python",
                "typscript" | "typepescript" => "typescript",
                "webviewtwo" => "webview2",
                "kubernets" => "kubernetes",
                "javascrip" => "javascript",
                "sqllite" => "sqlite",
                _ => continue,
            };
            if let Some(w) = self.english.get(key) {
                result.push_str(&out[pos..m.start()]);
                result.push_str(w);
                pos = m.end()
            }
        }
        result.push_str(&out[pos..]);
        result
    }
}

fn protected_word(word: &str) -> bool {
    matches!(
        word,
        "借口"
            | "写成"
            | "回话"
            | "绘画"
            | "现成"
            | "县城"
            | "晋城"
            | "一步"
            | "进城"
            | "缩影"
            | "变异"
            | "义务"
            | "会画"
            | "遗传"
            | "绘图"
            | "图层"
            | "时间"
            | "事物"
            | "现称"
            | "协成"
            | "写程"
            | "写诚"
            | "分只"
            | "成序"
            | "是图"
            | "数字"
            | "衣服"
            | "原料"
            | "同部"
            | "重试"
            | "依然"
            | "显示"
            | "汉语"
            | "远程"
            | "分支"
            | "地址"
            | "新建"
            | "属于"
            | "并发"
            | "其中"
            | "及时"
            | "支持"
            | "系统"
            | "设置"
            | "来回"
            | "返回"
            | "接口"
            | "登录"
            | "统计"
            | "异步"
            | "应用"
            | "这是"
            | "语言"
            | "可以"
            | "还是"
            | "工作"
            | "输入"
            | "输出"
            | "变量"
            | "位置"
            | "网络"
            | "移动"
            | "页面"
            | "请求"
            | "全部"
            | "部分"
            | "服务"
            | "连接"
            | "重要"
            | "使用"
            | "主机"
            | "发现"
            | "下次"
            | "方式"
            | "转成"
            | "事件"
            | "实现"
            | "现有"
            | "时候"
            | "更新"
            | "一个"
            | "客户"
            | "有关"
            | "是否"
            | "之后"
            | "这个"
            | "就是"
            | "改成"
            | "树枝"
            | "镜像"
            | "视图"
            | "原样"
            | "权重"
            | "项目"
            | "讲义"
            | "队里"
            | "测试"
            | "下一步"
            | "依赖"
            | "容器"
            | "事实"
            | "图像"
            | "汉书"
            | "美剧"
            | "城市"
            | "轮回"
    )
}
