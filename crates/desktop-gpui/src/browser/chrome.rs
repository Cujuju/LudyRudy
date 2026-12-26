use super::*;

const DISMISSED: &str = "tips.driveSharedClient.dismissed";
const CLIENT_ID_GUIDE: &str = "https://rclone.org/drive/#making-your-own-client-id";
const CLIENT_ID_DETAILS: &str = "This Google Drive remote uses rclone's shared client ID. Every \
    rclone user shares its API quota, so Google rate-limits it and folder listings can stall. \
    rclone is also retiring the shared client. Use your own client ID for faster listings.";

fn shared_client(remote: &Value, remotes: &[Value]) -> bool {
    remote["usesSharedClient"] == true
        || (remote["isCrypt"] == true
            && remotes
                .iter()
                .any(|r| r["name"] == remote["targetRemote"] && r["usesSharedClient"] == true))
}

impl Desktop {
    pub(super) fn browser_toolbar(&self, kind: &str, cx: &mut Context<Self>) -> Div {
        let b = &self.browser_state;
        let remote = text(&b.dir["remote"]);
        let mut crumbs = row().flex_1().flex_wrap().child(
            self.button("remote-select", "", false, cx, |s, _| {
                s.view["dropdown"] = if s.view["dropdown"] == "remotes" {
                    Value::Null
                } else {
                    json!("remotes")
                };
            })
            .aria_label(remote.clone())
            .border_0()
            .bg(gpui::transparent_black())
            .pl_0()
            .max_w(px(235.))
            .child(self.logo(kind, 20.))
            .child(bold(remote.clone()).truncate())
            .child(icon("chevron-down", 14., self.theme.secondary)),
        );
        let root = json!({"remote":remote,"path":""});
        for (i, d) in std::iter::once(&root).chain(&b.trail).enumerate() {
            let crumb = d.clone();
            let label = if i == 0 {
                "Root"
            } else {
                string(&d["path"]).rsplit('/').next().unwrap_or_default()
            };
            crumbs = crumbs
                .child(icon("chevron-right", 13., self.theme.secondary))
                .child(
                    div()
                        .id(("crumb", i))
                        .focusable()
                        .tab_stop(true)
                        .role(Role::Button)
                        .aria_label(label.to_owned())
                        .focus_visible(|s| s.underline())
                        .cursor_pointer()
                        .text_color(if i == b.trail.len() {
                            self.theme.text
                        } else {
                            self.theme.accent_light
                        })
                        .child(label.to_owned())
                        .on_click(cx.listener(move |s, _, _, cx| {
                            s.change_dir(crumb.clone());
                            cx.notify();
                        })),
                );
        }
        let tools = row()
            .flex_wrap()
            .child(crumbs)
            .child(
                div()
                    .w(px(184.))
                    .child(self.field("filter", "Filter filenames", false, cx)),
            );
        let mut modes = self.segments();
        for (id, grid) in [("list", false), ("grid-2x2", true)] {
            modes = modes.child(
                self.segment(id, "", grid == b.listing.grid, cx, move |s, _| {
                    let l = &mut s.browser_state.listing;
                    l.grid = grid;
                    l.selected = None;
                    l.page = 0;
                    l.show_folders = false;
                })
                .aria_label(if grid { "Grid view" } else { "List view" })
                .child(icon(
                    id,
                    16.,
                    if grid == b.listing.grid {
                        self.theme.accent_light
                    } else {
                        self.theme.text
                    },
                )),
            );
        }
        let mut body = col()
            .py_4()
            .border_b_1()
            .border_color(self.theme.border)
            .child(tools.child(modes));
        if self.view["dropdown"] == "remotes" {
            body = body.child(
                row()
                    .flex_wrap()
                    .children(
                        list(&self.data["remotes"])
                            .iter()
                            .enumerate()
                            .map(|(i, r)| {
                                let name = text(&r["name"]);
                                let label = if r["isCrypt"] == true {
                                    format!("{name} (encrypted)")
                                } else {
                                    name.clone()
                                };
                                self.button(
                                    format!("remote-{i}"),
                                    label,
                                    name == remote,
                                    cx,
                                    move |s, _| s.change_dir(json!({"remote":name,"path":""})),
                                )
                            }),
                    ),
            );
        }
        body
    }

