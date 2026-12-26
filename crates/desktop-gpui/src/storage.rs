use super::*;
mod auth;
mod brand;
mod capabilities;
mod catalog;
pub(crate) mod controls;
mod details;
mod folder;
mod groups;
mod mount;
mod remote;
mod vault;
pub(crate) use capabilities::mount_type_available;
use catalog::provider_name;
use controls::*;
use groups::*;

impl Desktop {
    fn groups(&self) -> Groups<'_> {
        Groups::new(&self.data, self.view["mountedOnly"] == true)
    }
    pub(crate) fn selected_storage_name(&self) -> String {
        self.groups()
            .selection(&self.view)
            .map(|(_, n, _)| n.name().to_owned())
            .unwrap_or_default()
    }
    fn select_storage(&mut self, name: &str, route: &str) {
        self.view["selectedRemote"] = json!(name);
        self.view["selectedRoute"] = json!(route);
        self.view["dropdown"] = Value::Null;
    }
    fn route_line(
        &self,
        node: &Node,
        route: &Route,
        provider_type: &str,
        selected: bool,
        cx: &mut Context<Self>,
    ) -> Stateful<Div> {
        let t = self.theme;
        let name = node.name().to_owned();
        let key = route.key();
        let encrypted = node.remote["isCrypt"] == true;
        let label = if encrypted {
            node.remote["config"]["remote"]
                .as_str()
                .unwrap_or("Unavailable")
                .into()
        } else {
            format!("{name}:{}", route.path())
        };
        let color = if selected || encrypted {
            t.accent_light
        } else {
            t.secondary
        };
        let rail = || div().flex_1().h(px(1.)).bg(color);
        let link = row()
            .gap_1()
            .text_color(color)
            .child(icon(
                if encrypted {
                    "lock-keyhole"
                } else {
                    "arrow-left-right"
                },
                14.,
                color,
            ))
            .child(if encrypted { "Encrypted" } else { "Direct" })
            .when(encrypted, |b| {
                b.px_2()
                    .py_1()
                    .rounded_md()
                    .bg(t.surface)
                    .border_1()
                    .border_color(t.accent.opacity(0.52))
            });
        row()
            .id(SharedString::from(key.clone()))
            .cursor_pointer()
            .min_h(px(86.))
            .gap_3()
            .px_4()
            .py_3()
            .bg(t.sunken)
            .border_t_1()
            .border_color(t.border)
            .hover(move |s| s.border_color(t.accent_light))
            .child(
                row()
                    .flex_1()
                    .min_w_0()
                    .child(drive(
                        if route.active["status"] == "mounted" {
                            t.green
                        } else {
                            t.muted
                        },
                        40.,
                    ))
                    .child(
                        col()
                            .gap_1()
                            .min_w_0()
                            .child(bold(route.name().to_owned()).truncate())
                            .child(self.muted(route.point().to_owned()).truncate()),
                    ),
            )
            .child(row().flex_1().child(rail()).child(link).child(rail()))
            .child(
                row()
                    .flex_1()
                    .min_w_0()
                    .child(self.logo(provider_type, 24.))
                    .child(
                        col()
                            .gap_1()
                            .min_w_0()
                            .child(bold(label).truncate())
                            .child(self.muted(route.status(&self.data["stats"])).truncate()),
                    ),
            )
            .on_click(cx.listener(move |s, _, _, cx| {
                s.select_storage(&name, &key);
                cx.notify()
            }))
    }
    fn remote_group(
        &self,
        group: &Group,
        selected: bool,
        selected_key: &str,
        cx: &mut Context<Self>,
    ) -> Div {
        let t = self.theme;
        let mut header = row()
            .px_4()
            .py_2()
            .min_h(px(54.))
            .flex_wrap()
            .when(selected, |b| b.bg(t.accent.opacity(0.14)));
        let mut saved = false;
        let mut active = false;
        for (index, n) in group.iter().enumerate() {
            let name = n.name().to_owned();
            let kind = string(&n.remote["type"]);
            let mut chip = row()
                .id(SharedString::from(format!("remote-{name}")))
                .cursor_pointer()
                .hover(move |b| b.text_color(t.accent_light));
            if index == 0 {
                chip = chip
                    .child(self.logo(kind, 24.))
                    .child(bold(name.clone()).text_size(px(15.)))
                    .child(self.muted(format!("· {}", provider_name(kind))));
            } else {
                chip = chip
                    .text_color(t.accent_light)
                    .child("↳")
                    .child(icon("lock-keyhole", 13., t.accent_light))
                    .child(bold(name.clone()));
            }
            if n.remote["source"] == "environment" {
                chip = chip.child(self.muted("Environment"));
            }
            header = header.child(chip.on_click(cx.listener(move |s, _, _, cx| {
                s.select_storage(&name, "");
                cx.notify();
            })));
            saved |= !n.routes.is_empty();
            active |= n.routes.iter().any(|r| r.active["status"] == "mounted");
        }
        header = header.child(
            row()
                .ml_auto()
                .text_color(t.secondary)
                .when(active, |b| {
                    b.child(div().rounded_full().size(px(8.)).bg(t.green))
                })
                .child(if active {
                    "Mounted"
                } else if saved {
                    "Saved"
                } else {
                    "No mounts"
                })
                .child(icon("chevron-right", 15., t.secondary)),
        );
        let mut card = self
            .card()
            .gap_0()
            .overflow_hidden()
            .flex_none()
            .when(selected, |b| b.border_color(t.accent_light))
            .child(header);
        for n in group {
            for route in &n.routes {
                card = card.child(self.route_line(
                    n,
                    route,
                    string(&group[0].remote["type"]),
                    selected && route.key() == selected_key,
                    cx,
                ));
            }
        }
        card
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
                self.button("add-remote", "+  Add remote", true, cx, move |s, cx| {
                    if connected {
                        s.open_remote(Value::Null, cx)
                    }
                })
                .when(!connected, |b| b.opacity(0.55)),
            );
        let mut pane = col()
            .id("remote-list")
            .h_full()
            .min_w_0()
            .flex_1()
            .overflow_y_scroll()
            .pr_1()
            .child(head)
            .child(
                row()
                    .mt_3()
                    .text_color(t.secondary)
                    .child(bold("REMOTES").text_size(px(11.)))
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
                            .child(icon("hard-drive", 15., t.secondary))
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
            pane = pane.child(self.muted("OTHER MOUNTS"));
            for route in &tree.other {
                pane = pane.child(self.other_route(route, cx));
            }
        }
        if !mounts.is_empty() {
            pane = pane.child(
                row()
                    .mt_auto()
                    .border_t_1()
                    .border_color(t.border)
                    .pt_2()
                    .justify_end()
                    .child(self.confirm_action(
                        "unmount-all",
                        "Unmount all",
                        "Unmount every active drive?",
                        "unmountAll",
                        json!([]),
                        cx,
                    )),
            );
        }
        if self.stack_inspector() {
            if let Some((group, node, route)) = selected {
                pane = pane.child(self.storage_details(&group[0], node, route, cx));
            }
            return pane.into_any_element();
        }
        let mut page = row().gap_3().size_full().child(pane);
        if let Some((group, node, route)) = selected {
            page = page.child(self.storage_details(&group[0], node, route, cx));
        }
        page.into_any_element()
    }
}
