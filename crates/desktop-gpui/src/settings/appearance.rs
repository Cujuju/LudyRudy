use super::*;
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
                    .child(row().justify_between().child(bold(name)).child(speed))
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
                .bg(p.surface)
        };
        col()
            .id(p.id)
            .flex_1()
            .gap_2()
            .rounded(px(10.))
            .border_1()
            .overflow_hidden()
            .cursor_pointer()
            .role(Role::RadioButton)
            .aria_label(p.label)
            .focusable()
            .tab_stop(true)
            .border_color(if chosen {
                t.accent_light
            } else {
                t.border_strong
            })
            .hover(move |d| d.border_color(t.secondary))
            .focus_visible(move |s| s.border_2().border_color(t.text))
            .bg(p.background)
            .text_color(p.text)
            .text_size(px(11.))
            .line_height(px(16.5))
            .child(
                bar().child(bold("Transfers")).child(
                    row()
                        .gap_1()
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
                    .child(bold(p.label))
                    .when(chosen, |d| d.child(icon("check", 16., p.accent_light))),
            )
            .on_click(cx.listener(move |s, _, _, cx| {
                s.invoke("updateGeneral", json!([{"theme":p.id}]), cx)
            }))
    }

    pub(super) fn appearance(&self, cx: &mut Context<Self>) -> Div {
        let t = self.theme;
        let follow = self.data["settings"]["general"]["theme"] == "system";
        let mut preview = self
            .card()
            .min_w(px(220.))
            .bg(t.background)
            .p_2()
            .gap_1()
            .text_size(px(11.))
            .child(
                row()
                    .children(
                        [t.red, t.amber, t.green]
                            .into_iter()
                            .map(|c| div().size(px(6.)).rounded_full().bg(c)),
                    )
                    .child("LudyRudy"),
            )
            .child(bold("Active drive bay"));
        for (name, target, glyph) in [
            ("Studio", "work", "arrow-left-right"),
            ("Private", "vault", "lock-keyhole"),
        ] {
            let rail = || div().flex_1().h_px().bg(t.accent);
            preview = preview.child(
                row()
                    .rounded_md()
                    .p_1()
                    .bg(t.sunken)
                    .child(icon("hard-drive", 18., t.accent_light))
                    .child(name)
                    .child(rail())
                    .child(icon(glyph, 14., t.accent_light))
                    .child(rail())
                    .child(icon("cloud", 16., t.accent_light))
                    .child(target),
            );
        }
        let mut grid = col()
            .child(
                self.hero()
                    .child(
                        col()
                            .child(if t.light { "Light theme" } else { "Dark theme" })
                            .child(bold(t.label).text_size(px(25.))),
                    )
                    .child(div().ml_auto().child(preview)),
            )
            .child(
                row()
                    .child(icon("monitor", 16., t.secondary))
                    .child("Follow system appearance")
                    .child(self.button(
                        "follow",
                        if follow { "On" } else { "Off" },
                        follow,
                        cx,
                        move |s, cx| {
                            s.invoke(
                                "updateGeneral",
                                json!([{"theme":if follow{t.id}else{"system"}}]),
                                cx,
                            )
                        },
                    )),
            )
            .child(self.options_row(
                "general",
                "sidebarIcons",
                "Sidebar icons",
                &[
                    ("glass", "Frosted glass"),
                    ("relay", "Relay"),
                    ("neon-ink", "Neon and ink"),
                    ("tiles", "Tiles"),
                ],
                cx,
            ));
        let sidebar = if self.data["settings"]["general"]["sidebarCollapsed"] == true {
            67.
        } else {
            166.
        };
        let count = ((self.width - sidebar - 208. - 24.) / 220.).floor().max(1.) as usize;
        for chunk in Theme::all().chunks(count) {
            let mut line = row()
                .gap_3()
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
