// 配置只保存连接元数据。记住的密码存入 macOS 钥匙串，临时密码仅在后端使用。
use serde::{Deserialize, Serialize};
use std::{fs, path::PathBuf, sync::Arc};
use std::os::unix::fs::OpenOptionsExt;
use std::io::Write;
use uuid::Uuid;

pub type Result<T> = std::result::Result<T, String>;
const SERVICE: &str = "app.resplens.desktop.redis";

#[derive(Clone, Serialize, Deserialize)]
pub struct Profile {
    pub id: String,
    pub name: String,
    pub host: String,
    pub port: u16,
    // 旧配置没有此字段，继续使用原来的明文 TCP 连接。
    #[serde(default)]
    pub tls: bool,
    pub username: String,
    pub pattern: String,
    pub separator: String,
    pub connect_ms: u64,
    pub execute_ms: u64,
    // 旧配置中 authenticated 仅表示已保存钥匙串凭据，无需迁移。
    pub authenticated: bool,
    #[serde(default)]
    pub prompt_password: bool,
    // 写配置和向界面返回连接列表时都排除密码，快照只共享同一份内存。
    #[serde(skip)]
    session_password: Option<Arc<str>>,
    // 首次保存的凭据使用连接 ID，修改密码后改用独立的钥匙串条目。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    credential_id: Option<String>,
}

#[derive(Deserialize)]
pub struct Input {
    pub name: String, pub host: String, pub port: u16, pub tls: bool,
    #[serde(default)] pub username: String,
    #[serde(default)] pub password: String,
    pub remember_password: bool,
}

pub struct Profiles {
    path: PathBuf,
    pub rows: Vec<Profile>,
}

fn credential(id: &str) -> Result<keyring::Entry> {
    keyring::Entry::new(SERVICE, id).map_err(|e| e.to_string())
}

fn clean_staged(entry: Option<keyring::Entry>, error: String) -> String {
    if let Some(staged) = entry {
        if let Err(cleanup) = staged.delete_credential() {
            return format!("{error}；未清理未使用的新钥匙串条目：{cleanup}");
        }
    }
    error
}

impl Profile {
    // 测试与新建使用同一份地址、认证方式和超时配置。构造时不访问钥匙串或磁盘。
    pub fn from_input(data: Input) -> (Self, String) {
        let temporary = !data.remember_password && !data.password.is_empty();
        let profile = Self { id: Uuid::new_v4().to_string(), name: data.name.trim().into(),
            host: data.host.trim().into(), port: data.port, tls: data.tls, username: data.username, pattern: "*".into(),
            separator: ":".into(), connect_ms: 5000, execute_ms: 10000,
            authenticated: data.remember_password && !data.password.is_empty(), credential_id: None,
            prompt_password: temporary, session_password: temporary.then(|| Arc::from(data.password.as_str())) };
        (profile, data.password)
    }

    fn credential_id(&self) -> &str { self.credential_id.as_deref().unwrap_or(&self.id) }

    fn same_target(&self, host: &str, port: u16, tls: bool, username: &str) -> bool {
        self.host == host && self.port == port && self.tls == tls && self.username == username
    }

    fn matches_address(&self, other: &Self) -> bool {
        self.name == other.name && self.same_target(&other.host, other.port, other.tls, &other.username)
    }

    fn validate_address(&self, has_password: bool) -> Result<()> {
        if self.name.is_empty() { return Err("请输入连接名称".into()); }
        self.validate_target(has_password)
    }

    pub fn validate_target(&self, has_password: bool) -> Result<()> {
        if self.host.trim().is_empty() || self.port == 0 {
            return Err("连接地址或端口无效".into());
        }
        // 主机名按明文保存。拒绝 URI、用户信息和查询参数，保留 IPv6 地址中的冒号。
        if self.host.contains(['/', '@', '?', '#']) {
            return Err("主机仅支持主机名或 IP 地址，请单独填写用户名和密码。".into());
        }
        // Redis 客户端在没有密码时会跳过 AUTH，不能静默改用默认账号。
        if !self.username.is_empty() && !has_password {
            return Err("指定用户名后需要密码。免密连接请清空用户名。".into());
        }
        Ok(())
    }

    pub fn password(&self) -> Result<Option<String>> {
        if self.prompt_password {
            let password = self.session_password.as_deref().ok_or("请输入连接密码")?;
            return Ok(Some(password.to_owned()));
        }
        if !self.authenticated { return Ok(None); }
        credential(self.credential_id())?.get_password().map(Some).map_err(|e| e.to_string())
    }
}

impl Profiles {
    pub fn load(path: PathBuf) -> Result<Self> {
        let rows = match fs::read(&path) {
            Ok(data) => serde_json::from_slice(&data).map_err(|_| "连接配置无法解析".to_string())?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Vec::new(),
            Err(e) => return Err(e.to_string()),
        };
        Ok(Self {path, rows})
    }

    fn persist(&self, rows: &[Profile]) -> Result<()> {
        let dir = self.path.parent().ok_or("配置路径无效")?;
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        let tmp = dir.join(format!(".{}.tmp", Uuid::new_v4()));
        let result = (|| -> std::io::Result<()> {
            let mut file = fs::OpenOptions::new().create_new(true).write(true).mode(0o600).open(&tmp)?;
            file.write_all(&serde_json::to_vec_pretty(rows)?)?;
            file.sync_all()?;
            fs::rename(&tmp, &self.path)
        })();
        if result.is_err() { let _ = fs::remove_file(tmp); }
        result.map_err(|e| e.to_string())
    }

