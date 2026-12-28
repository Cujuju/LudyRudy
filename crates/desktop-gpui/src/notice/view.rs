use super::popup::{
    BODY_LINE_HEIGHT, GAP, HEADER, LINE, SHADOW_ROOM, TITLE_LINE_HEIGHT, TRAY_MORE_HEIGHT,
};
use super::*;
use crate::storage::controls::bold;

// Match @cujuju/electron-notices card life fade and timer bar styling.
const LIFE_SOLID_SHARE: f32 = 0.6;
const LIFE_END_OPACITY: f32 = 0.7;
// Seven characters of 12px monospace text.
const TAG_WIDTH: f32 = 50.;
const DRIP_OPEN_RADIUS: f32 = 18.;
const DRIP_CHIP_RADIUS: f32 = 13.;
const DRIP_LIP_RADIUS: f32 = 4.;

// Hover holds the card solid, as cards.css does.
fn life_opacity(paused: bool, progress: Option<f32>) -> f32 {
    if paused {
        return 1.;
    }
    let Some(fraction_left) = progress else {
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
trait Card {
    fn color(&self, t: Theme) -> Hsla;
    fn entry_opacity(&self, now: Instant) -> f32;
    fn summary(&self, t: Theme, drip: bool) -> Div;
}
impl Card for Item {
    fn color(&self, t: Theme) -> Hsla {
        match self.notice.input.tone.as_str() {
            "error" => t.red,
            "ok" => t.green,
            _ => t.accent_light,
        }
    }
    fn entry_opacity(&self, now: Instant) -> f32 {
        let age = now.saturating_duration_since(self.created).as_secs_f32();
        gpui::ease_out_quint()((age / ENTER_FADE.as_secs_f32()).clamp(0., 1.))
    }
    fn summary(&self, t: Theme, drip: bool) -> Div {
        let tone = self.color(t);
        let glyph = match self.notice.input.tone.as_str() {
            "error" => "x",
            "ok" => "check",
            _ => "info",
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
                        bold(self.notice.input.title.clone())
                            .text_size(px(13.))
                            .line_height(px(TITLE_LINE_HEIGHT))
                            .when(drip, |d| d.truncate()),
                    )
                    .when(!self.notice.input.body.is_empty(), |d| {
                        d.child(
                            div()
                                .text_color(t.secondary)
                                .text_size(px(if drip { 12. } else { 11. }))
                                .line_height(px(if drip { 15. } else { BODY_LINE_HEIGHT }))
                                .when(drip, |d| d.truncate())
                                .child(self.notice.input.body.clone()),
                        )
                    }),
            )
    }
}

// --notice-shadow, and the console's hard offset in --notice-backdrop.
fn card_shadow() -> Vec<gpui::BoxShadow> {
    [(2., 6., 0.5), (10., 24., 0.4)]
        .map(|(y, blur, alpha)| {
            gpui::BoxShadow::new(px(0.), px(y), gpui::black().opacity(alpha)).blur_radius(px(blur))
        })
        .into()
}
/// Cascadia Mono comes with Windows 11 and Windows Terminal, so older systems may lack it.
fn console_font(cx: &App) -> &'static str {
    const PREFERRED: &str = "Cascadia Mono";
    static FONT: std::sync::OnceLock<&str> = std::sync::OnceLock::new();
    FONT.get_or_init(|| {
        let installed = cx.text_system().all_font_names();
        if installed.iter().any(|name| name == PREFERRED) {
            PREFERRED
        } else {
            crate::controls::MONO
        }
    })
}
fn console_shadow() -> Vec<gpui::BoxShadow> {
    const BACKDROP: u32 = 0x020617;
    let color = Hsla::from(gpui::rgb(BACKDROP)).opacity(0.6);
    vec![gpui::BoxShadow::new(px(4.), px(4.), color)]
}

