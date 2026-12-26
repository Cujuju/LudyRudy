use super::*;

fn mode_label(value: &Value) -> String {
    let mut label = text(value);
    if let Some(first) = label.get_mut(..1) {
        first.make_ascii_uppercase();
    }
    label
}
impl Desktop {
    fn path_detail(&self, label: &'static str, path: String) -> Div {
        row().justify_between().child(self.muted(label)).child(
            div()
                .text_right()
                .when(cfg!(windows), |d| d.font_family("Consolas"))
                .text_size(px(12.))
                .child(path),
        )
    }
    fn storage_quota(&self, name: &str, cx: &mut Context<Self>) -> Div {
        let t = self.theme;
        let target = self.quota_target(name);
        let requested = self.view["storageQuota"] == target;
        if requested && !self.answer("quota").is_null() {
            return self.quota_summary();
        }
        let loading = requested && self.pending.contains("quota");
        row().child(
            self.button(
                "check-quota",
                if loading { "Loading…" } else { "Check quota" },
                false,
                cx,
                move |s, cx| {
                    if !loading {
                        if requested {
                            s.invoke("quota", json!([target["remote"]]), cx);
                        }
                        s.view["storageQuota"] = target.clone();
                    }
                },
            )
            .text_color(t.accent_light)
            .debug_selector(|| "storage-check-quota".into())
            .text_size(px(12.))
            .px_0()
            .h(px(20.))
            .border_0()
            .bg(t.sunken),
        )
    }
    pub(super) fn storage_details(
        &self,
        root: &Node,
        node: &Node,
        route: Option<&Route>,
        cx: &mut Context<Self>,
    ) -> Stateful<Div> {
        let t = self.theme;
        let name = node.name().to_owned();
        let path = route.map_or("", Route::path).to_owned();
        let kind = string(&root.remote["type"]);
        let encrypted = node.remote["isCrypt"] == true;
        let mut head = row().justify_between().child(
            bold("STORAGE DETAILS")
                .text_size(px(11.))
                .text_color(t.secondary),
        );
        let mut controls = row().child(
            self.command(
                "test-remote",
                "Test connection",
                "testRemote",
                json!([root.name()]),
                cx,
            )
            .flex_auto()
            .flex_row_reverse()
            .child(icon("activity", 15., t.text)),
        );
        if root.remote["source"] == "file" {
            let edit = root.remote.clone();
            head = head.child(
                self.menu_trigger("remote-options", "Remote options", cx, |cx| {
                    self.remote_menu(root, cx)
                }),
            );
            controls = controls.child(
                self.icon_button("edit-remote", "pencil", "Edit", false, cx, move |s, cx| {
                    s.open_remote(edit.clone(), cx)
                })
                .flex_auto(),
            );
        } else {
            head = head.child(self.muted("Environment"));
        }
        let mut pane = self
            .sidebar_details("storage-details")
            .debug_selector(|| "storage-details".into())
            .child(head);

        pane = pane
            .child(
                row()
                    .gap_2()
                    .child(
                        self.card()
                            .size(px(52.))
                            .items_center()
                            .justify_center()
                            .child(self.logo(kind, 32.)),
                    )
                    .child(
                        col()
                            .gap_1()
                            .child(
                                bold(root.name().to_owned())
                                    .font_weight(FontWeight::BOLD)
                                    .text_size(px(19.)),
                            )
                            .child(self.muted(provider_name(kind).to_owned())),
                    ),
            )
            .child(controls)
            .child(self.storage_quota(&name, cx));
        let mut sub = row()
            .justify_between()
            .pt_4()
            .border_t_1()
            .border_color(t.border)
            .text_size(px(15.))
            .child(
                bold(if encrypted {
                    "Encrypted vault"
                } else {
                    "Direct access"
                })
                .font_weight(FontWeight::BOLD),
            );
        if encrypted && node.name() != root.name() {
            if node.remote["source"] == "file" {
                sub = sub.child(
                    self.menu_trigger("vault-options", "Vault options", cx, |cx| {
                        self.remote_menu(node, cx)
                    }),
                );
            } else {
                sub = sub.child(self.command(
                    "test-vault",
                    "Test vault",
                    "testRemote",
                    json!([name]),
                    cx,
                ));
            }
        }
        pane = pane.child(sub);

        let mut actions = row().mt_auto();
        let remote = name.clone();
        let folder = path.clone();
        actions = actions.child(
            self.icon_button("browse", "folder-open", "Browse", true, cx, move |s, cx| {
                s.browse_to(&remote, &folder, "", cx)
            })
            .flex_auto(),
        );
        if let Some(r) = route {
            let mut mount = row()
                .mt_1()
                .min_h(px(40.))
                .mb_2()
                .child(drive(
                    if r.active["status"] != "mounted" {
                        t.secondary
                    } else {
                        t.green
                    },
                    40.,
                    t,
                ))
                .child(
                    col()
                        .flex_1()
                        .gap_0()
                        .child(
                            bold(r.name().to_owned())
                                .font_weight(FontWeight::BOLD)
                                .text_size(px(15.)),
                        )
                        .child(
                            self.muted(r.point().to_owned())
                                .when(cfg!(windows), |d| d.font_family("Consolas")),
                        ),
                );
            if !r.profile.is_null() || self.data["daemon"]["mode"] == "managed" {
                mount = mount.child(self.menu_trigger(
                    "mount-options",
                    "Mount options",
                    cx,
                    |cx| self.mount_menu(node.name(), r, cx),
                ));
            }
            pane = pane.child(mount);

            actions = actions.child(
                if !r.active.is_null() {
                    self.command("unmount", "Unmount", "unmount", json!([r.active["id"]]), cx)
                } else if !mount_type_available(&self.data, string(&r.profile["mountType"]))
                    || self.data["daemon"]["state"] != "running"
                {
                    self.button("mount-unavailable", "Mount", false, cx, |s, _| {
                        s.error = Some(
                            "This mount type is unavailable. Check the daemon and mount backend."
                                .into(),
                        );
                    })
                    .opacity(0.5)
                } else {
                    self.command(
                        "mount",
                        "Mount",
                        "mountProfile",
                        json!([r.profile["id"]]),
                        cx,
                    )
                }
                .flex_auto(),
            );
        }
        pane = pane.child(self.path_detail("Remote path", format!("{name}:{path}")));
        if encrypted {
            pane = pane.child(
                self.path_detail(
                    "Storage target",
                    node.remote["config"]["remote"]
                        .as_str()
                        .unwrap_or("Unavailable")
                        .to_owned(),
                ),
            );
        }
        if let Some(r) = route.filter(|r| !r.profile.is_null()) {
            pane = pane
                .child(self.property("VFS cache", mode_label(&r.profile["vfsCacheMode"])))
                .child(self.property(
                    "Auto-mount",
                    if r.profile["autoMount"] == true {
                        "On"
                    } else {
                        "Off"
                    },
                ));
            if r.profile["readOnly"] == true {
                pane = pane.child(self.property("Access", "Read-only"));
            }
        }
        if encrypted && !node.remote["filenameEncryption"].is_null() {
            pane = pane
                .child(self.property("File names", mode_label(&node.remote["filenameEncryption"])))
                .child(self.property(
                    "Directory names",
                    if node.remote["directoryNameEncryption"] == true {
                        "Encrypted"
                    } else {
                        "Visible"
                    },
                ));
        }
        let mut add = row().pt_4().border_t_1().border_color(t.border).child(
            self.icon_button("add-mount", "plus", "Add mount", false, cx, move |s, cx| {
                s.open_mount(&name, Value::Null, cx)
            })
            .flex_1(),
        );
        if root.remote["isCrypt"] != true {
            let target = root.name().to_owned();
            add = add.child(
                self.icon_button(
                    "add-vault",
                    "lock-keyhole",
                    "Create vault",
                    false,
                    cx,
                    move |s, _| s.open_vault(&target, &Value::Null),
                )
                .flex_1(),
            );
        }
        pane.child(actions).child(add)
    }
}
