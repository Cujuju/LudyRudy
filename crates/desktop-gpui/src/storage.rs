use super::*;
mod auth;
mod brand;
mod capabilities;
mod catalog;
pub(crate) mod controls;
mod details;
mod folder;
mod groups;
mod menus;
mod mount;
mod remote;
mod routes;
mod vault;
pub(crate) use capabilities::mount_type_available;
pub(crate) use catalog::provider_name;
use controls::*;
use groups::*;
pub(crate) use remote::CATALOG_FILTER;

impl Desktop {
    fn groups(&self) -> Groups<'_> {
        Groups::new(&self.data, self.view["mountedOnly"] == true)
    }
    pub(crate) fn selected_storage_name(&self) -> String {
        let Some(name) = self.view["storageQuota"]["remote"].as_str() else {
            return String::new();
        };
        if self.view["storageQuota"] == self.quota_target(name)
            && self
                .groups()
                .selection(&self.view)
                .is_some_and(|(_, n, _)| n.name() == name)
        {
            return name.to_owned();
        }
        String::new()
    }
    fn quota_target(&self, name: &str) -> Value {
        json!({"remote":name,"session":self.data["daemon"]["sessionId"],"config":self.data["daemon"]["configId"],"revision":self.data["remoteRevision"]})
    }
    fn select_storage(&mut self, name: &str, route: &str) {
        if self.view["storageQuota"]["remote"] != name {
            self.view["storageQuota"] = Value::Null;
        }
        self.view["selectedRemote"] = json!(name);
        self.view["selectedRoute"] = json!(route);
        self.view["dropdown"] = Value::Null;
    }
    pub(crate) fn storage(&self, cx: &mut Context<Self>) -> AnyElement {
        let t = self.theme;
        let mounted_only = self.view["mountedOnly"] == true;
        let connected = self.data["daemon"]["state"] == "running";
        let mounts = list(&self.data["mounts"]);
        let tree = self.groups();
        let selected = tree.selection(&self.view);
        let selected_key = selected
            .and_then(|(_, _, r)| r.map(Route::key))
            .unwrap_or_default();
        let count = tree.roots.iter().flatten().count();
        let vaults = tree
            .roots
            .iter()
            .flatten()
            .filter(|n| n.remote["isCrypt"] == true)
            .count();
        let mounted = mounts.iter().filter(|m| m["status"] == "mounted").count();
        let head = row()
            .flex_wrap()
            .child(title("Storage").mr_auto())
            .child(
                self.segments()
                    .child(
                        self.segment("all", "All storage", !mounted_only, cx, |s, _| {
                            s.view["mountedOnly"] = json!(false)
                        }),
                    )
                    .child(
                        self.segment("mounted", "Mounted", mounted_only, cx, |s, _| {
                            s.view["mountedOnly"] = json!(true)
                        }),
                    ),
            )
            .child(
                self.icon_button(
                    "add-remote",
                    "plus",
                    "Add remote",
                    true,
                    cx,
                    move |s, cx| {
                        if connected {
                            s.open_remote(Value::Null, cx)
                        }
                    },
                )
                .when(!connected, |b| b.opacity(0.55)),
            );
        let mut pane = col()
            .id("remote-list")
            .h_full()
            .min_w_0()
            .flex_1()
            .py_3()
            // The pane clips its content, so it extends over the margins to show the selected card's glow.
            .ml(px(-crate::frame::PAGE_MARGIN))
            .px(px(crate::frame::PAGE_MARGIN))
            .when(!self.stack_inspector(), |d| {
                d.mr(px(-crate::frame::PAGE_MARGIN))
            })
            .child(head)
            .child(
                row()
                    .mt_3()
                    .text_color(t.secondary)
                    .text_size(px(12.))
                    .line_height(px(18.))
                    .child(section_heading("REMOTES", t.secondary))
                    .child(self.muted(format!(
                        "{} provider{} · {} vault{}",
                        count - vaults,
                        if count - vaults == 1 { "" } else { "s" },
                        vaults,
                        if vaults == 1 { "" } else { "s" }
                    )))
                    .child(
                        row()
                            .ml_auto()
                            .child(icon("hard-drive", 15., t.accent_light))
                            .child(format!("{mounted} mounted")),
                    ),
            );
        for group in &tree.roots {
            let active = selected.is_some_and(|(g, _, _)| std::ptr::eq(g, group));
            pane = pane.child(self.remote_group(group, active, &selected_key, cx));
        }
        if tree.roots.is_empty() && tree.other.is_empty() {
            pane = pane.child(
                self.muted(if mounted_only {
                    "No mounted drives."
                } else if connected {
                    "No cloud remotes."
                } else {
                    "Connect to rclone to see configured remotes."
                })
                .p_4(),
            );
        }
        if !tree.other.is_empty() {
            pane = pane.child(
                col()
                    .gap_2()
                    .flex_none()
                    .child(section_heading("OTHER MOUNTS", t.secondary))
                    .children(tree.other.iter().map(|route| self.other_route(route, cx))),
            );
        }
        let footer = row()
            .flex_none()
            .flex_wrap()
            .mt_auto()
            .border_t_1()
            .border_color(t.border)
            .pt_2()
            .children(self.prerequisites(true, cx));
        pane = pane.child(if mounts.is_empty() {
            footer
        } else {
            footer.child(
                self.bare_button(
                    "unmount-all",
                    "Unmount all",
                    t.danger_tint(),
                    cx,
                    controls::confirm(
                        "Unmount all",
                        "Unmount every active drive?",
                        "unmountAll",
                        json!([]),
                    ),
                )
                .child("Unmount all")
                .h(px(32.))
                .px_1()
                .ml_auto()
                .text_size(px(12.)),
            )
        });
        if self.stack_inspector() {
            if let Some((group, node, route)) = selected {
                pane = pane.child(self.storage_details(&group[0], node, route, cx));
            }
            return self.scroll(pane).into_any_element();
        }
        let mut page = row().gap_3().size_full().child(self.scroll(pane));
        if let Some((group, node, route)) = selected {
            page = page.child(self.storage_details(&group[0], node, route, cx));
        }
        page.into_any_element()
    }
}

