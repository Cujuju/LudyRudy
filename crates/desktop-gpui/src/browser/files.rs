use super::*;

impl Desktop {
    pub(super) fn path_editor(&self, method: &'static str, cx: &mut Context<Self>) -> AnyElement {
        let title = if method == "mkdir" {
            "Create folder"
        } else {
            "Rename or move"
        };
        let body = col().child(self.labeled("path", "Path on this remote", "", cx));
        self.editor(title, "", body, title, true, cx, Self::submit_path)
    }
    pub(crate) fn submit_path(&mut self, cx: &mut Context<Self>) {
        let Some(method @ ("mkdir" | "moveFile" | "moveDirectory")) = self.panel else {
            return;
        };
        let path = self.value("path");
        if path.is_empty() {
            self.error = Some("Enter a path on this remote.".into());
            return;
        }
        if method != "mkdir" && self.view["record"]["path"] == path {
            self.dismiss();
            return;
        }
        self.invoke(method, json!([self.view["record"]["base"], path]), cx);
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
            "",
            body.into_any_element(),
            actions.into_any_element(),
            cx,
        )
    }
    pub(super) fn download(&mut self, entry: Value, cx: &mut Context<Self>) {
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
