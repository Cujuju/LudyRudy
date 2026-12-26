use super::*;

const ROUTE_HEIGHT: f32 = 86.;
const DOT_TILE: f32 = 16.;
// CSS radial-gradient(ellipse at center, surface, sunken 78%) uses farthest-corner:
// 0.78 * 0.5 * sqrt(2) = 0.551543.
const WELL_RADIUS: f32 = 0.78 * 0.5 * std::f32::consts::SQRT_2;

fn backdrop(t: Theme, width: f32, scale: f32) -> Img {
    let w = width.round().max(320.);
    let x = ((w - DOT_TILE) / 2.).rem_euclid(DOT_TILE);
    let y = ((ROUTE_HEIGHT - DOT_TILE) / 2.).rem_euclid(DOT_TILE);
    let sunken = hex(t.sunken);
    let surface = hex(t.surface);
    let border = hex(t.border);
    art(
        format!(
            r##"<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{ROUTE_HEIGHT}">
    <defs><radialGradient id="well" r="{WELL_RADIUS}"><stop stop-color="{surface}"/><stop offset="1" stop-color="{sunken}"/></radialGradient>
    <pattern id="dots" width="{DOT_TILE}" height="{DOT_TILE}" x="{x}" y="{y}" patternUnits="userSpaceOnUse"><circle cx="8" cy="8" r="1.1" fill="{border}" opacity="{}"/></pattern></defs>
    <rect width="100%" height="100%" fill="url(#well)"/><rect width="100%" height="100%" fill="url(#dots)"/></svg>"##,
            t.border.a
        ),
        w,
        ROUTE_HEIGHT,
        scale,
    )
    .absolute()
    .inset_0()
    .size_full()
    .object_fit(gpui::ObjectFit::Fill)
}
impl Desktop {
    fn route_line(
        &self,
        node: &Node,
        route: &Route,
        provider_type: &str,
        multiple: bool,
        selected: bool,
        cx: &mut Context<Self>,
    ) -> Stateful<Div> {
        let t = self.theme;
        let name = node.name().to_owned();
        let key = route.key();
        let encrypted = node.remote["isCrypt"] == true;
        let mut status = route.status(&self.data["stats"]);
        if multiple {
            status = format!("{name} · {status}");
        }
        let label = if encrypted {
            node.remote["config"]["remote"]
                .as_str()
                .unwrap_or("Unavailable")
                .into()
        } else {
            format!("{name}:{}", route.path())
        };
        let color = if selected {
            t.accent_light
        } else {
            t.secondary
        };
        let dot = || div().size(px(4.)).flex_none().rounded_full().bg(color);
        let rail = || {
            row()
                .flex_1()
                .gap_0()
                .child(dot())
                .child(div().flex_1().h(px(1.)).bg(color))
                .child(dot())
        };
        let link = row()
            .gap_2()
            .text_color(if encrypted { t.accent_text() } else { color })
            .text_size(px(12.))
            .font_weight(FontWeight::SEMIBOLD)
            .child(icon(
                if encrypted {
                    "lock-keyhole"
                } else {
                    "arrow-left-right"
                },
                14.,
                if encrypted { t.accent_text() } else { color },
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
        let route_w = if self.stack_inspector() {
            self.page_width()
        } else {
            self.page_width() - INSPECTOR_WIDTH - crate::frame::PAGE_MARGIN
        };
        row()
            .id(SharedString::from(key.clone()))
            .relative()
            .role(Role::Button)
            .aria_label(route.name().to_owned())
            .aria_selected(selected)
            .focusable()
            .tab_stop(true)
            .focus_visible(move |s| s.shadow(t.focus_ring()))
            .cursor_pointer()
            .min_h(px(ROUTE_HEIGHT))
            .gap_3()
            .px_4()
            .py_3()
            .child(backdrop(t, route_w, self.scale).rounded_b(px(9.)))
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
                            t.secondary
                        },
                        40.,
                        t,
                        self.scale,
                    ))
                    .child(
                        col()
                            .gap_1()
                            .min_w_0()
                            .child(bold(route.name().to_owned()).truncate())
                            .child(
                                self.muted(route.point().to_owned())
                                    .when(cfg!(windows), |d| d.font_family("Consolas"))
                                    .text_size(px(11.))
                                    .truncate(),
                            ),
                    ),
            )
            .child(row().flex_1().child(rail()).child(link).child(rail()))
            .child(
                row()
                    .flex_1()
                    .min_w_0()
                    .flex_grow(1.1)
                    .child(self.logo(provider_type, 20.))
                    .child(
                        col()
                            .gap_1()
                            .min_w_0()
                            .child(bold(label).truncate())
                            .child(self.muted(status).text_size(px(11.)).truncate()),
                    ),
            )
            .on_click(cx.listener(move |s, _, _, cx| {
                s.select_storage(&name, &key);
                cx.notify()
            }))
    }
    pub(super) fn remote_group(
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
            .text_size(px(12.))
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
                .role(Role::Button)
                .aria_label(name.clone())
                .focusable()
                .tab_stop(true)
                .focus_visible(move |b| b.shadow(t.focus_ring()))
                .hover(move |b| b.text_color(t.accent_light).underline());
            if index == 0 {
                chip = chip
                    .child(
                        self.card()
                            .size(px(32.))
                            .items_center()
                            .justify_center()
                            .bg(t.sunken)
                            .child(self.logo(kind, 20.)),
                    )
                    .child(bold(name.clone()).text_size(px(15.)))
                    .child(self.muted(format!("· {}", provider_name(kind))));
            } else {
                chip = chip
                    .text_color(t.accent_text())
                    .gap_1()
                    .child(
                        art(
                            format!(
                                r#"<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path d="M4 4v7a4 4 0 0 0 4 4h12m-6-6 6 6-6 6" stroke="{}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" fill="none"/></svg>"#,
                                hex(t.accent_text())
                            ),
                            14.,
                            14.,
                            self.scale,
                        )
                        .size(px(14.)),
                    )
                    .child(icon("lock-keyhole", 13., t.accent_light))
                    .child(bold(name.clone()).when(
                        selected && n.routes.iter().any(|r| r.key() == selected_key)
                            || self.view["selectedRemote"] == name,
                        |b| b.underline(),
                    ));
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
                    b.child(div().rounded_full().size(px(8.)).bg(t.green).shadow(vec![
                            gpui::BoxShadow::new(px(0.), px(0.), t.green.opacity(0.14))
                                .spread_radius(px(4.)),
                        ]))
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
            .when(selected, |b| {
                b.border_color(t.accent_light).shadow(vec![
                    gpui::BoxShadow::new(px(0.), px(0.), t.accent_light).spread_radius(px(1.)),
                    gpui::BoxShadow::new(px(0.), px(0.), t.accent.opacity(0.14))
                        .blur_radius(px(20.)),
                ])
            })
            .child(header);
        let multiple = group
            .iter()
            .filter(|n| !n.routes.is_empty())
            .nth(1)
            .is_some();
        for n in group {
            for route in &n.routes {
                card = card.child(self.route_line(
                    n,
                    route,
                    string(&group[0].remote["type"]),
                    multiple,
                    selected && route.key() == selected_key,
                    cx,
                ));
            }
        }
        card
    }
}
