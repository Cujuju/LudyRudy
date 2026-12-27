use super::*;
use ludyrudy_core::operations;

pub(super) fn path_valid(path: &str) -> bool {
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

fn parent(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(parent, _)| parent)
}

impl Desktop {
    pub(super) fn remote_path(
        &self,
        remote_key: &'static str,
        key: &'static str,
        label: &'static str,
        cx: &mut Context<Self>,
    ) -> Div {
        let browse = Addon::new("folder-picker", format!("Browse {}", label.to_lowercase()))
            .icon("folder-open")
            .text("Browse")
            .enabled(
                !self.value(remote_key).is_empty() && self.data["daemon"]["state"] == "running",
            );
        let input = self
            .field(key, "Remote root", false, cx)
            .aria_label(label)
            .font_family(MONO);
        let group = self
            .input_group(key, input)
            .child(self.addon(browse, cx, move |s, cx| {
                let remote = s.value(remote_key).to_owned();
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
            }));
        self.form_field(label)
            .child(group)
            .when(!path_valid(self.value(key)), |d| {
                d.child(
                    self.hint(
                        "Use forward slashes without a leading slash, backslash, or .. segment.",
                    )
                    .text_color(self.theme.red_light),
                )
            })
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
        picker["loadError"] = Value::Null;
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
                    Err(e) => {
                        s.view["record"]["picker"]["loadError"] =
                            json!(ludyrudy_core::log::redact(&e))
                    }
                }
                cx.notify();
            });
        });
        self.tasks.insert("folder-list", job);
    }
    fn picker_crumb(
        &self,
        id: String,
        label: String,
        target: String,
        current: bool,
        cx: &mut Context<Self>,
    ) -> Stateful<Div> {
        let t = self.theme;
        div()
            .id(SharedString::from(id))
            .focusable()
            .tab_stop(true)
            .role(Role::Button)
            .aria_label(label.clone())
            .cursor_pointer()
            .font_family(MONO)
            .text_color(if current { t.text } else { t.accent_light })
            .when(current, |d| d.font_weight(FontWeight::SEMIBOLD))
            .hover(|d| d.underline())
            .focus_visible(move |d| d.shadow(t.focus_ring_on(t.sunken)))
            .on_click(cx.listener(move |s, _, _, cx| {
                s.picker_load(&target, cx);
                cx.notify()
            }))
            .child(label)
    }
    fn picker_bar(&self, remote: &str, path: &str, cx: &mut Context<Self>) -> Div {
        let t = self.theme;
        let parts: Vec<_> = path.split('/').filter(|s| !s.is_empty()).collect();
        let mut crumbs = row()
            .flex_1()
            .min_w_0()
            .flex_wrap()
            .gap_1()
            .text_size(px(12.))
            .child(self.picker_crumb(
                "picker-root".into(),
                format!("{remote}:"),
                String::new(),
                parts.is_empty(),
                cx,
            ));
        for (i, part) in parts.iter().enumerate() {
            crumbs =
                crumbs
                    .child(icon("chevron-right", 13., t.secondary))
                    .child(self.picker_crumb(
                        format!("picker-crumb-{i}"),
                        (*part).to_owned(),
                        parts[..=i].join("/"),
                        i + 1 == parts.len(),
                        cx,
                    ));
        }
        let refresh = path.to_owned();
        row()
            .flex_none()
            .justify_between()
            .pl_4()
            .pr_2()
            .py(px(6.))
            .bg(t.sunken)
            .border_b_1()
            .border_color(t.border)
            .child(crumbs)
            .child(self.icon_sized(
                "folder-refresh",
                "refresh-cw",
                14.,
                "Refresh folders",
                cx,
                move |s, cx| s.picker_load(&refresh, cx),
            ))
    }
    fn picker_create(&self, cx: &mut Context<Self>) -> Div {
        let t = self.theme;
        let ready = !self.value("newFolder").trim().is_empty() && !self.pending.contains("mkdir");
        row()
            .flex_none()
            .px_3()
            .py_2()
            .bg(t.sunken)
            .border_b_1()
            .border_color(t.border)
            .child(
                self.field("newFolder", "New folder name", false, cx)
                    .font_family(MONO),
            )
            .child(
                self.button_when(ready, "create-folder", "Create", true, cx, |s, cx| {
                    let picker = &s.view["record"]["picker"];
                    if s.view["scope"] != s.data["daemon"]["sessionId"] {
                        return;
                    }
                    let Some(target) = new_folder(string(&picker["path"]), s.value("newFolder"))
                    else {
                        s.error = Some("Enter a single folder name without slashes.".into());
                        return;
                    };
                    let base = json!({"remote":picker["remote"],"path":picker["path"]});
                    s.view["record"]["picker"]["new"] = json!(target);
                    s.invoke("mkdir", json!([base, target]), cx);
                }),
            )
            .child(self.button("cancel-folder", "Cancel", false, cx, |s, _| {
                s.view["record"]["picker"]["creating"] = json!(false);
                s.fields.remove("newFolder");
            }))
    }
    fn picker_list(&self, bucket_root: bool, cx: &mut Context<Self>) -> Scroll {
        const MIN_HEIGHT: f32 = 200.;
        let t = self.theme;
        let picker = &self.view["record"]["picker"];
        let items = self.answer("folder-list");
        let query = self.value("folderFilter").trim().to_lowercase();
        let mut folders: Vec<_> = list(items).iter().filter(|e| e["isDir"] == true).collect();
        let mut counts = HashMap::new();
        for folder in &folders {
            *counts.entry(string(&folder["name"])).or_insert(0) += 1;
        }
        folders.retain(|e| string(&e["name"]).to_lowercase().contains(&query));
        folders.sort_by_cached_key(|e| string(&e["name"]).to_lowercase());
        let mut body = div()
            .id("folder-list")
            .flex()
            .flex_col()
            .flex_1()
            .min_h(px(MIN_HEIGHT))
            .p(px(6.))
            .gap(px(1.));
        let note = if self.tasks.contains_key("folder-list") {
            Some("Loading folders…")
        } else if !folders.is_empty() || !items.is_array() {
            None
        } else if !query.is_empty() {
            Some("No matching folders.")
        } else if picker["key"] == "targetPath" && !bucket_root && list(items).is_empty() {
            Some("Empty folder. Ready for an encrypted vault.")
        } else if bucket_root {
            Some("No buckets or shares found on this remote.")
        } else {
            Some("No subfolders here.")
        };
        if let Some(message) = picker["loadError"].as_str() {
            body = body.child(self.picker_failure(message, string(&picker["path"]), cx));
        }
        if let Some(note) = note {
            body = body.child(self.secondary(note).px_4().py_3());
        }
        self.scroll(body.children(folders.into_iter().enumerate().map(|(i, folder)| {
            let target = text(&folder["path"]);
            let name = string(&folder["name"]).to_owned();
            let duplicate = counts[name.as_str()] > 1;
            self.pressable(
                format!("folder-{i}"),
                name.clone().into(),
                t.inner_focus_ring(),
                cx,
                {
                    let name = name.clone();
                    move |s, cx| {
                        if duplicate {
                            s.error = Some(format!(
                                "More than one folder is named \"{name}\". Rename one in your provider before selecting it by path."
                            ));
                        } else {
                            s.picker_load(&target, cx)
                        }
                    }
                },
            )
            .justify_start()
            .min_h(px(32.))
            .px(px(10.))
            .py(px(6.))
            .rounded(px(4.))
            .border_color(gpui::transparent_black())
            .group("folder")
            .hover(move |d| d.bg(t.hover))
            .child(icon("folder", 15., t.accent_light))
            .child(
                line(LINE, name)
                    .flex_1()
                    .min_w_0()
                    .truncate()
                    .font_family(MONO),
            )
            .when(duplicate, |d| {
                d.child(self.chip("Duplicate name").text_color(t.red_light))
            })
            .when(bucket_root, |d| d.child(self.chip("Share / bucket")))
            .child(
                icon("chevron-right", 14., t.muted.opacity(0.65))
                    .group_hover("folder", move |d| d.text_color(t.text)),
            )
        })))
    }
    /// Why the folder could not be listed, with ways to recover.
    fn picker_failure(&self, message: &str, path: &str, cx: &mut Context<Self>) -> Div {
        let mut targets = vec![("picker-retry", "Retry", path.to_owned())];
        if !path.is_empty() {
            targets.push(("picker-up", "Go up", parent(path).to_owned()));
            targets.push(("picker-top", "Go to root", String::new()));
        }
        let actions = targets.into_iter().map(|(id, label, target)| {
            self.button(id, label, false, cx, move |s, cx| {
                s.picker_load(&target, cx)
            })
        });
        col()
            .gap_2()
            .p_3()
            .child(self.banner(message.to_owned(), true))
            .child(row().children(actions))
    }
    fn picker_notice(&self, message: impl Into<SharedString>) -> Div {
        div().flex_none().px_3().py_2().child(
            self.banner_frame(false)
                .flex()
                .items_center()
                .gap_2()
                .text_size(px(12.))
                .child(icon("triangle-alert", 15., self.theme.amber))
                .child(div().flex_1().min_w_0().child(message.into())),
        )
    }
    pub(crate) fn picker_dialog(&self, cx: &mut Context<Self>) -> AnyElement {
        const SIZE: gpui::Size<f32> = gpui::Size {
            width: 560.,
            height: 640.,
        };
        let t = self.theme;
        let picker = &self.view["record"]["picker"];
        let path = string(&picker["path"]);
        let remote = string(&picker["remote"]);
        let needs_bucket = &self.answer("remoteFeatures")["requiresBucket"];
        let blocked = path.is_empty() && *needs_bucket != false;
        let bucket_root = blocked && *needs_bucket == true;
        // Without this answer the root can't be selected, so offer to ask again.
        let unknown_root =
            blocked && needs_bucket.is_null() && !self.pending.contains("remoteFeatures");
        let kind = list(&self.data["remotes"])
            .iter()
            .find(|r| r["name"] == remote)
            .map(|r| self.logo(string(&r["type"]), 14.));
        let heading = row().children(kind).child(
            div()
                .child(panel_heading("Choose folder"))
                .child(self.secondary(format!("{remote}:")).font_family(MONO)),
        );
        let controls = row()
            .flex_none()
            .px_3()
            .py_2()
            .border_b_1()
            .border_color(t.border)
            .child(self.field("folderFilter", "Filter folders", false, cx))
            .child(
                self.button_when(!blocked, "folder-new", "", false, cx, |s, _| {
                    s.view["record"]["picker"]["creating"] = json!(true)
                })
                .aria_label("New folder")
                .child(icon("folder-plus", 14., t.text))
                .child("New folder"),
            );
        let mut content = vec![
            self.picker_bar(remote, path, cx).into_any_element(),
            controls.into_any_element(),
        ];
        if picker["creating"] == true {
            content.push(self.picker_create(cx).into_any_element());
        }
        if let Some(error) = self.error.clone() {
            content.push(
                div()
                    .flex_none()
                    .px_3()
                    .py_2()
                    .child(self.banner(error, true))
                    .into_any_element(),
            );
        }
        if unknown_root {
            let name = remote.to_owned();
            content.push(
                row()
                    .flex_none()
                    .px_3()
                    .py_2()
                    .child(self.button(
                        "features-retry",
                        "Retry checking this remote",
                        false,
                        cx,
                        move |s, cx| {
                            s.error = None;
                            s.invoke("remoteFeatures", json!([name]), cx);
                        },
                    ))
                    .into_any_element(),
            );
        }
        content.push(self.picker_list(bucket_root, cx).into_any_element());
        let items = list(self.answer("folder-list")).len();
        if bucket_root {
            content.push(
                self.picker_notice("Choose a bucket or share below before selecting a folder.")
                    .into_any_element(),
            );
        } else if picker["key"] == "targetPath" && items > 0 {
            content.push(
                self.picker_notice(format!(
                    "This folder already contains {items} {}. Use an empty folder so encrypted files do not mix with existing data.",
                    if items == 1 { "item" } else { "items" }
                ))
                .into_any_element(),
            );
        }
        let ready = !blocked && self.answer("folder-list").is_array();
        let place = if path.is_empty() { "(root)" } else { path };
        content.push(
            row()
                .flex_none()
                .gap_3()
                .justify_between()
                .px_4()
                .py_3()
                .bg(t.sunken)
                .border_t_1()
                .border_color(t.border)
                .child(
                    self.secondary(format!("{remote}:{place}"))
                        .min_w_0()
                        .truncate()
                        .text_size(px(11.))
                        .font_family(MONO),
                )
                .child(
                    row()
                        .flex_none()
                        .child(self.button("picker-cancel", "Cancel", false, cx, |s, _| {
                            s.close_picker()
                        }))
                        .child(self.button_when(
                            ready,
                            "picker-select",
                            "Select this folder",
                            true,
                            cx,
                            |s, _| {
                                let picker = &s.view["record"]["picker"];
                                s.fields.insert(text(&picker["key"]), text(&picker["path"]));
                                s.close_picker();
                            },
                        )),
                )
                .into_any_element(),
        );
        self.modal(
            "Choose folder",
            "Close folder picker",
            SIZE,
            heading,
            content,
            cx,
        )
    }
    pub(crate) fn close_picker(&mut self) {
        self.tasks.remove("folder-list");
        self.results.remove("folder-list");
        self.view["record"]["picker"] = Value::Null;
        self.error = None;
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn new_folders_stay_beneath_parent() {
        assert_eq!(new_folder("foo", " bar ").as_deref(), Some("foo/bar"));
        assert_eq!(parent("foo/bar"), "foo");
        assert_eq!(parent("foo"), "");
        for invalid in ["", ".", "..", "a/b", "a\\b", "\0"] {
            assert!(new_folder("parent", invalid).is_none());
        }
    }
}
