use crate::{browser, profiles::Result, App};
use serde::Serialize;
use tauri::State;

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Metrics {
    run_id: Option<String>,
    cpu_seconds: Option<f64>,
    ops_per_second: Option<u64>,
    used_memory: Option<u64>,
    total_keys: Option<u64>,
    connected_clients: Option<u64>,
}

fn parse_info(info: &str) -> Metrics {
    let mut metrics = Metrics::default();
    let (mut system, mut user): (Option<f64>, Option<f64>) = (None, None);
    let mut in_keyspace = false;
    for line in info.lines() {
        if let Some(section) = line.strip_prefix("# ") {
            in_keyspace = section == "Keyspace";
            // Redis 为空时仍会返回 Keyspace 段标题；整个段缺失时保留 None。
            if in_keyspace { metrics.total_keys = Some(0); }
            continue;
        }
        let Some((name, value)) = line.split_once(':') else { continue };
        match name {
            "run_id" if !value.is_empty() => metrics.run_id = Some(value.to_owned()),
            "used_cpu_sys" => system = value.parse().ok(),
            "used_cpu_user" => user = value.parse().ok(),
            "instantaneous_ops_per_sec" => metrics.ops_per_second = value.parse().ok(),
            "used_memory" => metrics.used_memory = value.parse().ok(),
            "connected_clients" => metrics.connected_clients = value.parse().ok(),
            _ if in_keyspace && name.strip_prefix("db").is_some_and(|n| n.parse::<u32>().is_ok()) => {
                let keys = value.split(',').find_map(|field| field.strip_prefix("keys="))
                    .and_then(|n| n.parse().ok());
                metrics.total_keys = metrics.total_keys.zip(keys)
                    .and_then(|(total, count)| total.checked_add(count));
            }
            _ => {}
        }
    }
    metrics.cpu_seconds = system.zip(user).map(|(s, u)| s + u).filter(|n| n.is_finite());
    metrics
}

#[tauri::command]
pub async fn server_metrics(state: State<'_, App>, profile: String) -> Result<Metrics> {
    // 使用默认 INFO 获取同一份快照，不要求服务器支持一次指定多个段。
    let info: String = state.query(&browser(profile, 0), &redis::cmd("INFO")).await?;
    Ok(parse_info(&info))
}
