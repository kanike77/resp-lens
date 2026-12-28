// 按页读取值。Hash、Set 使用 Redis 返回的真实游标，调用方无需累加行数。
use super::{browser, App, Result};
use serde::Serialize;
use std::hash::{BuildHasher, RandomState};
use std::sync::LazyLock;
use tauri::State;

// 集合命令返回完整成员，减少单次读取量，避免把整页大值扩成文本和 HEX。
const PAGE: usize = 16;
const TEXT_BYTES: usize = 64 * 1024;
const INLINE_BYTES: usize = 1024;
const MAX_ROW_BYTES: usize = 8 * 1024 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DeferredRow {
    bytes: usize,
    cursor: String,
    stamp: String,
    identity: String,
    loadable: bool,
}

// 仅在当前进程内关联摘要与读取结果。实际写操作仍逐字节比对完整原始值。
fn stamp<T: std::hash::Hash + ?Sized>(value: &T) -> String {
    static HASHER: LazyLock<RandomState> = LazyLock::new(RandomState::new);
    format!("{:016x}", HASHER.hash_one(value))
}

#[derive(Serialize)]
pub struct ValuePage {
    kind: String,
    ttl: i64,
    rows: Vec<Vec<String>>,
    #[serde(rename = "rawRows")]
    raw_rows: Vec<Vec<String>>,
    deferred: Vec<Option<DeferredRow>>,
    more: bool,
    next: String,
}

// 显示文本与提交操作时的精确字节分开，防止二进制成员与同名显示文本混淆。
fn display(bytes: Vec<u8>) -> (String, String) {
    let raw = hex::encode(&bytes);
    let shown = String::from_utf8(bytes).unwrap_or_else(|_| format!("[hex] {raw}"));
    (shown, raw)
}

type Row = Vec<Vec<u8>>;

fn fields(kind: &str, row: Row) -> Vec<(String, String)> {
    row.into_iter().enumerate().map(|(i, bytes)| {
        if (kind == "list" && i == 0) || (kind == "zset" && i == 1) {
            let text = String::from_utf8_lossy(&bytes).into_owned();
            (text.clone(), text)
        } else {
            display(bytes)
        }
    }).collect()
}

fn summary(bytes: &[u8]) -> String {
    let prefix = &bytes[..bytes.len().min(320)];
    let mut text = match std::str::from_utf8(prefix) {
        Ok(s) => s.to_owned(),
        Err(e) if e.error_len().is_none() => String::from_utf8_lossy(&prefix[..e.valid_up_to()]).into_owned(),
        Err(_) => format!("[hex] {}", hex::encode(&prefix[..prefix.len().min(150)])),
    };
    if bytes.len() > prefix.len() { text.push('…'); }
    text
}

#[derive(serde::Deserialize)]
pub struct Detail {
    kind: String,
    stamp: String,
}

