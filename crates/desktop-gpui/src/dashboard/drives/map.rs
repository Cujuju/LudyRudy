use super::*;
const COMPACT_BAY_WIDTH: f32 = 750.;
fn connector(index: usize, len: usize, t: Theme) -> Div {
    let first = index == 0;
    let last = index + 1 == len;
    let color = t.accent.opacity(0.52);
    div().w(relative(0.09)).h_full().relative().child(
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
    pub(in crate::dashboard) fn drive_bay(&self, cx: &mut Context<Self>) -> Div {
        let t = self.theme;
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
        let selected = self.view["drive"].as_u64().unwrap_or_default() as usize;
        let selected = selected.min(routes.len().saturating_sub(1));
        let mut rows = col().flex_1().min_w_0().gap_0().relative().child(
            div()
                .absolute()
                .top(relative(0.5))
                .w(relative(0.045))
                .h_px()
                .bg(t.accent_light),
        );
        for (index, r) in routes.iter().enumerate() {
            let node = || {
                row()
                    .flex_1()
                    .min_w_0()
                    .h(px(64.))
                    .p_2()
                    .bg(t.surface)
                    .border_1()
                    .rounded(px(10.))
                    .when(selected == index, |d| {
                        d.shadow(vec![
                            gpui::BoxShadow::new(px(0.), px(0.), t.accent.opacity(0.12))
                                .spread_radius(px(3.)),
                        ])
                    })
                    .border_color(if selected == index {
                        t.accent_light
                    } else {
                        t.border_strong
                    })
            };
            let encrypted = r.r["isCrypt"] == true;
            let cap = if r.p.is_null() {
                "External".into()
            } else {
                format!(
                    "{} · {}",
                    if r.active() { "mounted" } else { "Saved" },
                    string(&r.p["vfsCacheMode"])
                )
            };
            let (_, speed) = r.activity(&self.data);
            let status = if !r.active() {
                "Offline".into()
            } else if speed > 0. {
                format!("{}/s", bytes(speed))
            } else {
                "Idle".into()
            };
            rows = rows.child(
                row()
                    .id(("drive", index))
                    .debug_selector(move || format!("drive-{index}"))
                    .flex_none()
                    .h(px(80.))
                    .cursor_pointer()
                    .gap_0()
                    .relative()
                    .on_click(cx.listener(move |s, _, _, cx| {
                        s.view["drive"] = json!(index);
                        cx.notify()
                    }))
                    .role(Role::Button)
                    .aria_label(r.name.clone())
                    .focusable()
                    .tab_stop(true)
                    .focus_visible(move |s| s.bg(t.accent.opacity(0.12)))
                    .hover(move |s| s.bg(t.hover))
                    .child(
                        div()
                            .absolute()
                            .right_0()
                            .w(relative(0.91))
                            .h_px()
                            .bg(t.accent.opacity(0.52)),
                    )
                    .child(connector(index, routes.len(), t))
                    .child(
                        node().child(drive(r.color(t), 40., t)).child(
                            col()
                                .min_w_0()
                                .gap_1()
                                .child(bold(r.name.clone()).truncate())
                                .child(self.muted(cap)),
                        ),
                    )
                    .child(
                        col()
                            .w(relative(0.91 * 0.29))
                            .items_center()
                            .relative()
                            .gap_1()
                            .child(
                                row()
                                    .p_1()
                                    .rounded_full()
                                    .border_1()
                                    .border_color(t.border_strong)
                                    .bg(t.sunken)
                                    .text_size(px(11.))
                                    .child(icon(
                                        if encrypted {
                                            "lock-keyhole"
                                        } else {
                                            "arrow-left-right"
                                        },
                                        13.,
                                        t.accent_light,
                                    ))
                                    .child(if encrypted { "Encrypted" } else { "Direct" }),
                            )
                            .child(self.muted(status).absolute().top(px(32.))),
                    )
                    .child(
                        node().flex_grow(1.05).child(self.logo(&r.kind, 16.)).child(
                            col()
                                .min_w_0()
                                .gap_1()
                                .child(bold(r.target.clone()).truncate())
                                .child(self.muted(provider_name(&r.kind).to_owned())),
                        ),
                    ),
            );
        }
        let mut bay = col().gap_2().flex_1().min_w_0().child(
            row()
                .h(px(38.))
                .child(
                    display_text(
                        "drive-bay-heading",
                        "Active drive bay",
                        self.page_width() <= COMPACT_BAY_WIDTH,
                    )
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
            bay = bay.child(self.muted("No saved mount profiles.").p_4())
        } else {
            let d = &self.data["daemon"];
            let name = daemon_host(d);
            bay = bay.child(
                row()
                    .id("drive-map")
                    .debug_selector(|| "drive-map".into())
                    .gap_0()
                    .min_h_0()
                    .flex_1()
                    .my(px(-8.))
                    .overflow_y_scroll()
                    .when(routes.len() > 3, |d| d.items_start())
                    .child(
                        col()
                            .w(relative(0.18))
                            .gap_0()
                            .items_center()
                            .child(host(t))
                            .child(bold(name))
                            .child(self.muted(format!("{} mounted", mounts.len()))),
                    )
                    .child(rows),
            );
        }
        row()
            .items_stretch()
            .h(px(if routes.is_empty() { 160. } else { 270. }))
            .flex_none()
            .child(bay)
            .when_some(routes.get(selected), |d, r| {
                d.child(self.drive_details(r, cx))
            })
    }
}
