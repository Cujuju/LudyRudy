use super::*;
use chrono::Utc;
use std::{
    collections::HashSet,
    fs,
    io::{ErrorKind, Write},
};
use tempfile::NamedTempFile;
const RECENT_LIMIT: usize = 50;
const RESTARTED: &str = "The rclone daemon restarted before the job result was known.";
const WAITING: &str = "Waiting for rclone job status.";
const EXPIRED: &str = "rclone no longer has this job’s result.";

pub(super) struct Runs {
    active: Vec<Value>,
    recent: Vec<Value>,
    demo: bool,
    load_problem: Option<String>,
}
fn restored(v: &Value) -> bool {
    let job = &v["job"];
    let run = &v["run"];
    !text(&v["sessionId"]).is_empty()
        && !text(&v["configId"]).is_empty()
        && v["managed"].is_boolean()
        && v["stopRequested"].is_boolean()
        && job["configId"] == v["configId"]
        && !text(&job["id"]).is_empty()
        && ["name", "source", "destination"]
            .iter()
            .all(|key| job[*key].is_string())
        && matches!(text(&job["mode"]), "copy" | "sync")
        && job["enabled"].is_boolean()
        && job["dryRunDefault"].is_boolean()
        && job["excludes"]
            .as_array()
            .is_some_and(|rules| rules.iter().all(Value::is_string))
        && job["id"] == run["jobId"]
        && !text(&run["runId"]).is_empty()
        && run["startedAt"].is_string()
        && (run["error"].is_null() || run["error"].is_string())
        && run["rcloneJobId"].as_u64().is_some_and(|n| n > 0)
        && run["finishedAt"].is_null()
        && matches!(text(&run["state"]), "running" | "reconnecting")
        && run["dryRun"].is_boolean()
}
fn decode(bytes: &[u8]) -> Reply<Vec<Value>> {
    const INVALID: &str =
        "The saved job runs are invalid. Repair job-runs.json before starting another job.";
    let rows: Vec<Value> = serde_json::from_slice(bytes).map_err(|_| INVALID)?;
    let mut runs = HashSet::new();
    let mut jobs = HashSet::new();
    let mut submissions = HashSet::new();
    for row in &rows {
        let scope = (text(&row["sessionId"]), text(&row["configId"]));
        let run = &row["run"];
        if !restored(row)
            || !runs.insert(text(&run["runId"]))
            || !jobs.insert((scope, text(&run["jobId"])))
            || !submissions.insert((scope.0, run["rcloneJobId"].as_u64()))
        {
            return Err(INVALID.into());
        }
    }
    Ok(rows)
}
fn load_runs() -> Reply<Vec<Value>> {
    match fs::read(crate::profile::dir()?.join("job-runs.json")) {
        Ok(bytes) => decode(&bytes),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(vec![]),
        Err(e) => Err(format!("Could not load active job runs: {e}")),
    }
}
fn now() -> Value {
    json!(Utc::now().to_rfc3339())
}
impl Runs {
    pub(super) fn load(demo: bool) -> Self {
        let (mut active, load_problem) = match if demo { Ok(vec![]) } else { load_runs() } {
            Ok(entries) => (entries, None),
            Err(error) => (vec![], Some(error)),
        };
        for entry in &mut active {
            entry["run"]["state"] = json!("reconnecting");
            entry["run"]["error"] = json!(WAITING);
        }
        Self {
            active,
            recent: vec![],
            demo,
            load_problem,
        }
    }
    fn save(&self) -> Reply<()> {
        if self.demo {
            return Ok(());
        }
        let dir = crate::profile::dir()?;
        let write = || -> std::io::Result<()> {
            fs::create_dir_all(&dir)?;
            let mut temp = NamedTempFile::new_in(&dir)?;
            serde_json::to_writer(&mut temp, &self.active)?;
            temp.flush()?;
            temp.persist(dir.join("job-runs.json"))?;
            Ok(())
        };
        write().map_err(|e| format!("Could not save active job runs: {e}"))
    }
    pub(super) fn active(&self) -> bool {
        !self.active.is_empty()
    }
    pub(super) fn views(&self) -> Value {
        Value::Array(
            self.active
                .iter()
                .rev()
                .map(|item| &item["run"])
                .chain(&self.recent)
                .cloned()
                .collect(),
        )
    }
    fn complete(&mut self, index: usize, state: &str, error: Option<&str>) -> Value {
        let mut entry = self.active.remove(index);
        let run = &mut entry["run"];
        run["state"] = json!(state);
        run["finishedAt"] = now();
        run["error"] = json!(error);
        self.recent.insert(0, run.clone());
        self.recent.truncate(RECENT_LIMIT);
        run.clone()
    }
    pub(super) async fn poll(
        &mut self,
        client: &Client,
        status: &Value,
        verified: bool,
        events: &mut Vec<Event>,
    ) -> Reply<()> {
        let jobs = if verified {
            client.call("job/list", json!({})).await.ok()
        } else {
            None
        };
        let count = self.active.len();
        for i in (0..count).rev() {
            let entry = &self.active[i];
            if entry["configId"] != status["configId"] || jobs.is_none() {
                self.active[i]["run"]["state"] = json!("reconnecting");
                self.active[i]["run"]["error"] = json!(WAITING);
                continue;
            }
            let Some(jobs) = &jobs else {
                continue;
            };
            let jobid = &entry["run"]["rcloneJobId"];
            if entry["sessionId"] != jobs["executeId"] || entry["sessionId"] != status["sessionId"]
            {
                self.complete(i, "unknown", Some(RESTARTED));
                continue;
            }
            if jobs["jobids"]
                .as_array()
                .is_some_and(|ids| !ids.contains(jobid))
            {
                self.complete(i, "unknown", Some(EXPIRED));
                continue;
            }
            let reply = client
                .call("job/status", json!({"jobid":jobid}))
                .await
                .unwrap_or_default();
            if !reply["executeId"].is_string()
                || !reply["finished"].is_boolean()
                || !reply["success"].is_boolean()
            {
                self.active[i]["run"]["state"] = json!("reconnecting");
                self.active[i]["run"]["error"] = json!(WAITING);
            } else if reply["executeId"] != entry["sessionId"] {
                self.complete(i, "unknown", Some(RESTARTED));
            } else if reply["finished"] == true {
                let (state, error) = conclusion(&reply, entry["stopRequested"] == true);
                let name = || text(&entry["job"]["name"]).to_owned();
                match state {
                    "finished" => events.push(Event::JobCompleted(name())),
                    "failed" => events.push(Event::JobFailed(name())),
                    _ => {}
                }
                self.complete(i, state, error);
            } else {
                self.active[i]["run"]["state"] = json!("running");
                self.active[i]["run"]["error"] = Value::Null;
            }
        }
        if self.active.len() != count {
            self.save()?;
        }
        Ok(())
    }
}
fn conclusion(status: &Value, stopping: bool) -> (&'static str, Option<&'static str>) {
    if status["success"] == true {
        if stopping {
            (
                "unknown",
                Some("Stop was requested, but rclone reported success. Check the destination."),
            )
        } else {
            ("finished", None)
        }
    } else if stopping
        && matches!(
            text(&status["error"])
                .rsplit(": ")
                .next()
                .unwrap_or_default()
                .to_lowercase()
                .as_str(),
            "context canceled" | "job stopped"
        )
    {
        ("stopped", None)
    } else {
        ("failed", Some("rclone reported a job failure."))
    }
}