#[tauri::command]
pub async fn inspect(
    state: State<'_, App>, profile: String, db: u32, key: String, cursor: String, detail: Option<Detail>,
) -> Result<Option<ValuePage>> {
    let id = browser(profile, db);
    let key = hex::decode(key).map_err(|_| "无效 key 编码")?;
    let offset = cursor.parse::<u64>().map_err(|_| "无效分页游标")?;
    // TYPE 和 TTL 共用一次往返，无需事务权限。
    let (slot, mut connection) = state.session(&id).await?;
    let metadata = redis::pipe().cmd("TYPE").arg(&key).cmd("TTL").arg(&key)
        .query_async(&mut connection).await;
    let (kind, ttl): (String, i64) = state.query_result(&slot, metadata)?;
    // 键确实消失时单独返回空结果，前端不会把网络或权限错误当成键过期。
    if ttl == -2 || kind == "none" { return Ok(None); }

    if detail.as_ref().is_some_and(|d| d.kind != kind || kind == "string") {
        return Err("键类型已变化，请刷新后查看".into());
    }
    // 有序集合和列表按位置重读一行；无序集合按原游标定位，必须匹配同一条记录。
    let end = if detail.is_some() { offset } else { offset.saturating_add(PAGE as u64) };
    let (cells, next): (Vec<Row>, u64) = match kind.as_str() {
        "string" => {
            // 多读一个字节判断下一页；UTF-8 字符跨页时将字符整体放到下一页。
            let remaining = (MAX_ROW_BYTES as u64).saturating_sub(offset);
            if remaining < 4 { return Err("字符串超出 8 MiB 预览范围".into()); }
            let page_bytes = remaining.min(TEXT_BYTES as u64);
            let mut bytes: Vec<u8> = state.query_result(&slot, redis::cmd("GETRANGE")
                .arg(&key).arg(offset).arg(offset + page_bytes).query_async(&mut connection).await)?;
            let more = bytes.len() > page_bytes as usize;
            if more {
                bytes.truncate(page_bytes as usize);
                if let Err(e) = std::str::from_utf8(&bytes) {
                    if e.error_len().is_none() { bytes.truncate(e.valid_up_to()); }
                }
            }
            let next = if more { offset + bytes.len() as u64 } else { 0 };
            (vec![vec![bytes]], next)
        }
        "list" => {
            let mut values: Vec<Vec<u8>> = state.query_result(&slot, redis::cmd("LRANGE")
                .arg(&key).arg(offset).arg(end).query_async(&mut connection).await)?;
            let more = values.len() > PAGE;
            values.truncate(PAGE);
            let rows = values.into_iter().enumerate().map(|(i, value)|
                vec![(offset + i as u64).to_string().into_bytes(), value]).collect();
            (rows, if more { offset + PAGE as u64 } else { 0 })
        }
        "zset" => {
            let mut values: Vec<(Vec<u8>, String)> = state.query_result(&slot, redis::cmd("ZRANGE")
                .arg(&key).arg(offset).arg(end).arg("WITHSCORES").query_async(&mut connection).await)?;
            let more = values.len() > PAGE;
            values.truncate(PAGE);
            let rows = values.into_iter().map(|(member, score)| vec![member, score.into_bytes()]).collect();
            (rows, if more { offset + PAGE as u64 } else { 0 })
        }
        "hash" => {
            let (next, pairs): (u64, Vec<(Vec<u8>, Vec<u8>)>) = state.query_result(&slot,
                redis::cmd("HSCAN").arg(&key).arg(offset).arg("COUNT").arg(PAGE).query_async(&mut connection).await)?;
            (pairs.into_iter().map(|(k, v)| vec![k, v]).collect(), next)
        }
        "set" => {
            let (next, members): (u64, Vec<Vec<u8>>) = state.query_result(&slot,
                redis::cmd("SSCAN").arg(&key).arg(offset).arg("COUNT").arg(PAGE).query_async(&mut connection).await)?;
            (members.into_iter().map(|v| vec![v]).collect(), next)
        }
        _ => return Err(format!("尚未支持查看 {kind} 类型的值").into()),
    };
    let mut rows = Vec::new();
    let mut raw_rows = Vec::new();
    let mut deferred = Vec::new();
    for (i, row) in cells.into_iter().enumerate() {
        // 列表索引和有序集合分数是显示元数据，不占成员内容的读取额度。
        let bytes = match kind.as_str() {
            "list" => row[1].len(),
            "hash" => row[0].len() + row[1].len(),
            _ => row[0].len(),
        };
        if let Some(request) = &detail {
            if stamp(&row) != request.stamp { continue; }
            if bytes > MAX_ROW_BYTES { return Err("单项超过 8 MiB，仅支持摘要".into()); }
        } else if kind != "string" && bytes > INLINE_BYTES {
            let cursor = if kind == "list" || kind == "zset" { offset + i as u64 } else { offset };
            // HSCAN/SSCAN 去重只看字段或成员；短字段与普通行沿用同一字节标识。
            let identity = if kind != "hash" && kind != "set" { String::new() }
                else if row[0].len() <= INLINE_BYTES { hex::encode(&row[0]) }
                else { format!("#{}", stamp(&row[0])) };
            deferred.push(Some(DeferredRow { bytes, cursor: cursor.to_string(),
                stamp: stamp(&row), identity, loadable: bytes <= MAX_ROW_BYTES }));
            rows.push(row.iter().map(|cell| summary(cell)).collect());
            raw_rows.push(Vec::new());
            continue;
        }
        let (text, raw) = fields(&kind, row).into_iter().unzip();
        rows.push(text);
        raw_rows.push(raw);
        deferred.push(None);
        if detail.is_some() { break; }
    }
    if detail.is_some() && rows.is_empty() {
        return Err("成员已变化，请刷新后查看".into());
    }
    let next = if detail.is_some() { 0 } else { next };
    Ok(Some(ValuePage { kind, ttl, rows, raw_rows, deferred, more: next != 0, next: next.to_string() }))
}

// 原始值核对和写入在同一个脚本内完成；复合删除/改名先检查后续写权限。
const CHANGE_VALUE: &str = r#"
local key, kind, action = KEYS[1], ARGV[1], ARGV[2]
local old1, old2, new1, new2 = ARGV[3], ARGV[4], ARGV[5], ARGV[6]
local function fail(message) return redis.error_reply('ERR '..message) end
local function changed() return fail('内容已变化，请刷新后再操作') end
local function may(command, ...)
    return not redis.acl_check_cmd or redis.acl_check_cmd(command, key, ...)
end
if redis.call('TYPE', key).ok ~= kind then return changed() end

