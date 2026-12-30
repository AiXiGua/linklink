use super::*;
use crate::model::now_ms;
use redb::ReadableTableMetadata;
use std::time::Instant;

pub(super) const QUEUE_PROGRESS: TableDefinition<&str, &[u8]> =
    TableDefinition::new("queue_progress");

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct QueueCounters {
    pub done: usize,
    pub failed: usize,
    pub last_error: Option<String>,
}

#[derive(Default)]
pub(super) struct QueueRuntime {
    in_flight: Option<(String, Instant)>,
    avg_ms: Option<f64>,
    pub sequence: u64,
    // Some(false): an import started but has not enqueued anything yet.
    // Some(true): the current import already belongs to this progress batch.
    import_batch: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
pub struct QueueProgress {
    pub total: usize,
    pub done: usize,
    pub failed: usize,
    pub processed: usize,
    pub remaining: usize,
    pub in_flight: usize,
    pub retrying: usize,
    pub current_session_id: Option<String>,
    pub last_error: Option<String>,
    pub status: String,
    pub eta_seconds: Option<u64>,
}

fn err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

fn read_counters(v: Option<redb::AccessGuard<'_, &'static [u8]>>) -> Result<QueueCounters, String> {
    match v {
        Some(v) => serde_json::from_slice(v.value()).map_err(err),
        None => Ok(QueueCounters::default()),
    }
}

fn write_counters(
    table: &mut redb::Table<'_, &'static str, &'static [u8]>,
    counters: &QueueCounters,
) -> Result<(), String> {
    let bytes = serde_json::to_vec(counters).map_err(err)?;
    table.insert("progress", bytes.as_slice()).map_err(err)?;
    Ok(())
}

pub(super) fn migrate_progress(tx: &redb::WriteTransaction) -> Result<(), String> {
    let mut progress = tx.open_table(QUEUE_PROGRESS).map_err(err)?;
    let exists = progress.get("progress").map_err(err)?.is_some();
    if !exists {
        let pending = tx.open_table(PENDING_JOBS).map_err(err)?;
        let sessions = tx.open_table(SESSIONS).map_err(err)?;
        let mut counters = QueueCounters::default();
        for item in sessions.iter().map_err(err)? {
            let (key, _) = item.map_err(err)?;
            if pending.get(key.value()).map_err(err)?.is_none() {
                counters.done += 1;
            }
        }
        write_counters(&mut progress, &counters)?;
    }
    Ok(())
}

pub enum JobResult<'a> {
    Success,
    Retry { job: &'a PendingJob, error: &'a str },
    Failed { error: &'a str },
}

impl Store {
    /// Add a newly enqueued job. Updates to the same pending session are coalesced.
    pub fn upsert_pending_job(&self, job: &PendingJob) -> Result<(), String> {
        let mut rt = self.queue_runtime.lock().unwrap();
        let tx = self.db.begin_write().map_err(err)?;
        {
            let mut pending = tx.open_table(PENDING_JOBS).map_err(err)?;
            let mut progress = tx.open_table(QUEUE_PROGRESS).map_err(err)?;
            let existing = pending
                .get(job.session_id.as_str())
                .map_err(err)?
                .and_then(|v| serde_json::from_slice::<PendingJob>(v.value()).ok());
            let mut counters = read_counters(progress.get("progress").map_err(err)?)?;
            if existing.is_none() {
                if pending.is_empty().map_err(err)? && rt.import_batch != Some(true) {
                    counters = QueueCounters::default();
                }
            }
            if rt.import_batch.is_some() {
                rt.import_batch = Some(true);
            }
            rt.sequence += 1;
            let stored = PendingJob {
                revision: rt.sequence,
                ..job.clone()
            };
            let bytes = serde_json::to_vec(&stored).map_err(err)?;
            pending
                .insert(job.session_id.as_str(), bytes.as_slice())
                .map_err(err)?;
            write_counters(&mut progress, &counters)?;
        }
        tx.commit().map_err(err)?;
        Ok(())
    }

    /// Update scheduling only if the job still exists and has not been re-enqueued.
    pub fn reschedule_pending_job(
        &self,
        original: &PendingJob,
        updated: &PendingJob,
    ) -> Result<(), String> {
        let _rt = self.queue_runtime.lock().unwrap();
        let tx = self.db.begin_write().map_err(err)?;
        {
            let mut pending = tx.open_table(PENDING_JOBS).map_err(err)?;
            let current = pending
                .get(original.session_id.as_str())
                .map_err(err)?
                .and_then(|v| serde_json::from_slice::<PendingJob>(v.value()).ok());
            if !matches!(current, Some(ref c) if c.revision == original.revision) {
                return Ok(());
            }
            let stored = PendingJob {
                revision: original.revision,
                ..updated.clone()
            };
            let bytes = serde_json::to_vec(&stored).map_err(err)?;
            pending
                .insert(original.session_id.as_str(), bytes.as_slice())
                .map_err(err)?;
        }
        tx.commit().map_err(err)
    }

    pub fn get_pending_job(&self, session_id: &str) -> Result<Option<PendingJob>, String> {
        let tx = self.db.begin_read().map_err(err)?;
        let table = tx.open_table(PENDING_JOBS).map_err(err)?;
        match table.get(session_id).map_err(err)? {
            Some(v) => Ok(Some(serde_json::from_slice(v.value()).map_err(err)?)),
            None => Ok(None),
        }
    }

    pub fn begin_pending_job(&self, session_id: &str) -> Result<Option<PendingJob>, String> {
        let mut rt = self.queue_runtime.lock().unwrap();
        let job = self.get_pending_job(session_id)?;
        if job.is_some() {
            rt.in_flight = Some((session_id.to_string(), Instant::now()));
        }
        Ok(job)
    }

