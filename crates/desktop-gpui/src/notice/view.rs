use super::popup::{CARD, GAP, HEADER, LINE};
use super::*;
use crate::storage::controls::bold;

impl Item {
    fn color(&self, t: Theme) -> Hsla {
        match self.tone {
            Tone::Error => t.red,
            Tone::Ok => t.green,
            Tone::Info => t.accent_light,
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
            .child(
                row()
                    .flex_none()
                    .size(px(26.))
                    .rounded_full()
                    .bg(tone.opacity(0.15))
                    .justify_center()
                    .child(icon(glyph, 13., tone)),
            )
            .child(
                col()
                    .gap(px(3.))
                    .min_w_0()
                    .child(bold(self.title).text_size(px(13.)).truncate())
                    .child(
                        div()
                            .text_color(t.secondary)
                            .when(drip, |d| d.truncate())
                            .when(!drip, |d| d.line_clamp(2))
                            .child(self.body.clone()),
                    ),
            )
    }
}

impl Overlay {
    fn open(&mut self, id: usize, cx: &mut Context<Self>) {
        let updates = self
            .items
            .iter()
            .any(|item| item.id == id && item.tag == "UPDATE");
        self.items.retain(|item| item.id != id);
        self.settle = None;
        self.refresh(cx);
        activate(self.main, updates, cx);
    }
    fn header(&self, console: bool, cx: &mut Context<Self>) -> Div {
        let title = if console {
            "LudyRudy".into()
        } else {
            format!("{} earlier", self.items.len() - self.shown())
        };
        let label = if console { "clear" } else { "Clear all" };
        row()
            .h(px(HEADER))
            .flex_none()
            .px_2()
            .justify_between()
            .bg(self.theme.sunken)
            .text_color(self.theme.secondary)
            .child(title)
            .child(
                div()
                    .id("clear")
                    .role(Role::Button)
                    .cursor_pointer()
                    .hover(|d| d.text_color(self.theme.text))
                    .child(label)
                    .on_click(cx.listener(|s, _, _, cx| {
                        s.items.clear();
                        s.refresh(cx)
                    })),
            )
    }
    fn console(&self, cx: &mut Context<Self>) -> Div {
        let t = self.theme;
        col()
            .gap_0()
            .size_full()
            .rounded_lg()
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
                        row()
                            .px_2()
                            .h(px(LINE))
                            .flex_none()
                            .when(item.remaining.is_none(), |d| {
                                d.bg(item.color(t).opacity(0.12))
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
                                    .child(bold(item.tag).text_color(item.color(t)))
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
                                    .size(px(18.))
                                    .justify_center()
                                    .hover(|d| d.bg(t.hover))
                                    .child(icon("x", 12., t.secondary))
                                    .on_click(cx.listener(move |s, _, _, cx| {
                                        s.items.retain(|n| n.id != id);
                                        s.refresh(cx)
                                    })),
                            )
                    }),
            )
    }
    fn tray(&self, cx: &mut Context<Self>) -> Div {
        let t = self.theme;
        let hidden = self.items.len() - self.shown();
        col()
            .size_full()
            .gap(px(GAP))
            .when(self.top, |d| d.flex_col_reverse())
            .when(hidden > 0, |d| d.child(self.header(false, cx)))
            .children(self.items.iter().skip(hidden).map(|item| {
                let id = item.id;
                let color = item.color(t);
                row()
                    .id(("card", id))
                    .role(Role::Button)
                    .aria_label(format!("{}. {}", item.title, item.body))
                    .cursor_pointer()
                    .h(px(CARD))
                    .px(px(14.))
                    .flex_none()
                    .rounded_xl()
                    .border_1()
                    .border_color(if item.remaining.is_some() {
                        t.border
                    } else {
                        color.opacity(0.65)
                    })
                    .bg(t.raised)
                    .hover(|d| d.bg(t.hover))
                    .child(item.summary(t, false))
                    .on_click(cx.listener(move |s, _, _, cx| s.open(id, cx)))
            }))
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
        let mut drip = row()
            .size_full()
            .justify_center()
            .rounded_b(px(18.))
            .px_3()
            .bg(t.raised)
            .text_color(t.text);
        if let Some(item) = self.items.back() {
            if self.settle.is_some() {
                drip = drip.child(item.summary(t, true));
            } else if item.remaining.is_none() {
                drip = drip
                    .child(div().size(px(6.)).rounded_full().bg(item.color(t)))
                    .child(item.title)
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
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let content = match string(&self.config["style"]) {
            "console" => self.console(cx),
            "drip" => self.drip(cx),
            _ => self.tray(cx),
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