impl Overlay {
    /// Mark the parent as taking clicks, including its `border`. The parent must be positioned.
    fn target(&self, border: f32) -> impl IntoElement + use<> {
        let targets = self.targets.clone();
        gpui::canvas(
            move |bounds, _, _| targets.borrow_mut().push(bounds),
            |_, _, _, _| (),
        )
        .absolute()
        .inset(px(-border))
    }
    fn open(&mut self, id: u64, cx: &mut Context<Self>) {
        self.queue.open(id, cx.background_executor().now());
        self.refresh(cx);
    }
    fn header(&self, console: bool, cx: &mut Context<Self>) -> Div {
        let title = if console {
            "LudyRudy".into()
        } else {
            format!("{} earlier", self.tray_cards().0)
        };
        let label = if console { "clear" } else { "Clear all" };
        row()
            .relative()
            .when(!console, |d| d.child(self.target(0.)))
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
            .relative()
            .when(SHADOW_ROOM > 0., |d| d.shadow(console_shadow()))
            .overflow_hidden()
            .bg(t.sunken)
            .font_family(console_font(cx))
            .text_size(px(12.))
            .child(self.target(1.))
            .child(self.header(true, cx))
            .children(
                self.live()
                    .skip(self.live().count() - self.shown())
                    .map(|item| {
                        let id = item.notice.id;
                        let color = item.color(t);
                        let group = gpui::SharedString::from(format!("line-{id}"));
                        let message =
                            format!("{} · {}", item.notice.input.title, item.notice.input.body);
                        let body = (
                            item.notice.input.title.len()..message.len(),
                            gpui::HighlightStyle::color(t.secondary),
                        );
                        row()
                            .relative()
                            .group(group.clone())
                            .gap_0()
                            .pr(px(4.))
                            .h(px(LINE))
                            .flex_none()
                            .when(item.sticky(), |d| {
                                d.bg(color.opacity(0.19)).child(
                                    div()
                                        .absolute()
                                        .inset_0()
                                        .border_1()
                                        .border_color(color.opacity(0.35)),
                                )
                            })
                            .hover(|d| d.bg(t.hover))
                            .child(
                                row()
                                    .id(("line", id))
                                    .role(Role::Button)
                                    .cursor_pointer()
                                    .min_w_0()
                                    .flex_1()
                                    .h_full()
                                    .px_2()
                                    .gap_2()
                                    .child(
                                        div().flex_none().text_color(t.secondary).child(
                                            chrono::DateTime::<chrono::Local>::from(item.notice.at)
                                                .format(crate::clock::time(false))
                                                .to_string(),
                                        ),
                                    )
                                    .child(
                                        bold(item.notice.input.tag.clone().unwrap_or_default())
                                            .flex_none()
                                            .w(px(TAG_WIDTH))
                                            .whitespace_nowrap()
                                            .text_color(color),
                                    )
                                    .child(div().flex_1().min_w_0().truncate().child(
                                        gpui::StyledText::new(message).with_highlights([body]),
                                    ))
                                    .on_click(cx.listener(move |s, _, _, cx| s.open(id, cx))),
                            )
                            .child(
                                row()
                                    .id(("dismiss", id))
                                    .role(Role::Button)
                                    .aria_label("Dismiss")
                                    .cursor_pointer()
                                    .opacity(0.)
                                    .group_hover(group, |d| d.opacity(1.))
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
        progress: Option<f32>,
        interactive: bool,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let t = self.theme;
        let id = item.notice.id;
        let color = item.color(t);
        let border = if item.sticky() {
            color.opacity(0.35)
        } else {
            t.border
        };
        let timer_bar = progress.map(|fraction| {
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
            .when(SHADOW_ROOM > 0., |d| d.shadow(card_shadow()))
            .opacity(opacity)
            .when(interactive, |d| d.child(self.target(1.)))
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
                .aria_label(format!(
                    "{}. {}",
                    item.notice.input.title, item.notice.input.body
                ))
                .cursor_pointer()
                .on_click(cx.listener(move |s, _, _, cx| s.open(id, cx)))
                .into_any_element()
        } else {
            base.into_any_element()
        }
    }
    fn tray(&self, now: Instant, cx: &mut Context<Self>) -> Div {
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
            .children(cards.iter().map(|item| {
                let progress = self.queue.progress_at(item, now);
                let opacity = match item.leaving {
                    Some(start) => {
                        let left = EXIT_FADE
                            .saturating_sub(now.saturating_duration_since(start))
                            .as_secs_f32();
                        (left / EXIT_FADE.as_secs_f32()).clamp(0., 1.)
                    }
                    None => item.entry_opacity(now) * life_opacity(self.queue.paused(), progress),
                };
                self.tray_card(item, opacity, progress, item.leaving.is_none(), cx)
            }))
            .child(measure);
        div().size_full().child(
            div()
                .size_full()
                .id("tray-scroll")
                .track_scroll(&self.tray_scroll)
                .overflow_y_scroll()
                .p(px(SHADOW_ROOM))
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
        let shape = self.queue.drip();
        let radius = match shape {
            Drip::Open => DRIP_OPEN_RADIUS,
            Drip::Chip => DRIP_CHIP_RADIUS,
            Drip::Lip => DRIP_LIP_RADIUS,
            Drip::Hidden => return div(),
        };
        let mut drip = row()
            .relative()
            .child(self.target(0.))
            .size_full()
            .justify_center()
            .rounded_b(px(radius))
            .border_1()
            .border_t_0()
            .border_color(t.border)
            .px_3()
            .bg(t.sunken)
            .text_color(t.text);
        if let Some(item) = self.queue.latest() {
            if shape == Drip::Open {
                drip = drip.child(item.summary(t, true));
            } else if shape == Drip::Chip {
                drip = drip
                    .gap(px(6.))
                    .child(div().size(px(6.)).rounded_full().bg(item.color(t)))
                    .child(div().truncate().child(item.notice.input.title.clone()))
            }
            let id = item.notice.id;
            return div().size_full().child(
                drip.id("drip")
                    .role(Role::Button)
                    .cursor_pointer()
                    .aria_label(item.notice.input.title.clone())
                    .on_click(cx.listener(move |s, _, _, cx| s.open(id, cx))),
            );
        }
        drip
    }
}

impl Render for Overlay {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let now = cx.background_executor().now();
        self.targets.borrow_mut().clear();
        let content = match string(&self.config["style"]) {
            "console" => div().size_full().p(px(SHADOW_ROOM)).child(self.console(cx)),
            "drip" => self.drip(cx),
            _ => {
                let timed = !self.queue.paused() && self.live().any(|i| !i.sticky());
                let entering = self
                    .queue
                    .items()
                    .iter()
                    .any(|i| now.saturating_duration_since(i.created) < ENTER_FADE);
                if timed || entering || self.queue.items().iter().any(|i| i.leaving.is_some()) {
                    window.request_animation_frame();
                }
                self.tray(now, cx)
            }
        };
        #[cfg(target_os = "linux")]
        let content = content.child(shape::input_region(self.targets.clone(), window, cx));
        div()
            .size_full()
            .id("notices")
            .text_color(self.theme.text)
            .text_size(px(11.))
            .line_height(px(15.))
            .when(cfg!(windows), |d| d.font_family("Segoe UI"))
            .on_hover(cx.listener(|s, hovered: &bool, _w, cx| {
                // The poller covers live windows. This one would also pause in the shadow margin.
                #[cfg(target_os = "macos")]
                if pointer::pointer(_w).is_some() {
                    return;
                }
                s.hover(*hovered, cx)
            }))
            .child(content)
    }
}