#[gpui::test]
fn storage_quota_requires_explicit_selection(cx: &mut gpui::TestAppContext) {
    cx.update(|cx| tokio_bridge::init(cx).unwrap());
    let (app, ref mut cx) = cx.add_window_view(Desktop::fixture);
    app.update(cx, |s, cx| {
        s.data["settings"]["general"]["sidebarCollapsed"] = json!(true);
        s.navigate("Storage", cx);
    });
    cx.update(|w, cx| {
        w.resize(gpui::size(px(1280.), px(860.)));
        w.bounds_changed(cx);
        w.draw(cx).clear(cx);
    });
    let details = cx.debug_bounds("storage-details").unwrap();
    assert_eq!(details.right(), px(1280.));
    assert_eq!(details.top(), px(32.));
    app.update(cx, |s, _| {
        assert!(s.selected_storage_name().is_empty());
        assert!(!s.pending.contains("quota"));
    });
    let button = cx.debug_bounds("storage-check-quota").unwrap();
    let options = cx.debug_bounds("Remote options").unwrap();
    cx.simulate_click(options.center(), Default::default());
    cx.update(|w, cx| w.draw(cx).clear(cx));
    let popup = cx.debug_bounds("storage-options").unwrap();
    assert!(popup.right() <= details.right());
    assert!(popup.top() >= options.bottom());
    assert_eq!(cx.debug_bounds("storage-check-quota").unwrap(), button);
    cx.simulate_click(details.center(), Default::default());
    cx.update(|w, cx| w.draw(cx).clear(cx));
    assert!(cx.debug_bounds("storage-options").is_none());
    cx.simulate_click(button.center(), Default::default());
    app.update(cx, |s, _| {
        assert_eq!(s.selected_storage_name(), "gdrive-vault");
        s.data["remoteRevision"] = json!(999);
        assert!(s.selected_storage_name().is_empty());
    });
}
