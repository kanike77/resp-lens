// 连接元数据保存在应用配置目录，密码单独存入本应用的 macOS 钥匙串条目。
use serde::{Deserialize, Serialize};
use std::{fs, path::PathBuf};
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
    pub username: String,
    pub pattern: String,
    pub separator: String,
    pub connect_ms: u64,
    pub execute_ms: u64,
    pub authenticated: bool,
    // 首次保存的凭据使用连接 ID，修改密码后改用独立的钥匙串条目。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    credential_id: Option<String>,
}

#[derive(Deserialize)]
pub struct Input {
    pub name: String, pub host: String, pub port: u16,
    #[serde(default)] pub username: String,
    #[serde(default)] pub password: String,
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
    fn credential_id(&self) -> &str { self.credential_id.as_deref().unwrap_or(&self.id) }

    fn matches_address(&self, other: &Self) -> bool {
        self.name == other.name && self.host == other.host && self.port == other.port
            && self.username == other.username
    }

    fn validate_address(&self) -> Result<()> {
        if self.name.trim().is_empty() || self.host.trim().is_empty() || self.port == 0 {
            return Err("连接名称、地址或端口无效".into());
        }
        Ok(())
    }

    pub fn password(&self) -> Result<Option<String>> {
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
        profile.validate_address()?;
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
        self.insert(Profile { id: Uuid::new_v4().to_string(), name: data.name.trim().into(),
            host: data.host.trim().into(), port: data.port, username: data.username, pattern: "*".into(),
            separator: ":".into(), connect_ms: 5000, execute_ms: 10000,
            authenticated: !data.password.is_empty(), credential_id: None }, &data.password)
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
        profile.username = data.username;
        profile.validate_address()?;
        if self.rows.iter().any(|p| p.id != id && p.matches_address(&profile)) {
            return Err("同名连接已存在".into());
        }

        let change_password = clear_password || !data.password.is_empty();
        let old_entry = if change_password && previous.authenticated {
            Some(credential(previous.credential_id())?)
        } else { None };

        // 新密码先写到独立位置，保存配置期间原配置和原密码都可继续使用。
        let mut staged = None;
        if !data.password.is_empty() {
            let version = Uuid::new_v4().to_string();
            let entry = credential(&version)?;
            entry.set_password(&data.password).map_err(|e| e.to_string())?;
            profile.authenticated = true;
            profile.credential_id = Some(version);
            staged = Some(entry);
        } else if clear_password {
            profile.authenticated = false;
            profile.credential_id = None;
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