    pub fn finish_pending_job(
        &self,
        job: &PendingJob,
        result: JobResult<'_>,
    ) -> Result<(), String> {
        let mut rt = self.queue_runtime.lock().unwrap();
        let elapsed = rt
            .in_flight
            .take()
            .map(|(_, start)| start.elapsed().as_millis() as f64);
        let tx = self.db.begin_write().map_err(err)?;
        let mut completed = false;
        {
            let mut pending = tx.open_table(PENDING_JOBS).map_err(err)?;
            let mut progress = tx.open_table(QUEUE_PROGRESS).map_err(err)?;
            let current = pending
                .get(job.session_id.as_str())
                .map_err(err)?
                .and_then(|v| serde_json::from_slice::<PendingJob>(v.value()).ok());
            let mut counters = read_counters(progress.get("progress").map_err(err)?)?;
            if matches!(current, Some(ref c) if c.revision == job.revision) {
                match result {
                    JobResult::Success => {
                        pending.remove(job.session_id.as_str()).map_err(err)?;
                        counters.done += 1;
                        completed = true;
                    }
                    JobResult::Retry { job: updated, error } => {
                        let stored = PendingJob {
                            revision: job.revision,
                            last_error: Some(error.to_string()),
                            ..updated.clone()
                        };
                        let bytes = serde_json::to_vec(&stored).map_err(err)?;
                        pending
                            .insert(job.session_id.as_str(), bytes.as_slice())
                            .map_err(err)?;
                        counters.last_error = Some(error.to_string());
                    }
                    JobResult::Failed { error } => {
                        pending.remove(job.session_id.as_str()).map_err(err)?;
                        counters.failed += 1;
                        counters.last_error = Some(error.to_string());
                    }
                }
                write_counters(&mut progress, &counters)?;
            }
        }
        tx.commit().map_err(err)?;
        if completed {
            if let Some(ms) = elapsed.filter(|ms| *ms >= 50.0) {
                rt.avg_ms = Some(match rt.avg_ms {
                    Some(prev) => prev * 0.7 + ms * 0.3,
                    None => ms,
                });
            }
        }
        Ok(())
    }

    pub fn clear_in_flight(&self) {
        self.queue_runtime.lock().unwrap().in_flight = None;
    }

    pub fn queue_progress(&self, configured: bool) -> Result<QueueProgress, String> {
        let rt = self.queue_runtime.lock().unwrap();
        let tx = self.db.begin_read().map_err(err)?;
        let progress = tx.open_table(QUEUE_PROGRESS).map_err(err)?;
        let counters = read_counters(progress.get("progress").map_err(err)?)?;
        let pending_table = tx.open_table(PENDING_JOBS).map_err(err)?;
        let mut pending = Vec::new();
        for item in pending_table.iter().map_err(err)? {
            let (_, v) = item.map_err(err)?;
            if let Ok(j) = serde_json::from_slice::<PendingJob>(v.value()) {
                pending.push(j);
            }
        }
        let remaining = pending.len();
        let processed = counters.done + counters.failed;
        let retrying = pending.iter().filter(|j| j.attempts > 0).count();
        let current_session_id = rt.in_flight.as_ref().map(|(id, _)| id.clone());
        let in_flight = usize::from(current_session_id.is_some());
        let now = now_ms();

        let status = if remaining == 0 {
            if counters.failed > 0 {
                "failed"
            } else if processed > 0 {
                "completed"
            } else {
                "idle"
            }
        } else if !configured {
            "unconfigured"
        } else if in_flight == 0
            && pending
                .iter()
                .all(|j| j.attempts > 0 && j.next_run_at > now)
        {
            "retrying"
        } else {
            "running"
        };

        let eta_seconds = if remaining > 0 && configured {
            let last_scheduled = pending
                .iter()
                .filter(|j| j.attempts == 0)
                .map(|j| (j.next_run_at - now).max(0))
                .max()
                .unwrap_or(0) as f64;
            match rt.avg_ms {
                Some(avg) => {
                    let active_elapsed = rt
                        .in_flight
                        .as_ref()
                        .map(|(_, s)| s.elapsed().as_millis() as f64)
                        .unwrap_or(0.0);
                    let estimate = (avg * remaining as f64 - active_elapsed.min(avg * 0.9)).max(0.0);
                    Some((estimate.max(last_scheduled + avg) / 1000.0).ceil() as u64)
                }
                None => None,
            }
        } else {
            None
        };

        let last_error = if retrying > 0 {
            pending
                .iter()
                .find(|j| j.attempts > 0 && j.last_error.is_some())
                .and_then(|j| j.last_error.clone())
                .or(counters.last_error.clone())
        } else if counters.failed > 0 {
            counters.last_error.clone()
        } else {
            None
        };

        Ok(QueueProgress {
            total: processed + remaining,
            done: counters.done,
            failed: counters.failed,
            processed,
            remaining,
            in_flight,
            retrying,
            current_session_id,
            last_error,
            status: status.to_string(),
            eta_seconds,
        })
    }
}


/// Keeps all sessions from one import in the same progress batch, even if the
/// worker finishes some sessions before the import has enqueued the rest.
pub struct ImportBatchGuard {
    store: std::sync::Arc<Store>,
}

impl Store {
    pub fn begin_import_batch(self: &std::sync::Arc<Self>) -> ImportBatchGuard {
        self.queue_runtime.lock().unwrap().import_batch = Some(false);
        ImportBatchGuard {
            store: self.clone(),
        }
    }
}

impl Drop for ImportBatchGuard {
    fn drop(&mut self) {
        if let Ok(mut rt) = self.store.queue_runtime.lock() {
            rt.import_batch = None;
        }
    }
}
