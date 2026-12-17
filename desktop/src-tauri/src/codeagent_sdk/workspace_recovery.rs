//! 只有同目录创建返回已核实的空工作区时才需要离线补建。
//! 普通恢复复用共享进程，不重复派发会话创建、恢复或消息。
use super::*;
use std::path::Path;

impl CodeAgentHost {
    pub(super) async fn complete_workspace(
        &self,
        handle: &str,
        old: &Arc<Service>,
        session: &scope::Session,
        empty: &str,
    ) -> Result<(Arc<Service>, String)> {
        let config = old.discovery.config_directory();
        if !binding::supported(Path::new(&config)) {
            return Err(invalid("当前 CodeAgent 版本无法为已有主目录补建关联目录"));
        }
        let _open = self.opening.lock().await;
        let _dispatch = self.dispatch.write().await;
        // 已打开和已订阅都不代表正在执行。切换前按目录核实服务端实际任务。
        let directories: std::collections::HashSet<_> = lock(&self.registry)
            .handles
            .iter()
            .filter(|(key, l)| key.as_str() != handle && Arc::ptr_eq(&l.service, old))
            .filter_map(|(_, l)| l.session.as_ref().map(|s| s.spec.directory.clone()))
            .collect();
        for directory in directories {
            let status = old
                .request(
                    "session.status",
                    Map::from_iter([("directory".into(), json!(directory))]),
                )
                .await?;
            if !status
                .as_object()
                .is_some_and(|entries| entries.values().all(|entry| entry["type"] == "idle"))
            {
                return Err(invalid(
                    "CodeAgent 正在执行任务，请在空闲后重试补建关联目录",
                ));
            }
        }
        let running = {
            let mut registry = lock(&self.registry);
            let Some(index) = registry
                .managed
                .iter()
                .position(|(service, running)| Arc::ptr_eq(service, old) && running.spec.native)
            else {
                return Err(invalid(
                    "外部服务已有仅含主目录的工作区，无法离线补建关联目录",
                ));
            };
            if !registry
                .handles
                .get(handle)
                .is_some_and(|l| Arc::ptr_eq(&l.service, old))
            {
                return Err(disconnected("会话连接已释放"));
            }
            // 不能为了一个项目关闭其他会话或覆盖外部服务维护的状态。
            let other =
                |s: &Arc<Service>| s.discovery.config_directory() == config && !Arc::ptr_eq(s, old);
            if registry.managed.iter().any(|(s, _)| other(s))
                || registry.handles.values().any(|lease| {
                    other(&lease.service)
                        || (Arc::ptr_eq(&lease.service, old)
                            && lease.session.as_ref().is_some_and(|s| s.binding_pending()))
                })
            {
                return Err(invalid(
                    "其他会话正在使用 CodeAgent，请在空闲后重试补建关联目录",
                ));
            }
            registry.managed.remove(index).1
        };
        let launch = running.spec.clone();
        drop(running);
        let repaired = async {
            let mut update = binding::WorkspaceUpdate::prepare(
                Path::new(&config),
                &session.spec.directory,
                &session.spec.roots,
                empty,
                session
                    .project_workspace()
                    .owns_workspace(Path::new(&config), empty),
            )
            .map_err(|_| invalid("工作区已被占用或已变化，未修改原会话"))?;
            let (fresh, running) = self.launch(launch.clone()).await?;
            fresh.verify(true).await?;
            if fresh.discovery.version != old.discovery.version
                || fresh.discovery.config_directory() != config
            {
                return Err(invalid("CodeAgent 服务版本或配置目录已改变"));
            }
            session
                .project_workspace()
                .verify_workspace(&fresh, Some(&update.id))
                .await?;
            update
                .commit()
                .map_err(|_| invalid("关联目录未持久化，已保留备份"))?;
            Ok((fresh, running, update.id.clone()))
        }
        .await;
        let (service, running, result) = match repaired {
            Ok((service, running, id)) => (service, running, Ok(id)),
            Err(error) => {
                // 验证失败已回滚，恢复配置查询连接，不重发任何业务请求。
                let (service, running) = self.launch(launch).await?;
                service.verify(true).await?;
                (service, running, Err(error))
            }
        };
        let mut registry = lock(&self.registry);
        if !registry
            .handles
            .values()
            .any(|lease| Arc::ptr_eq(&lease.service, old))
        {
            return Err(disconnected("本次切换已关闭"));
        }
        for lease in registry
            .handles
            .values_mut()
            .filter(|l| Arc::ptr_eq(&l.service, old))
        {
            lease.service = service.clone();
        }
        registry.managed.push((service.clone(), running));
        Ok((service, result?))
    }
}
