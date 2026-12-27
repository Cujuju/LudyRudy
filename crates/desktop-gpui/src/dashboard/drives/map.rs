use super::*;
mod glow;
const HOST_BREAKPOINT: f32 = 900.;
const BRANCH: f32 = 0.09;
const LINK: f32 = 0.29;
const RING: f32 = 3.;
const NODE_HEIGHT: f32 = 64.;
const ROUTE_PADDING: f32 = 8.;
fn connector(index: usize, len: usize, t: Theme) -> Div {
    let first = index == 0;
    let last = index + 1 == len;
    let color = t.accent.opacity(0.52);
    div()
        .debug_selector(move || format!("branch-{index}"))
        .w(relative(BRANCH))
        .h_full()
        .relative()
        .child(
            div()
                .absolute()
                .right_0()
                .w(relative(0.5))
                .border_color(color)
                .when(len == 1, |d| d.top(relative(0.5)).border_t_1())
                .when(first && !last, |d| {
                    d.bottom_0()
                        .h(relative(0.5))
                        .border_t_1()
                        .border_l_1()
                        .rounded_tl(px(16.))
                })
                .when(last && !first, |d| {
                    d.top_0()
                        .h(relative(0.5))
                        .border_b_1()
                        .border_l_1()
                        .rounded_bl(px(16.))
                })
                .when(!first && !last, |d| {
                    d.top_0().h_full().border_l_1().child(
                        div()
                            .absolute()
                            .top(relative(0.5))
                            .w_full()
                            .h_px()
                            .bg(color),
                    )
                }),
        )
}
impl Desktop {
    pub(in crate::dashboard) fn drive_bay(
        &self,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Div {
        let t = self.theme;
        let host_visible = self.page_width() > HOST_BREAKPOINT;
        let compact = self.page_width() <= COMPACT_WIDTH;
        let route_width = if host_visible { 1. - BRANCH } else { 1. };
        let mounts = list(&self.data["mounts"]);
        let remotes = list(&self.data["remotes"]);
        let profiles = list(&self.data["settings"]["mounts"]);
        let routes = profiles
            .iter()
            .map(|p| {
                Route::new(
                    p,
                    mounts
                        .iter()
                        .find(|m| m["profileId"] == p["id"])
                        .unwrap_or(&Value::Null),
                    remotes,
                )
            })
            .chain(
                mounts
                    .iter()
                    .filter(|m| m["profileId"].is_null())
                    .map(|m| Route::new(&Value::Null, m, remotes)),
            )
            .collect::<Vec<_>>();
        let selected = routes
            .iter()
            .position(|r| self.view["drive"] == r.key)
            .unwrap_or_default();
        let mut rows = col()
            .flex_1()
            .min_w_0()
            .gap_0()
            .relative()
            .when(host_visible, |d| {
                d.child(
                    div()
                        .absolute()
                        .top(relative(0.5))
                        .w(relative(BRANCH / 2.))
                        .h_px()
                        .bg(t.accent_light),
                )
            });
        for (index, r) in routes.iter().enumerate() {
            let key = r.key.clone();
            let node = || {
                row()
                    .flex_1()
                    .min_w_0()
                    .min_h(px(NODE_HEIGHT))
                    .when(compact, |d| d.flex_col().items_start())
                    .p_2()
                    .bg(t.surface)
                    .border_1()
                    .rounded(px(10.))
                    .when(selected == index, |d| {
                        d.shadow(vec![
                            gpui::BoxShadow::new(px(0.), px(0.), t.accent.opacity(0.12))
                                .spread_radius(px(RING)),
                        ])
                    })
                    .border_color(if selected == index {
                        t.accent_light
                    } else {
                        t.border_strong
                    })
                    .when(selected != index, |d| {
                        d.group_hover(r.key.clone(), |s| s.border_color(t.accent.opacity(0.52)))
                    })
            };
            let encrypted = r.r["isCrypt"] == true;
            let state = r.m["status"].as_str().unwrap_or("Saved");
            let cap = if r.p.is_null() {
                state.into()
            } else {
                format!("{state} · {}", string(&r.p["vfsCacheMode"]))
            };
            let (count, speed) = r.activity(&self.data);
            let status = if count > 0 {
                format!("{}/s", bytes(speed))
            } else if !r.active() {
                "Offline".into()
            } else {
                "Idle".into()
            };
            rows = rows.child(
                row()
                    .id(key.clone())
                    .group(key.clone())
                    .debug_selector(move || format!("drive-{index}"))
                    .flex_none()
                    .when(host_visible, |d| d.h(px(NODE_HEIGHT + 2. * ROUTE_PADDING)))
                    .when(!host_visible, |d| d.py(px(ROUTE_PADDING)))
                    .cursor_pointer()
                    .gap_0()
                    .relative()
                    .on_click(cx.listener(move |s, _, _, cx| {
                        s.view["drive"] = json!(key);
                        cx.notify()
                    }))
                    .role(Role::Button)
                    .aria_toggled((selected == index).into())
                    .aria_label(r.name.clone())
                    .focusable()
                    .tab_stop(true)
                    .rounded(px(6.))
                    .focus_visible(move |s| s.shadow(t.inner_focus_ring()))
                    .child(
                        div()
                            .absolute()
                            .right_0()
                            .w(relative(route_width))
                            .h_px()
                            .bg(t.accent.opacity(0.52)),
                    )
                    .when(host_visible, |d| d.child(connector(index, routes.len(), t)))
                    .child(
                        node().child(drive(r.color(t), 40., t, self.scale)).child(
                            col()
                                .when(compact, |d| d.w_full())
                                .min_w_0()
                                .gap_1()
                                .child(
                                    bold(r.name.clone())
                                        .font_weight(FontWeight::BOLD)
                                        .truncate(),
                                )
                                .child(self.muted(cap).text_size(px(11.)).line_height(px(16.5))),
                        ),
                    )
                    .child(
                        col()
                            .w(relative(route_width * LINK))
                            .items_center()
                            .relative()
                            .gap_1()
                            .child(
                                row()
                                    .gap_1()
                                    .p(px(6.))
                                    .rounded_full()
                                    .border_1()
                                    .border_color(if encrypted {
                                        t.accent.opacity(0.52)
                                    } else {
                                        t.border
                                    })
                                    .text_color(if encrypted {
                                        t.accent_light
                                    } else {
                                        t.secondary
                                    })
                                    .line_height(px(16.5))
                                    .bg(t.sunken)
                                    .text_size(px(11.))
                                    .child(icon(
                                        if encrypted {
                                            "lock-keyhole"
                                        } else {
                                            "arrow-left-right"
                                        },
                                        13.,
                                        if encrypted {
                                            t.accent_light
                                        } else {
                                            t.secondary
                                        },
                                    ))
                                    .child(if encrypted { "Encrypted" } else { "Direct" }),
                            )
                            .child(
                                self.muted(status)
                                    .text_size(px(11.))
                                    .line_height(px(16.5))
                                    .absolute()
                                    .top(px(34.)),
                            ),
                    )
                    .child(
                        node().flex_grow(1.05).child(self.logo(&r.kind, 16.)).child(
                            col()
                                .when(compact, |d| d.w_full())
                                .min_w_0()
                                .gap_1()
                                .child(
                                    bold(r.target.clone())
                                        .font_weight(FontWeight::BOLD)
                                        .truncate(),
                                )
                                .child(
                                    self.muted(if r.r.is_null() {
                                        "Unavailable".to_owned()
                                    } else {
                                        provider_name(&r.kind).to_owned()
                                    })
                                    .text_size(px(11.))
                                    .line_height(px(16.5)),
                                ),
                        ),
                    ),
            );
        }
        let mut bay = col().gap_2().flex_1().min_w_0().child(
            row()
                .h(px(38.))
                .child(
                    display_text("drive-bay-heading", "Active drive bay", compact)
                        .role(Role::Heading)
                        .aria_level(2)
                        .font_weight(FontWeight(650.))
                        .mr_auto(),
                )
                .child(
                    self.command("bay-refresh", "", "refresh", json!([]), cx)
                        .aria_label("Refresh")
                        .child(icon("refresh-cw", 15., t.text)),
                )
                .child(
                    self.icon_button("new-mount", "plus", "New mount", true, cx, |s, cx| {
                        if let Some(r) = list(&s.data["remotes"]).first() {
                            s.open_mount(&text(&r["name"]), Value::Null, cx)
                        }
                    })
                    .when(remotes.is_empty(), |b| b.opacity(0.55)),
                ),
        );
        if routes.is_empty() {
            let message = if self.data["daemon"]["state"] != "running" || !remotes.is_empty() {
                "No saved mount profiles."
            } else if !self.data["stale"]["remotes"].is_null() {
                "The remote list could not be loaded."
            } else {
                "Connect a remote before creating a mount profile."
            };
            bay = bay.child(self.muted(message).p_4())
        } else {
            let d = &self.data["daemon"];
            let name = daemon_host(d);
            let mounted = mounts.iter().filter(|m| m["status"] == "mounted").count();
            let map = row()
                .id("drive-map")
                .debug_selector(|| "drive-map".into())
                .gap_0()
                .size_full()
                .px(px(RING))
                .when(!host_visible || routes.len() > 3, |d| d.items_start())
                .when(host_visible, |d| {
                    d.child(
                        col()
                            .debug_selector(|| "drive-host".into())
                            .w(relative(0.18))
                            .gap_0()
                            .items_center()
                            .child(host(t, self.scale))
                            .child(bold(name).font_weight(FontWeight::BOLD))
                            .child(self.muted(format!("{mounted} mounted")).text_size(px(11.))),
                    )
                })
                .child(rows);
            bay = bay.child(
                div()
                    .relative()
                    .min_h_0()
                    .flex_1()
                    .my(px(-ROUTE_PADDING))
                    .mx(px(-RING))
                    .child(glow::background(t, window, cx))
                    .child(self.scroll(map)),
            );
        }
        row()
            .items_stretch()
            .h(px(if routes.is_empty() { 160. } else { 270. }))
            .flex_none()
            .child(bay)
            .when_some(routes.get(selected), |d, r| {
                d.child(self.scroll(self.drive_details(r, cx)))
            })
    }
}
