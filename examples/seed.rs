//! Write a brand new, deterministic legacy database, never open an existing one.
use redb::{Database, TableDefinition};
use serde_json::json;
fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args().skip(1);
    let path = args.next().unwrap();
    let count: usize = args.next().unwrap().parse()?;
    let msgs: usize = args.next().unwrap().parse()?;
    let file = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create_new(true)
        .open(path)?;
    let db = Database::builder().create_file(file)?;
    let tx = db.begin_write()?;
    {
        let mut sessions = tx.open_table(TableDefinition::<&str, &[u8]>::new("sessions"))?;
        let mut messages = tx.open_table(TableDefinition::<&str, &[u8]>::new("messages"))?;
        let mut notes = tx.open_table(TableDefinition::<&str, &[u8]>::new("memories"))?;
        let ts = 1700000000000u64;
        let n = (msgs / 10).max(count).max(3);
        for i in 0..n {
            let sid = format!("s{i:07}");
            let project = if i % 10 == 9 { "B" } else { "A" };
            let time = ts + 10 * i as u64;
            let size = if i < msgs / 10 { 10 } else { 0 };
            let s = json!({"id":sid,"source":"codex","title":format!("session {i}"),"project":project,"started_at":time,"updated_at":time+9,"message_count":size});
            sessions.insert(sid.as_str(), serde_json::to_vec(&s)?.as_slice())?;
            for j in 0..size {
                let id = format!("msg{i}-{j}");
                let token = match (i, j) {
                    (0, 0) => "EADDRINUSE",
                    (0, 1) => "不能回滚",
                    (9, 0) => "forbiddenmarker",
                    _ => "普通记录",
                };
                let m = json!({"id":id,"role":if j%2==0{"user"}else{"assistant"},"content":format!("project snapshot 工程事件 TQ-{} {token}",4317+i*10+j),"session_id":sid,"created_at":time+j as u64});
                messages.insert(
                    format!("{sid}:{:016}:{id}", time + j as u64).as_str(),
                    serde_json::to_vec(&m)?.as_slice(),
                )?;
            }
            if i < count {
                let id = format!("m{i:07}");
                let m = json!({"id":id,"title":format!("存储模块 Component{i}"),"content":format!("worker sync 版本快照 终端 VX-{i}"),"project":project,"source_session_id":sid,"tags":[format!("g{}",i%131)],"kind":"decision","status":"active","created_at":time,"updated_at":time});
                notes.insert(id.as_str(), serde_json::to_vec(&m)?.as_slice())?;
            }
        }
    }
    tx.commit()?;
    Ok(())
}
