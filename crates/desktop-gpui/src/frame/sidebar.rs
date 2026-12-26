use super::*;
use gpui::BoxShadow;
use titlebar::Tip;
impl Desktop {
    fn rail_width(&self) -> f32 {
        if self.data["settings"]["general"]["sidebarCollapsed"] == true {
            67.
        } else {
            166.
        }
    }
    pub(crate) fn page_width(&self) -> f32 {
        self.width - self.rail_width() - 2. * PAGE_MARGIN
    }
    fn tile(&self, i: usize, active: bool) -> Div {
        let style = string(&self.data["settings"]["general"]["sidebarIcons"]);
        let (name, from, to) = TILES[i];
        let light = self.theme.light;
        let base = row()
            .size(px(26.))
            .justify_center()
            .rounded(px(6.))
            .flex_none();
        let from_color = Hsla::from(rgb(from));
        let to_color = Hsla::from(rgb(to));
        let glow =
            |size: f32, color: Hsla| BoxShadow::new(px(0.), px(0.), color).blur_radius(px(size));
        let edge = |color| {
            BoxShadow::new(px(0.), px(0.), color)
                .spread_radius(px(1.))
                .inset()
        };
        let sheen = |a| BoxShadow::new(px(0.), px(1.), white().opacity(a)).inset();
        match style {
            "tiles" => base
                .bg(linear_gradient(
                    160.,
                    linear_color_stop(from_color, 0.),
                    linear_color_stop(to_color, 1.),
                ))
                .shadow(vec![sheen(0.28), edge(gpui::black().opacity(0.14))])
                .child(icon(name, 16., white())),
            "relay" => base
                .bg(linear_gradient(
                    135.,
                    linear_color_stop(if light { white() } else { rgb(0x292856).into() }, 0.),
                    linear_color_stop(rgb(if light { 0xeceeff } else { 0x090b1a }), 1.),
                ))
                .shadow({
                    let ring: Hsla = rgb(if light { 0x2f62f0 } else { 0x8ff8ff }).into();
                    let mut effects = vec![edge(if light {
                        Hsla::from(rgb(0x463cb4)).opacity(0.18)
                    } else {
                        white().opacity(0.18)
                    })];
                    if active {
                        effects.extend([
                            BoxShadow::new(px(0.), px(0.), ring).spread_radius(px(1.5)),
                            glow(12., ring.opacity(0.4)),
                        ]);
                    }
                    effects
                })
                .child(
                    img(format!(
                        "{}{}",
                        PAGES[i],
                        if light { "light" } else { "dark" }
                    ))
                    .size(px(20.)),
                ),
            "neon-ink" => base
                .when(light && !active, |d| {
                    d.group_hover(PAGES[i], |d| d.bg(from_color.opacity(0.24)))
                })
                .when(light, |d| {
                    d.size(px(30.)).rounded_full().bg(if active {
                        to_color
                    } else {
                        from_color.opacity(0.18)
                    })
                })
                .child(icon(
                    name,
                    18.,
                    if light {
                        if active { white() } else { to_color }
                    } else {
                        from_color
                            .to_rgb()
                            .blend(white().opacity(0.5).into())
                            .into()
                    },
                )),
            _ => {
                let (strength, alpha) = if light { (0.35, 0.6) } else { (0.8, 0.05) };
                let effects = |hover: bool| {
                    let mut stack = if light {
                        vec![
                            sheen(1.),
                            edge(white().opacity(0.9)),
                            BoxShadow::new(px(0.), px(1.), Hsla::from(rgb(0x0f172a)).opacity(0.14))
                                .blur_radius(px(3.)),
                        ]
                    } else {
                        vec![sheen(0.22), edge(white().opacity(0.14))]
                    };
                    if active {
                        stack.push(glow(14., from_color.opacity(0.53)))
                    } else if hover {
                        stack.push(glow(8., from_color.opacity(0.33)))
                    }
                    stack
                };
                let glass = art(format!(
                    r##"<svg xmlns="http://www.w3.org/2000/svg" width="52" height="52" viewBox="0 0 26 26"><defs>
                <radialGradient id="g" cx=".3" cy=".28" r="1"><stop stop-color="#{from:06x}" stop-opacity="{strength}"/><stop offset=".62" stop-color="#{to:06x}" stop-opacity=".2"/><stop offset=".8" stop-opacity="0"/></radialGradient></defs>
                <rect x=".5" y=".5" width="25" height="25" rx="6" fill="white" fill-opacity="{alpha}"/>
                <rect x=".5" y=".5" width="25" height="25" rx="6" fill="url(#g)"/></svg>"##
                ));
                base.relative()
                    .shadow(effects(false))
                    .group_hover(PAGES[i], |d| d.shadow(effects(true)))
                    .child(glass.absolute().inset_0().size_full())
                    .child(icon(name, 16., if light { to_color } else { white() }))
            }
        }
    }

