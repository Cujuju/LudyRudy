use super::popup::{GAP, HEADER, LINE, TRAY_MORE_HEIGHT};
use super::*;
use crate::storage::controls::bold;

// Match @cujuju/electron-notices card life fade and timer bar styling.
const LIFE_SOLID_SHARE: f32 = 0.6;
const LIFE_END_OPACITY: f32 = 0.7;
const DRIP_OPEN_RADIUS: f32 = 18.;
const DRIP_CHIP_RADIUS: f32 = 13.;
const DRIP_LIP_RADIUS: f32 = 4.;

impl Item {
    fn color(&self, t: Theme) -> Hsla {
        match self.tone {
            Tone::Error => t.red,
            Tone::Ok => t.green,
            Tone::Info => t.accent_light,
        }
    }
    // Share of the timed life left after `since` more elapses; None for sticky notices.
    fn life_progress(&self, since: Duration) -> Option<f32> {
        let total = self.duration?.as_secs_f32();
        if total <= 0. {
            return None;
        }
        let rem = self.remaining?.saturating_sub(since).as_secs_f32();
        Some(rem.clamp(0., total) / total)
    }
    fn entry_opacity(&self, now: Instant) -> f32 {
        let age = now.saturating_duration_since(self.created).as_secs_f32();
        gpui::ease_out_quint()((age / ENTER_FADE.as_secs_f32()).clamp(0., 1.))
    }
    // Hover holds the card solid, as cards.css does.
    fn life_opacity(&self, paused: bool, since: Duration) -> f32 {
        if paused {
            return 1.;
        }
        let Some(fraction_left) = self.life_progress(since) else {
            return 1.;
        };
        let spent = 1. - fraction_left;
        if spent <= LIFE_SOLID_SHARE {
            1.
        } else {
            let fade = ((spent - LIFE_SOLID_SHARE) / (1. - LIFE_SOLID_SHARE)).clamp(0., 1.);
            1. - fade * (1. - LIFE_END_OPACITY)
        }
    }
    fn summary(&self, t: Theme, drip: bool) -> Div {
        let tone = self.color(t);
        let glyph = match self.tone {
            Tone::Info => "info",
            Tone::Error => "x",
            Tone::Ok => "check",
        };
        row()
            .flex_1()
            .min_w_0()
            .gap(px(10.))
            .when(!drip, |d| d.items_start())
            .child(
                row()
                    .flex_none()
                    .size(px(24.))
                    .rounded(px(6.))
                    .bg(tone.opacity(0.16))
                    .justify_center()
                    .child(icon(glyph, 13., tone)),
            )
            .child(
                col()
                    .flex_1()
                    .gap(px(3.))
                    .min_w_0()
                    .child(
                        bold(self.title)
                            .text_size(px(13.))
                            .line_height(px(17.))
                            .when(drip, |d| d.truncate()),
                    )
                    .when(!self.body.is_empty(), |d| {
                        d.child(
                            div()
                                .text_color(t.secondary)
                                .text_size(if drip { px(12.) } else { px(11.) })
                                .line_height(px(15.))
                                .when(drip, |d| d.truncate())
                                .child(self.body.clone()),
                        )
                    }),
            )
    }
}

