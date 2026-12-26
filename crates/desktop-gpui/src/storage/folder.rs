use super::*;
use ludyrudy_core::operations;

fn path_valid(path: &str) -> bool {
    !path.starts_with('/') && !path.contains(['\\', '\0']) && !path.split('/').any(|s| s == "..")
}
fn new_folder(base: &str, leaf: &str) -> Option<String> {
    let name = leaf.trim();
    if !path_valid(name) || matches!(name, "" | ".") || name.contains('/') {
        return None;
    }
    Some(if base.is_empty() {
        name.to_owned()
    } else {
        format!("{base}/{name}")
    })
}

impl Desktop {
    pub(super) fn remote_path(
        &self,
        remote_key: &'static str,
        key: &'static str,
        label: &'static str,
        cx: &mut Context<Self>,
    ) -> Div {
        let mut body = col().gap_1().child(label).child(
            row()
                .child(self.field(key, "Remote root", false, cx))
                .child(
                    self.button("folder-picker", "Browse", false, cx, move |s, cx| {
                        let remote = s.value(remote_key).to_owned();
                        if remote.is_empty() {
                            s.error = Some("Choose a remote.".into());
                            return;
                        }
                        let path = s.value(key);
                        let path = if path_valid(path) {
                            path.trim_matches('/')
                        } else {
                            ""
                        }
                        .to_owned();
                        s.view["record"]["picker"] = json!({"key":key,"remote":remote});
                        s.results.remove("remoteFeatures");
                        s.invoke("remoteFeatures", json!([remote]), cx);
                        s.picker_load(&path, cx);
                    }),
                ),
        );
        if !path_valid(self.value(key)) {
            body = body.child(
                self.muted(
                    "Use forward slashes without a leading slash, backslash, or .. segment.",
                )
                .text_color(self.theme.red_light),
            );
        }
        body
    }

