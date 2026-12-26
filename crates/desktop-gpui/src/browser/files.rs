use super::*;

impl Desktop {
    pub(super) fn file_details(
        &self,
        entry: &Rc<Entry>,
        managed: bool,
        cx: &mut Context<Self>,
    ) -> Stateful<Div> {
        let t = self.theme;
        let data = &entry.data;
        let name = text(&data["name"]);
        let dir = &self.browser_state.dir;
        let mut reference = json!({"parent":dir,"name":name});
        if !data["id"].is_null() {
            reference["id"] = data["id"].clone();
        }
        let mut actions = row();
        if entry.folder {
            let entry = entry.clone();
            actions = actions.child(
                self.button("open", "Open", true, cx, move |s, _| s.enter_folder(&entry))
                    .flex_1(),
            );
        } else {
            let file = reference.clone();
            actions = actions.child(
                self.button("download", "Download", true, cx, move |s, cx| {
                    s.download(file.clone(), cx)
                })
                .flex_1()
                .when(!managed, |b| b.opacity(0.55)),
            );
        }
        let draft = json!({"base":reference,"path":data["path"]});
        let method = if entry.folder {
            "moveDirectory"
        } else {
            "moveFile"
        };
        let question = if entry.folder {
            format!("Delete {name} and everything inside it?")
        } else {
            format!("Delete {name}?")
        };
        actions = actions
            .child(
                self.button("rename", "", false, cx, move |s, _| {
                    s.edit_panel(method, draft.clone())
                })
                .aria_label("Rename or move")
                .child(icon("pencil", 15., t.text)),
            )
            .child(
                self.confirm_action(
                    "delete-entry",
                    "",
                    question,
                    if entry.folder { "purge" } else { "deleteFile" },
                    json!([reference]),
                    cx,
                )
                .aria_label("Delete")
                .child(icon("trash-2", 15., t.red_light)),
            );
        let mut pane = self
            .sidebar_details("file-inspector")
            .child(self.muted(if entry.folder {
                "FOLDER DETAILS"
            } else {
                "FILE DETAILS"
            }))
            .child(
                self.card()
                    .h(px(178.))
                    .flex_none()
                    .items_center()
                    .justify_center()
                    .child(entry.preview(t, true)),
            )
            .child(
                col()
                    .gap_2()
                    .child(bold(name).text_size(px(19.)))
                    .child(self.muted(format!(
                        "{}:{}",
                        string(&dir["remote"]),
                        string(&data["path"])
                    ))),
            )
            .child(actions)
            .child(
                bold("Information")
                    .pt_4()
                    .border_t_1()
                    .border_color(t.border),
            )
            .child(self.property("Kind", entry.kind));
        if !entry.folder {
            pane = pane.child(self.property("Size", size(&data["size"])));
        }
        pane = pane.child(self.property("Modified", time(&data["modTime"], true)));
        for (key, label) in [("mimeType", "MIME type"), ("tier", "Tier")] {
            if !string(&data[key]).is_empty() {
                pane = pane.child(self.property(label, text(&data[key])));
            }
        }
        if !managed {
            pane = pane.child(
                self.muted("Uploads and downloads require the managed daemon.")
                    .mt_auto()
                    .p_3()
                    .bg(t.background)
                    .rounded_md(),
            );
        }
        pane
    }
    pub(super) fn path_editor(&self, method: &'static str, cx: &mut Context<Self>) -> AnyElement {
        let title = if method == "mkdir" {
            "Create folder"
        } else {
            "Rename or move"
        };
        let body = col().child(self.labeled("path", "Path on this remote", "", cx));
        self.editor(title, body, title, cx, move |s, cx| {
            let path = s.value("path");
            if path.is_empty() {
                s.error = Some("Enter a path on this remote.".into());
                return;
            }
            if method != "mkdir" && s.view["record"]["path"] == path {
                s.dismiss();
                return;
            }
            s.invoke(method, json!([s.view["record"]["base"], path]), cx);
        })
    }
    pub(super) fn upload(&mut self, cx: &mut Context<Self>) {
        if self.data["daemon"]["mode"] != "managed" {
            return;
        }
        let dir = self.browser_state.dir.clone();
        let scope = self.browser_state.session.clone();
        let picker = cx.prompt_for_paths(gpui::PathPromptOptions {
            files: true,
            directories: false,
            multiple: true,
            prompt: Some("Upload files".into()),
        });
        cx.spawn(async move |this, cx| {
            let result = picker.await;
            let _ = this.update(cx, |s, cx| {
                if s.browser_state.session != scope || s.browser_state.dir != dir {
                    return;
                }
                match result {
                    Ok(Ok(Some(paths))) if !paths.is_empty() => {
                        s.browser_state.upload = json!([dir, paths]);
                        s.invoke("uploadFiles", s.browser_state.upload.clone(), cx)
                    }
                    Ok(Err(e)) => s.error = Some(e.to_string()),
                    _ => {}
                }
                cx.notify()
            });
        })
        .detach();
    }
    pub(super) fn resolve_upload(&mut self) -> bool {
        let reply = self.results.remove("uploadFiles").unwrap_or_default();
        if !list(&reply["conflicts"]).is_empty() {
            if self.browser_state.upload[0] == self.browser_state.dir && self.page == "Browser" {
                self.edit_panel("uploadFiles", reply);
            }
            return true;
        }
        self.browser_state.upload = Value::Null;
        let failure = &reply["failure"];
        if !failure.is_null() {
            let mut error = format!(
                "Stopped at {}. {}",
                string(&failure["file"]),
                string(&failure["message"])
            );
            for (key, label) in [("uploaded", "Uploaded"), ("skipped", "Skipped")] {
                let names = list(&reply[key]).iter().map(string).collect::<Vec<_>>();
                if !names.is_empty() {
                    error.push_str(&format!(" {label} {}.", names.join(", ")));
                }
            }
            self.error = Some(ludyrudy_core::log::redact(&error));
        }
        false
    }
    pub(super) fn upload_conflicts(&self, cx: &mut Context<Self>) -> AnyElement {
        const MAX_LISTED_NAMES: usize = 10;
        let reply = &self.view["record"];
        let conflicts = list(&reply["conflicts"]);
        let mut body = col()
            .child("Some selected files have conflicting names.")
            .children(
                conflicts
                    .iter()
                    .take(MAX_LISTED_NAMES)
                    .map(|name| self.muted(text(name))),
            );
        if conflicts.len() > MAX_LISTED_NAMES {
            body =
                body.child(self.muted(format!("and {} more", conflicts.len() - MAX_LISTED_NAMES)));
        }
        let mut actions =
            row()
                .justify_end()
                .child(self.button("cancel-upload", "Cancel", false, cx, |s, _| s.dismiss()));
        for (label, action) in [("Replace", "replace"), ("Keep both", "keepBoth")] {
            if action == "replace" && reply["canReplace"] != true {
                continue;
            }
            actions = actions.child(self.button(
                action,
                label,
                action == "keepBoth",
                cx,
                move |s, cx| {
                    let upload = &s.browser_state.upload;
                    if s.view["scope"] != s.data["daemon"]["sessionId"]
                        || upload[0] != s.browser_state.dir
                        || !upload[1].is_array()
                    {
                        s.error = Some("The destination changed. Select the files again.".into());
                        return;
                    }
                    s.invoke("uploadFiles", json!([upload[0], upload[1], action]), cx);
                },
            ));
        }
        self.drawer(
            "Upload files",
            body.into_any_element(),
            actions.into_any_element(),
            cx,
        )
    }
    fn download(&mut self, entry: Value, cx: &mut Context<Self>) {
        if self.data["daemon"]["mode"] != "managed" {
            return;
        }
        let scope = self.browser_state.session.clone();
        let name = string(&entry["name"]);
        let safe_name =
            (!name.contains(['/', '\\', ':']) && !matches!(name, "." | ".." | "")).then_some(name);
        let home = std::env::home_dir().unwrap_or_default();
        let picker = cx.prompt_for_new_path(&home, safe_name);
        cx.spawn(async move |this, cx| {
            let result = picker.await;
            let _ = this.update(cx, |s, cx| {
                if s.browser_state.session != scope {
                    return;
                }
                match result {
                    Ok(Ok(Some(path))) => s.invoke("downloadFile", json!([entry, path]), cx),
                    Ok(Err(e)) => s.error = Some(e.to_string()),
                    _ => {}
                }
                cx.notify();
            });
        })
        .detach();
    }
}