impl Operations {
    pub(super) async fn job(&mut self, method: &str, args: &Value) -> Reply {
        if self.jobs.load_problem.is_some() {
            self.jobs = Runs::load(self.demo);
            if let Some(problem) = &self.jobs.load_problem {
                return Err(problem.clone());
            }
        }
        self.verify().await?;
        let session = &self.status["sessionId"];
        if method == "stopJob" {
            let index = self
                .jobs
                .active
                .iter()
                .position(|r| r["run"]["runId"] == args[0])
                .ok_or("Unknown running job.")?;
            let entry = &self.jobs.active[index];
            self.require_bound(entry)?;
            if entry["sessionId"] != *session {
                return Err(RESTARTED.into());
            }
            let params = json!({"jobid":entry["run"]["rcloneJobId"]});
            let status = self.client.call("job/status", params.clone()).await?;
            if status["executeId"] != *session {
                return Err(RESTARTED.into());
            }
            if status["finished"] == true {
                self.jobs
                    .poll(&self.client, &self.status, true, &mut self.events)
                    .await?;
                return Ok(Value::Null);
            }
            if status["finished"] != false {
                return Err(WAITING.into());
            }
            self.jobs.active[index]["stopRequested"] = json!(true);
            if let Err(error) = self.jobs.save() {
                self.jobs.active[index]["stopRequested"] = json!(false);
                return Err(error);
            }
            if let Err(error) = self.client.call("job/stop", params).await {
                self.jobs.active[index]["stopRequested"] = json!(false);
                self.jobs.save()?;
                return Err(error);
            }
            return Ok(Value::Null);
        }
        let mut job = self.saved("jobs", &args[0])?;
        self.require_bound(&job)?;
        profiles::validate_job(
            &mut job,
            None,
            self.status["hostPlatform"].as_str(),
            list(&self.remotes),
        )?;
        if job["enabled"] != true {
            return Err("This sync job is disabled.".into());
        }
        if self.jobs.active.iter().any(|r| {
            r["sessionId"] == *session
                && r["configId"] == job["configId"]
                && r["job"]["id"] == job["id"]
        }) {
            return Err("This sync job is already running.".into());
        }
        let dry = args[1]
            .get("dryRun")
            .unwrap_or(&job["dryRunDefault"])
            .as_bool()
            .ok_or("Invalid dry-run value.")?;
        let result=self.client.call(if job["mode"]=="sync"{"sync/sync"}else{"sync/copy"},
            json!({"srcFs":job["source"],"dstFs":job["destination"],"_async":true,"_config":{"DryRun":dry},"_filter":{"ExcludeRule":job["excludes"]}})).await?;
        if !result["jobid"].as_u64().is_some_and(|n| n > 0) {
            return Err("Could not verify the submitted job. Check rclone before retrying.".into());
        }
        let run = json!({"runId":id(),"jobId":job["id"],"rcloneJobId":result["jobid"],"dryRun":dry,"state":"running","startedAt":now(),"finishedAt":null,"error":null});
        if self.jobs.active.iter().any(|entry| {
            entry["sessionId"] == *session && entry["run"]["rcloneJobId"] == result["jobid"]
        }) {
            return Err("rclone reused an active job ID. Check the daemon before retrying.".into());
        }
        self.jobs.active.push(json!({"job":job,"run":run,"sessionId":session,"configId":job["configId"],"managed":self.managed(),"stopRequested":false}));
        if result["executeId"].is_string() && result["executeId"] != *session {
            return Ok(self
                .jobs
                .complete(self.jobs.active.len() - 1, "unknown", Some(RESTARTED)));
        }
        self.jobs.save()?;
        Ok(run)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn persisted_runs_are_unique_within_their_session() {
        let job = crate::demo::settings()["jobs"][0].clone();
        let row = json!({"job":job,"sessionId":"one","configId":job["configId"],"managed":false,"stopRequested":false,
            "run":{"jobId":job["id"],"runId":"a","rcloneJobId":1,"startedAt":now(),"state":"running","finishedAt":null,"error":null,"dryRun":true}});
        let valid =
            |other: &Value| decode(&serde_json::to_vec(&json!([row, other])).unwrap()).is_ok();
        let mut other = row.clone();
        assert!(!valid(&other));
        other["run"]["runId"] = json!("b");
        assert!(!valid(&other));
        other["sessionId"] = json!("two");
        assert!(valid(&other));
        other["run"]["jobId"] = json!("mismatch");
        assert!(!valid(&other));
        assert!(decode(b"{").is_err());
    }
    #[test]
    fn stop_race() {
        assert_eq!(conclusion(&json!({"success":true}), true).0, "unknown");
        assert_eq!(
            conclusion(
                &json!({"success":false,"error":"job: context canceled"}),
                true
            )
            .0,
            "stopped"
        );
        assert_eq!(
            conclusion(
                &json!({"success":false,"error":"job: context canceled"}),
                false
            )
            .0,
            "failed"
        );
    }
}
