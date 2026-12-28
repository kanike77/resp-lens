// 浏览和数据操作按连接和逻辑 DB 隔离。
mod profiles;
mod editor;
mod metrics;
use profiles::{Input, Profile, Profiles};
use redis::{aio::MultiplexedConnection, AsyncConnectionConfig, Client, ConnectionAddr, ConnectionInfo, RedisConnectionInfo};
use std::{collections::VecDeque, sync::{Arc, Mutex}, time::Duration};
use tauri::{Manager, State};
use tokio::sync::OnceCell;

#[derive(Clone, PartialEq)]
struct SessionId { profile: String, db: u32 }
type Slot = Arc<OnceCell<MultiplexedConnection>>;

type Result<T> = std::result::Result<T, RequestError>;

// 让界面按错误类别更新连接状态，避免依赖不同系统的错误文案。
#[derive(serde::Serialize)]
struct RequestError {
    kind: &'static str,
    message: String,
    uncertain: bool,
}

impl From<String> for RequestError {
    fn from(message: String) -> Self { Self { kind: "other", message, uncertain: false } }
}
impl From<&str> for RequestError {
    fn from(message: &str) -> Self { message.to_owned().into() }
}
impl From<redis::RedisError> for RequestError {
    fn from(error: redis::RedisError) -> Self {
        let kind = if error.is_io_error() { "transport" }
            else if error.kind() == redis::ErrorKind::AuthenticationFailed ||
                matches!(error.code(), Some("NOAUTH" | "WRONGPASS")) { "auth" }
            else if error.code() == Some("NOPERM") { "permission" }
            else { "other" };
        let message = if kind == "auth" { "认证失败，请检查用户名和密码".to_owned() }
            else { error.to_string() };
        Self { kind, message, uncertain: false }
    }
}

struct App {
    profiles: Mutex<Profiles>,
    sessions: Mutex<VecDeque<(SessionId, Slot)>>,
}

async fn open_connection(profile: Profile, db: u32, password: Option<String>) -> Result<MultiplexedConnection> {
    // 旧配置也必须满足认证规则，避免未经过新建表单的连接省略 AUTH。
    profile.validate_target(password.as_deref().is_some_and(|p| !p.is_empty()))?;
    let info = ConnectionInfo {
        // 使用 macOS 的信任设置校验服务端证书和主机名，握手失败时不回退到明文。
        addr: if profile.tls {
            ConnectionAddr::TcpTls {
                host: profile.host, port: profile.port, insecure: false, tls_params: None,
            }
        } else {
            ConnectionAddr::Tcp(profile.host, profile.port)
        },
        redis: RedisConnectionInfo {
            db: i64::from(db), username: Some(profile.username).filter(|v| !v.is_empty()),
            password, ..Default::default()
        },
    };
    let config = AsyncConnectionConfig::new()
        .set_connection_timeout(Duration::from_millis(profile.connect_ms.max(1)))
        .set_response_timeout(Duration::from_millis(profile.execute_ms.max(1)));
    Client::open(info)?
        .get_multiplexed_async_connection_with_config(&config).await.map_err(|e| {
            if profile.tls && e.is_io_error() {
                let message = if e.is_timeout() {
                    "TLS 连接超时，请检查地址、端口和 TLS 设置".to_owned()
                } else if let Some(reason) = e.detail() {
                    format!("TLS 握手失败，请检查证书和主机名。{reason}")
                } else {
                    format!("TLS 连接失败：{e}")
                };
                RequestError { kind: "transport", message, uncertain: false }
            } else { e.into() }
        })
}

// 仅用表单参数建立短连接，PING 完成后释放，不进入现有连接池。
#[tauri::command]
async fn test_connection(data: Input) -> Result<()> {
    let (profile, password) = Profile::from_input(data);
    let password = (!password.is_empty()).then_some(password);
    let mut conn = open_connection(profile, 0, password).await?;
    match redis::cmd("PING").query_async::<String>(&mut conn).await {
        Ok(reply) if reply == "PONG" => Ok(()),
        Ok(_) => Err("未收到有效的 Redis PONG 响应".into()),
        Err(e) if e.code() == Some("NOPERM") => Err("服务端已响应，但当前账号无 PING 权限，无法完成测试。".into()),
        Err(e) if e.code() == Some("NOAUTH") => Err("服务端要求认证，请输入密码。".into()),
        Err(e) => Err(e.into()),
    }
}