    pub(crate) fn picker_load(&mut self, path: &str, cx: &mut Context<Self>) {
        if self.pending.contains("mkdir") {
            return;
        }
        let mut picker = self.view["record"]["picker"].clone();
        if picker.is_null() || self.data["daemon"]["sessionId"] != self.view["scope"] {
            return;
        }
        picker["path"] = json!(path);
        picker["creating"] = json!(false);
        let dir = json!({"remote":picker["remote"],"path":path});
        self.view["record"]["picker"] = picker;
        self.fields.remove("folderFilter");
        self.fields.remove("newFolder");
        self.results.remove("folder-list");
        self.error = None;
        let engine = self.engine.clone();
        let scope = self.view["scope"].clone();
        let work = tokio_bridge::spawn(cx, async move {
            let client = engine
                .lock()
                .await
                .client()
                .ok_or("Connect to rclone first.")?;
            operations::browse(&client, &dir).await
        });
        let job = cx.spawn(async move |this, cx| {
            let result = work.await.map_err(|e| e.to_string()).and_then(|r| r);
            let _ = this.update(cx, |s, cx| {
                s.tasks.remove("folder-list");
                if s.view["record"]["picker"].is_null() || s.data["daemon"]["sessionId"] != scope {
                    return;
                }
                match result {
                    Ok(items) => {
                        s.results.insert("folder-list", items);
                    }
                    Err(e) => s.error = Some(ludyrudy_core::log::redact(&e)),
                }
                cx.notify();
            });
        });
        self.tasks.insert("folder-list", job);
    }
    pub(crate) fn picker_dialog(&self, cx: &mut Context<Self>) -> AnyElement {
        let picker = &self.view["record"]["picker"];
        let path = string(&picker["path"]);
        let remote = string(&picker["remote"]);
        let mut crumbs = row().flex_wrap().child(self.button(
            "picker-root",
            format!("{remote}:"),
            false,
            cx,
            |s, cx| s.picker_load("", cx),
        ));
        let mut prefix = String::new();
        for (i, part) in path.split('/').filter(|s| !s.is_empty()).enumerate() {
            if !prefix.is_empty() {
                prefix.push('/');
            }
            prefix.push_str(part);
            let target = prefix.clone();
            crumbs = crumbs.child(self.button(
                format!("picker-crumb-{i}"),
                part.to_owned(),
                false,
                cx,
                move |s, cx| s.picker_load(&target, cx),
            ));
        }
        let blocked = path.is_empty() && self.answer("remoteFeatures")["requiresBucket"] != false;
        let refresh = path.to_owned();
        let mut body = col().child(crumbs).child(
            row()
                .child(self.field("folderFilter", "Filter folders", false, cx))
                .child(
                    self.button("folder-refresh", "Refresh", false, cx, move |s, cx| {
                        s.picker_load(&refresh, cx)
                    }),
                )
                .when(!blocked, |b| {
                    b.child(self.button("folder-new", "New folder", false, cx, |s, _| {
                        s.view["record"]["picker"]["creating"] = json!(true)
                    }))
                }),
        );
        if picker["creating"] == true {
            body = body.child(
                row()
                    .child(self.field("newFolder", "New folder name", false, cx))
                    .child(self.button("create-folder", "Create", true, cx, |s, cx| {
                        let picker = &s.view["record"]["picker"];
                        if s.view["scope"] != s.data["daemon"]["sessionId"] {
                            return;
                        }
                        let Some(target) =
                            new_folder(string(&picker["path"]), s.value("newFolder"))
                        else {
                            s.error = Some("Enter a single folder name without slashes.".into());
                            return;
                        };
                        let base = json!({"remote":picker["remote"],"path":picker["path"]});
                        s.view["record"]["picker"]["new"] = json!(target);
                        s.invoke("mkdir", json!([base, target]), cx);
                    })),
            );
        }
        let items = list(self.answer("folder-list"));
        let query = self.value("folderFilter").trim().to_lowercase();
        let mut folders: Vec<_> = items
            .iter()
            .filter(|e| e["isDir"] == true && string(&e["name"]).to_lowercase().contains(&query))
            .collect();
        folders.sort_by_cached_key(|e| string(&e["name"]).to_lowercase());
        let mut counts = HashMap::new();
        for folder in &folders {
            *counts.entry(string(&folder["name"])).or_insert(0) += 1;
        }
        if self.tasks.contains_key("folder-list") {
            body = body.child(self.muted("Loading folders…"));
        } else if folders.is_empty() {
            body = body.child(self.muted(if query.is_empty() {
                "No subfolders here."
            } else {
                "No matching folders."
            }));
        }
        for (i, folder) in folders.iter().enumerate() {
            let target = text(&folder["path"]);
            let name = string(&folder["name"]);
            let duplicate = counts[name] > 1;
            body=body.child(self.button(format!("folder-{i}"),name.to_owned(),false,cx,move|s,cx|{
                if duplicate{s.error=Some("More than one folder has this name. Rename one in your provider before selecting it by path.".into());}
                else{s.picker_load(&target,cx)}
            }).justify_start().child(icon("folder",15.,self.theme.accent_light)).when(duplicate,|b|b.child(self.muted("Duplicate name"))));
        }
        if blocked && !self.pending.contains("remoteFeatures") {
            body = body.child(self.muted("Choose a bucket or share before selecting a folder."));
        } else if picker["key"] == "targetPath" && !items.is_empty() {
            body=body.child(self.muted(format!("This folder already contains {} items. Use an empty folder so encrypted files do not mix with existing data.",items.len())));
        }
        let mut actions =
            row()
                .justify_end()
                .child(self.button("picker-cancel", "Cancel", false, cx, |s, _| {
                    s.close_picker()
                }));
        if !blocked && self.answer("folder-list").is_array() {
            actions = actions.child(self.button(
                "picker-select",
                "Select this folder",
                true,
                cx,
                |s, _| {
                    let picker = &s.view["record"]["picker"];
                    s.fields.insert(text(&picker["key"]), text(&picker["path"]));
                    s.close_picker();
                },
            ));
        }
        self.drawer(
            "Choose folder",
            body.into_any_element(),
            actions.into_any_element(),
            cx,
        )
    }
    pub(crate) fn close_picker(&mut self) {
        self.tasks.remove("folder-list");
        self.results.remove("folder-list");
        self.view["record"]["picker"] = Value::Null;
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn new_folders_stay_beneath_parent() {
        assert_eq!(new_folder("foo", " bar ").as_deref(), Some("foo/bar"));
        for invalid in ["", ".", "..", "a/b", "a\\b", "\0"] {
            assert!(new_folder("parent", invalid).is_none());
        }
    }
}