    pub(super) fn sidebar(&self, cx: &mut Context<Self>) -> Div {
        let t = self.theme;
        let collapsed = self.data["settings"]["general"]["sidebarCollapsed"] == true;
        let mut rail = col()
            .gap_2()
            .relative()
            .flex_none()
            .w(px(self.rail_width()))
            .h_full()
            .py_4()
            .px_3()
            .bg(t.sunken)
            .border_r_1()
            .border_color(t.border);
        for (i, page) in PAGES.into_iter().enumerate() {
            if i == 4 {
                rail = rail.child(div().flex_1()).child(
                    div()
                        .mx_2()
                        .mb_1()
                        .h_px()
                        .when(!collapsed, |d| d.bg(t.border)),
                );
            }
            let active = self.page == page;
            let neon = !t.light && self.data["settings"]["general"]["sidebarIcons"] == "neon-ink";
            let hue = Hsla::from(rgb(TILES[i].1));
            let count = match page {
                "Storage" => list(&self.data["mounts"]).len(),
                "Transfers" => list(&self.data["runs"])
                    .iter()
                    .filter(|j| j["finishedAt"].is_null())
                    .count(),
                _ => 0,
            };
            rail = rail.child(
                row()
                    .id(page)
                    .group(page)
                    .role(Role::Button)
                    .aria_label(page)
                    .aria_selected(active)
                    .when(count > 0, |d| d.aria_description(format!("{count} active")))
                    .when(collapsed, |d| {
                        d.tooltip(move |_, cx| {
                            cx.new(|_| {
                                Tip(
                                    if count > 0 {
                                        format!("{page} ({count} active)")
                                    } else {
                                        page.into()
                                    },
                                    t,
                                )
                            })
                            .into()
                        })
                    })
                    .focusable()
                    .tab_stop(true)
                    .relative()
                    .cursor_pointer()
                    .h(px(42.))
                    .rounded(px(6.))
                    .text_color(t.secondary)
                    .when(collapsed, |d| d.justify_center())
                    .when(!collapsed, |d| d.px_2())
                    .when(active, |d| {
                        let ring = if neon {
                            hue.opacity(0.4)
                        } else {
                            t.accent_light.opacity(0.28)
                        };
                        d.bg(if neon {
                            hue.opacity(0.12)
                        } else {
                            t.accent.opacity(0.14)
                        })
                        .shadow(vec![
                            BoxShadow::new(px(0.), px(0.), ring)
                                .spread_radius(px(1.))
                                .inset(),
                        ])
                        .text_color(if neon {
                            t.text
                        } else {
                            t.accent_text()
                        })
                    })
                    .when(!active, |d| {
                        d.hover(move |s| s.bg(t.input.opacity(0.45)).text_color(t.text))
                    })
                    .focus_visible(move |s| s.shadow(t.focus_ring()))
                    .on_click(cx.listener(move |s, e: &ClickEvent, _, cx| {
                        if e.click_count() == 2 {
                            s.toggle_sidebar(cx)
                        } else if s.page != page {
                            if page == "Settings" {
                                s.section = "General";
                            }
                            s.navigate(page, cx);
                        }
                    }))
                    .child(self.tile(i, active))
                    .when(!collapsed, |d| d.child(page))
                    .when(count > 0, |d| {
                        d.child(
                            div()
                                .ml_auto()
                                .text_color(t.secondary)
                                .text_center()
                                .text_size(px(11.))
                                .line_height(px(16.5))
                                .px(px(6.))
                                .rounded_sm()
                                .bg(t.input)
                                .when(collapsed, |b| {
                                    b.absolute()
                                        .top_px()
                                        .right_px()
                                        .min_w(px(12.))
                                        .text_size(px(10.))
                                        .line_height(px(12.))
                                        .px(px(3.))
                                })
                                .child(count.to_string()),
                        )
                    }),
            );
        }
        let action = if collapsed { "Expand" } else { "Collapse" };
        let label = format!(
            "{action} sidebar ({}B)",
            if cfg!(target_os = "macos") {
                "⌘"
            } else {
                "Ctrl+"
            }
        );
        rail.child(
            row()
                .id("collapse")
                .role(Role::Button)
                .aria_label(label.clone())
                .aria_expanded(!collapsed)
                .tooltip(move |_, cx| cx.new(|_| Tip(label.clone(), t)).into())
                .focus_visible(move |s| s.shadow(t.focus_ring()))
                .focusable()
                .tab_stop(true)
                .absolute()
                .top(relative(0.5))
                .mt(px(-20.))
                .right(px(-10.))
                .w(px(20.))
                .h(px(40.))
                .cursor_pointer()
                .justify_center()
                .bg(t.input)
                .border_1()
                .border_color(t.border)
                .rounded(px(6.))
                .hover(move |s| s.border_color(t.border_strong))
                .on_click(cx.listener(|s, _, _, cx| s.toggle_sidebar(cx)))
                .child(icon(
                    if collapsed {
                        "chevron-right"
                    } else {
                        "chevron-left"
                    },
                    12.,
                    t.secondary,
                )),
        )
    }
}