impl App {
    fn slot(&self, id: &SessionId) -> Result<Slot> {
        let mut pool = self.sessions.lock().map_err(|_| "连接状态不可用")?;
        if let Some(index) = pool.iter().position(|(k, _)| k == id) {
            let item = pool.remove(index).unwrap();
            let slot = item.1.clone();
            pool.push_back(item);
            return Ok(slot);
        }
        let slot = Arc::new(OnceCell::new());
        while pool.len() >= 24 { pool.pop_front(); }
        pool.push_back((id.clone(), slot.clone()));
        Ok(slot)
    }

    async fn session(&self, id: &SessionId) -> Result<(Slot, MultiplexedConnection)> {
        let slot = self.slot(id)?;
        let connection = slot.get_or_try_init(|| async {
            let profile = self.profiles.lock().map_err(|_| "配置不可用")?.rows.iter()
                .find(|p| p.id == id.profile).cloned().ok_or("连接不存在")?;
            // 地址和凭据取自同一份快照，仅访问钥匙串时需要阻塞线程。
            let password = if profile.authenticated {
                let password_profile = profile.clone();
                tauri::async_runtime::spawn_blocking(move || password_profile.password())
                    .await.map_err(|e| e.to_string())??
            } else {
                profile.password()?
            };
            open_connection(profile, id.db, password).await
        }).await?;
        let connection = connection.clone();
        Ok((slot, connection))
    }

    async fn query<T: redis::FromRedisValue>(&self, id: &SessionId, cmd: &redis::Cmd) -> Result<T> {
        let (slot, mut conn) = self.session(id).await?;
        self.query_result(&slot, cmd.query_async(&mut conn).await)
    }

    async fn write<T: redis::FromRedisValue>(&self, id: &SessionId, cmd: &redis::Cmd) -> Result<T> {
        // 建连失败时命令尚未发送。只有发起写操作后失去响应才需要核对，禁止自动重放。
        let (slot, mut conn) = self.session(id).await?;
        self.query_result(&slot, cmd.query_async(&mut conn).await).map_err(|mut err| {
            err.uncertain = err.kind == "transport";
            err
        })
    }

    fn query_result<T>(&self, slot: &Slot, result: redis::RedisResult<T>) -> Result<T> {
        if let Err(e) = &result {
            if e.is_io_error() {
                self.sessions.lock().map_err(|_| "连接状态不可用")?.retain(|(_,entry)| !Arc::ptr_eq(entry, slot));
            }
        }
        result.map_err(RequestError::from)
    }

    fn close_sessions(&self, profile: &str) -> profiles::Result<()> {
        self.sessions.lock().map_err(|_| "连接状态不可用")?.retain(|(id,_)| id.profile != profile);
        Ok(())
    }

    fn disconnect(&self, profile: &str) -> profiles::Result<()> {
        let mut profiles = self.profiles.lock().map_err(|_| "配置不可用")?;
        profiles.forget_session(profile);
        self.close_sessions(profile)
    }
}

fn browser(profile: String, db: u32) -> SessionId { SessionId {profile, db} }

#[tauri::command]
fn profiles(state: State<'_,App>) -> profiles::Result<Vec<Profile>> {
    Ok(state.profiles.lock().map_err(|_| "配置不可用")?.rows.clone())
}
#[tauri::command]
async fn add_profile(app: tauri::AppHandle, data: Input) -> profiles::Result<bool> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<App>().profiles.lock().map_err(|_| "配置不可用")?.add(data)
    }).await.map_err(|e| e.to_string())?
}
#[tauri::command]
fn disconnect(state: State<'_,App>, profile: String) -> profiles::Result<()> {
    state.disconnect(&profile)
}

