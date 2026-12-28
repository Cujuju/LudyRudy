use super::*;

// Chromium keeps `/` attached to the following segment, while ICU line breaking allows a
// break after it. A word joiner (U+2060) keeps wrapped paths on Electron's break points.
fn path_label(path: &str) -> String {
    path.replace('/', "/\u{2060}")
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
        self.chip(format!(
            "{}{}",
            sentence(state),
            if run["dryRun"] == true {
                " (dry run)"
            } else {
                ""
            }
        ))
        .text_color(color)
        .when(matches!(state, "finished" | "running"), |d| {
            d.bg(color.opacity(0.12)).border_color(color.opacity(0.38))
        })
    }
    fn job_row(&self, job: &Value, cx: &mut Context<Self>) -> Div {
        let id = text(&job["id"]);
        let latest = list(&self.data["runs"]).iter().find(|r| r["jobId"] == id);
        let running = latest.filter(|r| r["finishedAt"].is_null());
        let mut heading = row()
            .flex_1()
            .min_w_0()
            .flex_wrap()
            .child(bold(text(&job["name"])).font_weight(FontWeight::BOLD))
            .child(self.chip(sentence(string(&job["mode"]))));
        if job["enabled"] != true {
            heading = heading.child(self.chip("Disabled"));
        }
        let mut header = row().child(heading);
        if running.is_none() {
            let edit = job.clone();
            header = header.child(self.menu_trigger(
                format!("options-{id}"),
                format!("Options for {}", string(&job["name"])),
                cx,
                |cx| {
                    col()
                        .p_2()
                        .bg(self.theme.raised)
                        .rounded_md()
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
                        ))
                },
            ));
        }
        let status = latest.map_or_else(
            || div().text_color(self.theme.secondary).child("Never run"),
            |r| self.run_badge(r),
        );
        let mut card = self
            .card()
            .p_3()
            .gap_2()
            .flex_none()
            .when(running.is_some(), |d| {
                d.border_color(self.theme.accent_light)
            })
            .child(col().gap_1().child(header).child(row().child(status)));
        let path = |key: &str| {
            col()
                .min_w_0()
                .gap_0()
                .child(
                    self.muted(sentence(key))
                        .text_size(px(11.))
                        .line_height(px(16.5)),
                )
                .child(
                    bold(path_label(&text(&job[key])))
                        .min_w_0()
                        .whitespace_normal()
                        .font_family(MONO),
                )
        };
        card = card.child(
            col()
                .min_w_0()
                .px_3()
                .py_2()
                .gap_1()
                .border_1()
                .border_color(self.theme.border)
                .rounded_md()
                .bg(self.theme.sunken)
                .child(path("source"))
                .child(path("destination")),
        );
        let mut actions = row().flex_wrap().gap_1();
        let connected = self.data["daemon"]["state"] == "running"
            && !self.data["daemon"]["sessionId"].is_null();
        if let Some(run) = running {
            if !connected || self.pending.contains("stopJob") {
                actions = actions.child(self.unavailable_action("Stop"));
            } else {
                actions = actions.child(self.command(
                    format!("stop-{id}"),
                    "Stop",
                    "stopJob",
                    json!([run["runId"]]),
                    cx,
                ));
            }
        } else if self.data["daemon"]["configId"].is_null() {
            card = card.child(self.muted("Connect to rclone to run this job."));
        } else if job["configId"].is_null() || job["configId"] != self.data["daemon"]["configId"] {
            let unbound = job["configId"].is_null();
            card = card.child(self.muted(if unbound {
                "Not bound to a configuration"
            } else {
                "Saved for another rclone configuration"
            }));
            actions = actions.child(if unbound {
                self.command(
                    format!("bind-{id}"),
                    "Bind to this configuration",
                    "bindProfile",
                    json!(["job", id]),
                    cx,
                )
            } else {
                self.confirm_action(
                    format!("bind-{id}"),
                    "Bind to this configuration",
                    "Move this job to the current rclone configuration?",
                    "bindProfile",
                    json!(["job", id]),
                    cx,
                )
            });
        } else if job["enabled"] == true && connected && !self.pending.contains("runJob") {
            let args = json!([id,{"dryRun":false}]);
            actions = actions
                .child(
                    self.command(
                        format!("dry-{id}"),
                        "Run dry run",
                        "runJob",
                        json!([id,{"dryRun":true}]),
                        cx,
                    )
                    .px_2(),
                )
                .child(
                    if job["mode"] == "sync" {
                        self.bare_button(
                            format!("run-{id}"),
                            "Run now",
                            self.theme.danger_tint(),
                            cx,
                            crate::storage::controls::confirm(
                                "Run now",
                                "Run this sync? It can delete files from the destination.",
                                "runJob",
                                args,
                            ),
                        )
                        .child("Run now")
                        .h(px(32.))
                    } else {
                        self.command(format!("run-{id}"), "Run now", "runJob", args, cx)
                    }
                    .px_2(),
                );
        } else {
            actions = actions
                .child(self.unavailable_action("Run dry run"))
                .child(self.unavailable_action("Run now"));
        }
        let count = list(&job["excludes"]).len();
        card.child(
            actions.child(
                self.muted(format!(
                    "{count} exclude{}{}",
                    if count == 1 { "" } else { "s" },
                    if job["dryRunDefault"] == true {
                        " / Dry run by default"
                    } else {
                        ""
                    }
                ))
                .text_size(px(11.))
                .line_height(px(16.5)),
            ),
        )
    }
    pub(super) fn saved_jobs(&self, stacked: bool, cx: &mut Context<Self>) -> Div {
        let jobs = list(&self.data["settings"]["jobs"]);
        let mut pane = self
            .card()
            .flex_none()
            .w(px(INSPECTOR_WIDTH))
            .p_3()
            .gap_3()
            .bg(self.theme.sunken)
            .child(
                row()
                    .justify_between()
                    .child(
                        bold("Sync and copy jobs")
                            .font_weight(FontWeight::BOLD)
                            .text_size(px(15.)),
                    )
                    .child(
                        self.icon_button("new-job", "plus", "New job", true, cx, |s, _| {
                            s.open_job(Value::Null)
                        }),
                    ),
            );
        if jobs.is_empty() {
            pane = pane.child(self.muted("No saved jobs."));
        }
        if !stacked {
            return pane.children(jobs.iter().map(|job| self.job_row(job, cx)));
        }
        for pair in jobs.chunks(2) {
            let mut line = row().items_stretch().gap_3();
            for job in pair {
                line = line.child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .child(self.job_row(job, cx).h_full()),
                );
            }
            pane = pane.child(line.when(pair.len() == 1, |d| d.child(div().flex_1())));
        }
        pane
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
        let saved = !self.value("id").is_empty();
        let mut form = col().child(self.labeled("name", "Job name", "", cx)).child(
            self.form_field("Job type")
                .child(self.choices("mode", &["copy", "sync"], cx).self_start())
                .child(self.secondary(if self.value("mode") == "sync" {
                    "Sync can remove files from the destination to match the source."
                } else {
                    "Copy keeps files that already exist only at the destination."
                })),
        );
        if self.data["daemon"]["mode"] != "managed" {
            form = form.child(
                self.secondary("Absolute paths refer to the computer running the attached daemon."),
            );
        }
        for (key, label, choose) in [
            ("source", "Source", "Choose source folder"),
            ("destination", "Destination", "Choose destination folder"),
        ] {
            let input = self
                .field(key, "", false, cx)
                .aria_label(label)
                .font_family(MONO);
            form = form.child(
                self.form_field(label)
                    .child(
                        self.input_group(key, input)
                            .child(self.browse_local(key, choose, cx)),
                    )
                    .child(self.hint("Use remote:folder or an absolute path.")),
            );
        }
        let form = form
            .child(
                self.labeled("excludes", "Exclude patterns", "", cx)
                    .child(self.hint("One rclone pattern per line.")),
            )
            .child(self.switch("enabled", "Enabled", cx))
            .child(self.switch("dryRunDefault", "Dry run by default", cx));
        self.editor(
            if saved { "Edit job" } else { "New job" },
            "Copy or mirror files between folders and remotes.",
            form,
            "Save job",
            saved || !self.view["scope"].is_null(),
            cx,
            |s, cx| {
                let mut draft = json!({
                    "name": s.value("name").trim(),
                    "excludes": lines(s.value("excludes")),
                });
                for key in ["mode", "source", "destination"] {
                    draft[key] = json!(s.value(key));
                }
                for key in ["enabled", "dryRunDefault"] {
                    draft[key] = json!(s.value(key) == "true");
                }
                if !s.value("id").is_empty() {
                    draft["id"] = json!(s.value("id"));
                }
                s.invoke("saveJob", json!([draft]), cx)
            },
        )
    }
}
