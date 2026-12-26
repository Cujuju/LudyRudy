use super::*;

fn sentence(s: &str) -> String {
    let mut chars = s.chars();
    chars.next().map_or_else(String::new, |first| {
        first.to_uppercase().to_string() + chars.as_str()
    })
}

impl Desktop {
    pub(super) fn run_badge(&self, run: &Value) -> Div {
        let state = string(&run["state"]);
        let color = match state {
            "finished" => self.theme.green,
            "failed" => self.theme.red_light,
            "running" => self.theme.accent_light,
            _ => self.theme.secondary,
        };
        self.muted(format!(
            "{}{}",
            sentence(state),
            if run["dryRun"] == true {
                " (dry run)"
            } else {
                ""
            }
        ))
        .text_color(color)
        .px_2()
        .py_1()
        .rounded_full()
        .bg(color.opacity(0.12))
    }
    fn job_row(&self, job: &Value, cx: &mut Context<Self>) -> Div {
        let id = text(&job["id"]);
        let latest = list(&self.data["runs"]).iter().find(|r| r["jobId"] == id);
        let running = latest.filter(|r| r["finishedAt"].is_null());
        let mut header = row()
            .flex_wrap()
            .child(bold(text(&job["name"])))
            .child(self.muted(sentence(string(&job["mode"]))));
        if job["enabled"] != true {
            header = header.child(self.muted("Disabled"));
        }
        let key = format!("options-{id}");
        if running.is_none() {
            let toggle = key.clone();
            header = header.child(
                self.button(key.clone(), "•••", false, cx, move |s, _| {
                    s.view["dropdown"] = if s.view["dropdown"] == toggle {
                        Value::Null
                    } else {
                        json!(toggle)
                    };
                })
                .ml_auto(),
            );
        }
        let mut card = self.card().p_3().gap_2().child(header);
        if self.view["dropdown"] == key && running.is_none() {
            let edit = job.clone();
            card = card.child(
                row()
                    .child(
                        self.button(format!("edit-{id}"), "Edit", false, cx, move |s, _| {
                            s.open_job(edit.clone())
                        }),
                    )
                    .child(self.confirm_action(
                        format!("delete-{id}"),
                        "Delete job",
                        "Delete this saved job?",
                        "deleteJob",
                        json!([id]),
                        cx,
                    )),
            );
        }
        card = card.child(latest.map_or_else(|| self.muted("Never run"), |r| self.run_badge(r)));
        card = card.child(
            col()
                .px_3()
                .py_2()
                .gap_1()
                .border_1()
                .border_color(self.theme.border)
                .rounded_md()
                .bg(self.theme.sunken)
                .child(self.muted("Source"))
                .child(bold(text(&job["source"])))
                .child(self.muted("Destination"))
                .child(bold(text(&job["destination"]))),
        );
        let mut actions = row().flex_wrap().gap_1();
        if let Some(run) = running {
            actions = actions.child(self.command(
                format!("stop-{id}"),
                "Stop",
                "stopJob",
                json!([run["runId"]]),
                cx,
            ));
        } else if self.data["daemon"]["configId"].is_null() {
            card = card.child(self.muted("Connect to rclone to run this job."));
        } else if job["configId"].is_null() || job["configId"] != self.data["daemon"]["configId"] {
            let unbound = job["configId"].is_null();
            card = card.child(self.muted(if unbound {
                "Not bound to a configuration"
            } else {
                "Saved for another rclone configuration"
            }));
            actions = actions.child(self.confirm_action(
                format!("bind-{id}"),
                "Bind to this configuration",
                "Move this job to the current rclone configuration?",
                "bindProfile",
                json!(["job", id]),
                cx,
            ));
        } else if job["enabled"] == true && self.data["daemon"]["state"] == "running" {
            let args = json!([id,{"dryRun":false}]);
            actions = actions
                .child(self.command(
                    format!("dry-{id}"),
                    "Run dry run",
                    "runJob",
                    json!([id,{"dryRun":true}]),
                    cx,
                ))
                .child(if job["mode"] == "sync" {
                    self.confirm_action(
                        format!("run-{id}"),
                        "Run now",
                        "Run this sync? It can delete files from the destination.",
                        "runJob",
                        args,
                        cx,
                    )
                } else {
                    self.command(format!("run-{id}"), "Run now", "runJob", args, cx)
                });
        }
        let count = list(&job["excludes"]).len();
        card.child(actions).child(self.muted(format!(
            "{count} exclude{}{}",
            if count == 1 { "" } else { "s" },
            if job["dryRunDefault"] == true {
                " / Dry run by default"
            } else {
                ""
            }
        )))
    }
    pub(super) fn saved_jobs(&self, cx: &mut Context<Self>) -> Div {
        let jobs = list(&self.data["settings"]["jobs"]);
        let mut pane = self
            .card()
            .flex_none()
            .w(px(INSPECTOR_WIDTH))
            .p_3()
            .bg(self.theme.sunken)
            .child(
                row()
                    .justify_between()
                    .child(bold("Sync and copy jobs").text_size(px(15.)))
                    .child(self.button("new-job", "+ New job", true, cx, |s, _| {
                        s.open_job(Value::Null)
                    })),
            );
        if jobs.is_empty() {
            pane = pane.child(self.muted("No saved jobs."));
        }
        pane.children(jobs.iter().map(|job| self.job_row(job, cx)))
    }
    pub(crate) fn open_job(&mut self, job: Value) {
        let default = json!({"mode":"copy","enabled":true,"dryRunDefault":true});
        let excludes = list(&job["excludes"])
            .iter()
            .map(string)
            .collect::<Vec<_>>()
            .join("\n");
        self.edit_panel("saveJob", if job.is_null() { default } else { job });
        self.fields.insert("excludes".into(), excludes);
    }
    pub(crate) fn job_editor(&self, cx: &mut Context<Self>) -> AnyElement {
        let attached = self.data["daemon"]["mode"] != "managed";
        let mut form = col()
            .child(self.muted("Copy or mirror files between folders and remotes."))
            .child(self.labeled("name", "Job name", "", cx))
            .child("Job type")
            .child(self.choices("mode", &["copy", "sync"], cx))
            .child(self.muted(if self.value("mode") == "sync" {
                "Sync can remove files from the destination to match the source."
            } else {
                "Copy keeps files that already exist only at the destination."
            }));
        if attached {
            form = form.child(
                self.muted("Absolute paths refer to the computer running the attached daemon."),
            );
        }
        for key in ["source", "destination"] {
            let mut path = row().child(div().flex_1().child(self.field(key, "", false, cx)));
            if !attached {
                path = path.child(self.browse_local(key, cx));
            }
            form = form.child(
                col()
                    .gap_1()
                    .child(sentence(key))
                    .child(path)
                    .child(self.muted("Use remote:folder or an absolute path.")),
            );
        }
        form = form
            .child(self.labeled(
                "excludes",
                "Exclude patterns",
                "One rclone pattern per line.",
                cx,
            ))
            .child(self.switch("enabled", "Enabled", cx))
            .child(self.switch("dryRunDefault", "Dry run by default", cx));
        self.editor(if self.value("id").is_empty(){"New job"}else{"Edit job"},form,"Save job",cx,|s,cx|{
            let mut draft=json!({"name":s.value("name").trim(),"mode":s.value("mode"),"source":s.value("source"),"destination":s.value("destination"),
                "excludes":lines(s.value("excludes")),"enabled":s.value("enabled")=="true","dryRunDefault":s.value("dryRunDefault")=="true"});
            if !s.value("id").is_empty(){draft["id"]=json!(s.value("id"));}
            s.invoke("saveJob",json!([draft]),cx)
        })
    }
}