impl Overlay {
    fn open(&mut self, id: usize, cx: &mut Context<Self>) {
        let updates = self
            .items
            .iter()
            .any(|item| item.id == id && item.tag == "UPDATE");
        self.settle = None;
        self.dismiss(id, cx);
        activate(self.main, updates, cx);
    }
    fn header(&self, console: bool, cx: &mut Context<Self>) -> Div {
        let title = if console {
            "LudyRudy".into()
        } else {
            format!("{} earlier", self.tray_cards().0)
        };
        let label = if console { "clear" } else { "Clear all" };
        row()
            .h(px(if console { HEADER } else { TRAY_MORE_HEIGHT }))
            .flex_none()
            .px_2()
            .justify_between()
            .when(console, |d| {
                d.bg(self.theme.sunken)
                    .border_b_1()
                    .border_color(self.theme.border)
                    .text_size(px(10.))
            })
            .text_color(self.theme.secondary)
            .child(title)
            .child(
                div()
                    .id("clear")
                    .role(Role::Button)
                    .cursor_pointer()
                    .text_color(if console {
                        self.theme.secondary
                    } else {
                        self.theme.accent_light
                    })
                    .hover(|d| d.text_color(self.theme.text))
                    .child(label)
                    .on_click(cx.listener(|s, _, _, cx| s.clear_all(cx))),
            )
    }
    fn console(&self, cx: &mut Context<Self>) -> Div {
        let t = self.theme;
        col()
            .gap_0()
            .size_full()
            .border_1()
            .border_color(t.border_strong)
            .overflow_hidden()
            .bg(t.sunken)
            .font_family("Consolas")
            .child(self.header(true, cx))
            .children(
                self.items
                    .iter()
                    .skip(self.items.len() - self.shown())
                    .map(|item| {
                        let id = item.id;
                        let color = item.color(t);
                        row()
                            .px_2()
                            .h(px(LINE))
                            .flex_none()
                            .when(item.sticky(), |d| {
                                d.bg(color.opacity(0.19))
                                    .border_1()
                                    .border_color(color.opacity(0.35))
                            })
                            .child(
                                row()
                                    .id(("line", id))
                                    .role(Role::Button)
                                    .cursor_pointer()
                                    .min_w_0()
                                    .flex_1()
                                    .hover(|d| d.bg(t.hover))
                                    .child(div().text_color(t.secondary).child(item.time.clone()))
                                    .child(bold(item.tag).text_color(color))
                                    .child(
                                        div()
                                            .truncate()
                                            .child(format!("{} · {}", item.title, item.body)),
                                    )
                                    .on_click(cx.listener(move |s, _, _, cx| s.open(id, cx))),
                            )
                            .child(
                                row()
                                    .id(("dismiss", id))
                                    .role(Role::Button)
                                    .aria_label("Dismiss")
                                    .cursor_pointer()
                                    .size(px(22.))
                                    .rounded(px(6.))
                                    .justify_center()
                                    .hover(|d| d.bg(t.hover))
                                    .child(icon("x", 12., t.secondary))
                                    .on_click(cx.listener(move |s, _, _, cx| s.dismiss(id, cx))),
                            )
                    }),
            )
    }
    fn tray_card(
        &self,
        item: &Item,
        opacity: f32,
        since: Duration,
        interactive: bool,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let t = self.theme;
        let id = item.id;
        let color = item.color(t);
        let border = if item.sticky() {
            color.opacity(0.35)
        } else {
            t.border
        };
        let timer_bar = item.life_progress(since).map(|fraction| {
            div()
                .absolute()
                .left_0()
                .bottom_0()
                .h(px(2.))
                .w(gpui::relative(fraction))
                .bg(t.text.opacity(0.35))
        });
        let base = div()
            .relative()
            .overflow_hidden()
            .w_full()
            .py(px(10.))
            .px(px(14.))
            .flex_none()
            .rounded(px(10.))
            .border_1()
            .border_color(border)
            .bg(t.raised)
            .opacity(opacity)
            .child(div().absolute().inset_0().bg(gpui::linear_gradient(
                90.,
                gpui::linear_color_stop(color.opacity(0.08), 0.),
                gpui::linear_color_stop(color.opacity(0.), 1.),
            )))
            .child(item.summary(t, false))
            .children(timer_bar);
        if interactive {
            base.id(("card", id))
                .role(Role::Button)
                .aria_label(format!("{}. {}", item.title, item.body))
                .cursor_pointer()
                .on_click(cx.listener(move |s, _, _, cx| s.open(id, cx)))
                .into_any_element()
        } else {
            base.into_any_element()
        }
    }
    fn tray(&self, now: Instant, cx: &mut Context<Self>) -> Div {
        // Timers advance state; frames between them interpolate from the last tick.
        let since_tick = now.saturating_duration_since(self.tick);
        let life_since = if self.paused {
            Duration::ZERO
        } else {
            since_tick
        };
        let (hidden, cards) = self.tray_cards();
        let overlay = cx.weak_entity();
        let revision = self.tray_revision;
        let measure = gpui::canvas(
            move |bounds, _, cx| {
                let height = f32::from(bounds.size.height).ceil();
                if height > 0. {
                    let overlay = overlay.clone();
                    cx.defer(move |cx| {
                        let _ = overlay.update(cx, |s, cx| {
                            s.record_tray_height(revision, height, cx);
                        });
                    });
                }
            },
            |_, _, _, _| {},
        )
        .absolute()
        .inset_0()
        .size_full();
        let stack = col()
            .relative()
            .w_full()
            .gap(px(GAP))
            .when(self.top, |d| d.flex_col_reverse())
            .when(hidden > 0, |d| d.child(self.header(false, cx)))
            .children(cards.into_iter().map(|(item, exiting)| {
                let opacity = match exiting {
                    Some(left) => {
                        let left = left.saturating_sub(since_tick).as_secs_f32();
                        (left / EXIT_FADE.as_secs_f32()).clamp(0., 1.)
                    }
                    None => item.entry_opacity(now) * item.life_opacity(self.paused, life_since),
                };
                self.tray_card(item, opacity, life_since, exiting.is_none(), cx)
            }))
            .child(measure);
        div().size_full().child(
            div()
                .size_full()
                .id("tray-scroll")
                .track_scroll(&self.tray_scroll)
                .overflow_y_scroll()
                .child(stack),
        )
    }
    fn drip(&self, cx: &mut Context<Self>) -> Div {
        let t = if self.theme.light {
            Theme::resolve(
                match self.theme.id {
                    "latte" => "mocha",
                    "solarized-light" => "solarized-dark",
                    _ => "dark",
                },
                false,
            )
        } else {
            self.theme
        };
        let radius = if let Some(item) = self.items.back() {
            if self.settle.is_some() {
                DRIP_OPEN_RADIUS
            } else if item.sticky() {
                DRIP_CHIP_RADIUS
            } else {
                DRIP_LIP_RADIUS
            }
        } else {
            DRIP_LIP_RADIUS
        };
        let mut drip = row()
            .size_full()
            .justify_center()
            .rounded_b(px(radius))
            .border_1()
            .border_t_0()
            .border_color(t.border)
            .px_3()
            .bg(t.sunken)
            .text_color(t.text);
        if let Some(item) = self.items.back() {
            if self.settle.is_some() {
                drip = drip.child(item.summary(t, true));
            } else if item.sticky() {
                drip = drip
                    .gap(px(6.))
                    .child(div().size(px(6.)).rounded_full().bg(item.color(t)))
                    .child(div().truncate().child(item.title))
            }
            let id = item.id;
            return div().size_full().child(
                drip.id("drip")
                    .role(Role::Button)
                    .cursor_pointer()
                    .aria_label(item.title)
                    .on_click(cx.listener(move |s, _, _, cx| {
                        if s.settle.is_some() {
                            s.open(id, cx)
                        } else {
                            s.settle = Some(SETTLE);
                            s.refresh(cx)
                        }
                    })),
            );
        }
        drip
    }
}

impl Render for Overlay {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let now = cx.background_executor().now();
        let content = match string(&self.config["style"]) {
            "console" => self.console(cx),
            "drip" => self.drip(cx),
            _ => {
                let timed = !self.paused && self.items.iter().any(|i| i.remaining.is_some());
                let entering = self
                    .items
                    .iter()
                    .any(|i| now.saturating_duration_since(i.created) < ENTER_FADE);
                if timed || entering || !self.exiting.is_empty() {
                    window.request_animation_frame();
                }
                self.tray(now, cx)
            }
        };
        div()
            .size_full()
            .id("notices")
            .text_color(self.theme.text)
            .text_size(px(11.))
            .line_height(px(15.))
            .when(cfg!(windows), |d| d.font_family("Segoe UI"))
            .on_hover(cx.listener(|s, hover: &bool, _, cx| {
                s.advance(cx.background_executor().now());
                s.paused = *hover;
                if !s.paused && s.config["style"] == "drip" && s.settle.is_some() {
                    s.settle = Some(SETTLE)
                }
                s.refresh(cx);
            }))
            .child(content)
    }
}