    pub(super) fn load_drive_tip(&mut self) {
        if self.page == "Browser" && self.view[DISMISSED].is_null() {
            self.view[DISMISSED] =
                json!(!self.demo && profile::dir().is_ok_and(|p| p.join(DISMISSED).is_file()));
        }
    }
    pub(super) fn show_drive_tip(&self, remote: &Value) -> bool {
        self.view[DISMISSED] != true && shared_client(remote, list(&self.data["remotes"]))
    }
    pub(super) fn drive_tip(&self, cx: &mut Context<Self>) -> Div {
        let t = self.theme;
        let opened = self.view["driveTipOpen"] == true;
        let summary = "Drive’s shared client ID can slow folder listings.";
        let details = col()
            .flex_1()
            .min_w_0()
            .whitespace_normal()
            .gap_1()
            .child(
                row()
                    .id("drive-tip-summary")
                    .focusable()
                    .tab_stop(true)
                    .role(Role::Button)
                    .aria_label(summary)
                    .aria_expanded(opened)
                    .focus_visible(|s| s.underline())
                    .cursor_pointer()
                    .gap_1()
                    .child(icon(
                        if opened {
                            "chevron-down"
                        } else {
                            "chevron-right"
                        },
                        13.,
                        t.secondary,
                    ))
                    .child(div().flex_1().child(summary))
                    .on_click(cx.listener(move |s, _, _, cx| {
                        s.view["driveTipOpen"] = json!(!opened);
                        cx.notify()
                    })),
            )
            .when(opened, |d| d.child(CLIENT_ID_DETAILS));
        row()
            .mt_3()
            .text_size(px(12.))
            .flex_none()
            .min_h(px(38.))
            .py(px(2.))
            .px_3()
            .border_1()
            .border_color(t.amber.opacity(0.38))
            .rounded_md()
            .bg(t.page_fill(t.amber.opacity(0.13)))
            .child(icon("circle-exclamation-point", 15., t.amber))
            .child(details)
            .child(
                self.button("client-guide", "Create a client ID", false, cx, |_, cx| {
                    cx.open_url(CLIENT_ID_GUIDE)
                })
                .bg(gpui::transparent_black())
                .border_0()
                .px_0()
                .text_color(t.accent_light)
                .child(icon("external-link", 13., t.accent_light)),
            )
            .child(
                self.button("dismiss-drive-tip", "", false, cx, |s, _| {
                    s.view[DISMISSED] = json!(true);
                    if !s.demo
                        && let Err(e) = profile::dir().and_then(|p| {
                            std::fs::write(p.join(DISMISSED), b"true").map_err(|e| e.to_string())
                        })
                    {
                        s.error = Some(format!("Could not save Google Drive tip preference. {e}"));
                    }
                })
                .aria_label("Dismiss Google Drive client tip")
                .size(px(32.))
                .px_0()
                .border_0()
                .bg(gpui::transparent_black())
                .child(icon("x", 16., t.secondary)),
            )
    }
    pub(super) fn browser_quota(&self) -> Div {
        let quota = self.answer("quota");
        let (used, total) = (&quota["used"], &quota["total"]);
        if used.is_null() && total.is_null() {
            return self.quota_summary();
        }
        row()
            .text_size(px(12.))
            .child(
                self.bar(
                    "browser-quota-progress",
                    "Storage used",
                    used.as_f64().unwrap_or_default(),
                    total.as_f64().unwrap_or_default(),
                )
                .w(px(100.)),
            )
            .child(format!("{} / {}", size(used), size(total)))
    }
}

#[test]
fn drive_tip_follows_the_selected_vault_target() {
    let remotes =
        json!([{"name":"drive","usesSharedClient":true},{"name":"own","usesSharedClient":false}]);
    let uses_shared = |remote: &Value| shared_client(remote, list(&remotes));
    assert!(uses_shared(&remotes[0]));
    assert!(!uses_shared(&remotes[1]));
    assert!(uses_shared(&json!({"isCrypt":true,"targetRemote":"drive"})));
    assert!(!uses_shared(&json!({"isCrypt":true,"targetRemote":"own"})));
    assert!(!uses_shared(
        &json!({"isCrypt":true,"targetRemote":"removed"})
    ));
}
