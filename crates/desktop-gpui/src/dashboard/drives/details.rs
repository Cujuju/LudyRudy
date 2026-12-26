use super::*;

impl Desktop {
    pub(super) fn drive_details(&self, r: &Route, cx: &mut Context<Self>) -> Stateful<Div> {
        let t = self.theme;
        let remote = r.remote.clone();
        let path = r.path.clone();
        let mount = if r.active() {
            &r.m["mountPoint"]
        } else {
            &r.p["mountPoint"]
        };
        let daemon = &self.data["daemon"];
        let needs_binding =
            !r.p.is_null() && (r.p["configId"].is_null() || r.p["configId"] != daemon["configId"]);
        let (action, method, id) = if r.active() {
            ("Unmount", "unmount", &r.m["id"])
        } else if needs_binding {
            ("Bind to this configuration", "bindProfile", &r.p["id"])
        } else {
            ("Mount", "mountProfile", &r.p["id"])
        };
        let args = if method == "bindProfile" {
            json!(["mount", id])
        } else {
            json!([id])
        };
        let encrypted = r.r["isCrypt"] == true;
        let compact = self.page_width() <= COMPACT_WIDTH;
        let label = |name| self.muted(name).text_size(px(11.)).line_height(px(16.5));
        let path_text = |s| bold(s).font_family(MONO).min_w_0();
        let warning = if needs_binding {
            Some(if r.p["configId"].is_null() {
                "Not bound to a configuration".to_owned()
            } else {
                "Saved for another rclone configuration".to_owned()
            })
        } else if !r.p.is_null()
            && r.r.is_null()
            && daemon["state"] == "running"
            && self.data["stale"]["remotes"].is_null()
        {
            Some(format!("{} is not in this rclone configuration.", r.remote))
        } else {
            None
        };
        self.card()
            .id("mount-details")
            .debug_selector(|| "mount-details".into())
            .overflow_y_scroll()
            .flex_none()
            .bg(t.sunken)
            .w(relative(0.36))
            .max_w(px(crate::storage::controls::INSPECTOR_WIDTH))
            .text_size(px(12.))
            .line_height(px(18.))
            .p_3()
            .gap_1()
            .child(
                section_heading("MOUNT DETAILS", t.secondary)
                    .debug_selector(|| format!("details-{}", r.key)),
            )
            .child(self.mount_summary(r, cx))
            .child(
                row()
                    .when(compact || needs_binding, |d| {
                        d.flex_col().items_start().gap_1()
                    })
                    .flex_none()
                    .justify_between()
                    .border_t_1()
                    .border_color(t.border)
                    .p_1()
                    .child(
                        col().min_w_0().gap_1().child(label("Mount point")).child(
                            row()
                                .child(icon("hard-drive", 16., t.secondary))
                                .child(path_text(text(mount))),
                        ),
                    )
                    .child(if method == "bindProfile" && daemon["configId"].is_null() {
                        self.muted("Connect to rclone to verify this profile.")
                            .into_any_element()
                    } else if method == "mountProfile"
                        && (r.r.is_null()
                            || !storage::mount_type_available(
                                &self.data,
                                string(&r.p["mountType"]),
                            ))
                    {
                        self.muted("Mount unavailable").into_any_element()
                    } else if method == "bindProfile" && !r.p["configId"].is_null() {
                        self.confirm_action(
                            "dash-mount",
                            action,
                            "Move this mount to the current rclone configuration?",
                            method,
                            args,
                            cx,
                        )
                        .into_any_element()
                    } else {
                        self.command("dash-mount", action, method, args, cx)
                            .px_2()
                            .into_any_element()
                    })
                    .when(r.active() && daemon["mode"] == "managed", |d| {
                        d.child(self.menu_trigger(
                            format!("dash-options-{}", r.key),
                            "Mount options",
                            cx,
                            |cx| {
                                col()
                                    .p_2()
                                    .bg(t.raised)
                                    .rounded_md()
                                    .child(self.open_mount_folder(r.m, cx))
                            },
                        ))
                    }),
            )
            .child(
                row()
                    .when(compact, |d| d.flex_col().items_start().gap_1())
                    .flex_none()
                    .border_t_1()
                    .border_color(t.border)
                    .justify_between()
                    .child(
                        col().gap_1().child(label("Access")).child(
                            row()
                                .font_weight(FontWeight::SEMIBOLD)
                                .when(encrypted, |d| d.text_color(t.accent_light))
                                .child(icon(
                                    if encrypted {
                                        "lock-keyhole"
                                    } else {
                                        "arrow-left-right"
                                    },
                                    16.,
                                    if encrypted {
                                        t.accent_light
                                    } else {
                                        t.secondary
                                    },
                                ))
                                .child(if encrypted { "Encrypted" } else { "Direct" }),
                        ),
                    )
                    .p_1()
                    .rounded_sm()
                    .when(encrypted, |d| {
                        d.bg(t.accent.opacity(0.14))
                            .border_color(t.accent.opacity(0.52))
                    })
                    .when(encrypted && !r.r["filenameEncryption"].is_null(), |d| {
                        d.child(
                            col()
                                .gap_0()
                                .when(!compact, |d| d.items_end())
                                .text_size(px(10.))
                                .line_height(px(15.))
                                .text_color(t.secondary)
                                .child(format!("{} filenames", string(&r.r["filenameEncryption"])))
                                .child(if r.r["directoryNameEncryption"] == true {
                                    "Directory names encrypted"
                                } else {
                                    "Directory names visible"
                                }),
                        )
                    }),
            )
            .child(
                row()
                    .when(compact, |d| d.flex_col().items_start().gap_1())
                    .flex_none()
                    .justify_between()
                    .p_1()
                    .border_t_1()
                    .border_color(t.border)
                    .child(
                        col()
                            .min_w_0()
                            .gap_1()
                            .child(label("Storage target"))
                            .child(
                                row()
                                    .child(self.logo(&r.kind, 16.))
                                    .child(path_text(r.target.clone())),
                            ),
                    )
                    .when(!needs_binding && !r.r.is_null(), |d| {
                        d.child(
                            self.icon_button(
                                "dash-browse",
                                "folder-open",
                                "Browse",
                                true,
                                cx,
                                move |s, cx| s.browse_to(&remote, &path, "", cx),
                            )
                            .px_2()
                            .debug_selector(|| "dash-browse".into()),
                        )
                    }),
            )
            .when_some(warning, |d, message| {
                d.child(
                    self.muted(message)
                        .debug_selector(|| "drive-warning".into())
                        .text_size(px(11.)),
                )
            })
            .when(daemon["mode"] == "attached", |d| {
                d.child(
                    self.muted(format!("Path on {}", daemon_host(&self.data["daemon"])))
                        .text_size(px(11.)),
                )
            })
    }
}