#[tauri::command]
async fn connect_temporary(state: State<'_,App>, profile: String, host: String, port: u16, tls: bool,
                           username: String, password: Option<String>) -> Result<bool> {
    let ready = state.profiles.lock().map_err(|_| "配置不可用")?
        .prepare_session(&profile, &host, port, tls, &username, password)?;
    if !ready { return Ok(false); }
    // 先建立一次连接，避免数据库列表和计数请求各尝试一次错误密码。
    if let Err(error) = state.session(&browser(profile.clone(), 0)).await {
        state.disconnect(&profile)?;
        return Err(error);
    }
    Ok(true)
}

#[tauri::command]
async fn update_profile(app: tauri::AppHandle, profile: String, data: Input, clear_password: bool) -> profiles::Result<Profile> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<App>();
        let mut profiles = state.profiles.lock().map_err(|_| "配置不可用")?;
        let updated = profiles.update(&profile, data, clear_password);
        // 保存过程中已发出的只读请求使用原连接，下次展开时才建立新会话。
        state.close_sessions(&profile)?;
        updated
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn delete_profile(app: tauri::AppHandle, profile: String) -> profiles::Result<()> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<App>();
        let mut profiles = state.profiles.lock().map_err(|_| "配置不可用")?;
        let deleted = profiles.delete(&profile);
        state.close_sessions(&profile)?;
        deleted
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn clear_db(state: State<'_,App>, profile: String, db: u32) -> Result<()> {
    // 每条物理连接在建立时选定 DB，清空仅作用于该 DB。
    state.write(&browser(profile,db), &redis::cmd("FLUSHDB")).await
}

#[tauri::command]
async fn create_key(
    state: State<'_,App>, profile: String, db: u32, key: String, kind: String,
    value: String, field: String, score: String,
) -> Result<()> {
    // 在目标 DB 内原子检查并写入，两个客户端同时新建同名 key 时只有一个成功。
    const CREATE: &str = r#"
        if redis.call('EXISTS', KEYS[1]) == 1 then return 0 end
        redis.call(ARGV[1], KEYS[1], unpack(ARGV, 2))
        return 1
    "#;
    let mut cmd = redis::cmd("EVAL");
    cmd.arg(CREATE).arg(1).arg(key);
    match kind.as_str() {
        "string" => cmd.arg("SET"),
        "list" => cmd.arg("RPUSH"),
        "set" => cmd.arg("SADD"),
        "hash" => cmd.arg("HSET").arg(field),
        "zset" => cmd.arg("ZADD").arg(score),
        _ => return Err("不支持新建此类型的 key".into()),
    };
    let created: u64 = state.write(&browser(profile, db), cmd.arg(value)).await?;
    if created == 0 { return Err("同名 key 已存在".into()); }
    Ok(())
}

#[tauri::command]
async fn rename_key(state: State<'_,App>, profile: String, db: u32, key: String, name: String) -> Result<()> {
    let old = hex::decode(key).map_err(|_| "无效 key 编码")?;
    let renamed: bool = state.write(&browser(profile, db), redis::cmd("RENAMENX").arg(old).arg(name)).await?;
    if !renamed { return Err("同名 key 已存在".into()); }
    Ok(())
}

#[tauri::command]
fn set_appearance(app: tauri::AppHandle, theme: Option<tauri::Theme>) {
    app.set_theme(theme);
}

#[tauri::command]
async fn set_ttl(state: State<'_,App>, profile: String, db: u32, key: String, seconds: i64) -> Result<()> {
    let bytes = hex::decode(key).map_err(|_| "无效 key 编码")?;
    let id = browser(profile, db);
    let exists: bool = match seconds {
        -1 => {
            // PERSIST 返回 0 既可能是永久键，也可能是键已过期，两步在同一脚本内判定。
            const PERSIST: &str = "if redis.call('PERSIST', KEYS[1]) == 1 then return 1 end return redis.call('EXISTS', KEYS[1])";
            state.write(&id, redis::cmd("EVAL").arg(PERSIST).arg(1).arg(bytes)).await?
        }
        1.. => state.write(&id, redis::cmd("EXPIRE").arg(bytes).arg(seconds)).await?,
        _ => return Err("TTL 仅接受正整数秒或 -1（永久）".into()),
    };
    if !exists { return Err("该 key 已删除或过期".into()); }
    Ok(())
}

