use super::*;

const PREVIEW_BREAKPOINT: f32 = 620.;
const MIN_CARD_WIDTH: f32 = 208.;

fn panel_icon(t: Theme, scale: f32) -> Img {
    art(
        format!(
            r#"<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="{}" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 3v18"/></svg>"#,
            hex(t.text)
        ),
        16.,
        16.,
        scale,
    )
    .size(px(16.))
}

impl Desktop {
    fn theme_card(&self, p: Theme, cx: &mut Context<Self>) -> Stateful<Div> {
        let chosen = self.data["settings"]["general"]["theme"] == p.id;
        let t = self.theme;
        let mut files = col().gap_2().mx_2().p_2().rounded_md().bg(p.sunken);
        for (name, speed, progress) in [
            ("Photos.zip", "8.4 MiB/s", 0.72),
            ("Studio.mov", "3.2 MiB/s", 0.36),
        ] {
            files = files.child(
                col()
                    .gap_1()
                    .child(
                        row()
                            .justify_between()
                            .child(bold(name).font_family(MONO))
                            .child(speed),
                    )
                    .child(
                        div().h(px(5.)).rounded_full().bg(p.input).child(
                            div()
                                .rounded_full()
                                .h_full()
                                .w(relative(progress))
                                .bg(p.accent_light),
                        ),
                    ),
            );
        }
        let bar = || {
            row()
                .justify_between()
                .px(px(10.))
                .py(px(6.))
                .text_size(px(12.))
                .line_height(px(18.))
                .bg(p.surface)
        };
        col()
            .id(p.id)
            .debug_selector(move || format!("theme-{}", p.id))
            .flex_1()
            .gap_2()
            .rounded(px(10.))
            .border_1()
            .overflow_hidden()
            .cursor_pointer()
            .role(Role::RadioButton)
            .aria_toggled(chosen.into())
            .aria_label(p.label)
            .focusable()
            .tab_stop(true)
            .border_color(if chosen {
                t.accent_light
            } else {
                t.border_strong
            })
            .when(chosen, |d| {
                d.shadow(vec![
                    gpui::BoxShadow::new(px(0.), px(0.), t.accent_light).spread_radius(px(1.)),
                ])
            })
            .when(!chosen, |d| d.hover(move |d| d.border_color(t.secondary)))
            .focus_visible(move |s| {
                s.shadow(vec![
                    gpui::BoxShadow::new(px(0.), px(0.), t.text).spread_radius(px(2.)),
                ])
            })
            .bg(p.background)
            .text_color(p.text)
            .text_size(px(11.))
            .line_height(px(16.5))
            .child(
                bar().rounded_t(px(9.)).child(bold("Transfers")).child(
                    row()
                        .gap(px(6.))
                        .py(px(2.))
                        .text_size(px(11.))
                        .line_height(px(16.5))
                        .bg(p.green.opacity(0.12))
                        .rounded_full()
                        .px_2()
                        .border_1()
                        .border_color(p.green.opacity(0.38))
                        .child(icon("activity", 13., p.green))
                        .child("2 active"),
                ),
            )
            .child(files)
            .child(
                row().gap_1().mx_2().children(
                    [
                        p.green,
                        p.amber,
                        p.red,
                        p.red_light,
                        p.accent,
                        p.accent_light,
                        p.text,
                        p.secondary,
                        p.muted,
                        p.border_strong,
                    ]
                    .into_iter()
                    .map(|c| div().h(px(6.)).rounded_full().flex_1().bg(c)),
                ),
            )
            .child(
                bar()
                    .rounded_b(px(9.))
                    .child(bold(p.label))
                    .when(chosen, |d| d.child(icon("check", 16., p.accent_light))),
            )
            .on_click(cx.listener(move |s, _, _, cx| {
                if !chosen {
                    s.invoke("updateGeneral", json!([{"theme":p.id}]), cx)
                }
            }))
    }

    fn icon_style(&self, cx: &mut Context<Self>) -> Stateful<Div> {
        let t = self.theme;
        let current = &self.data["settings"]["general"]["sidebarIcons"];
        row()
            .id("icon-style")
            .role(Role::Group)
            .aria_label("Sidebar icons")
            .ml_auto()
            .h(px(32.))
            .p(px(2.))
            .gap(px(2.))
            .bg(t.sunken)
            .border_1()
            .border_color(t.border)
            .rounded(px(6.))
            .children(
                [
                    ("glass", "Frosted glass"),
                    ("relay", "Relay"),
                    ("neon-ink", "Neon and ink"),
                    ("tiles", "Tiles"),
                ]
                .map(|(style, label)| {
                    let active = current == style;
                    row()
                        .id(style)
                        .role(Role::Button)
                        .aria_label(label)
                        .aria_toggled(active.into())
                        .focusable()
                        .tab_stop(true)
                        .cursor_pointer()
                        .h_full()
                        .px_2()
                        .border_1()
                        .border_color(gpui::transparent_black())
                        .rounded_sm()
                        .text_color(t.secondary)
                        .when(active, |d| {
                            d.bg(t.accent.opacity(0.14))
                                .border_color(t.accent.opacity(0.52))
                                .text_color(t.accent_light)
                        })
                        .hover(move |d| d.bg(t.hover).text_color(t.text))
                        .focus_visible(move |d| d.shadow(t.focus_ring_on(t.sunken)))
                        .child(label)
                        .on_click(cx.listener(move |s, _, _, cx| {
                            if !active {
                                s.invoke("updateGeneral", json!([{"sidebarIcons":style}]), cx)
                            }
                        }))
                }),
            )
    }

