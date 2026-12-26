use super::*;
impl Desktop {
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
        match style {
            "tiles" => base
                .bg(linear_gradient(
                    160.,
                    linear_color_stop(from_color, 0.),
                    linear_color_stop(to_color, 1.),
                ))
                .child(icon(name, 16., white())),
            "relay" => base
                .bg(rgb(if light { 0xeceeff } else { 0x151532 }))
                .border_1()
                .border_color(if active {
                    self.theme.accent_light
                } else {
                    self.theme.border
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
                let glass = art(format!(
                    r##"<svg xmlns="http://www.w3.org/2000/svg" width="52" height="52" viewBox="0 0 26 26"><defs>
                <radialGradient id="g" cx=".3" cy=".28" r="1"><stop stop-color="#{from:06x}" stop-opacity="{strength}"/><stop offset=".62" stop-color="#{to:06x}" stop-opacity=".2"/><stop offset=".8" stop-opacity="0"/></radialGradient></defs>
                <rect x=".5" y=".5" width="25" height="25" rx="6" fill="white" fill-opacity="{alpha}" stroke="white" stroke-opacity=".2"/>
                <rect x=".5" y=".5" width="25" height="25" rx="6" fill="url(#g)"/></svg>"##
                ));
                base.relative()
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
            .w(px(if collapsed { 67. } else { 166. }))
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
                    .role(Role::Button)
                    .aria_label(page)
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
                        d.bg(t.accent.opacity(0.14))
                            .border_1()
                            .border_color(t.accent_light.opacity(0.28))
                            .text_color(t.accent_light)
                    })
                    .hover(move |s| s.bg(t.input.opacity(0.45)).text_color(t.text))
                    .focus_visible(move |s| s.border_2().border_color(t.accent_light))
                    .on_click(cx.listener(move |s, e: &ClickEvent, _, cx| {
                        if e.click_count() == 2 {
                            s.toggle_sidebar(cx)
                        } else {
                            s.navigate(page, cx)
                        }
                    }))
                    .child(self.tile(i, active))
                    .when(!collapsed, |d| d.child(page))
                    .when(count > 0, |d| {
                        d.child(
                            div()
                                .ml_auto()
                                .text_size(px(10.))
                                .line_height(px(12.))
                                .px(px(3.))
                                .rounded_sm()
                                .bg(t.input)
                                .when(collapsed, |b| b.absolute().top_px().right_px())
                                .child(count.to_string()),
                        )
                    }),
            );
        }
        rail.child(
            row()
                .id("collapse")
                .role(Role::Button)
                .aria_label("Toggle sidebar")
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
