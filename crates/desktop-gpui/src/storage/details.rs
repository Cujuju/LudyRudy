use super::*;

impl Desktop {
    pub(super) fn other_route(&self, route: &Route, cx: &mut Context<Self>) -> Div {
        let profile = route.profile;
        let key = route.key();
        let mut card = self
            .card()
            .p_3()
            .child(bold(route.name().to_owned()))
            .child(self.muted(route.point().to_owned()));
        if !route.active.is_null() {
            card = card.child(self.command(
                format!("unmount-{key}"),
                "Unmount",
                "unmount",
                json!([route.active["id"]]),
                cx,
            ));
        }
        if !profile.is_null() {
            let edit = profile.clone();
            let mut buttons = row()
                .flex_wrap()
                .child(
                    self.button(format!("edit-{key}"), "Edit", false, cx, move |s, cx| {
                        s.open_mount("", edit.clone(), cx)
                    }),
                )
                .child(self.confirm_action(
                    format!("delete-{key}"),
                    "Delete profile",
                    "Delete this mount profile?",
                    "deleteMountProfile",
                    json!([profile["id"]]),
                    cx,
                ));
            if self.data["daemon"]["configId"].is_null() {
                card = card.child(self.muted("Connect to rclone to verify this profile."));
            } else if profile["configId"].is_null()
                || profile["configId"] != self.data["daemon"]["configId"]
            {
                card = card.child(self.muted(if profile["configId"].is_null() {
                    "Not bound to a configuration"
                } else {
                    "Saved for another rclone configuration"
                }));
                buttons = buttons.child(self.confirm_action(
                    format!("bind-{key}"),
                    "Bind to this configuration",
                    "Move this profile to the current rclone configuration?",
                    "bindProfile",
                    json!(["mount", profile["id"]]),
                    cx,
                ));
            } else {
                card = card.child(self.muted("Remote unavailable"));
            }
            card = card.child(buttons);
        }
        card
    }
    fn menu_trigger(&self, key: &'static str, cx: &mut Context<Self>) -> Stateful<Div> {
        self.button(key, "•••", false, cx, move |s, _| {
            s.view["dropdown"] = if s.view["dropdown"] == key {
                Value::Null
            } else {
                json!(key)
            }
        })
    }
    fn remote_menu(&self, node: &Node, cx: &mut Context<Self>) -> Div {
        let mut menu = col()
            .p_2()
            .bg(self.theme.raised)
            .rounded_md()
            .child(bold(node.name().to_owned()));
        if node.remote["isCrypt"] == true {
            let edit = node.remote.clone();
            let template = edit.clone();
            menu = menu
                .child(self.command(
                    "test-vault",
                    "Test vault",
                    "testRemote",
                    json!([node.name()]),
                    cx,
                ))
                .child(
                    self.button("edit-vault", "Edit vault", false, cx, move |s, cx| {
                        s.open_remote(edit.clone(), cx)
                    }),
                )
                .child(
                    self.button("template", "Use as template", false, cx, move |s, _| {
                        s.open_vault("", &template)
                    }),
                );
        }
        menu.child(self.confirm_action(
            "delete-remote",
            if node.remote["isCrypt"] == true {
                "Delete vault"
            } else {
                "Delete"
            },
            format!("Delete {} from rclone configuration?", node.name()),
            "deleteRemote",
            json!([node.name()]),
            cx,
        ))
    }
    fn mount_menu(&self, node: &Node, route: &Route, cx: &mut Context<Self>) -> Div {
        let mut menu = col()
            .p_2()
            .bg(self.theme.raised)
            .rounded_md()
            .child(bold(route.name().to_owned()));
        if !route.active.is_null() && self.data["daemon"]["mode"] == "managed" {
            menu = menu.child(self.command(
                "reveal",
                "Open folder",
                "revealMount",
                json!([route.active["id"]]),
                cx,
            ));
        }
        if !route.profile.is_null() {
            if !route.active.is_null() {
                menu = menu.child(self.command(
                    "refresh-vfs",
                    "Refresh VFS cache",
                    "vfsRefresh",
                    json!([node.name(), route.path()]),
                    cx,
                ));
            }
            let edit = route.profile.clone();
            menu = menu
                .child(self.button(
                    "edit-mount",
                    "Edit mount profile",
                    false,
                    cx,
                    move |s, cx| s.open_mount("", edit.clone(), cx),
                ))
                .child(self.confirm_action(
                    "delete-profile",
                    "Delete profile",
                    if route.active.is_null() {
                        "Delete this mount profile?"
                    } else {
                        "Delete the profile? The drive will stay mounted."
                    },
                    "deleteMountProfile",
                    json!([route.profile["id"]]),
                    cx,
                ));
        }
        menu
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
        let mut head = row().justify_between().child(self.muted("STORAGE DETAILS"));
        let mut controls = row().child(
            self.command(
                "test-remote",
                "Test connection",
                "testRemote",
                json!([root.name()]),
                cx,
            )
            .flex_1(),
        );
        if root.remote["source"] == "file" {
            let edit = root.remote.clone();
            head = head.child(self.menu_trigger("remote-options", cx));
            controls =
                controls.child(self.button("edit-remote", "Edit", false, cx, move |s, cx| {
                    s.open_remote(edit.clone(), cx)
                }));
        } else {
            head = head.child(self.muted("Environment"));
        }
        let mut pane = self.sidebar_details("storage-details").child(head);
        if self.view["dropdown"] == "remote-options" {
            pane = pane.child(self.remote_menu(root, cx));
        }
        pane = pane
            .child(
                row()
                    .gap_4()
                    .child(
                        self.card()
                            .size(px(52.))
                            .items_center()
                            .justify_center()
                            .child(self.logo(kind, 32.)),
                    )
                    .child(
                        col()
                            .gap_0()
                            .child(bold(root.name().to_owned()).text_size(px(19.)))
                            .child(self.muted(provider_name(kind).to_owned())),
                    ),
            )
            .child(controls)
            .child(self.quota_summary());
        let mut sub = row()
            .justify_between()
            .pt_4()
            .border_t_1()
            .border_color(t.border)
            .child(bold(if encrypted {
                "Encrypted vault"
            } else {
                "Direct access"
            }));
        if encrypted && node.name() != root.name() {
            if node.remote["source"] == "file" {
                sub = sub.child(self.menu_trigger("vault-options", cx));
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
        if self.view["dropdown"] == "vault-options" {
            pane = pane.child(self.remote_menu(node, cx));
        }
        let mut actions = row().mt_auto();
        let remote = name.clone();
        let folder = path.clone();
        actions = actions.child(
            self.button("browse", "Browse", true, cx, move |s, cx| {
                s.browse_to(&remote, &folder, "", cx)
            })
            .flex_1(),
        );
        if let Some(r) = route {
            let mut mount = row()
                .child(drive(
                    if r.active.is_null() { t.muted } else { t.green },
                    40.,
                ))
                .child(
                    col()
                        .flex_1()
                        .gap_0()
                        .child(bold(r.name().to_owned()))
                        .child(self.muted(r.point().to_owned())),
                );
            if !r.profile.is_null() || self.data["daemon"]["mode"] == "managed" {
                mount = mount.child(self.menu_trigger("mount-options", cx));
            }
            pane = pane.child(mount);
            if self.view["dropdown"] == "mount-options" {
                pane = pane.child(self.mount_menu(node, r, cx));
            }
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
                .flex_1(),
            );
        }
        pane = pane.child(self.property("Remote path", format!("{name}:{path}")));
        if encrypted {
            pane = pane.child(
                self.property(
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
                .child(self.property("VFS cache", text(&r.profile["vfsCacheMode"])))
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
                .child(self.property("File names", text(&node.remote["filenameEncryption"])))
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
            self.button("add-mount", "+ Add mount", false, cx, move |s, cx| {
                s.open_mount(&name, Value::Null, cx)
            })
            .flex_1(),
        );
        if root.remote["isCrypt"] != true {
            let target = root.name().to_owned();
            add = add.child(
                self.button("add-vault", "Create vault", false, cx, move |s, _| {
                    s.open_vault(&target, &Value::Null)
                })
                .flex_1(),
            );
        }
        pane.child(actions).child(add)
    }
}