    fn insert(&mut self, profile: Profile, password: &str) -> Result<bool> {
        profile.validate_address(!password.is_empty())?;
        if self.rows.iter().any(|p| p.matches_address(&profile)) { return Ok(false); }
        let mut rows = self.rows.clone();
        rows.push(profile.clone());
        let staged = if profile.authenticated {
            let entry = credential(profile.credential_id())?;
            entry.set_password(password).map_err(|e| e.to_string())?;
            Some(entry)
        } else { None };
        self.commit(rows, None, staged)?;
        Ok(true)
    }

    pub fn add(&mut self, data: Input) -> Result<bool> {
        let (profile, password) = Profile::from_input(data);
        self.insert(profile, &password)
    }

    pub fn prepare_session(&mut self, id: &str, host: &str, port: u16, tls: bool, username: &str,
                           password: Option<String>) -> Result<bool> {
        let profile = self.rows.iter_mut().find(|p| p.id == id).ok_or("连接不存在")?;
        if !profile.prompt_password || !profile.same_target(host, port, tls, username) {
            return Err("连接配置已更改，请重新打开连接".into());
        }
        if let Some(value) = password {
            if value.is_empty() { return Err("请输入连接密码".into()); }
            profile.session_password = Some(Arc::from(value));
        }
        Ok(profile.session_password.is_some())
    }

    pub fn forget_session(&mut self, id: &str) {
        if let Some(profile) = self.rows.iter_mut().find(|p| p.id == id) {
            profile.session_password = None;
        }
    }

    pub fn update(&mut self, id: &str, data: Input, clear_password: bool) -> Result<Profile> {
        if clear_password && !data.password.is_empty() {
            return Err("清除密码时请留空新密码".into());
        }
        let index = self.rows.iter().position(|p| p.id == id).ok_or("连接不存在")?;
        let previous = &self.rows[index];
        let mut profile = previous.clone();
        profile.name = data.name.trim().to_owned();
        profile.host = data.host.trim().to_owned();
        profile.port = data.port;
        profile.tls = data.tls;
        profile.username = data.username;
        let entered = !data.password.is_empty();
        let protected = previous.authenticated || previous.prompt_password;
        profile.validate_address(entered || (protected && !clear_password))?;
        if self.rows.iter().any(|p| p.id != id && p.matches_address(&profile)) {
            return Err("同名连接已存在".into());
        }

        // 切换传输方式也要重新确认凭据，避免把 TLS 连接的密码直接用于明文 TCP。
        if protected && !clear_password && !entered {
            if !previous.same_target(&profile.host, profile.port, profile.tls, &profile.username) {
                return Err("连接地址、传输方式或用户名已更改，请重新输入密码或选择无需密码".into());
            }
            if previous.prompt_password && data.remember_password {
                return Err("请输入要存入钥匙串的密码".into());
            }
        }
        let replace = clear_password || entered || (previous.authenticated && !data.remember_password);
        let old_entry = if replace && previous.authenticated {
            Some(credential(previous.credential_id())?)
        } else { None };

        // 新密码先写到独立位置，保存配置期间原配置和原密码都可继续使用。
        let mut staged = None;
        if entered && data.remember_password {
            let version = Uuid::new_v4().to_string();
            let entry = credential(&version)?;
            entry.set_password(&data.password).map_err(|e| e.to_string())?;
            profile.authenticated = true;
            profile.credential_id = Some(version);
            profile.prompt_password = false;
            profile.session_password = None;
            staged = Some(entry);
        } else if replace {
            profile.authenticated = false;
            profile.credential_id = None;
            profile.prompt_password = !clear_password;
            profile.session_password = entered.then(|| Arc::from(data.password));
        }
        let mut rows = self.rows.clone();
        rows[index] = profile.clone();
        self.commit(rows, old_entry, staged)?;
        Ok(profile)
    }

    pub fn delete(&mut self, id: &str) -> Result<()> {
        let index = self.rows.iter().position(|p| p.id == id).ok_or("连接不存在")?;
        let mut rows = self.rows.clone();
        let profile = rows.remove(index);
        let old_entry = if profile.authenticated {
            Some(credential(profile.credential_id())?)
        } else { None };
        self.commit(rows, old_entry, None)
    }

    // 先切换配置引用，再清理旧凭据。失败时始终保留配置当前引用的凭据。
    fn commit(&mut self, rows: Vec<Profile>, old_entry: Option<keyring::Entry>,
              staged: Option<keyring::Entry>) -> Result<()> {
        if let Err(error) = self.persist(&rows) {
            return Err(clean_staged(staged, error));
        }

        if let Some(old) = old_entry {
            match old.delete_credential() {
                Ok(()) | Err(keyring::Error::NoEntry) => {}
                Err(error) => {
                    // 删除旧凭据失败时回退配置，再清理尚未使用的新凭据。
                    if let Err(rollback) = self.persist(&self.rows) {
                        self.rows = rows;
                        return Err(format!("新配置已保存；旧钥匙串条目未删除：{error}；恢复旧配置失败：{rollback}"));
                    }
                    return Err(clean_staged(staged, format!("旧钥匙串条目未删除，配置已恢复：{error}")));
                }
            }
        }
        self.rows = rows;
        Ok(())
    }
}
