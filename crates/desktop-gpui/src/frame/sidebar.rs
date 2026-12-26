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
                    .debug_selector(move || page.to_owned())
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