#[gpui::test]
fn browse_requires_the_saved_configuration_and_a_known_remote(cx: &mut gpui::TestAppContext) {
    let (app, cx) = cx.add_window_view(Desktop::fixture);
    cx.update(|w, cx| w.draw(cx).clear(cx));
    assert!(cx.debug_bounds("dash-browse").is_some());
    assert!(cx.debug_bounds("Mount options").is_none());
    for (bound, stale, warning) in [
        (false, false, true),
        (true, true, false),
        (true, false, true),
    ] {
        app.update(cx, |s, cx| {
            s.data["mounts"] = json!([]);
            let config = if bound {
                s.data["remotes"] = json!([]);
                s.data["daemon"]["configId"].clone()
            } else {
                json!("another")
            };
            s.data["settings"]["mounts"][0]["configId"] = config;
            s.data["stale"]["remotes"] = if stale {
                json!("unavailable")
            } else {
                Value::Null
            };
            cx.notify();
        });
        cx.update(|w, cx| w.draw(cx).clear(cx));
        assert!(cx.debug_bounds("dash-browse").is_none());
        assert_eq!(cx.debug_bounds("drive-warning").is_some(), warning);
    }
}

#[gpui::test]
fn managed_mount_menu_offers_open_folder(cx: &mut gpui::TestAppContext) {
    let (app, cx) = cx.add_window_view(Desktop::fixture);
    app.update(cx, |s, cx| {
        s.data["daemon"]["mode"] = json!("managed");
        cx.notify();
    });
    cx.update(|w, cx| w.draw(cx).clear(cx));
    let menu = cx.debug_bounds("Mount options").unwrap();
    cx.simulate_click(menu.center(), Default::default());
    cx.update(|w, cx| w.draw(cx).clear(cx));
    assert!(cx.debug_bounds("open-mount-folder").is_some());
}