    fn drive_preview(&self) -> Stateful<Div> {
        let t = self.theme;
        let mut preview = self
            .card()
            .w(relative(0.52))
            .h(px(159.))
            .flex_none()
            .overflow_hidden()
            .border_color(t.border_strong)
            .bg(t.background)
            .pb_3()
            .gap_2()
            .text_size(px(11.))
            .line_height(px(16.5))
            .child(
                row()
                    .px_3()
                    .py(px(6.))
                    .bg(t.surface)
                    .children(
                        [t.red, t.amber, t.green]
                            .into_iter()
                            .map(|c| div().size(px(6.)).rounded_full().bg(c)),
                    )
                    .child("LudyRudy"),
            )
            .child(
                bold("Active drive bay")
                    .mx_3()
                    .font_weight(FontWeight::BOLD),
            );
        for (name, target, glyph) in [
            ("Studio", "work", "arrow-left-right"),
            ("Private", "vault", "lock-keyhole"),
        ] {
            let rail = || div().flex_1().h_px().bg(t.accent.opacity(0.52));
            preview = preview.child(
                row()
                    .mx_3()
                    .rounded(px(10.))
                    .border_1()
                    .border_color(t.border)
                    .p_2()
                    .bg(t.sunken)
                    .child(icon("hard-drive", 20., t.accent_text()))
                    .child(name)
                    .child(rail())
                    .child(icon(glyph, 14., t.accent_text()))
                    .child(rail())
                    .child(icon("cloud", 16., t.accent_text()))
                    .child(target),
            );
        }
        preview
            .id("appearance-preview")
            .debug_selector(|| "preview".into())
    }

    pub(super) fn appearance(&self, cx: &mut Context<Self>) -> Div {
        let t = self.theme;
        let follow = self.data["settings"]["general"]["theme"] == "system";
        let (glyph, scheme) = if t.light {
            ("sun", "Light theme")
        } else {
            ("moon", "Dark theme")
        };
        let heading = col()
            .gap_1()
            .child(
                row()
                    .text_color(t.accent_text())
                    .child(icon(glyph, 16., t.accent_text()))
                    .child(scheme),
            )
            .child(display_text("theme-name", t.label, false));
        let choices = || {
            row()
                .border_b_1()
                .border_color(t.border)
                .pt_2()
                .pb_4()
                .mb_2()
                .flex_none()
        };
        let mut grid = col()
            .flex_none()
            .child(
                self.hero(183.)
                    .id("appearance-hero")
                    .debug_selector(|| "hero".into())
                    .justify_between()
                    .font_weight(FontWeight::SEMIBOLD)
                    .child(heading)
                    .when(self.page_width() > PREVIEW_BREAKPOINT, |d| {
                        d.child(self.drive_preview())
                    }),
            )
            .child(
                choices()
                    .child(icon("monitor", 16., t.text))
                    .child("Follow system appearance")
                    .child(
                        self.toggle("follow", "Follow system appearance", follow)
                            .ml_auto()
                            .on_click(cx.listener(move |s, _, _, cx| {
                                let theme = if follow { t.id } else { "system" };
                                s.invoke("updateGeneral", json!([{"theme":theme}]), cx)
                            })),
                    ),
            )
            .child(
                choices()
                    .flex_wrap()
                    .child(panel_icon(t, self.scale))
                    .child("Sidebar icons")
                    .child(self.icon_style(cx)),
            );
        let nav = if self.page_width() <= STACK_BREAKPOINT {
            0.
        } else {
            NAV_WIDTH + CARD_GAP
        };
        let available = self.page_width() - nav;
        let count = ((available + CARD_GAP) / (MIN_CARD_WIDTH + CARD_GAP))
            .floor()
            .max(1.) as usize;
        for chunk in Theme::all().chunks(count) {
            let mut line = row()
                .gap(px(CARD_GAP))
                .items_stretch()
                .flex_none()
                .children(chunk.iter().map(|p| self.theme_card(*p, cx)));
            for _ in chunk.len()..count {
                line = line.child(div().flex_1());
            }
            grid = grid.child(line);
        }
        grid
    }
}
