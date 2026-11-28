use super::*;
fn config_root() -> Result<PathBuf> {
    Ok(PathBuf::from(crate::commands::user_data_dir(
        "chrys".into(),
        "skills".into(),
    )?)
    .parent()
    .ok_or("缺少 iCode 配置目录")?
    .to_owned())
}
fn selectable(data: &serde_yaml::Value) -> bool {
    let present = |key: &str| data[key].as_str().is_some_and(|s| !s.trim().is_empty());
    present("id")
        && present("name")
        && present("model_id")
        && data["model_id"].as_str() != Some("<Model Not Configured>")
        && [
            "openai",
            "anthropic",
            "deepseek-openai",
            "glm-openai",
            "mock",
        ]
        .contains(&data["provider"].as_str().unwrap_or("openai"))
        && ["chat_completions", "responses"]
            .contains(&data["api_style"].as_str().unwrap_or("chat_completions"))
        && ["max_context_tokens", "max_output_tokens"]
            .iter()
            .all(|key| data[key].is_null() || data[key].as_i64().is_some_and(|v| v > 0))
}
pub(super) fn models(provider: &str) -> Result<Value> {
    if provider != "icode" {
        return Err("此 Agent 尚未通过技能隔离验证".into());
    }
    let config = config_root()?;
    let settings: serde_yaml::Value =
        serde_yaml::from_slice(&fs::read(config.join("settings.yaml")).map_err(err)?)
            .map_err(err)?;
    let default = settings["model"]["profile"]["active"]
        .as_str()
        .or_else(|| settings["model"]["profile"].as_str())
        .unwrap_or("");
    let mut models = vec![];
    for entry in fs::read_dir(config.join("models")).map_err(err)? {
        let path = entry.map_err(err)?.path();
        if path.extension().and_then(|v| v.to_str()) != Some("yaml") {
            continue;
        }
        plain(&path)?;
        let data: serde_yaml::Value =
            serde_yaml::from_slice(&fs::read(&path).map_err(err)?).map_err(err)?;
        if !selectable(&data) {
            continue;
        }
        if let (Some(id), Some(name)) = (data["id"].as_str(), data["name"].as_str()) {
            models.push(json!({"id":id,"name":name,"isDefault":id==default}));
        }
    }
    Ok(json!(models))
}
pub(super) fn freeze_models(root: &Path, ids: &[String]) -> Result<()> {
    if ids.is_empty() {
        return Err("请选择角色模型".into());
    }
    let source = config_root()?.join("models");
    let dest = root.join("models");
    fs::create_dir(&dest).map_err(err)?;
    let mut manifest = serde_json::Map::new();
    for id in ids {
        let id = segment(id)?;
        let path = source.join(format!("{id}.yaml"));
        plain(&path)?;
        let data: serde_yaml::Value =
            serde_yaml::from_slice(&fs::read(&path).map_err(err)?).map_err(err)?;
        if !selectable(&data) || data["id"].as_str() != Some(id) {
            return Err("所选模型未配置完成或已变化".into());
        }
        let bytes = fs::read(&path).map_err(err)?;
        let digest = format!("{:x}", Sha256::digest(&bytes));
        fs::write(dest.join(format!("{id}.yaml")), bytes).map_err(err)?;
        manifest.insert(id.to_owned(), json!(digest));
    }
    atomic(&root.join("models-manifest.json"), &json!(manifest))?;
    Ok(())
}
pub(super) fn configure(
    root: &Path,
    role: &str,
    model: &str,
    skill: Option<&Path>,
) -> Result<Value> {
    if !["optimizer", "executor", "evaluator"].contains(&role) {
        return Err("未知角色".into());
    }
    let model = segment(model)?;
    let model_path = root.join("models").join(format!("{model}.yaml"));
    plain(&model_path)?;
    let bytes = fs::read(&model_path).map_err(err)?;
    let manifest = read(&root.join("models-manifest.json"))?;
    if manifest[model].as_str() != Some(format!("{:x}", Sha256::digest(&bytes)).as_str()) {
        return Err("固定模型配置已变化，请新建任务重新对比".into());
    }
    let id = uuid::Uuid::new_v4().to_string();
    let base = root.join("processes").join(&id);
    let config = base.join("chrys");
    fs::create_dir_all(config.join("agents")).map_err(err)?;
    fs::create_dir(config.join("models")).map_err(err)?;
    fs::write(config.join("models").join(format!("{model}.yaml")), bytes).map_err(err)?;
    let profile = "AAW-RSI";
    let tools = if role == "executor" || role == "optimizer" {
        vec!["filesystem.read", "filesystem.write", "shell", "search"]
    } else {
        vec!["filesystem.read", "search"]
    };
    let data = json!({"name":profile,"id":"aawrsi000001","instructions":"只执行用户指定的能力优化任务。不得访问其他任务、验收用例或原技能目录。不得读取或修改配置、模型、计划与记录。", "tools":{"builtins":tools,"mcp":[]},"extensions":[],"skills":{"paths":skill.into_iter().collect::<Vec<_>>(),"auto_load_user_agents_skills":false,"auto_load_cwd_agents_skills":false},"sub_agents":{"agents":[]},"memory":{"files":[],"folders":[]},"model":{"profile_id":model},"approval":{"default":"require","overrides":{},"user_can_override":false}});
    fs::write(
        config.join("agents").join("AAW-RSI.yaml"),
        serde_json::to_vec(&data).map_err(err)?,
    )
    .map_err(err)?;
    fs::write(
        config.join("settings.yaml"),
        serde_json::to_vec(&json!({"model":{"profile":{"active":model}}})).map_err(err)?,
    )
    .map_err(err)?;
    #[cfg(windows)]
    let environment = json!({"APPDATA":base});
    #[cfg(not(windows))]
    return Err("iCode 技能隔离暂仅验证了 Windows".into());
    #[cfg(windows)]
    Ok(json!({"id":id,"profile":profile,"environment":environment}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn filters_incomplete_models() {
        let mut data: serde_yaml::Value =
            serde_yaml::from_str("id: test\nname: Test\nmodel_id: model\nprovider: openai\n")
                .unwrap();
        assert!(selectable(&data));
        data["model_id"] = serde_yaml::Value::String(String::new());
        assert!(!selectable(&data));
        data["model_id"] = serde_yaml::Value::String("model".into());
        data["max_output_tokens"] = serde_yaml::Value::Number(0.into());
        assert!(!selectable(&data));
    }
    #[cfg(windows)]
    #[test]
    fn refuses_a_changed_frozen_model_and_writes_only_an_isolated_profile() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        fs::create_dir(root.join("models")).unwrap();
        let bytes = b"id: test\nname: Test\nmodel_id: test\napi_key: fixture-only\n";
        fs::write(root.join("models/test.yaml"), bytes).unwrap();
        atomic(
            &root.join("models-manifest.json"),
            &json!({"test":format!("{:x}",Sha256::digest(bytes))}),
        )
        .unwrap();
        let result = configure(root, "evaluator", "test", None).unwrap();
        let config = root
            .join("processes")
            .join(result["id"].as_str().unwrap())
            .join("chrys");
        let profile = read(&config.join("agents/AAW-RSI.yaml")).unwrap();
        assert_eq!(profile["skills"]["auto_load_user_agents_skills"], false);
        assert_eq!(profile["skills"]["auto_load_cwd_agents_skills"], false);
        assert_eq!(profile["tools"]["mcp"], json!([]));
        assert!(!config.join("hooks").exists());
        assert!(!config.join(".env").exists());
        fs::write(root.join("models/test.yaml"), b"changed").unwrap();
        assert!(configure(root, "evaluator", "test", None)
            .unwrap_err()
            .contains("配置已变化"));
    }
}
