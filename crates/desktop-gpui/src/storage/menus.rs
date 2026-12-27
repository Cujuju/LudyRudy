use super::*;

impl Desktop {
    pub(crate) fn open_mount_folder(&self, mount: &Value, cx: &mut Context<Self>) -> Stateful<Div> {
        self.command(
            "reveal",
            "Open folder",
            "revealMount",
            json!([mount["id"]]),
            cx,
        )
        .debug_selector(|| "open-mount-folder".into())
    }
    pub(super) fn other_route(&self, route: &Route, cx: &mut Context<Self>) -> Div {
        let t = self.theme;
        let profile = route.profile;
        let key = route.key();
        let remote = string(&profile["remote"]);
        let mounted = !route.active.is_null();
        let spec = if profile.is_null() {
            text(&route.active["fs"])
        } else {
            format!("{remote}:{}", route.path())
        };
        let mut card = row()
            .px_3()
            .py_2()
            .text_size(px(12.))
            .min_h(px(48.))
            .flex_wrap()
            .rounded(px(10.))
            .border_1()
            .border_color(t.border)
            .bg(t.sunken)
            .child(drive(
                if mounted { t.green } else { t.secondary },
                32.,
                t,
                self.scale,
            ))
            .child(bold(route.name().to_owned()).font_weight(FontWeight::BOLD))
            .child(
                self.muted(spec)
                    .when(cfg!(windows), |d| d.font_family("Consolas")),
            );
        let mut actions = row().ml_auto();
        if mounted {
            actions = actions.child(self.command(
                format!("unmount-{key}"),
                "Unmount",
                "unmount",
                json!([route.active["id"]]),
                cx,
            ));
        } else if self.data["daemon"]["configId"].is_null() {
            card = card.child(self.muted("Connect to rclone to verify this profile."));
        } else if profile["configId"].is_null()
            || profile["configId"] != self.data["daemon"]["configId"]
        {
            let unbound = profile["configId"].is_null();
            card = card.child(
                self.muted(if unbound {
                    "Not bound to a configuration"
                } else {
                    "Saved for another rclone configuration"
                })
                .text_size(px(12.)),
            );
            let args = json!(["mount", profile["id"]]);
            let bind = "Bind to this configuration";
            actions = actions.child(if unbound {
                self.command(format!("bind-{key}"), bind, "bindProfile", args, cx)
            } else {
                self.confirm_action(
                    format!("bind-{key}"),
                    bind,
                    "Move this mount to the current rclone configuration?",
                    "bindProfile",
                    args,
                    cx,
                )
            });
        } else {
            card = card.child(self.muted("Remote unavailable"));
        }
        if !profile.is_null() || self.data["daemon"]["mode"] == "managed" {
            actions = actions.child(self.menu_trigger(
                format!("other-{key}"),
                "Mount options",
                cx,
                |cx| self.mount_menu(remote, route, cx),
            ));
        }
        card.child(actions)
    }
    pub(crate) fn menu_trigger(
        &self,
        key: impl Into<String>,
        label: impl Into<String>,
        cx: &mut Context<Self>,
        menu: impl FnOnce(&mut Context<Self>) -> Div,
    ) -> Div {
        let t = self.theme;
        let key = key.into();
        let label = label.into();
        let selector = label.clone();
        let open = self.view["dropdown"] == key;
        let mut tint = t.icon_tint();
        if label != "Mount options" {
            (tint.rest, tint.hover) = (t.accent_light, t.accent_light);
        }
        let trigger = row()
            .id(SharedString::from(key.clone()))
            .group(BUTTON_GROUP)
            .h(px(24.))
            .w(px(32.))
            .justify_center()
            .rounded_md()
            .focusable()
            .tab_stop(true)
            .role(Role::Button)
            .aria_label(label.clone())
            .aria_expanded(open)
            .debug_selector(move || selector.clone())
            .cursor_pointer()
            .when(open, |b| b.bg(tint.fill))
            .hover(move |b| b.bg(tint.fill))
            .focus_visible(move |b| b.shadow(t.focus_ring()))
            .child(tint.icon("ellipsis", 16.))
            .on_click(cx.listener(move |s, _, _, cx| {
                s.view["dropdown"] = if open { Value::Null } else { json!(key) };
                cx.notify()
            }));
        let mut wrapper = div().relative().flex_none().child(trigger);
        if open {
            let popup = menu(cx)
                .id("storage-options")
                .debug_selector(|| "storage-options".to_owned())
                .w(px(232.))
                .gap_1()
                .border_1()
                .border_color(t.border)
                .shadow_lg()
                .occlude()
                .on_mouse_down_out(cx.listener(|s, _, _, cx| {
                    s.view["dropdown"] = Value::Null;
                    cx.notify()
                }))
                .on_click(cx.listener(|s, _, _, cx| {
                    s.view["dropdown"] = Value::Null;
                    cx.notify()
                }));
            wrapper = wrapper.child(
                div()
                    .absolute()
                    .top(px(28.))
                    .right_0()
                    .child(gpui::deferred(
                        gpui::anchored().anchor(gpui::Anchor::TopRight).child(popup),
                    )),
            );
        }
        wrapper
    }
    pub(super) fn remote_menu(&self, node: &Node, cx: &mut Context<Self>) -> Div {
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
    pub(super) fn mount_menu(&self, remote: &str, route: &Route, cx: &mut Context<Self>) -> Div {
        let mut menu = col()
            .p_2()
            .bg(self.theme.raised)
            .rounded_md()
            .child(bold(route.name().to_owned()));
        if !route.profile.is_null()
            && (route.profile["configId"].is_null()
                || route.profile["configId"] != self.data["daemon"]["configId"])
        {
            menu = menu.child(self.muted(format!(
                "{} · {} cache{}",
                route.point(),
                string(&route.profile["vfsCacheMode"]),
                if route.profile["readOnly"] == true {
                    " · Read-only"
                } else {
                    ""
                }
            )));
        }
        if !route.active.is_null() && self.data["daemon"]["mode"] == "managed" {
            menu = menu.child(self.open_mount_folder(route.active, cx));
        }
        if !route.profile.is_null() {
            if !route.active.is_null() {
                menu = menu.child(self.command(
                    "refresh-vfs",
                    "Refresh VFS cache",
                    "vfsRefresh",
                    json!([remote, route.path()]),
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
}