if kind == 'string' then
    if redis.call('GET', key) ~= old1 then return changed() end
    redis.call('SET', key, new1, 'KEEPTTL')
elseif kind == 'list' then
    if action == 'add' then
        redis.call('RPUSH', key, new1)
    else
        if redis.call('LINDEX', key, old1) ~= old2 then return changed() end
        if action == 'edit' then
            redis.call('LSET', key, old1, new1)
        elseif old1 == '0' then
            redis.call('LPOP', key)
        elseif tonumber(old1) == redis.call('LLEN', key) - 1 then
            redis.call('RPOP', key)
        else
            -- 仅检查待删位置以前的元素，LREM 只会删除被标记的那个索引。
            local marker = ARGV[7]
            if redis.call('LPOS', key, marker, 'MAXLEN', tonumber(old1)+1) then
                return fail('删除标记与现有成员冲突，请重新操作')
            end
            if not may('LREM', 1, marker) then return fail('缺少 LREM 权限') end
            redis.call('LSET', key, old1, marker)
            local removed = redis.pcall('LREM', key, 1, marker)
            if type(removed) == 'table' and removed.err then
                redis.call('LSET', key, old1, old2)
                return removed
            end
        end
    end
else
    local function read(member)
        if kind == 'hash' then return redis.call('HGET', key, member) end
        if kind == 'zset' then return redis.call('ZSCORE', key, member) end
        return redis.call('SISMEMBER', key, member) == 1
    end
    local function write(member, value)
        if kind == 'hash' then return redis.call('HSET', key, member, value) end
        if kind == 'zset' then return redis.call('ZADD', key, value, member) end
        return redis.call('SADD', key, member)
    end
    local remove = ({hash='HDEL',zset='ZREM',set='SREM'})[kind]
    if action ~= 'add' then
        local value = read(old1)
        if not value or (kind ~= 'set' and value ~= old2) then return changed() end
    end
    if action == 'delete' then
        redis.call(remove, key, old1)
    elseif action == 'edit' and old1 == new1 then
        write(new1, new2)
    else
        if read(new1) then return fail('同名字段或成员已存在') end
        if action == 'edit' then
            if not may(remove, old1) then return fail('缺少 '..remove..' 权限') end
            -- Redis 6 没有 ACL 查询函数；新项已确认不存在，可以用空删除验证权限。
            if not redis.acl_check_cmd then redis.call(remove, key, new1) end
        end
        -- 先写新项再删旧项，集合始终存在，保留原有 TTL。
        write(new1, new2)
        if action == 'edit' then redis.call(remove, key, old1) end
    end
end
return redis.call('TYPE', key).ok == 'none' and 0 or 1
"#;

#[tauri::command]
pub async fn change_value(
    state: State<'_, App>, profile: String, db: u32, key: String, kind: String,
    action: String, original: Vec<String>, entry: Vec<String>,
) -> Result<bool> {
    let (old_width, new_width) = match kind.as_str() {
        "string" if action == "edit" => (1, 1),
        "list" => (2, 1),
        "set" => (1, 1),
        "hash" | "zset" => (2, 2),
        _ => return Err("此类型不支持该操作".into()),
    };
    let widths = match action.as_str() {
        "add" => (0, new_width),
        "edit" => (old_width, new_width),
        "delete" => (old_width, 0),
        _ => return Err("无效的值操作".into()),
    };
    if (original.len(), entry.len()) != widths { return Err("原始行或新值的列数无效".into()); }

    let mut cmd = redis::cmd("EVAL");
    cmd.arg(CHANGE_VALUE).arg(1).arg(hex::decode(key).map_err(|_| "无效 key 编码")?)
        .arg(&kind).arg(&action);
    // 固定两列原始值、两列新文本。索引和分数保留十进制，其他原始单元格从 hex 无损还原。
    for i in 0..2 {
        let raw = original.get(i).map(String::as_str).unwrap_or("");
        if kind == "list" && i == 0 && action != "add" {
            cmd.arg(raw.parse::<u64>().map_err(|_| "无效列表索引")?);
        } else if kind == "zset" && i == 1 {
            cmd.arg(raw);
        } else {
            let bytes = hex::decode(raw).map_err(|_| "原始值编码无效")?;
            if kind == "string" && std::str::from_utf8(&bytes).is_err() {
                return Err("二进制字符串不能作为文本修改".into());
            }
            cmd.arg(bytes);
        }
    }
    cmd.arg(entry.first().map(String::as_str).unwrap_or(""))
        .arg(entry.get(1).map(String::as_str).unwrap_or(""));
    if kind == "list" && action == "delete" {
        cmd.arg(uuid::Uuid::new_v4().as_bytes().as_slice());
    }
    state.write(&browser(profile, db), &cmd).await
}