#[tauri::command]
async fn delete_key(state: State<'_,App>, profile: String, db: u32, key: String) -> Result<u64> {
    let bytes = hex::decode(key).map_err(|_| "无效 key 编码")?;
    state.write(&browser(profile,db), redis::cmd("DEL").arg(bytes)).await
}

#[tauri::command]
async fn databases(state: State<'_,App>, profile: String) -> Result<Option<u32>> {
    let id = browser(profile,0);
    // CONFIG 被 ACL 禁用时，前端仍可通过 INFO 发现非空数据库。
    let (slot, mut conn) = state.session(&id).await?;
    let result = redis::cmd("CONFIG").arg("GET").arg("databases")
        .query_async::<Vec<String>>(&mut conn).await;
    match result {
        Ok(items) => Ok(items.get(1).and_then(|s| s.parse().ok())),
        Err(e) if matches!(e.code(), Some("NOPERM" | "ERR")) => Ok(None),
        Err(e) => state.query_result(&slot, Err(e)),
    }
}
#[tauri::command]
async fn counts(state: State<'_,App>, profile: String) -> Result<Vec<(u32,u64)>> {
    let info: String = state.query(&browser(profile,0), redis::cmd("INFO").arg("keyspace")).await?;
    Ok(info.lines().filter_map(|line| {
        let (db, body) = line.strip_prefix("db")?.split_once(':')?;
        let count = body.split(',').find_map(|part| part.strip_prefix("keys="))?;
        Some((db.parse().ok()?, count.parse().ok()?))
    }).collect())
}
#[tauri::command]
async fn scan(state: State<'_,App>, profile: String, db: u32, cursor: String, pattern: String, count: u32) -> Result<(String,Vec<String>)> {
    let mut cmd = redis::cmd("SCAN");
    cmd.arg(cursor.parse::<u64>().map_err(|_| "无效游标")?);
    if pattern != "*" && !pattern.is_empty() { cmd.arg("MATCH").arg(pattern); }
    // 首屏和后续批次的扫描量由当前浏览或搜索任务按响应耗时调整。
    cmd.arg("COUNT").arg(count);
    let (next, keys): (u64,Vec<Vec<u8>>) = state.query(&browser(profile,db), &cmd).await?;
    Ok((next.to_string(), keys.into_iter().map(hex::encode).collect()))
}

#[tauri::command]
async fn key_types(state: State<'_,App>, profile: String, db: u32, keys: Vec<String>) -> Result<Vec<String>> {
    if keys.is_empty() { return Ok(Vec::new()); }
    // 用一次网络往返查询本批 key 的类型，返回顺序与界面的请求顺序相同。
    let mut pipeline = redis::pipe();
    for key in keys {
        pipeline.cmd("TYPE").arg(hex::decode(key).map_err(|_| "无效 key 编码")?);
    }
    let (slot, mut conn) = state.session(&browser(profile, db)).await?;
    state.query_result(&slot, pipeline.query_async(&mut conn).await)
}

#[tauri::command]
async fn key_size(state: State<'_, App>, profile: String, db: u32, key: String, kind: String) -> Result<u64> {
    // 详情区展示集合总数，与当前已经加载的页数无关。
    let command = match kind.as_str() {
        "list" => "LLEN",
        "set" => "SCARD",
        "hash" => "HLEN",
        "zset" => "ZCARD",
        _ => return Err("该类型没有集合元素数".into()),
    };
    let bytes = hex::decode(key).map_err(|_| "无效 key 编码")?;
    state.query(&browser(profile, db), redis::cmd(command).arg(bytes)).await
}

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            let path = app.path().app_config_dir()?.join("profiles.json");
            let profiles = Profiles::load(path).map_err(std::io::Error::other)?;
            app.manage(App {profiles: Mutex::new(profiles), sessions: Mutex::new(VecDeque::new())});
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![profiles,test_connection,add_profile,update_profile,delete_profile,disconnect,connect_temporary,clear_db,create_key,rename_key,set_ttl,delete_key,databases,counts,scan,key_types,key_size,editor::inspect,editor::change_value,set_appearance,metrics::server_metrics])
        .run(tauri::generate_context!()).expect("启动 RESP Lens 失败");
}
